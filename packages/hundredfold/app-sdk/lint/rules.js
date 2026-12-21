/**
 * The `hundredfold-app` rules (spec FR-041, research R1 step 5). Each is an oxlint JS-plugin rule, written against the
 * ESTree shape oxlint gives it, so it runs on `.ts`, `.tsx`, `.js` and `.jsx` alike.
 *
 * What a single file cannot know (the names of the app's server functions, which are internal, where the entry file is)
 * arrives as the rule's options from `hundredfold app check`; without them a rule judges what the file itself says.
 */
import { sharedKeysOfOtherFiles } from "./app-files.js";
import {
  OPTIONS_SCHEMA, isEntry, isServerFile, isLocallyBound, isSdkMember, keyName, optionsOf, regionFinder, sdkNames, sdkNamespaces, serverDeclarator, serverFunctions, stringValue, unwrap,
} from "./helpers.js";

const rule = (create) => ({ meta: { schema: OPTIONS_SCHEMA }, create });

const FUNCTIONS = new Set(["FunctionExpression", "ArrowFunctionExpression", "FunctionDeclaration"]);
const SHARED_KINDS = new Set(["list", "map", "value"]);

// --- Shared data -----------------------------------------------------------------------------------------------------

/** Calls of `shared.list(...)`, `shared.map(...)` and `shared.value(...)`. */
function onSharedCall(context, visit) {
  let names = null;
  let namespaces = null;
  return {
    Program(program) {
      names = sdkNames(program, "shared");
      namespaces = sdkNamespaces(program);
    },
    CallExpression(node) {
      const { callee } = node;
      if (callee.type !== "MemberExpression" || callee.computed || !SHARED_KINDS.has(callee.property.name)) return;
      if (!isSdkMember(callee.object, "shared", names, namespaces)) return;
      if (callee.object.type === "Identifier" && isLocallyBound(context, node, callee.object.name)) return;
      visit(node, callee.property.name);
    },
  };
}

const sharedKeyLiteral = rule((context) =>
  onSharedCall(context, (node, kind) => {
    if (stringValue(node.arguments[0]) !== null) return;
    context.report({ node: node.arguments[0] ?? node, message: `the key of shared.${kind}() must be a string literal, so the gateway can read it without running the app` });
  }),
);

const sharedKeyUnique = rule((context) => {
  const seen = new Map();
  /** Keys that files of the app coming before this one already use (the entry first, then the rest by path). */
  let earlier = new Map();
  const handlers = onSharedCall(context, (node) => {
    const key = stringValue(node.arguments[0]);
    if (key === null) return;
    const first = seen.get(key);
    if (first) {
      const line = context.sourceCode.getLocFromIndex(first.range[0]).line;
      return context.report({ node: node.arguments[0], message: `shared data key "${key}" is already used on line ${line}` });
    }
    seen.set(key, node);
    const file = earlier.get(key);
    if (file) context.report({ node: node.arguments[0], message: `shared data key "${key}" is already used in ${file}` });
  });
  return {
    ...handlers,
    Program(program) {
      earlier = sharedKeysOfOtherFiles(context);
      handlers.Program(program);
    },
  };
});

// --- Server functions ------------------------------------------------------------------------------------------------

function checkParameters(context, name, fn) {
  if (fn.params.some((param) => param.type === "RestElement")) {
    context.report({ node: fn, message: `server function "${name}" takes a rest parameter; it takes one input, then ctx` });
  } else if (fn.params.length > 2) {
    context.report({ node: fn, message: `server function "${name}" takes ${fn.params.length} parameters; it takes one input, then ctx` });
  }
}

const serverShape = rule((context) => ({
  Program(program) {
    const init = unwrap(serverDeclarator(program)?.init);
    if (!init) return;
    if (init.type !== "ObjectExpression") return context.report({ node: init, message: "`server` must be an object of functions, written out in the entry file" });
    const wrap = sdkNames(program, "internal");
    for (const property of init.properties) {
      if (property.type !== "Property") {
        context.report({ node: property, message: "`server` members must be written out one by one, not spread in" });
        continue;
      }
      const name = keyName(property);
      if (name === null) {
        context.report({ node: property, message: "`server` member names must be plain names, not computed" });
        continue;
      }
      let value = unwrap(property.value);
      if (value.type === "CallExpression" && value.callee.type === "Identifier" && wrap.has(value.callee.name)) value = unwrap(value.arguments[0]) ?? value;
      if (property.kind !== "init" || !(FUNCTIONS.has(value.type) || value.type === "Identifier" || value.type === "CallExpression")) {
        context.report({ node: property, message: `server.${name} must be a function taking one input` });
      } else if (FUNCTIONS.has(value.type)) {
        checkParameters(context, name, value);
      }
    }
  },
}));

/** `ctx.timers.at(when, "name", ...)`, `ctx.timers.after(ms, "name", ...)` and `callback: "name"` of `ctx.sessions.start`. */
const timerFunctionExists = rule((context) => {
  let names = null;
  const unknown = (node, what, name) => {
    if (names && name !== null && !names.has(name)) context.report({ node, message: `${what} names "${name}", which is not a server function` });
  };
  const member = (node, property) => node?.type === "MemberExpression" && !node.computed && node.property.name === property;
  return {
    Program(program) {
      names = serverFunctions(context, program).names;
    },
    CallExpression(node) {
      const { callee } = node;
      if (member(callee, "at") || member(callee, "after")) {
        const owner = callee.object;
        if (owner.type === "Identifier" ? owner.name === "timers" : member(owner, "timers")) unknown(node.arguments[1], "timer", stringValue(node.arguments[1]));
      } else if (member(callee, "start") && member(callee.object, "sessions")) {
        const request = unwrap(node.arguments[0]);
        if (request?.type !== "ObjectExpression") return;
        for (const property of request.properties) {
          if (property.type === "Property" && keyName(property) === "callback") unknown(property.value, "callback", stringValue(property.value));
        }
      }
    },
  };
});

/** A `server` function's own `server.x(input)` is the page's stub; gateway code has to pass `ctx`, or use `ctx.server.x`. */
const serverCallNeedsCtx = rule((context) => {
  let region;
  let names;
  return {
    Program(program) {
      region = regionFinder(context, program);
      names = serverFunctions(context, program).names;
    },
    CallExpression(node) {
      const { callee } = node;
      if (callee.type !== "MemberExpression" || callee.computed || callee.object.type !== "Identifier" || callee.object.name !== "server") return;
      // Only the app's own functions: `server` is also what a Node HTTP server is called. Without the names, no judgment.
      if (node.arguments.length >= 2 || !names?.has(callee.property.name) || region(node) !== "gateway") return;
      if (isLocallyBound(context, node, "server")) return;
      context.report({ node, message: `gateway code calls server.${callee.property.name}(input) without ctx; pass ctx as the second argument, or call ctx.server.${callee.property.name}(input)` });
    },
  };
});

const noInternalInBrowser = rule((context) => {
  let region;
  let internal;
  return {
    Program(program) {
      region = regionFinder(context, program);
      internal = serverFunctions(context, program).internal;
    },
    MemberExpression(node) {
      if (node.computed || node.object.type !== "Identifier" || node.object.name !== "server" || !internal.has(node.property.name)) return;
      if (region(node) !== "browser" || isLocallyBound(context, node, "server")) return;
      context.report({ node: node.property, message: `server.${node.property.name} is internal: the page has no stub for it, and the call route refuses it` });
    },
  };
});

// --- Imports and gateway access --------------------------------------------------------------------------------------

const SERVER_SPECIFIER = /\.server(\.[cm]?[jt]sx?)?$/;
const isServerSpecifier = (source) => typeof source?.value === "string" && SERVER_SPECIFIER.test(source.value);

/**
 * A page must not import a `.server` file. In a file the page loads as a whole that is any import; in the entry, which
 * holds both halves, it is a binding the page's own exports use. The build refuses what actually reaches the page; this
 * says so for a file the build never reached, and names the line.
 */
const noServerImport = rule((context) => {
  if (isServerFile(context.filename)) return {};
  const entry = isEntry(context);
  const bound = new Map();
  const told = new Set();
  let region;
  const tell = (node, specifier) => {
    if (told.has(node)) return;
    told.add(node);
    context.report({ node, message: `imports ${specifier} into browser code` });
  };
  return {
    Program(program) {
      region = regionFinder(context, program);
    },
    ImportDeclaration(node) {
      if (node.importKind === "type" || !isServerSpecifier(node.source)) return;
      if (node.specifiers.length > 0 && node.specifiers.every((specifier) => specifier.importKind === "type")) return;
      if (!entry) return tell(node, node.source.value);
      for (const specifier of node.specifiers) if (specifier.importKind !== "type") bound.set(specifier.local.name, node);
    },
    ImportExpression(node) {
      if (isServerSpecifier(node.source) && (!entry || region(node) === "browser")) tell(node, node.source.value);
    },
    ExportAllDeclaration(node) {
      if (!entry && node.exportKind !== "type" && isServerSpecifier(node.source)) tell(node, node.source.value);
    },
    ExportNamedDeclaration(node) {
      if (!entry && node.exportKind !== "type" && isServerSpecifier(node.source)) tell(node, node.source.value);
    },
    Identifier(node) {
      const declaration = bound.get(node.name);
      if (!declaration || region(node) !== "browser") return;
      const { parent } = node;
      if ((parent.type === "MemberExpression" && parent.property === node && !parent.computed) || (parent.type === "Property" && parent.key === node && !parent.computed && !parent.shorthand)) return;
      tell(declaration, declaration.source.value);
    },
  };
});

/** The text an address starts with, when that much is written out: `/api/x`, `"/api/" + id`, `` `/api/${id}` ``. */
function leadingText(node) {
  node = unwrap(node);
  if (!node) return null;
  if (node.type === "Literal") return typeof node.value === "string" ? node.value : null;
  if (node.type === "TemplateLiteral") return node.quasis[0].value.cooked ?? null;
  return node.type === "BinaryExpression" && node.operator === "+" ? leadingText(node.left) : null;
}

const GATEWAY_API = /^\/api\//;
/** `GET /api/apps/<id>/assets/<path>` is how the page reads a file of the app's own `assets/` folder. */
const APP_ASSETS = /^\/api\/apps\/[a-z0-9][a-z0-9-]*\/assets\//i;

/** An address under an app's `assets/` folder that cannot leave it: no `..` segment, plain or percent-encoded, and no
 *  encoded separator that would make one. What is not written out (`${name}`) is not judged. */
function isAppAsset(text) {
  const prefix = APP_ASSETS.exec(text);
  if (!prefix) return false;
  const rest = text.slice(prefix[0].length);
  return !/%2f|%5c/i.test(rest) && !rest.split(/[\\/]/).some((segment) => /^(?:\.|%2e){2}$/i.test(segment));
}

const LOOPBACK_API = /^(?:https?|wss?):\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)\/api\//;
const ORIGIN = /^(?:(?:window|globalThis|self)\.)?location\.(?:origin|host)$/;
const REQUESTERS = new Set(["fetch", "WebSocket", "EventSource", "Request"]);

const noGatewayFetch = rule((context) => {
  /** `fetch("/api/...")`, or `` `${location.origin}/api/...` ``: an address on the gateway itself. */
  const addressesGateway = (argument) => {
    const text = leadingText(argument);
    if (text !== null && GATEWAY_API.test(text)) return !isAppAsset(text);
    // Another local service's `/api/` is the app's business; only the gateway's own port is the gateway.
    const port = LOOPBACK_API.exec(text ?? "")?.[1];
    if (port !== undefined && Number(port) === optionsOf(context).gatewayPort) return true;
    const template = unwrap(argument);
    if (template?.type !== "TemplateLiteral" || template.quasis[0].value.cooked !== "") return false;
    const first = template.expressions[0];
    return first !== undefined && ORIGIN.test(context.sourceCode.getText(first)) && (template.quasis[1].value.cooked ?? "").startsWith("/api/");
  };
  const check = (node, name) => {
    if (REQUESTERS.has(name) && node.arguments[0] && addressesGateway(node.arguments[0])) {
      context.report({ node: node.arguments[0], message: "app code does not call the gateway's own API; use a server function, or a host verb of `@hundredfold/app`" });
    }
  };
  return {
    CallExpression(node) {
      const { callee } = node;
      if (callee.type === "Identifier") check(node, callee.name);
      else if (callee.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier" && ["window", "globalThis", "self"].includes(callee.object.name)) check(node, callee.property.name);
    },
    NewExpression(node) {
      if (node.callee.type === "Identifier") check(node, node.callee.name);
    },
  };
});

// --- Top level -------------------------------------------------------------------------------------------------------

const REACT_FACTORIES = new Set(["createContext", "memo", "forwardRef", "lazy"]);

/** The local names React's pure factories go by (`import { memo as m } from 'react'`), and the objects they are read from
 *  (`React.memo`, from a default or namespace import of `react`, or the SDK's `React`). Nothing is assumed: a function that
 *  happens to be called `memo` is the author's own. */
function reactFactories(program) {
  const names = new Set();
  const objects = new Set();
  for (const statement of program.body) {
    if (statement.type !== "ImportDeclaration" || statement.importKind === "type") continue;
    const from = statement.source.value;
    for (const specifier of statement.specifiers) {
      if (from === "react") {
        if (specifier.type === "ImportSpecifier" && REACT_FACTORIES.has(specifier.imported.name ?? specifier.imported.value)) names.add(specifier.local.name);
        else if (specifier.type !== "ImportSpecifier") objects.add(specifier.local.name);
      } else if (from === "@hundredfold/app" && specifier.type === "ImportSpecifier" && (specifier.imported.name ?? specifier.imported.value) === "React") {
        objects.add(specifier.local.name);
      }
    }
  }
  return { names, objects };
}

/**
 * Code at the top of the entry or of any file the page can load runs in both halves, since the build cannot tell which
 * half wanted it (research R1 step 5). `shared.*(...)` declarations and `internal(...)` are what the build reads and
 * replaces, so those stay; any other call belongs in a `.server` file or inside a function.
 */
const noTopLevelEffects = rule((context) => {
  if (isServerFile(context.filename)) return {};
  let depth = 0;
  let shared = new Set(["shared"]);
  let internal = new Set(["internal"]);
  let react = { names: new Set(), objects: new Set() };
  let namespaces = new Set();
  const enter = () => void depth++;
  const leave = () => void depth--;
  return {
    Program(program) {
      shared = sdkNames(program, "shared");
      internal = sdkNames(program, "internal");
      react = reactFactories(program);
      namespaces = sdkNamespaces(program);
    },
    FunctionDeclaration: enter,
    "FunctionDeclaration:exit": leave,
    FunctionExpression: enter,
    "FunctionExpression:exit": leave,
    ArrowFunctionExpression: enter,
    "ArrowFunctionExpression:exit": leave,
    CallExpression(node) {
      if (depth > 0) return;
      const { callee } = node;
      if (callee.type === "Identifier" && internal.has(callee.name)) return;
      if (callee.type === "MemberExpression" && !callee.computed && callee.property.name === "internal" && callee.object.type === "Identifier" && namespaces.has(callee.object.name)) return;
      if (callee.type === "MemberExpression" && isSdkMember(callee.object, "shared", shared, namespaces)) return;
      // React's factories take a function or a value and run nothing; what is nested in their arguments is judged on its own.
      if (callee.type === "Identifier" && react.names.has(callee.name)) return;
      if (callee.type === "MemberExpression" && !callee.computed && callee.object.type === "Identifier" && react.objects.has(callee.object.name) && REACT_FACTORIES.has(callee.property.name)) return;
      context.report({ node, message: "a call at the top level runs in the browser and in the gateway; move it into a .server file or inside a function" });
    },
  };
});

export const RULES = {
  "shared-key-literal": sharedKeyLiteral,
  "shared-key-unique": sharedKeyUnique,
  "server-shape": serverShape,
  "timer-function-exists": timerFunctionExists,
  "no-server-import": noServerImport,
  "no-gateway-fetch": noGatewayFetch,
  "no-internal-in-browser": noInternalInBrowser,
  "server-call-needs-ctx": serverCallNeedsCtx,
  "no-top-level-effects": noTopLevelEffects,
};
