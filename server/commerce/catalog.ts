import type { PoolClient } from 'pg';
import { blockedBy, effectivePolicy, tighten, type Profile } from './policy.js';
import { CommerceError, restrictions, type Dish, type Restaurant, type Search } from './schemas.js';

type CatalogRow = {
  readonly id: string;
  readonly name: string;
  readonly restaurant_id: string;
  readonly restaurant_name: string;
  readonly city: string;
  readonly cuisine: string;
  readonly lat: number;
  readonly lng: number;
  readonly restaurant_rating: number;
  readonly is_open: boolean;
  readonly open_hours: string;
  readonly price_band: number;
  readonly veg_type: Dish['vegType'];
  readonly jain_friendly: boolean;
  readonly spice_level: number;
  readonly allergens: string[];
  readonly price_paise: number;
  readonly prep_minutes: number;
  readonly rating: number;
};

type Entry = { readonly dish: Dish; readonly restaurant: Restaurant };
type Selection = { readonly dishIds: string[] } | { readonly restaurantId?: string | undefined };

export function travelMinutes(from: Pick<Profile, 'lat' | 'lng'>, to: Pick<Profile, 'lat' | 'lng'>) {
  const radians = Math.PI / 180;
  const a = Math.sin((to.lat - from.lat) * radians / 2) ** 2 +
    Math.cos(from.lat * radians) * Math.cos(to.lat * radians) *
    Math.sin((to.lng - from.lng) * radians / 2) ** 2;
  const distanceKm = 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)));
  return Math.ceil(distanceKm * 60 / 25);
}

function formatEntry(row: CatalogRow, profile: Profile): Entry {
  const etaMinutes = row.prep_minutes + travelMinutes(profile, row);
  return {
    restaurant: {
      id: row.restaurant_id, name: row.restaurant_name, city: row.city, cuisine: row.cuisine,
      rating: row.restaurant_rating, isOpen: row.is_open, openHours: row.open_hours,
      priceBand: row.price_band, etaMinutes,
    },
    dish: {
      id: row.id, name: row.name, restaurantId: row.restaurant_id, restaurantName: row.restaurant_name,
      vegType: row.veg_type, jainFriendly: row.jain_friendly, spiceLevel: row.spice_level,
      allergens: row.allergens, pricePaise: row.price_paise, prepMinutes: row.prep_minutes,
      rating: row.rating, etaMinutes,
    },
  };
}

// Only trusted fields cross the catalog boundary. Cart snapshots hold shared
// locks on menu rows until the edit or checkout transaction commits.
export async function entries(db: PoolClient, profile: Profile, select: Selection) {
  const cart = 'dishIds' in select;
  const { rows } = await db.query<CatalogRow>(
    `SELECT d.id, d.name, d.restaurant_id, d.veg_type, d.jain_friendly, d.spice_level,
            d.allergens, d.price_paise, d.prep_minutes, d.rating, r.name AS restaurant_name,
            r.city, r.cuisine, r.lat, r.lng, r.rating AS restaurant_rating,
            r.is_open, r.open_hours, r.price_band
     FROM restaurants r JOIN dishes d ON r.id = d.restaurant_id
     WHERE ${cart ? 'd.id = ANY($1::text[])' : 'r.city = $1 AND ($2::text IS NULL OR r.id = $2)'}
     ORDER BY r.id, d.id ${cart ? 'FOR SHARE OF r,d' : ''}`,
    cart ? [select.dishIds] : [profile.city, select.restaurantId ?? null]);
  return rows.map(row => formatEntry(row, profile));
}

function keywords(text: string) {
  return text.toLowerCase().replace(/biryanis?\b/g, 'biryani').replace(/dosas?\b/g, 'dosa')
    .replace(/idlis?\b/g, 'idli').replace(/chill?i\b/g, 'chili').replace(/paneers?\b/g, 'paneer')
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

function matches(entry: Entry, search: Search) {
  const { restaurant, dish } = entry;
  if (search.cuisine && keywords(restaurant.cuisine) !== keywords(search.cuisine)) return false;
  if (search.city && keywords(search.city) !== keywords(restaurant.city)) return false;
  if (search.restaurantName && keywords(restaurant.name) !== keywords(search.restaurantName)) return false;
  if (search.query) {
    const terms = keywords(search.query);
    const labels = search.dishOnly ? [dish.name, dish.id] :
      [dish.name, restaurant.name, restaurant.cuisine, restaurant.id, dish.id];
    if (!terms || !labels.some(label => keywords(label).includes(terms))) return false;
  }
  return restaurant.rating >= (search.minRating ?? 0) &&
    dish.pricePaise <= Math.round((search.maxPrice ?? Infinity) * 100) &&
    dish.etaMinutes <= (search.maxEtaMinutes ?? Infinity) &&
    dish.spiceLevel >= (search.minSpiceLevel ?? 0) &&
    dish.spiceLevel <= (search.maxSpiceLevel ?? 5);
}

export async function catalog(db: PoolClient, profile: Profile, request: { filters: Search; menu: boolean }) {
  const { filters, menu } = request;
  const { rows } = await db.query<{ restrictions: unknown }>(
    'SELECT restrictions FROM carts WHERE user_id = $1', [profile.user_id]);
  const carried = restrictions.parse(rows[0]?.restrictions ?? {});
  const requested = filters.vegOnly ? tighten(filters, { diet: 'veg' }) : filters;
  const policy = effectivePolicy(profile, tighten(carried, requested));
  const candidates = await entries(db, profile, { restaurantId: filters.restaurantId });
  const eligible = candidates.filter(entry =>
    (menu || entry.restaurant.isOpen) &&
    !blockedBy(entry.dish, policy) &&
    entry.dish.pricePaise * (filters.quantity ?? 1) <= policy.capPaise &&
    matches(entry, filters));
  eligible.sort((a,b) =>
    b.dish.rating - a.dish.rating || a.dish.etaMinutes - b.dish.etaMinutes ||
    a.dish.pricePaise - b.dish.pricePaise || a.dish.id.localeCompare(b.dish.id));
  const page = eligible.slice(0, filters.limit ?? (menu ? 100 : 12));
  const dishes = page.map(row => row.dish);
  if (menu) {
    const first = candidates[0];
    if (!first) throw new CommerceError('RESTAURANT_NOT_FOUND', 'This restaurant is unavailable in your city.', 404);
    return { restaurant: { ...first.restaurant, etaMinutes: minEta(dishes) }, dishes };
  }
  const restaurants = new Map<string, Restaurant>();
  for (const {restaurant} of page) {
    const previous = restaurants.get(restaurant.id);
    if (!previous || previous.etaMinutes > restaurant.etaMinutes) restaurants.set(restaurant.id, restaurant);
  }
  return { restaurants: [...restaurants.values()], dishes };
}

function minEta(dishes: readonly Dish[]) {
  return dishes.length ? Math.min(...dishes.map(item => item.etaMinutes)) : 0;
}
