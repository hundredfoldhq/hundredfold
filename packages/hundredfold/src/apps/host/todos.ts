import { visibleFilter, Visibility } from "../../calendar/privacy/readable.js";
import { initDb } from "../../shared/db.js";
import { addComment, type WorkItemComment } from "../../work-items/comments.js";
import { usableDefaultDepartment } from "../../work-items/department-archive.js";
import { canBeDepartment } from "../../work-items/departments.js";
import { createWorkItem, listWorkItems, resolveTodoDepartments, type ListWorkItemsFilter, type WorkItem } from "../../work-items/store.js";
import { ownerName, provenanceRef, type HostOwner } from "./owner.js";
import { assertVerbAllowed } from "./permissions.js";

/** What may be set when minting a Todo. Provenance is not on the list —
 *  this module stamps it, so nobody can claim another author. */
export interface HostTodoDraft {
  title: string;
  body?: string;
  assignee?: string;
  department?: string;
  parentId?: string;
  priority?: number;
}

export interface HostTodos {
  list(filter?: ListWorkItemsFilter): WorkItem[];
  create(draft: HostTodoDraft): WorkItem;
  comment(todoId: string, body: string): WorkItemComment;
}

/** An app is on no private board: it lists none of their Todos and cannot write on or under one. */
function privacy(): Visibility {
  return new Visibility(initDb(), { kind: "nobody" });
}

export function todoVerbs(owner: HostOwner): HostTodos {
  const author = ownerName(owner);
  return {
    list(filter) {
      assertVerbAllowed(owner.id, "todos.list");
      return listWorkItems(visibleFilter(privacy(), { ...filter }));
    },
    create(draft) {
      assertVerbAllowed(owner.id, "todos.create");
      if (draft.parentId && !privacy().canReadTodo(draft.parentId)) throw new Error(`parent Todo ${draft.parentId} not found`);
      // A root with no department named lands on the default one, which may be private too.
      const board = draft.department ?? (draft.parentId ? undefined : usableDefaultDepartment(initDb(), resolveTodoDepartments()?.defaultDepartment));
      // Apps take no refs: a name with a colon that is not already a department's is one that does not exist.
      if (board && (!privacy().canReadBoard(board) || !canBeDepartment(initDb(), board))) throw new Error(`department ${board} not found`);
      return createWorkItem({
        title: draft.title,
        body: draft.body,
        assignee: draft.assignee,
        department: draft.department,
        parentId: draft.parentId,
        priority: draft.priority,
        // An app is code the operator switched on, which is what a
        // connector is; the enum has no truer member, and widening a persisted
        // one for the sake of a label would be the wrong trade.
        source: "connector",
        sourceRef: provenanceRef(owner),
        createdBy: author,
      });
    },
    comment(todoId, body) {
      assertVerbAllowed(owner.id, "todos.comment");
      if (!privacy().canReadTodo(todoId)) throw new Error(`Todo ${todoId} not found`);
      return addComment({ workItemId: todoId, body, author, authorKind: "system" });
    },
  };
}
