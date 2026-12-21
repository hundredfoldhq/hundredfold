/**
 * What `@hundredfold/app`, `react` and `react/jsx-runtime` are inside a worker. The page's side is gone from the gateway
 * half, so only shared data and `internal` mean anything here; a name from the page imports as a function that says so.
 */

export const SDK_SYMBOL = "hundredfold.app.sdk";

function unavailable(message: string): () => never {
  return () => {
    throw new Error(message);
  };
}

const pageOnly = (name: string) => unavailable(`${name} runs in the page, not in the gateway`);

const SHARED_METHODS = {
  value: ["get", "set"],
  list: ["all", "get", "push", "update", "remove", "move", "clear"],
  map: ["get", "set", "delete", "entries"],
} as const;

/** A handle that loads, so an app declaring shared data still runs its other functions; using it says why it cannot. */
function handle(kind: keyof typeof SHARED_METHODS, key: string): Record<string, () => never> {
  const refuse = unavailable(`shared data is not available yet: "${key}" cannot be read or written`);
  return Object.fromEntries(SHARED_METHODS[kind].map((method) => [method, refuse]));
}

const element = (type: unknown, props: unknown, key?: unknown) => ({ type, props, key });

const MODULES: Record<string, Record<string, unknown>> = {
  "@hundredfold/app": {
    internal: <F>(fn: F): F => fn,
    shared: {
      value: (key: string) => handle("value", key),
      list: (key: string) => handle("list", key),
      map: (key: string) => handle("map", key),
    },
    useShared: pageOnly("useShared"),
  },
  react: {},
  "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
};

export const SDK_SPECIFIERS: ReadonlySet<string> = new Set(Object.keys(MODULES));

/** The names a namespace import of a specifier is given. */
export function namesOf(specifier: string): string[] {
  return [...Object.keys(MODULES[specifier] ?? {}), "default"];
}

/** One name of one specifier, as the generated module reads it. */
export function readSdk(specifier: string, name: string): unknown {
  const module = MODULES[specifier] ?? {};
  if (name === "default") return module;
  return Object.hasOwn(module, name) ? module[name] : pageOnly(name);
}
