import { useMemo, type ComponentProps } from "react";
import type ReactMarkdown from "react-markdown";
import type { Components } from "react-markdown";
import { TodoMention } from "./todo-mention";
import { rehypeTodoMentions, TODO_MENTION_TAG } from "@/lib/markdown-todo-mentions";
import { EMPLOYEE_MENTION_TAG, PERSON_MENTION_TAG, rehypeEmployeeMentions } from "@/lib/markdown-employee-mentions";
import { mentionRoster, OPERATOR_TAG } from "@/lib/mentions";
import { rehypeSessionTags, SESSION_TAG_ELEMENT } from "@/lib/markdown-session-tags";
import { SessionTagChip } from "./session-tag-chip";
import type { Employee } from "@/lib/api";

/* The two kinds of mention MarkdownView can render — a Todo id and an `@name` —
 * as the rehype plugins that find them and the components that draw them. */

type RehypePlugins = NonNullable<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]>;

// `components` is typed over HTML tag names and the mention elements are not
// among them, which is the whole of what the casts buy; every other entry
// stays checked.
const TODO_MENTION_COMPONENT = {
  [TODO_MENTION_TAG]: ({ id }: { id?: string }) => <TodoMention id={id ?? ""} />,
} as Components;

/** The chip an `@name` in a comment becomes: the roster employee's display name,
 *  with the handle as its title. */
function employeeMentionComponent(roster: Map<string, Employee>): Components {
  return {
    [EMPLOYEE_MENTION_TAG]: ({ name }: { name?: string }) => (
      <span
        data-testid="employee-mention"
        title={`@${name ?? ""}`}
        className="whitespace-nowrap rounded bg-[var(--accent-fill)] px-1 font-medium text-[var(--accent-soft-foreground)]"
      >
        {roster.get(name ?? "")?.displayName ?? name}
      </span>
    ),
  } as Components;
}

/** How the person tags read: what `@operator` shows, and the display name of each
 *  member by their lowercased user id. A member id not in `people` stays text. */
export interface HumanMentions {
  operatorLabel: string;
  people: Map<string, string>;
}

/** The chip a person tag becomes: like the employee chip but neutral, so a person
 *  and an employee never read alike. */
function personMentionComponent(humans: HumanMentions): Components {
  return {
    [PERSON_MENTION_TAG]: ({ name }: { name?: string }) => (
      <span
        data-testid="person-mention"
        title={`@${name ?? ""}`}
        className="whitespace-nowrap rounded-full bg-[var(--fill-tertiary)] px-1.5 font-medium text-[var(--text-primary)]"
      >
        {name === OPERATOR_TAG ? humans.operatorLabel : humans.people.get(name ?? "") ?? name}
      </span>
    ),
  } as Components;
}

/** The chip a `~tag` in a comment becomes: the session's employee and status, or the text it was written as. */
const SESSION_TAG_COMPONENT = {
  [SESSION_TAG_ELEMENT]: ({ prefix }: { prefix?: string }) => <SessionTagChip prefix={prefix ?? ""} />,
} as Components;

/** Plugins and components for the mentions a document asks for: Todo ids when
 *  `todoIds`, `@name` chips when `employees` is given, and `~tag` session chips when
 *  `sessionTagSource` (the document's own text, which the tags are checked against) is. */
export function useMarkdownMentions(
  todoIds: boolean,
  employees: Map<string, Employee> | undefined,
  humans?: HumanMentions,
  sessionTagSource?: string,
): { rehypePlugins: RehypePlugins; components: Components } {
  const roster = useMemo(
    () => (employees ? new Map(mentionRoster(employees.values()).map((e) => [e.name.toLowerCase(), e])) : null),
    [employees],
  );
  const rehypePlugins = useMemo(() => {
    // First: it reads the text nodes' positions, which the plugins after it replace.
    const plugins: RehypePlugins = sessionTagSource !== undefined ? [[rehypeSessionTags, { source: sessionTagSource }]] : [];
    if (todoIds) plugins.push(rehypeTodoMentions);
    if (roster || humans) {
      plugins.push([
        rehypeEmployeeMentions,
        {
          isRoster: (name: string) => roster?.has(name) ?? false,
          isPerson: (name: string) => !!humans && (name === OPERATOR_TAG || humans.people.has(name)),
        },
      ]);
    }
    return plugins;
  }, [todoIds, roster, humans, sessionTagSource]);
  const components = useMemo(
    (): Components => ({
      ...(todoIds ? TODO_MENTION_COMPONENT : {}),
      ...(roster ? employeeMentionComponent(roster) : {}),
      ...(humans ? personMentionComponent(humans) : {}),
      ...(sessionTagSource !== undefined ? SESSION_TAG_COMPONENT : {}),
    }),
    [todoIds, roster, humans, sessionTagSource !== undefined],
  );
  return { rehypePlugins, components };
}
