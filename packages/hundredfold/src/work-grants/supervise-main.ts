/** Started by `grant run` as the first process of a grant's scope: `node supervise-main.js <grant id> <spec>`. */

import { supervise, type SuperviseSpec } from "./supervisor.js";

const spec = JSON.parse(Buffer.from(process.argv[3] ?? "", "base64").toString("utf-8")) as SuperviseSpec;
process.exit(await supervise(spec));
