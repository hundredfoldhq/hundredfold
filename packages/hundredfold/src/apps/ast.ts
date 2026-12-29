import type * as acorn from "acorn";

/** acorn's nodes with the fields this feature reads, without a type per node kind. */
export type Node = acorn.Node & { [key: string]: unknown };

export function asNode(value: unknown): Node | null {
  return value && typeof value === "object" && typeof (value as { type?: unknown }).type === "string" ? (value as Node) : null;
}

/** An identifier's name, or a string literal's text. */
export function nameOf(node: unknown): string | null {
  const n = asNode(node);
  if (!n) return null;
  if (n.type === "Identifier") return n.name as string;
  if (n.type === "Literal" && typeof n.value === "string") return n.value;
  return null;
}

const NOT_CHILDREN = new Set(["type", "start", "end", "loc"]);

export function childrenOf(node: Node): unknown[] {
  const children: unknown[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (NOT_CHILDREN.has(key)) continue;
    if (Array.isArray(value)) children.push(...value);
    else if (value && typeof value === "object") children.push(value);
  }
  return children;
}

/** Visit `root` and everything under it, depth first. */
export function walk(root: unknown, visit: (node: Node) => void): void {
  const node = asNode(root);
  if (!node) return;
  visit(node);
  for (const child of childrenOf(node)) walk(child, visit);
}

export function bodyOf(program: acorn.Program): Node[] {
  return program.body as Node[];
}
