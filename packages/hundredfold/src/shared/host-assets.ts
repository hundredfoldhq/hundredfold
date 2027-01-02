import fs from "node:fs";
import { NAMES, type Names } from "./codename.js";
import { LEGACY_CODENAME } from "./legacy/names.js";

/**
 * The hook relay runs outside this package (beside the home, and staged onto remote hosts),
 * so it cannot import the codename: the placeholder in `assets/hook-relay.mjs` is replaced
 * as each copy is written. The second line of the copy states the codename it was written for
 * and its revision, which is how a remote host's older copy is recognised as stale and staged again.
 */
const PLACEHOLDER = /__CODENAME__/g;
const LEGACY_PLACEHOLDER = /__LEGACY_CODENAME__/g;
const REVISION_PLACEHOLDER = /__REVISION__/g;

/**
 * Which relay this build ships. A remote host keeps the copy it has until the stamp differs, so this changes with the
 * asset: host-assets.test.ts holds it to the asset's content.
 */
export const RELAY_REVISION = "308a32cb6f06";

/** `// codename: hundredfold relay: <revision>`, the line a rendered relay carries. */
export function hostAssetStamp(names: Names = NAMES): string {
  return `// codename: ${names.codename} relay: ${RELAY_REVISION}`;
}

/** The asset's source with the codename and revision in place. */
export function renderHostAsset(source: string, names: Names = NAMES): string {
  return source
    .replace(LEGACY_PLACEHOLDER, LEGACY_CODENAME)
    .replace(PLACEHOLDER, names.codename)
    .replace(REVISION_PLACEHOLDER, RELAY_REVISION);
}

/** Read a shipped asset from `file` and render it for `names`. */
export function readHostAsset(file: string, names: Names = NAMES): string {
  return renderHostAsset(fs.readFileSync(file, "utf-8"), names);
}

/**
 * A fragment for the farm scripts' "is this asset really there" test, to follow the `[ -f ]`
 * checks: a relay without this build's stamp counts as missing and is staged again.
 */
export function relayStampShellCheck(shellQuote: (value: string) => string, names: Names = NAMES): string {
  return ` && { [ "$a" != hook-relay.mjs ] || grep -qF ${shellQuote(hostAssetStamp(names))} "$root/$a"; }`;
}
