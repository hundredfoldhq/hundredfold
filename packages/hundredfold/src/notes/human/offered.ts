/**
 * Which agents' notes may be copied into a person's notes (specs/025-notes-canvas, FR-015): every one but the files the
 * gateway reads into a chat itself, which are the departments' instructions and whatever `context.alwaysInclude` names.
 * `docs/` holds no agents' note, so nothing of it is ever asked about here. What reads a note, what previews a copy and
 * what makes one all ask this.
 */
import type { Database } from "better-sqlite3"
import fs from "node:fs"
import path from "node:path"
import { readNoteSource, type NoteSource } from "../store.js"
import { appReader, type ActionRequest } from "./access.js"

/** One file, whatever name, link or case led to it. */
const identity = (stat: fs.Stats): string => `${stat.dev}:${stat.ino}`

function fileAt(target: string): string | undefined {
  try {
    return identity(fs.statSync(target))
  } catch {
    return undefined
  }
}

function departmentsIn(home: string): string[] {
  try {
    return fs.readdirSync(path.join(home, "knowledge", "departments"))
  } catch {
    return []
  }
}

/** The files as they are on disk now, so that a link put at one of their names counts as the file it leads to. */
function readByGateway(home: string, alwaysInclude: unknown): Set<string> {
  const named = Array.isArray(alwaysInclude) ? alwaysInclude.filter((one): one is string => typeof one === "string") : []
  const paths = [
    ...departmentsIn(home).map((slug) => path.join(home, "knowledge", "departments", slug, "INSTRUCTIONS.md")),
    ...named.map((one) => path.resolve(home, one)),
  ]
  return new Set(paths.flatMap((one) => fileAt(one) ?? []))
}

/** Whether this request is a person at the app, and the note one they may copy: what puts **Copy to my notes** there. */
export function mayCopyToOwn(db: Database, from: ActionRequest, alwaysInclude: unknown, notePath: string): boolean {
  return appReader(db, from).kind === "person" && offeredNote(from.home, alwaysInclude, notePath) !== undefined
}

/** The note at this path, if it may be copied. Undefined for no note and for one that is not offered, which look alike. */
export function offeredNote(home: string, alwaysInclude: unknown, notePath: string): NoteSource | undefined {
  const read = readNoteSource(notePath, home)
  if (!read.ok) return undefined
  return readByGateway(home, alwaysInclude).has(identity(read.value.stat)) ? undefined : read.value
}
