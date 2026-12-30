/** Started by `grant run` as the first process of a grant's scope: `node supervise-main.js <grant id>`, with what to do on fd 3. */

import fs from "node:fs";
import { supervise, type SuperviseSpec } from "./supervisor.js";
import { endRequest } from "./work.js";

// Before anything that takes time: a signal from here on is an ending to record, not a death.
const stop = endRequest();
// As in `grant run`: a message nobody can read must not end the grant half-way.
process.stderr.on("error", () => {});

process.exit(await supervise(JSON.parse(fs.readFileSync(3, "utf-8")) as SuperviseSpec, stop));
