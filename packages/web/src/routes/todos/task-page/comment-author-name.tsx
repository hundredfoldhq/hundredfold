import type { Employee, WorkItemCommentWire } from "@/lib/api"
import { sessionIdFromActor } from "@/lib/session-tree-api"
import { CommentAuthor } from "../attribution"
import { sessionRefLabel, useSessionDirectory } from "./session-ref"

/** A comment's author as plain text, never a link: for a name inside a button, or one only a screen reader
 *  reads, where a link would be a tab stop nobody can see. CommentAuthor links an author that is a session. */
export function CommentAuthorName({ comment, byName }: { comment: WorkItemCommentWire; byName: Map<string, Employee> }) {
  const directory = useSessionDirectory()
  const sessionId = sessionIdFromActor(comment.author)
  if (sessionId) return <>{sessionRefLabel(sessionId, directory, byName)}</>
  return <CommentAuthor comment={comment} byName={byName} />
}
