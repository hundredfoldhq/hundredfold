/**
 * The fixed list that flags an entry as looking personal (research R7): a first-person possessive with a family, health,
 * money, address or birthday word, and the shapes of phone, bank-card and identity numbers. No model and no call leaves
 * the process. It only suggests, so it leans towards leaving alone what a team writes about its own work.
 */

/** Words that may stand between "my" and what is mine. */
const QUALIFIER = "(?:(?:home|new|old|own|current|next|personal|private|eldest|youngest|older|younger|little|family|annual)\\s+){0,2}";

/** After these words the thing is a piece of software or of the business, not somebody's. */
const NOT_A_PERSONS = "(?!-\\w)(?!\\s+(?:process|processes|theme|component|class|node|element|company|check|checks|endpoint|monitor|"
  + "directory|folder|page|screen|branch|style|book|space|account\\s+team))";

const FAMILY = "wife|husband|spouse|son|daughter|kids?|children|mum|mom|dad|mother|father|parents|brother|sister|family|"
  + "grandma|grandpa|grandmother|grandfather|girlfriend|boyfriend|fianc[eé]e?|baby|niece|nephew";
const HEALTH = "doctor|GP|dentist|therapist|therapy|medication|prescription|diagnosis|surgery|hospital|allerg(?:y|ies)|"
  + "migraines?|pregnancy|blood\\s+(?:pressure|test)|health|medical";
const MONEY = "salary|mortgage|rent|savings|debts?|loan|pension|payslip|tax\\s+return|credit\\s+card|debit\\s+card|overdraft|bank";
const ADDRESS = "address|flat|house|home|apartment|postcode|landlord";
const DATE = "birthday|date\\s+of\\s+birth|anniversary|wedding";

const possessive = (owner: string, words: string): RegExp => new RegExp(`\\b(?:${owner})\\s+${QUALIFIER}(?:${words})\\b${NOT_A_PERSONS}`, "iu");

const PHRASES: ReadonlyArray<readonly [RegExp, string]> = [
  [possessive("my", `${FAMILY}|partner|child`), "it speaks of the writer's family"],
  [possessive("my", HEALTH), "it speaks of the writer's health"],
  [possessive("my", MONEY), "it speaks of the writer's money"],
  [possessive("my", ADDRESS), "it speaks of where the writer lives"],
  [possessive("my", DATE), "it speaks of the writer's dates"],
  // "Our" is mostly a team's, so only what is plainly a household's counts.
  [possessive("our", "son|daughter|kids|baby|wedding|mortgage|family\\s+doctor"), "it speaks of the writer's household"],
];

const PHONES: readonly RegExp[] = [
  /(?<![\w+.])\+\d{1,3}(?:[ .-]?\(\d{1,4}\))?(?:[ .-]?\d){7,13}(?![\w.-]?\d)/u,
  // Ten or eleven digits from a leading 0, written in groups, or a mobile written whole.
  /(?<![\w.+-])0\d{2,4}[ -]\d{3,4}[ -]?\d{3,4}(?![\w-]|\.\d)/u,
  /(?<![\w.+-])07\d{9}(?![\w-]|\.\d)/u,
  /(?<![\w.+-])(?:\(\d{3}\)\s?|\d{3}[.-])\d{3}[.-]\d{4}(?![\w-]|\.\d)/u,
];

const IDENTITIES: readonly RegExp[] = [
  /(?<![\w-])\d{3}-\d{2}-\d{4}(?![\w-])/u,
  /\b[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b/u,
  /\b(?:passport|national\s+insurance|social\s+security)\s+(?:number|no\.?)\s*(?:is\s+|[:#]\s*)?[A-Z0-9-]*\d{4}/iu,
];

function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let at = 0; at < digits.length; at += 1) {
    const digit = Number(digits[digits.length - 1 - at]) * (at % 2 === 1 ? 2 : 1);
    sum += digit > 9 ? digit - 9 : digit;
  }
  return sum % 10 === 0;
}

/**
 * 13 to 19 digits, whole or in groups, from a card network's first digit. The first takes a run as far as it goes; the
 * others stop where a card does, so that an expiry written after the number is not read as part of it.
 */
const CARD_SHAPES: readonly RegExp[] = [
  /(?<![\w-])[2-6](?:[ -]?\d){12,18}(?![\w-])/gu,
  /(?<![\w-])[2-6]\d{12,18}(?![\w-])/gu,
  /(?<![\w-])[2-6]\d{3}([ -])\d{4}\1\d{4}\1\d{4}(?![\w-])/gu,
  /(?<![\w-])3[47]\d{2}([ -])\d{6}\1\d{5}(?![\w-])/gu,
];

function hasCardNumber(text: string): boolean {
  return CARD_SHAPES.some((shape) => [...text.matchAll(shape)].some(([found]) => passesLuhn(found.replace(/\D/g, ""))));
}

/** An IBAN's check: the first four characters moved to the end, letters as numbers, leave 1 over 97. */
function passesIban(iban: string): boolean {
  let over = 0;
  for (const char of iban.slice(4) + iban.slice(0, 4)) {
    const value = parseInt(char, 36);
    over = (over * (value > 9 ? 100 : 10) + value) % 97;
  }
  return over === 1;
}

const hasIban = (text: string): boolean =>
  [...text.matchAll(/\b[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?\b/gu)]
    .some(([found]) => passesIban(found.replace(/ /g, "")));

/** Why the text looks personal, or null. The reason never quotes the text. */
export function personalSign(text: string): string | null {
  const phrase = PHRASES.find(([pattern]) => pattern.test(text));
  if (phrase) return `Looks personal: ${phrase[1]}.`;
  if (hasCardNumber(text) || hasIban(text)) return "Looks personal: it holds a bank-card or account number.";
  if (IDENTITIES.some((pattern) => pattern.test(text))) return "Looks personal: it holds an identity number.";
  if (PHONES.some((pattern) => pattern.test(text))) return "Looks personal: it holds a phone number.";
  return null;
}
