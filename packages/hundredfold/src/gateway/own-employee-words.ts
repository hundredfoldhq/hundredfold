/**
 * The words a person puts on their own employee (spec 013, personal-department.md section 6, call C94). A board member's display name
 * is their own words and reaches people and turns that are not theirs: it is one line of ordinary, visible characters, at most 80.
 * The persona is the other half: it reaches nobody but that employee's own held turn, and is not judged here.
 */

export const DISPLAY_NAME_MAX = 80;
export const PERSONA_MAX = 20_000;

/** Control, format (bidi marks and isolates, zero-width and joiner characters, the byte-order mark), line and paragraph separators, private-use, unassigned. */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}\p{Default_Ignorable_Code_Point}]/u;
/** Any space but the plain one: a no-break, ideographic or hair space is a gap that cannot be told from an ordinary one. */
const ODD_SPACE = /[^\S ]|[\p{Zs}]/u;
/** The variation selector that asks for the picture form of a character: it changes how a symbol is drawn and is not itself a hidden mark. */
const PICTURE_SELECTOR = /\uFE0F/g;

/** Why this display name is not accepted, or undefined. The text is judged as it is saved: trimmed, and nothing inside it is changed. */
export function displayNameProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value.replace(/^ +| +$/g, "") === "") return "displayName must be a non-empty string";
  // Only plain spaces are trimmed: String.trim also takes a byte-order mark and a no-break space, which would be hidden marks gone unseen.
  const name = value.replace(/^ +| +$/g, "");
  if ([...name].length > DISPLAY_NAME_MAX) return `displayName is at most ${DISPLAY_NAME_MAX} characters`;
  if (/[\r\n\u0085\u2028\u2029]/.test(name)) return "displayName is one line";
  if (HIDDEN.test(name.replace(PICTURE_SELECTOR, ""))) return "displayName has a control, direction or invisible character in it";
  if (ODD_SPACE.test(name.replace(/ /g, ""))) return "displayName may have plain spaces only";
  return undefined;
}

/**
 * A display name as it is put in a label that a company employee reads ("Sam's planner (for Sam, a board member)"): the same
 * judgement as when it was saved, read again because the file can be edited by anybody who can edit `org/`, and with the
 * characters that would close the label's own brackets or quotes left out. A name that fails is shown as the employee's file name.
 */
export function labelName(displayName: string | undefined, fallback: string): string {
  const name = (displayName ?? "").trim();
  if (displayNameProblem(name) !== undefined) return fallback;
  return name.replace(/[()"\u201C\u201D]/g, "").replace(/\s+/g, " ").trim() || fallback;
}

/** What a chat of an employee that was removed is shown as being with: its file, and so its display name, are gone, and its file name is not a name. */
export const REMOVED_EMPLOYEE = "A removed employee";

/** What a board member's employee is filed under before its random id: none of their words are in it. */
export const MEMBER_NAME_PREFIX = "assistant-";

/** What a chat with an employee whose file can no longer be read is shown as being with: it has no display name to show. */
export const UNREADABLE_EMPLOYEE_NAME = "An employee that can no longer be read";
