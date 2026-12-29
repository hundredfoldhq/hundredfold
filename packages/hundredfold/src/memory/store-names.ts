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

/** The longest name a store goes by. */
const MAX_NAME_CHARS = 32;

/** A department's name is free text, and goes into prompts: kept to one short line with no markup in it. */
function oneLine(title: string): string {
  const plain = title.replace(/[*_`#<>[\]|~\\]/g, "").replace(/[\s\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim();
  return [...plain].slice(0, MAX_NAME_CHARS).join("").trim();
}

export function storeName(store: StoreId): string {
  const department = departmentOfStore(store);
  if (department === null) return "Company";
  const title = oneLine(departmentRecord(department).definition?.displayName ?? "");
  return title || department.charAt(0).toUpperCase() + department.slice(1).replace(/-/g, " ");
}
