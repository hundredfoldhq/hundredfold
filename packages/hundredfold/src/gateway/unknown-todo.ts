/** A well-formed Todo id with `id`'s prefix that no Todo will ever have (the allocator counts up from 1). */
export function unknownTodoLike(id: string): string {
  return `${id.slice(0, id.lastIndexOf("-"))}-${Number.MAX_SAFE_INTEGER}`;
}
