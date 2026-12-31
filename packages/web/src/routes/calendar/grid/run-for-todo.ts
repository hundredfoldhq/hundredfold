import type { QueryClient } from "@tanstack/react-query"
import { todoWriteScope } from "@/routes/todos/task-page/todo-write-queue"

/** Runs a write in the Todo's own line, where the Todo is only known when the write is made. */
export function runForTodo<T>(qc: QueryClient, todoId: string, job: () => Promise<T>): Promise<T> {
  return qc.getMutationCache().build(qc, { scope: todoWriteScope(todoId), mutationFn: job }).execute(undefined) as Promise<T>
}
