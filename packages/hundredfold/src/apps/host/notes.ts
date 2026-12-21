import { createNote, listNotes, readNote } from "../../notes/store.js";
import type { NoteDocument, NoteStoreResult, NoteSummary } from "../../shared/note-types.js";
import { HostVerbError } from "./errors.js";
import type { HostOwner } from "./owner.js";
import { assertVerbAllowed, type HostVerb } from "./permissions.js";

export interface HostNoteDraft {
  title: string;
  body: string;
  /** A folder under the notes root. Omitted, the note lands at the top level. */
  folder?: string;
}

export interface HostNotes {
  list(query?: string): NoteSummary[];
  read(notePath: string): NoteDocument;
  create(draft: HostNoteDraft): NoteDocument;
}

/**
 * The store answers `{ ok: false, reason, detail }` where a plugin expects a
 * note. Returning that union would make every caller narrow a shape the plugin
 * contract never described, and the failing branch is the one a plugin is most
 * likely to skip — so it becomes a rejection instead, carrying the store's own
 * reason code and wording.
 */
function valueOrThrow<T>(owner: HostOwner, verb: HostVerb, result: NoteStoreResult<T>): T {
  if (!result.ok) throw new HostVerbError(verb, result.reason, `host.${verb} refused: ${result.detail}`, owner.kind);
  return result.value;
}

export function noteVerbs(owner: HostOwner): HostNotes {
  return {
    list(query) {
      assertVerbAllowed(owner.id, "notes.list", owner.kind);
      // The store also answers the folder tree, which is a browser's navigation
      // aid rather than something a plugin asked for.
      return listNotes(query === undefined ? {} : { query }).notes;
    },
    read(notePath) {
      assertVerbAllowed(owner.id, "notes.read", owner.kind);
      return valueOrThrow(owner, "notes.read", readNote(notePath));
    },
    create(draft) {
      assertVerbAllowed(owner.id, "notes.create", owner.kind);
      return valueOrThrow(owner, "notes.create", createNote(draft));
    },
  };
}
