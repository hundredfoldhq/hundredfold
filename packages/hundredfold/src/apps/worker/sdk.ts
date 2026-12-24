import { shared } from "./shared.js";

/**
 * What `@hundredfold/app`, `react` and `react/jsx-runtime` are inside a worker. The page's side is gone from the gateway
 * half, so only shared data and `internal` mean anything here. Top-level code runs in both halves, though: what an app
 * calls while it defines a component returns something inert, and any other name from the page imports as a function
 * that says where it runs.
 */

export const SDK_SYMBOL = "hundredfold.app.sdk";

function unavailable(message: string): () => never {
  return () => {
    throw new Error(message);
  };
}

const pageOnly = (name: string) => unavailable(`${name} runs in the page, not in the gateway`);

const element = (type: unknown, props: unknown, key?: unknown) => ({ type, props, key });
const nothing = () => null;
const same = <T>(value: T): T => value;

/** Inert, like `element`: the props laid over the element's own. */
const cloneElement = (from: ReturnType<typeof element>, props?: object) => ({ ...from, props: { ...(from?.props as object), ...props } });

const HOOKS = ["useCallback", "useContext", "useDeferredValue", "useEffect", "useId", "useImperativeHandle", "useLayoutEffect", "useMemo", "useReducer", "useRef", "useState", "useSyncExternalStore", "useTransition"];

const REACT: Record<string, unknown> = {
  memo: same,
  forwardRef: same,
  lazy: () => nothing,
  createContext: (defaultValue: unknown) => ({ defaultValue, Provider: nothing, Consumer: nothing }),
  createElement: element,
  cloneElement,
  createRef: () => ({ current: null }),
  Component: class {},
  PureComponent: class {},
  Fragment: "Fragment",
  StrictMode: "StrictMode",
  Suspense: "Suspense",
  ...Object.fromEntries(HOOKS.map((name) => [name, pageOnly(name)])),
};

const JSX = { jsx: element, jsxs: element, Fragment: "Fragment" };

const MODULES: Record<string, Record<string, unknown>> = {
  "@hundredfold/app": {
    internal: <F>(fn: F): F => fn,
    shared,
    useShared: pageOnly("useShared"),
    React: REACT,
    ...JSX,
    cn: (...classes: unknown[]) => classes.filter((name) => typeof name === "string" && name).join(" "),
  },
  react: REACT,
  "react/jsx-runtime": JSX,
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
