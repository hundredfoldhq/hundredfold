import ReactMarkdown, { type Options } from "react-markdown";
import remarkGfm from "remark-gfm";
// PrismAsyncLight ships NO grammars by default (the full `Prism` build bundles
// ~200, ~250KB gzip). We register only the languages the app's file/markdown
// surfaces can produce, so this chunk carries a handful of grammars instead of
// all of them. Unregistered languages (e.g. an exotic fenced code block) simply
// render unhighlighted — acceptable graceful degradation.
import { PrismAsyncLight as SyntaxHighlighter } from "react-syntax-highlighter";
import {
  oneDark,
  oneLight,
} from "react-syntax-highlighter/dist/esm/styles/prism";
import typescript from "react-syntax-highlighter/dist/esm/languages/prism/typescript";
import tsx from "react-syntax-highlighter/dist/esm/languages/prism/tsx";
import javascript from "react-syntax-highlighter/dist/esm/languages/prism/javascript";
import jsx from "react-syntax-highlighter/dist/esm/languages/prism/jsx";
import python from "react-syntax-highlighter/dist/esm/languages/prism/python";
import ruby from "react-syntax-highlighter/dist/esm/languages/prism/ruby";
import go from "react-syntax-highlighter/dist/esm/languages/prism/go";
import rust from "react-syntax-highlighter/dist/esm/languages/prism/rust";
import java from "react-syntax-highlighter/dist/esm/languages/prism/java";
import kotlin from "react-syntax-highlighter/dist/esm/languages/prism/kotlin";
import swift from "react-syntax-highlighter/dist/esm/languages/prism/swift";
import c from "react-syntax-highlighter/dist/esm/languages/prism/c";
import cpp from "react-syntax-highlighter/dist/esm/languages/prism/cpp";
import csharp from "react-syntax-highlighter/dist/esm/languages/prism/csharp";
import php from "react-syntax-highlighter/dist/esm/languages/prism/php";
import json from "react-syntax-highlighter/dist/esm/languages/prism/json";
import yaml from "react-syntax-highlighter/dist/esm/languages/prism/yaml";
import toml from "react-syntax-highlighter/dist/esm/languages/prism/toml";
import ini from "react-syntax-highlighter/dist/esm/languages/prism/ini";
import bash from "react-syntax-highlighter/dist/esm/languages/prism/bash";
import css from "react-syntax-highlighter/dist/esm/languages/prism/css";
import scss from "react-syntax-highlighter/dist/esm/languages/prism/scss";
import less from "react-syntax-highlighter/dist/esm/languages/prism/less";
import markup from "react-syntax-highlighter/dist/esm/languages/prism/markup";
import sql from "react-syntax-highlighter/dist/esm/languages/prism/sql";
import graphql from "react-syntax-highlighter/dist/esm/languages/prism/graphql";
import docker from "react-syntax-highlighter/dist/esm/languages/prism/docker";
import markdown from "react-syntax-highlighter/dist/esm/languages/prism/markdown";
import { CodeBlockChrome } from "./code-block-chrome";
import { InAppLink } from "./in-app-link";
import { renderFileTargetLink } from "./chat/message-file-link";
import { useMarkdownMentions, type HumanMentions } from "./markdown-mentions";
import type { Employee } from "@/lib/api";

// The languages reachable from file-view's EXT_TO_LANG (plus common fenced-block langs).
const PRISM_LANGUAGES: Record<string, unknown> = {
  typescript, tsx, javascript, jsx, python, ruby, go, rust, java, kotlin,
  swift, c, cpp, csharp, php, json, yaml, toml, ini, bash, css, scss, less,
  markup, sql, graphql, docker, markdown,
};
for (const [name, grammar] of Object.entries(PRISM_LANGUAGES)) {
  SyntaxHighlighter.registerLanguage(name, grammar);
}

export { SyntaxHighlighter, oneDark, oneLight };

/** The elements a document's `#` to `#####` headings are drawn as. */
function headingTags(underPageTitle: boolean | undefined) {
  return underPageTitle ? (["h2", "h3", "h4", "h5", "h6"] as const) : (["h1", "h2", "h3", "h4", "h5"] as const);
}

/** GitHub-flavored markdown rendering with highlighted fenced code blocks.
 *  Shared by the file viewer and the skills pages so documents read the same
 *  everywhere. */
export function MarkdownView({
  content,
  isDark,
  density = "comfortable",
  mentions = false,
  employees,
  humans,
  sessionTags,
  fileLinks = false,
  extraRemarkPlugins,
  underPageTitle,
}: {
  content: string;
  isDark: boolean;
  density?: "comfortable" | "compact";
  /** Rewrite bare Todo ids into mentions. Off unless the document is about the
   *  board: a skill, a note and a file mean the string. */
  mentions?: boolean;
  /** The employees an `@name` may name, keyed by name. Given, a mention of one
   *  of them renders as a chip; system employees and unknown names stay text. */
  employees?: Map<string, Employee>;
  /** How `@operator` and `@usr_<id>` read. Given, they render as person chips. */
  humans?: HumanMentions;
  /** Render a `~1f6a1e8b` session tag as a chip, where the gateway would deliver it. A single `~x~` is then not strikethrough (`~~x~~` still is), so tags on one line never strike out the words between them. */
  sessionTags?: boolean;
  /** Treat a `[text](path/to/file.md)` target as a file link, checked before it is linked. Off, it is an
   *  address relative to the page, as a document's own links are. */
  fileLinks?: boolean;
  /** Run after GFM, for a surface that reads less of the syntax. */
  extraRemarkPlugins?: NonNullable<Options["remarkPlugins"]>;
  /** For a document on a page that has its own level-1 heading: each of the document's headings is announced one level down and looks the same. */
  underPageTitle?: boolean;
}) {
  const [H1, H2, H3, H4, H5] = headingTags(underPageTitle);
  const { rehypePlugins, components: mentionComponents } = useMarkdownMentions(mentions, employees, humans, sessionTags ? content : undefined);
  const codeTheme = isDark ? oneDark : oneLight;
  const compact = density === "compact";
  return (
    // `relative` holds the screen-reader-only footnotes label, which is positioned absolutely, inside the document:
    // going to it then scrolls whatever scrolls the document, not a clipping frame further out.
    <div
      className={
        compact
          ? "hundredfold-markdown relative min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-subheadline leading-[1.55] text-[var(--text-secondary)]"
          : "hundredfold-markdown relative min-w-0 max-w-full break-words [overflow-wrap:anywhere] text-body leading-[1.7] text-[var(--text-secondary)]"
      }
    >
      <ReactMarkdown
        remarkPlugins={[sessionTags ? [remarkGfm, { singleTilde: false }] : remarkGfm, ...(extraRemarkPlugins ?? [])]}
        rehypePlugins={rehypePlugins}
        components={{
          ...mentionComponents,
          h1: ({ children }) => (
            <H1
              className={
                compact
                  ? "mb-[var(--space-2)] mt-[var(--space-3)] text-title3 font-[var(--weight-bold)]"
                  : "text-title1 font-[var(--weight-bold)] mt-[var(--space-6)] mb-[var(--space-3)]"
              }
              style={{ color: "var(--text-primary)" }}
            >
              {children}
            </H1>
          ),
          h2: ({ children, id, className }) => className === "sr-only" ? (
            // GFM's own "Footnotes" label: announced, never drawn.
            <H2 id={id} className="sr-only">{children}</H2>
          ) : (
            <H2
              className={
                compact
                  ? "mb-[var(--space-2)] mt-[var(--space-3)] text-headline font-[var(--weight-semibold)]"
                  : "text-title2 font-[var(--weight-semibold)] mt-[var(--space-6)] mb-[var(--space-2)] pb-[var(--space-1)]"
              }
              style={
                compact
                  ? { color: "var(--text-primary)" }
                  : {
                      color: "var(--text-primary)",
                      borderBottom: "1px solid var(--separator)",
                    }
              }
            >
              {children}
            </H2>
          ),
          h3: ({ children }) => (
            <H3
              className={
                compact
                  ? "mb-[var(--space-1)] mt-[var(--space-3)] text-subheadline font-[var(--weight-semibold)]"
                  : "text-title3 font-[var(--weight-semibold)] mt-[var(--space-5)] mb-[var(--space-2)]"
              }
              style={{ color: "var(--text-primary)" }}
            >
              {children}
            </H3>
          ),
          h4: ({ children }) => (
            <H4
              className={
                compact
                  ? "mb-[var(--space-1)] mt-[var(--space-2)] text-footnote font-[var(--weight-semibold)]"
                  : "text-subheadline font-[var(--weight-semibold)] mt-[var(--space-4)] mb-[var(--space-1)]"
              }
              style={{ color: "var(--text-primary)" }}
            >
              {children}
            </H4>
          ),
          h5: ({ children }) => <H5>{children}</H5>,
          p: ({ children }) => (
            <p className={compact ? "mb-[var(--space-2)] last:mb-0" : "mb-[var(--space-4)]"}>{children}</p>
          ),
          a: ({ children, href }) => (fileLinks && href ? renderFileTargetLink(href, children) : null) ?? (href ? (
            <InAppLink href={href} rel="noreferrer" style={{ color: "var(--accent)" }} className="underline">
              {children}
            </InAppLink>
          ) : (
            <a style={{ color: "var(--accent)" }} className="underline">{children}</a>
          )),
          ul: ({ children }) => (
            <ul
              className={
                compact
                  ? "mb-[var(--space-2)] ml-[var(--space-5)] list-disc space-y-[var(--space-1)] last:mb-0"
                  : "list-disc ml-[var(--space-6)] mb-[var(--space-4)] space-y-[var(--space-1)]"
              }
            >
              {children}
            </ul>
          ),
          ol: ({ children, start }) => (
            <ol
              start={start}
              className={
                compact
                  ? "mb-[var(--space-2)] ml-[var(--space-5)] list-decimal space-y-[var(--space-1)] last:mb-0"
                  : "list-decimal ml-[var(--space-6)] mb-[var(--space-4)] space-y-[var(--space-1)]"
              }
            >
              {children}
            </ol>
          ),
          blockquote: ({ children }) => (
            <blockquote
              className={compact ? "my-[var(--space-2)] pl-[var(--space-3)]" : "pl-[var(--space-4)] my-[var(--space-4)]"}
              style={{
                borderLeft: "3px solid var(--separator)",
                color: "var(--text-tertiary)",
              }}
            >
              {children}
            </blockquote>
          ),
          strong: ({ children }) => (
            <strong
              className="font-[var(--weight-semibold)]"
              style={{ color: "var(--text-primary)" }}
            >
              {children}
            </strong>
          ),
          table: ({ children }) => (
            <div className={compact ? "mb-[var(--space-2)] overflow-x-auto" : "overflow-x-auto mb-[var(--space-4)]"}>
              <table
                className="border-collapse w-full text-subheadline"
                style={{ border: "1px solid var(--separator)" }}
              >
                {children}
              </table>
            </div>
          ),
          th: ({ children }) => (
            <th
              className="text-left px-[var(--space-3)] py-[var(--space-2)] font-[var(--weight-semibold)]"
              style={{
                border: "1px solid var(--separator)",
                color: "var(--text-primary)",
                background: "var(--fill-tertiary)",
              }}
            >
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td
              className="px-[var(--space-3)] py-[var(--space-2)]"
              style={{ border: "1px solid var(--separator)" }}
            >
              {children}
            </td>
          ),
          hr: () => (
            <hr
              className={compact ? "my-[var(--space-3)]" : "my-[var(--space-6)]"}
              style={{ border: 0, borderTop: "1px solid var(--separator)" }}
            />
          ),
          pre: ({ children }) => <>{children}</>,
          code(props) {
            const { children, className, node, ...rest } = props as {
              children?: React.ReactNode;
              className?: string;
              node?: unknown;
              inline?: boolean;
            };
            const match = /language-(\w+)/.exec(className ?? "");
            const source = String(children ?? "");
            const text = source.replace(/\n$/, "");
            // Inline code (no language class and no newline) → styled <code>.
            const isInline = !match && !source.includes("\n");
            if (isInline) {
              return (
                <code
                  style={{
                    background: "var(--fill-secondary)",
                    color: "var(--accent)",
                    padding: "2px 6px",
                    borderRadius: "6px",
                    fontSize: "var(--text-footnote)",
                    fontFamily: "var(--font-mono)",
                  }}
                  {...rest}
                >
                  {children}
                </code>
              );
            }
            return (
              <CodeBlockChrome
                code={text}
                language={match ? match[1] : "text"}
                className={compact ? "mb-[var(--space-2)]" : "mb-[var(--space-4)]"}
              >
                <SyntaxHighlighter
                  language={match ? match[1] : "text"}
                  style={codeTheme}
                  customStyle={{
                    margin: 0,
                    maxWidth: "100%",
                    fontSize: "var(--text-footnote)",
                    fontFamily: "var(--font-mono)",
                  }}
                  codeTagProps={{ style: { whiteSpace: "pre-wrap", overflowWrap: "anywhere" } }}
                  wrapLongLines
                >
                  {text}
                </SyntaxHighlighter>
              </CodeBlockChrome>
            );
          },
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
