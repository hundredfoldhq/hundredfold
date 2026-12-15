import { get, patch, post } from "./api"

/* Boards of a person's own: the personal board, a new board, and whether a board is private. A board member's
 * calls are mapped onto their own routes by the member source (lib/member-source.ts). */
export const boardApi = {
  /** The caller's personal board, made on the first ask. */
  personal: () => get<{ department: string }>("/api/boards/personal"),
  /** A new board, private, with the caller as its owner. */
  create: (name: string) => post<{ department: string; name: string }>("/api/boards", { name }),
  /** Making a board not private shows its Todos to everyone who can read boards, so it takes `confirm`. */
  setPrivate: (slug: string, isPrivate: boolean, confirm = false) =>
    patch<{ department: string; private: boolean }>(
      `/api/departments/${encodeURIComponent(slug)}`,
      confirm ? { private: isPrivate, confirm: true } : { private: isPrivate },
    ),
}
