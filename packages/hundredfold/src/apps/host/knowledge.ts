import { searchKnowledge, type KnowledgeSearchHit } from "../../notes/store.js";
import type { HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";

export interface HostKnowledge {
  search(query: string): KnowledgeSearchHit[];
}

export function knowledgeVerbs(owner: HostOwner): HostKnowledge {
  return {
    search(query) {
      assertVerbAllowed(owner.id, "knowledge.search", owner.kind);
      return searchKnowledge(query);
    },
  };
}
