/** What a store is called, and what a request may call it (data-model.md, "Store ids"). */
import { departmentRecord } from "../gateway/department-registry.js";
import { boardStore, COMPANY_STORE, type StoreId } from "./types.js";

const BOARD_PREFIX = "board:";

/** The department whose board a store belongs to; null for the company store. */
export function departmentOfStore(store: StoreId): string | null {
  return store.startsWith(BOARD_PREFIX) ? store.slice(BOARD_PREFIX.length) : null;
}

/**
 * The store a request names: `company`, `board:<slug>` or a bare department slug. Null for `personal`, which no caller
 * has until private stores are built (plan M14). Whether there is such a store, and whose it is, is not asked here.
 */
export function namedStore(name: string): StoreId | null {
  if (name === COMPANY_STORE) return COMPANY_STORE;
  if (name === "personal") return null;
  const department = departmentOfStore(name);
  if (department === null) return boardStore(name);
  return department ? name : null;
}

/** A department's name as somebody chose it: whole, as the API and the pages show it. */
export function storeName(store: StoreId): string {
  const department = departmentOfStore(store);
  if (department === null) return "Company";
  const title = departmentRecord(department).definition?.displayName;
  return title ?? department.charAt(0).toUpperCase() + department.slice(1).replace(/-/g, " ");
}

const unbroken = (text: string): string => text.replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();

/** A name in a line of text an agent reads: it is free text, so nothing in it ends the line. */
export function unbrokenName(store: StoreId): string {
  return unbroken(storeName(store));
}

/** The longest a name is in a prompt, the "…" of a cut one included. */
const MAX_PROMPT_NAME_CHARS = 32;

/** A name as a prompt gives it: one short line with no markup. */
export function promptName(store: StoreId): string {
  const plain = [...unbroken(storeName(store).replace(/[*_`#<>[\]|~\\]/g, ""))];
  if (plain.length <= MAX_PROMPT_NAME_CHARS) return plain.join("");
  return `${plain.slice(0, MAX_PROMPT_NAME_CHARS - 1).join("").trimEnd()}…`;
}
