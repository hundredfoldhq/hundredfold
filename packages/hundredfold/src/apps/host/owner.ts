import { randomUUID } from "node:crypto";

/** Who a host verb acts for. Plugins and apps share the verbs; the owner is what rows and refusals name. */
export interface HostOwner {
  kind: "plugin" | "app";
  id: string;
}

/** `app:meal-prep`: the author a comment or Todo records. */
export function ownerName(owner: HostOwner): string {
  return `${owner.kind}:${owner.id}`;
}

/**
 * How a row records what caused it. The random tail matters: `createWorkItem` is idempotent on `(source, sourceRef)`,
 * so a constant ref would silently collapse every Todo an owner ever mints into the first one.
 */
export function provenanceRef(owner: HostOwner): string {
  return `${ownerName(owner)}:${randomUUID().replace(/-/g, "").slice(0, 12)}`;
}
