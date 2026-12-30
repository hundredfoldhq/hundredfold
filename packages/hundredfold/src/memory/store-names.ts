/** What a store is called, and what a request may call it (data-model.md, "Store ids"). */
import { departmentRecord } from "../gateway/department-registry.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

const BOARD_PREFIX = "board:";

/** The department whose board a store belongs to; null for the company store. */
export function departmentOfStore(store: StoreId): string | null {
  return store.startsWith(BOARD_PREFIX) ? store.slice(BOARD_PREFIX.length) : null;
}

/**
 * The store a request names: `company`, `board:<slug>` or a bare department slug. Null for `personal`, which is the
 * store of whoever the caller acts for and so is theirs to resolve. Whether there is such a store, and whose it is, is
 * not asked here.
 */
export function namedStore(name: string): StoreId | null {
  if (name === COMPANY_STORE) return COMPANY_STORE;
  if (name === "personal") return null;
  const department = departmentOfStore(name);
  if (department === null) return boardStore(name);
  return department ? name : null;
}

/** A department's name read off its slug, for one with no display name, or none that shows. */
const slugName = (department: string): string => department.charAt(0).toUpperCase() + department.slice(1).replace(/-/g, " ");

/** A department's name as somebody chose it: whole, as the API and the pages show it. */
export function storeName(store: StoreId): string {
  const department = departmentOfStore(store);
  if (department === null) return "Company";
  return departmentRecord(department).definition?.displayName ?? slugName(department);
}

const unbroken = (text: string): string => text.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();
const unmarked = (text: string): string => unbroken(text.replace(/[*_`#<>[\]|~\\]/g, ""));

/** The store's name as `clean` leaves it, or the slug's when that leaves nothing. */
function cleanName(store: StoreId, clean: (text: string) => string): string {
  return clean(storeName(store)) || slugName(departmentOfStore(store) ?? "");
}

/** A name in a line of text an agent reads: it is free text, so nothing in it ends the line. */
export function unbrokenName(store: StoreId): string {
  return cleanName(store, unbroken);
}

/** The longest a name is in a prompt, the "…" of a cut one included. */
const MAX_PROMPT_NAME_CHARS = 32;

function cut(name: string): string {
  const plain = [...name];
  if (plain.length <= MAX_PROMPT_NAME_CHARS) return name;
  return `${plain.slice(0, MAX_PROMPT_NAME_CHARS - 1).join("").trimEnd()}…`;
}

/** A name as a prompt gives it: one short line with no markup. */
export function promptName(store: StoreId): string {
  return cut(cleanName(store, unmarked));
}

/** Free text that is no store's name, a person's, as a prompt gives it. Empty when nothing of it shows. */
export function promptText(text: string): string {
  return cut(unmarked(text));
}
