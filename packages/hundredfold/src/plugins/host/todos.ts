import { visibleFilter, Visibility } from "../../calendar/privacy/readable.js";
import { initDb } from "../../shared/db.js";
import { addComment, type WorkItemComment } from "../../work-items/comments.js";
import { usableDefaultDepartment } from "../../work-items/department-archive.js";
import { createWorkItem, listWorkItems, resolveTodoDepartments, type ListWorkItemsFilter, type WorkItem } from "../../work-items/store.js";
import { assertVerbAllowed } from "./permissions.js";
import { provenanceRef } from "./provenance.js";

/** What a plugin may set when it mints a Todo. Provenance is not on the list —
 *  this module stamps it, so a plugin cannot claim another author. */
export interface PluginTodoDraft {
  title: string;
  body?: string;
  assignee?: string;
  department?: string;
  parentId?: string;
  priority?: number;
}

export interface PluginHostTodos {
  list(filter?: ListWorkItemsFilter): WorkItem[];
  create(draft: PluginTodoDraft): WorkItem;
  comment(todoId: string, body: string): WorkItemComment;
}

/** A plugin is on no private board: it lists none of their Todos and cannot write on or under one. */
function privacy(): Visibility {
  return new Visibility(initDb(), { kind: "nobody" });
}

export function todoVerbs(pluginId: string, author: string): PluginHostTodos {
  return {
    list(filter) {
      assertVerbAllowed(pluginId, "todos.list");
      return listWorkItems(visibleFilter(privacy(), { ...filter }));
    },
    create(draft) {
      assertVerbAllowed(pluginId, "todos.create");
      if (draft.parentId && !privacy().canReadTodo(draft.parentId)) throw new Error(`parent Todo ${draft.parentId} not found`);
      // A root with no department named lands on the default one, which may be private too.
      const board = draft.department ?? (draft.parentId ? undefined : usableDefaultDepartment(initDb(), resolveTodoDepartments()?.defaultDepartment));
      if (board && !privacy().canReadBoard(board)) throw new Error(`department ${board} not found`);
      return createWorkItem({
        title: draft.title,
        body: draft.body,
        assignee: draft.assignee,
        department: draft.department,
        parentId: draft.parentId,
        priority: draft.priority,
        // A plugin is third-party code the operator mounted, which is what a
        // connector is; the enum has no truer member, and widening a persisted
        // one for the sake of a label would be the wrong trade.
        source: "connector",
        sourceRef: provenanceRef(pluginId),
        createdBy: author,
      });
    },
    comment(todoId, body) {
      assertVerbAllowed(pluginId, "todos.comment");
      if (!privacy().canReadTodo(todoId)) throw new Error(`Todo ${todoId} not found`);
      return addComment({ workItemId: todoId, body, author, authorKind: "system" });
    },
  };
}
