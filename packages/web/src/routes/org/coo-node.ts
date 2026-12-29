import { useMemo } from "react";
import type { Employee, EnginesResponse } from "@/lib/api";
import { useModelRegistry } from "@/hooks/use-model-registry";
import { PRODUCT_NAME, LEGACY_PORTAL_NAME } from "@/lib/brand";

/**
 * The map's top node: the gateway itself, which no employee file describes.
 * It runs on the home's default engine (`engines.default`) and that engine's
 * default model, as `/api/engines` reports them. Until the registry has
 * answered, or if it never does, the engine and model stay empty rather than
 * guessing one.
 */
export function cooNode(portalName: string | null | undefined, registry: EnginesResponse | undefined): Employee {
  const engine = registry?.default ?? "";
  return {
    name: (portalName ?? LEGACY_PORTAL_NAME).toLowerCase(), // internal COO slug, not a display string
    displayName: portalName ?? PRODUCT_NAME,
    department: "",
    rank: "executive",
    engine,
    model: registry?.engines[engine]?.defaultModel ?? "",
    persona: "COO and AI gateway daemon",
  };
}

/**
 * The top node, read from the registry, and whether the map must still wait: it
 * waits for the org itself (`orgLoading`) and for the registry that names the engine.
 */
export function useCooNode(portalName: string | null | undefined, orgLoading: boolean): { coo: Employee; mapLoading: boolean } {
  const registry = useModelRegistry();
  const coo = useMemo(() => cooNode(portalName, registry.data), [portalName, registry.data]);
  return { coo, mapLoading: orgLoading || registry.isPending };
}
