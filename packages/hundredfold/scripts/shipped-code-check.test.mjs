import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { blankLogos, fileViolations, moduleViolations, outputViolations, shippedCodeCheck } from "./shipped-code-check.mjs";

const ALLOWED = [
  "/repo/node_modules/.pnpm/@blocksuite+affine@0.22.4/node_modules/@blocksuite/affine/src/index.ts",
  "/repo/node_modules/@blocksuite/affine-shared/src/theme/index.ts",
  "/repo/packages/web/src/lib/notes-editor/theme.ts",
];

test("code from a commercial directory, an AFFiNE app package or the MPL theme is refused", () => {
  assert.deepEqual(moduleViolations(ALLOWED), []);
  for (const planted of [
    "/src/affine/packages/backend/server/src/index.ts",
    "/src/affine/packages/backend/native/index.js",
    "C:\\src\\affine\\packages\\common\\native\\src\\lib.rs",
    "/repo/node_modules/@affine/server-native/index.js",
    "/repo/node_modules/.pnpm/@affine+native@1.0.0/node_modules/@affine/native/index.js",
    "/repo/node_modules/@toeverything/theme/dist/index.js",
    "/repo/node_modules/.pnpm/@toeverything+theme@1.1.16/node_modules/@toeverything/theme/style.css",
  ]) {
    assert.equal(moduleViolations([...ALLOWED, planted]).length, 1, planted);
  }
});

test("the built files are refused for AFFiNE's name or logo, and not for the editor's element names", () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-check-"));
  try {
    fs.mkdirSync(path.join(out, "assets"));
    fs.writeFileSync(path.join(out, "assets", "editor.js"), 'customElements.define("affine-paragraph",P);const v="--affine-link-color"');
    assert.deepEqual(outputViolations(out), []);
    fs.writeFileSync(path.join(out, "assets", "tooltip.js"), "const t='<tspan>AFFiNE</tspan>'");
    fs.writeFileSync(path.join(out, "assets", "icons.js"), 'const i=\'<path d="M3.462 20.18c-.427 0-.824-.22-1.036-.573a1 1"/>\'');
    fs.writeFileSync(path.join(out, "assets", "affine-logo-4f2a.png"), "");
    assert.deepEqual(outputViolations(out).sort(), [
      "AFFiNE's logo drawing: assets/icons.js",
      "AFFiNE's name: assets/tooltip.js",
      "an AFFiNE logo file: assets/affine-logo-4f2a.png",
    ]);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
  assert.deepEqual(fileViolations("assets/logo.svg", "<svg/>"), []);
});

test("an address of AFFiNE's or of a font host is refused, and the bare domain is not", () => {
  assert.deepEqual(fileViolations("assets/a.js", 'const refused=["affine.pro","app.affine.pro"]'), []);
  for (const planted of [
    "https://cdn.affine.pro/fonts/Inter-Regular.woff2",
    "https://affine-worker.toeverything.workers.dev/api/worker/image-proxy",
    "https://fonts.cdnfonts.com/css/inter",
    "//fonts.gstatic.com/s/inter.woff2",
  ]) {
    assert.equal(fileViolations("assets/a.js", `const u="${planted}"`).length, 1, planted);
  }
});

test("the plugin stops the build", () => {
  const plugin = shippedCodeCheck();
  const context = (ids) => ({
    getModuleIds: () => ids,
    getWatchFiles: () => [],
    error: (message) => {
      throw new Error(message);
    },
  });
  plugin.buildEnd.call(context(ALLOWED));
  assert.throws(() => plugin.buildEnd.call(context(["/repo/node_modules/@toeverything/theme/dist/index.js"])), /may not ship/);
});

test("the logo icons are emptied and the icons beside them are not", () => {
  const icon = (name, path) => `const ${name} = ({ style = "" } = {}) => html\`\n  <svg style=\${style}>\n    <path d="${path}"/>\n  </svg>\n\`;\n`;
  const code = icon("LinkIcon", "M1 1") + icon("Logo1", "M2 2") + icon("Logo4Duotone", "M3 3") + icon("LoomLogo", "M4 4");
  const blanked = blankLogos(code);
  assert.doesNotMatch(blanked, /M2 2|M3 3/);
  assert.match(blanked, /M1 1[\s\S]*M4 4/);
});

test("rough.js and its helpers are refused, however they arrive", () => {
  const surface = "/repo/node_modules/@blocksuite/affine-block-surface/src/utils";
  const refused = ["/repo/node_modules/roughjs/bundled/rough.esm.js", `${surface}/rough/renderer.ts`, `${surface}/points-on-curve/index.ts`, `${surface}/path-data-parser/parser.ts`];
  for (const id of refused) assert.equal(moduleViolations([id]).length, 1, id);
  assert.deepEqual(moduleViolations([`${surface}/rough/canvas.ts`, `${surface}/a-star.ts`]), []);
});


test("a part a note does not have is refused when more than its entry file is bundled", () => {
  const source = (name, file) => `/repo/node_modules/@blocksuite/${name}/src/${file}`;
  const back = [
    source("data-view", "core/common/dv-css.ts"),
    source("data-view", "view-presets/table/index.ts"),
    source("affine-block-database", "database-block.ts"),
    source("affine-block-embed", "embed-youtube-block/index.ts"),
    source("affine-block-embed-doc", "embed-linked-doc-block/index.ts"),
    source("affine-block-bookmark", "bookmark-block.ts"),
    source("affine-block-edgeless-text", "edgeless-text-block.ts"),
    source("affine-gfx-text", "edgeless-text-editor.ts"),
    source("affine-components", "linked-doc-title/doc-title.ts"),
  ];
  for (const id of back) assert.equal(moduleViolations([id]).length, 1, id);
  const stays = [
    source("data-view", "effects.ts"),
    source("data-view", "view-presets/index.ts"),
    source("affine-block-database", "index.ts"),
    source("affine-gfx-text", "index.ts"),
    source("affine-gfx-text", "element-renderer/utils.ts"),
    source("affine-gfx-text", "toolbar/actions.ts"),
  ];
  assert.deepEqual(moduleViolations(stays), []);
});
