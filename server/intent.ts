import { normalizeAllergens } from './commerce/index.js';
import type { Diet, Search } from './commerce/index.js';

const numberWords = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 } as const;
const numberPattern = '(\\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)';
const quantityBeforeFood = new RegExp(`^(?:(?:please\\s+)?(?:order|get me|add|i want|i'd like)\\s+)?${numberPattern}\\b(?!\\s*(?:minutes?|rupees?))`, 'i');
const quantityEdit = new RegExp(`\\b(?:make (?:it|that)|change (?:it|quantity) to|set (?:it|quantity) to|quantity to|for)\\s+${numberPattern}\\b`, 'i');
const numberedCuisineFree = /\b(desserts?|sweets?)\b/i;
const types = ['South Indian', 'North Indian', 'Street Food', 'Chinese', 'Healthy', 'Seafood', 'Biryani', 'Desserts'] as const;
const knownAllergen = 'peanuts?|groundnuts?|tree[ _-]?nuts?|cashews?|almonds?|soybeans?|soya?|shellfish|shrimp|prawns?|dairy|milk|lactose|gluten|wheat|eggs?|nuts?';
const free = new RegExp(`\\b(${knownAllergen})[ -]+free\\b`, 'gi');
const allergenAtStart = new RegExp(`^(${knownAllergen})\\b`, 'i');
const exclusion = /\b(?:no(?!\s+(?:more than|spice|order)\b)|without|free of|allerg(?:ic|y|ies)\s+to|avoid|exclude)\s+/gi;

function allergyRestrictions(text: string) {
  const labels = [...text.matchAll(free)].flatMap(match => match[1] ? [match[1]] : []);
  // An unparsed allergy declaration must lead to clarification, even after
  // a dish or budget clause that the search parser can already understand.
  let unknownAllergy = /\ballerg(?:ic|y|ies)\b(?!\s+to\s+\S)/i.test(text);
  for (const marker of text.matchAll(exclusion)) {
    let rest = text.slice(marker.index + marker[0].length);
    while (rest) {
      const label = allergenAtStart.exec(rest)?.[1];
      if (!label) {
        unknownAllergy = true;
        break;
      }
      labels.push(label);
      rest = rest.slice(label.length);
      const separator = /^\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+|[&/]+\s*)/i.exec(rest)?.[0];
      if (!separator) break;
      rest = rest.slice(separator.length);
      if (/^(?:i|i'm|we|under|within|below|budget|for|please|want|order|get|show|no|without|avoid|exclude|but|make|in|with|from|that)\b/i.test(rest)) break;
    }
  }
  return { labels: normalizeAllergens(labels), unknownAllergy };
}

const vague = /^(?:(?:i want|find me|order|suggest|get me|recommend)\s+)?(?:something(?: nice| good| tasty)?|anything(?: good)?|food|dinner|lunch)\s*[.!?]*$/i;
const edit = /\b(make (?:it|that)|quantity|swap|replace|remove|less spicy|more spicy)\b/i;
const ord = /\b(order|add|checkout|place|take it|get me|i want|i'd like)\b/i;

function asQuantity(value: string | undefined) {
  if (!value) return undefined;
  const numeric = Number(value);
  if (Number.isInteger(numeric)) return numeric;
  return numberWords[value.toLowerCase() as keyof typeof numberWords];
}

export function rupeeLimit(text: string) {
  const limits = /\b(under|less than|below|max(?:imum)?(?: of)?|at most|up to|within|budget(?: is| of|:)?|no more than)\s*(?:₹|rs\.?\s*|inr\s*)?(\d[\d,]*(?:\.\d{1,2})?)/gi;
  let cap: number | undefined;
  for (const match of text.matchAll(limits)) {
    if (/^\s*(?:mins?|minutes?|hrs?|hours?)\b/i.test(text.slice(match.index + match[0].length))) continue;
    const strict = /^(?:under|less than|below)$/i.test(match[1]!);
    const paise = Math.round(Number(match[2]!.replaceAll(',', '')) * 100) - (strict ? 1 : 0);
    cap = Math.min(cap ?? 100_000, Math.max(0.01, paise / 100));
  }
  return cap;
}

export function explicitBudgetUpdate(text: string) {
  const match = /^(?:please\s+)?(?:raise|increase|change|set|update)\s+(?:my\s+|the\s+)?budget\s+to\s*(?:₹|rs\.?\s*|inr\s*)?(\d[\d,]*(?:\.\d{1,2})?)\s*(?:rupees)?[!., ]*$/i.exec(text.trim());
  return match?.[1] ? Number(match[1].replaceAll(',', '')) : undefined;
}

function dishQuery(text: string, cuisine: string | undefined) {
  const cleaned = text.toLowerCase().replace(/^[\s]*(?:please\s+)?(?:could you\s+)?(?:i would like|i'd like|i want|get me|find me|show me|bring me|recommend|add|order|suggest)\s+/i, '')
    .replace(quantityBeforeFood, '')
    .replace(free, ' ')
    .split(/\b(?:from|under|below|within|less than|at most|up to|max(?:imum)?|budget|no more than|for\s+(?:the|a|two|three|\d+)|that arrives|in\s+\d+\s*mins?|in\s+\d+\s*minutes?|(?:and |with )?(?:without|no|avoid|exclude|free of)|(?:i am|i'm)\s+(?:allergic|vegetarian|veg)|allerg(?:ic|y|ies)\s+to)\b/i)[0] ?? '';
  const query = cleaned.replace(/\b(?:a|an|the|light|something|anything|spicy|very|mild|nice|some|please|today|food|me|first|option)\b/g, ' ')
    .replace(/\b(?:vegetarian|vegan|veg|jain|eggetarian|nonveg|dinner|lunch|breakfast|meal|gluten[ -]+free|dairy[ -]+free)\b/g, ' ')
    .replace(/[^a-z0-9'\s-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!query || (cuisine && query === cuisine.toLowerCase())) return undefined;
  return query.slice(0, 100);
}

export function readIntent(text: string) {
  const cuisine = types.find(name => {
    if (name === 'Biryani') return /^biryani food\b/i.test(text);
    if (name === 'Desserts') return numberedCuisineFree.test(text);
    return text.toLowerCase().includes(name.toLowerCase());
  });
  const { labels, unknownAllergy } = allergyRestrictions(text);
  const dietText = text.replace(/\bnon[ -]?(?:veg|vegetarian)\b/gi, '');
  const extraDiet: Diet | undefined = /\bjain\b/i.test(text) ? 'jain' :
    /\b(?:vegetarian|vegan|veg)\b/i.test(dietText) ? 'veg' : /\beggetarian\b/i.test(text) ? 'eggetarian' : undefined;
  const restaurantName = /\bfrom\s+(.{2,100}?)(?:\s+(?:under|within|without|no|and no|with no|please|for|below)\b|[,.!?]|$)/i.exec(text)?.[1]?.trim();
  const eta = /\b(?:in|within|under|arrives? (?:in|within))\s*(\d{1,3})\s*(?:mins?|minutes?)\b/i.exec(text)?.[1];
  const minRating = /\b(?:rated|rating(?: of)?|at least)\s*([1-5](?:\.\d)?)\s*(?:stars?|\+)/i.exec(text)?.[1];
  const quantity = asQuantity(quantityEdit.exec(text)?.[1] ?? quantityBeforeFood.exec(text)?.[1]);
  const maxTotal = rupeeLimit(text);
  const q = dishQuery(text, cuisine);
  const filters: Search = {
    limit: 8, ...(q && !(cuisine === 'Desserts' && /^(?:desserts?|sweets?)$/.test(q)) ? { query: q, dishOnly: true } : {}),
    ...(restaurantName ? { restaurantName } : {}),
    ...(cuisine ? { cuisine } : {}), ...(extraDiet ? { diet: extraDiet } : {}),
    ...(labels.length ? { excludeAllergens: labels } : {}),
    ...(maxTotal !== undefined ? { maxTotal } : {}), ...(quantity ? { quantity } : {}),
    ...(eta !== undefined ? { maxEtaMinutes: Number(eta) } : {}), ...(minRating ? { minRating: Number(minRating) } : {}),
    ...(/\b(?:less spicy|mild|not spicy|no spice)\b/i.test(text) ? { maxSpiceLevel: 2 } :
      /\b(?:spicy|hot and spicy)\b/i.test(text) ? { minSpiceLevel: 3 } : {}),
  };
  const hasSpecific = Boolean(filters.query || restaurantName || cuisine || extraDiet || filters.excludeAllergens?.length ||
    eta || maxTotal !== undefined || filters.minSpiceLevel !== undefined || filters.maxSpiceLevel !== undefined);
  return {
    filters, quantity, isEdit: edit.test(text), isVague: vague.test(text) && !hasSpecific, wantsOrder: ord.test(text),
    unknownAllergy, vegan: /\bvegan\b/i.test(text), hasSpecific,
    wantsStatus: /\b(?:track|status|where.?s my order|where is my order)\b/i.test(text),
    wantsCancel: /^\s*(?:please\s+)?cancel\s+(?:(?:my|the|that)\s+)?order\b/i.test(text),
  };
}

export function explicitAssent(text: string) {
  const value = text.trim().replace(/[.!]+$/, '');
  if (/^(?:yes(?: please)?|confirm(?: order)?|place (?:it|the order)|go ahead|proceed)$/i.test(value)) return 'approve' as const;
  if (/^(?:no(?: thanks)?|decline|do not order|don'?t order|never mind)$/i.test(value)) return 'decline' as const;
  return null;
}
