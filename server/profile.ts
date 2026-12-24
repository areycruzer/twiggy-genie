import { z } from 'zod';
import { pool, transaction } from './db.js';
import { normalizeAllergens } from './commerce/index.js';

export const cities = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.0760, 72.8777], Delhi: [28.6139, 77.2090],
  Hyderabad: [17.3850, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567],
} as const;
const cityNames = Object.keys(cities);
const city = z.string().trim().transform((value, ctx) => {
  const normalized = cityNames.find(candidate => candidate.toLowerCase() === value.toLowerCase());
  if (normalized && normalized in cities) return normalized as keyof typeof cities;
  ctx.addIssue({ code: 'custom', message: 'Choose a supported city.' });
  return z.NEVER;
});
const diet = z.string().trim().toLowerCase().pipe(z.enum(['veg', 'jain', 'eggetarian', 'nonveg']));
const allergens = z.array(z.string().trim().min(1).max(32)).max(12);
const budget = z.number().finite().min(1).max(100_000);
const address = z.string().trim().min(2).max(200);
const lat = z.number().finite().min(-90).max(90);
const lng = z.number().finite().min(-180).max(180);

export const profileInput = z.object({ city, diet, allergens, budget, address: address.optional(), lat: lat.optional(), lng: lng.optional() });
export const profilePatch = profileInput.partial().strict();
export const demoInput = profileInput.extend({
  city: city.default('Bengaluru'), diet: diet.default('veg'), allergens: allergens.default([]), budget: budget.default(500),
}).strict();
export type Profile = Required<z.output<typeof profileInput>>;

export function makeProfile(input: z.output<typeof profileInput>): Profile {
  const [defaultLat, defaultLng] = cities[input.city];
  return {
    city: input.city, diet: input.diet, allergens: normalizeAllergens(input.allergens),
    budget: Math.round(input.budget * 100) / 100, address: input.address ?? `${input.city} city centre`,
    lat: input.lat ?? defaultLat, lng: input.lng ?? defaultLng,
  };
}

const selectProfile = `SELECT city,diet,allergens,budget_paise::float8 / 100 AS budget,address,lat,lng
   FROM profiles WHERE user_id=$1`;

export async function getProfile(userId: string): Promise<Profile> {
  const row = (await pool.query<Profile>(selectProfile, [userId])).rows[0];
  if (!row) throw new Error('Authenticated user has no profile.');
  return row;
}

export async function editProfile(userId: string, patch: z.output<typeof profilePatch>): Promise<Profile> {
  return transaction(async client => {
    const old = (await client.query<Profile>(`${selectProfile} FOR UPDATE`, [userId])).rows[0];
    if (!old) throw new Error('Authenticated user has no profile.');
    const nextCity = patch.city ?? old.city;
    const [defaultLat, defaultLng] = cities[nextCity];
    const profile = makeProfile({
      city: nextCity, diet: patch.diet ?? old.diet, allergens: patch.allergens ?? old.allergens,
      budget: patch.budget ?? old.budget,
      address: patch.address ?? (nextCity === old.city ? old.address : `${nextCity} city centre`),
      lat: patch.lat ?? (nextCity === old.city ? old.lat : defaultLat),
      lng: patch.lng ?? (nextCity === old.city ? old.lng : defaultLng),
    });
    await client.query(`UPDATE profiles SET city=$2,diet=$3,allergens=$4,budget_paise=$5,address=$6,lat=$7,lng=$8,
      revision=revision+1 WHERE user_id=$1`, [userId, profile.city, profile.diet, profile.allergens,
      Math.round(profile.budget * 100), profile.address, profile.lat, profile.lng]);
    await client.query('UPDATE conversations SET pending=NULL, previous_query=NULL WHERE user_id=$1', [userId]);
    return profile;
  });
}
