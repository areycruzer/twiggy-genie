import type { PoolClient } from 'pg';
import { CommerceError, type Diet, type Dish, type Restrictions } from './schemas.js';

const aliases = new Map([
  ['dairy', 'dairy'], ['milk', 'dairy'], ['lactose', 'dairy'],
  ['gluten', 'gluten'], ['wheat', 'gluten'],
  ['soy', 'soy'], ['soya', 'soy'], ['soybean', 'soy'], ['soybeans', 'soy'],
  ['egg', 'egg'], ['eggs', 'egg'],
  ['peanut', 'peanut'], ['peanuts', 'peanut'], ['groundnut', 'peanut'], ['groundnuts', 'peanut'],
  ['tree_nut', 'tree_nut'], ['tree_nuts', 'tree_nut'], ['treenut', 'tree_nut'], ['treenuts', 'tree_nut'],
  ['cashew', 'tree_nut'], ['cashews', 'tree_nut'], ['almond', 'tree_nut'], ['almonds', 'tree_nut'],
  ['shellfish', 'shellfish'], ['shrimp', 'shellfish'], ['prawn', 'shellfish'], ['prawns', 'shellfish'],
]);

export function normalizeAllergen(value: string): string {
  const normalized = aliases.get(value.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  if (!normalized) {
    throw new CommerceError('UNKNOWN_ALLERGEN', 'This allergy is outside our catalog labels. Please clarify before ordering.', 400);
  }
  return normalized;
}

export function normalizeAllergens(values: readonly string[]): string[] {
  const labels = values.flatMap(value => /^nuts?$/i.test(value.trim())
    ? ['tree_nut', 'peanut']
    : [normalizeAllergen(value)]);
  return [...new Set(labels)].sort();
}

export type Profile = {
  readonly user_id: string;
  readonly city: string;
  readonly diet: Diet;
  readonly allergens: string[];
  readonly budget_paise: number;
  readonly revision: number;
  readonly lat: number;
  readonly lng: number;
};

export async function loadProfile(db: PoolClient, userId: string, lock = false): Promise<Profile> {
  const { rows } = await db.query<Profile>(
    `SELECT user_id, city, diet, allergens, budget_paise, revision, lat, lng
     FROM profiles WHERE user_id = $1 ${lock ? 'FOR UPDATE' : ''}`, [userId]);
  const profile = rows[0];
  if (!profile) throw new CommerceError('PROFILE_NOT_FOUND', 'Your profile is unavailable.', 404);
  return profile;
}

const strictness: Record<Diet, number> = { jain: 3, veg: 2, eggetarian: 1, nonveg: 0 };

export function tighten(previous: Restrictions, next: Restrictions): Restrictions {
  const existingDiet = previous.diet ?? 'nonveg';
  const requestedDiet = next.diet ?? 'nonveg';
  const maxTotal = Math.min(previous.maxTotal ?? Infinity, next.maxTotal ?? Infinity);
  return {
    diet: strictness[existingDiet] >= strictness[requestedDiet] ? existingDiet : requestedDiet,
    excludeAllergens: normalizeAllergens([...(previous.excludeAllergens ?? []), ...(next.excludeAllergens ?? [])]),
    ...(Number.isFinite(maxTotal) ? { maxTotal } : {}),
  };
}

export function effectivePolicy(profile: Profile, requested: Restrictions) {
  const policy = tighten({ diet: profile.diet, excludeAllergens: profile.allergens }, requested);
  return {
    diet: policy.diet ?? profile.diet,
    excluded: new Set(policy.excludeAllergens),
    capPaise: Math.min(profile.budget_paise, Math.round((policy.maxTotal ?? Infinity) * 100)),
  };
}

export function blockedBy(dish: Dish, policy: ReturnType<typeof effectivePolicy>) {
  if (dish.allergens.some(label => policy.excluded.has(label))) {
    return new CommerceError('ALLERGEN_BLOCKED', 'This dish contains an excluded allergen.');
  }
  const allowed = {
    jain: dish.vegType === 'veg' && dish.jainFriendly,
    veg: dish.vegType === 'veg',
    eggetarian: dish.vegType !== 'nonveg',
    nonveg: true,
  };
  if (!allowed[policy.diet]) {
    return new CommerceError('DIET_BLOCKED', 'This dish is incompatible with your diet.');
  }
  return undefined;
}
