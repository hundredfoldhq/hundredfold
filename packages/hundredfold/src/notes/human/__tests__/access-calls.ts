import path from "node:path";
import { fileURLToPath } from "node:url";
import { SyntaxKind, type Node } from "typescript/ast";
import { API, type Project } from "typescript/sync";

/**
 * Every call that hands a note's mark on, as the compiler finds them (specs/025-notes-canvas, P8, T070). The walk starts at
 * the functions in `STARTS`, takes every reference to each, and goes on with every named function such a reference is in,
 * until it reaches one in `ENDS`. So a new wrapper, or a new call of an old one, is a new entry in what it returns.
 *
 * It does not see a call made through a function that was kept in a value, which is why `handOnNoteMarks` is a start of its
 * own, nor a hand-on written without calling any of these.
 */

const PACKAGE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");
const SRC = path.join(PACKAGE, "src");

/** The one function that writes a mark, and the one that sets off a hand-on the route has been given. */
export const STARTS: ReadonlyArray<[file: string, name: string]> = [
  ["calendar/privacy/marks.ts", "recordNoteMarks"],
];

const ROUTE = "a route: nothing chooses whether to call it but the request";
const TOOL = "a tool: nothing chooses whether to call it but the caller";
/** A function whose own callers cannot take a mark out and still give what it marks. */
const SENDS = "sends what it marks: without the call nothing is sent";
/** Where a start of a Todo's chat begins: what it hands on is judged in its own line of the list (access-hand-ons.ts). */
const STARTS_A_TODO = "starts a Todo's chat: its line says whose words it carries";

/** Where the walk ends, and why. */
export const ENDS: Readonly<Record<string, string>> = {
  "accounts/member-decisions.ts answerMemberDecision": ROUTE,
  "calendar/block-routes.ts createBlock": ROUTE,
  "calendar/block-routes.ts patchBlock": ROUTE,
  "calendar/change-routes.ts listChanges": ROUTE,
  "calendar/routes.ts readCalendar": ROUTE,
  "calendar/runs/routes.ts context": ROUTE,
  "calendar/runs/routes.ts readOneRun": ROUTE,
  "calendar/runs/routes.ts readRuns": ROUTE,
  "calendar/runs/routes.ts submit": ROUTE,
  "gateway/api.ts handleApiRequest": ROUTE,
  "gateway/decision-api.ts answer": ROUTE,
  "gateway/scheduled-messages-api.ts handleRowRoutes": ROUTE,
  "gateway/scheduled-messages-api.ts handleSessionRoutes": ROUTE,
  "gateway/session-file-read.ts handleSessionFileRoutes": ROUTE,
  "gateway/held-router.ts answer": "a route: what a held chat is answered by",
  "gateway/held/chats.ts listChats": TOOL,
  "gateway/held/chats.ts readChat": TOOL,
  "gateway/held/chats.ts startChat": TOOL,
  "voice/decision-port.ts answer": TOOL,
  "calendar/hooks/payload.ts tellHook": "an event: what a calendar hook is told",
  "gateway/todo-employee-session.ts createLinkedSession": SENDS,
  "gateway/todo-employee-session.ts deliverIntoSessionOutcome": SENDS,
  "sessions/registry.ts claimSessionDelivery": "the mark is written with the delivery this returns, and that is what is sent",
  "board-walk/walk.ts defaultDispatch": STARTS_A_TODO,
  "gateway/dispatch-schedule-fire.ts fireDispatchSchedules": STARTS_A_TODO,
  "gateway/held/todos.ts delegateTodo": TOOL,
  "gateway/held/todos.ts startTodo": TOOL,
  "gateway/member-start.ts memberStart": ROUTE,
  "gateway/todo-quiet-watch.ts startTodoQuietWatch": STARTS_A_TODO,
  "gateway/todo-recovery.ts tick": STARTS_A_TODO,
  "gateway/todo-sweeps.ts startTodoSweeps": STARTS_A_TODO,
  "gateway/todo-tree-wake.ts startTodoTreeWake": STARTS_A_TODO,
};

export interface Site {
  /** `file function → called`, or `file function keeps named` where the reference is not a call. */
  key: string;
  file: string;
  line: number;
  /** The call, or the reference, in the file's text. */
  start: number;
  end: number;
}

/** The name a function goes by. A function given as a property belongs to the function that gives it. */
function nameOf(node: Node): (Node & { text: string }) | undefined {
  const named = node as Node & { name?: Node & { text: string } };
  if (node.kind === SyntaxKind.FunctionDeclaration || node.kind === SyntaxKind.MethodDeclaration) return named.name;
  if (node.kind !== SyntaxKind.ArrowFunction && node.kind !== SyntaxKind.FunctionExpression) return undefined;
  const holder = node.parent as Node & { name?: Node & { text: string } };
  return holder.kind === SyntaxKind.VariableDeclaration || holder.kind === SyntaxKind.PropertyDeclaration ? holder.name : undefined;
}

function ownerOf(node: Node): (Node & { text: string }) | undefined {
  for (let up = node.parent; up; up = up.parent) {
    const name = nameOf(up);
    if (name) return name;
  }
  return undefined;
}

const relative = (file: string): string => path.relative(SRC, file).split(path.sep).join("/");

function declaration(project: Project, file: string, name: string): Node & { text: string } {
  let found: (Node & { text: string }) | undefined;
  const look = (node: Node): void => {
    const own = nameOf(node);
    if (own?.text === name) found ??= own;
    node.forEachChild(look);
  };
  project.program.getSourceFile(path.join(SRC, file))?.forEachChild(look);
  if (!found) throw new Error(`${file} has no function ${name}`);
  return found;
}

/** Whether a reference only brings the name in or passes it on: an import, a re-export, or `typeof`. */
const NAMING = new Set([
  SyntaxKind.ImportSpecifier, SyntaxKind.ExportSpecifier, SyntaxKind.ImportClause, SyntaxKind.TypeQuery, SyntaxKind.JSDocLink, SyntaxKind.JSDocNameReference,
]);

/** The call a reference stands in, or the reference itself; nothing where it only brings the name in or names the function. */
function siteOf(found: Node, name: string): (Site & { inside: string; owner: (Node & { text: string }) | undefined }) | undefined {
  const source = found.getSourceFile();
  const file = relative(source.fileName);
  if (file.startsWith("..") || /(^|\/)__tests__\/|\.test\.ts$/.test(file)) return undefined;
  let used: Node = found;
  let parent = found.parent as Node & { name?: Node; expression?: Node };
  if (NAMING.has(parent.kind) || (parent.name === found && nameOf(parent) === found)) return undefined;
  if (parent.kind === SyntaxKind.PropertyAccessExpression && parent.name === found) {
    used = parent;
    parent = parent.parent as typeof parent;
  }
  const called = parent.kind === SyntaxKind.CallExpression && parent.expression === used;
  const owner = ownerOf(found);
  const inside = `${file} ${owner?.text ?? "(module)"}`;
  const whole = called ? parent : used;
  const line = source.getLineAndCharacterOfPosition(whole.getStart()).line + 1;
  return { key: `${inside} ${called ? "→" : "keeps"} ${name}`, file, line, start: whole.getStart(), end: whole.end, inside, owner };
}

export function handOnSites(): { sites: Site[]; ended: string[] } {
  const api = new API();
  try {
    const project = api.createSnapshot({ openProjects: [path.join(PACKAGE, "tsconfig.json")] }).getProjects()[0];
    const queue = STARTS.map(([file, name]) => declaration(project, file, name));
    const walked = new Set<string>();
    const ended = new Set<string>();
    const sites: Site[] = [];
    for (let node = queue.shift(); node; node = queue.shift()) {
      const name = node.text;
      const walk = `${relative(node.getSourceFile().fileName)} ${name}`;
      if (walked.has(walk)) continue;
      walked.add(walk);
      const references = project.languageService.getReferencedSymbolsForNode(node, node.pos).flatMap((entry) => entry.references);
      const taken = references.flatMap((handle) => siteOf(handle.resolve(project)!, name) ?? []);
      sites.push(...taken.map(({ inside: _inside, owner: _owner, ...site }) => site));
      taken.filter(({ inside }) => ENDS[inside]).forEach(({ inside }) => ended.add(inside));
      queue.push(...taken.flatMap(({ inside, owner }) => (!ENDS[inside] && owner ? [owner] : [])));
    }
    return { sites, ended: [...ended].sort() };
  } finally {
    api.close();
  }
}
