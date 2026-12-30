import type { TemplateResult } from 'lit';

/**
 * Parses HTML and returns the first node of the result, including elements such
 * as table cells that need a particular parent. Strings are trimmed first;
 * a TemplateResult is joined from its raw strings and values, and not trimmed.
 */
export function markupToNode<T extends ChildNode>(markup: string | TemplateResult): T {
  const html =
    typeof markup === 'string'
      ? markup.trim()
      : markup.strings.raw.reduce(
          (joined, part, i) => joined + String(markup.values[i - 1]) + part,
        );
  // Not sanitised: callers must only ever pass trusted markup.
  const template = document.createElement('template');
  template.innerHTML = html;
  return template.content.firstChild as T;
}
