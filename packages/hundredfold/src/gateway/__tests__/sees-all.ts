import type { Visibility } from "../../calendar/privacy/readable.js";

/** What the operator may read where no board is private, for a file route called without the router. Types only, so a test may import it before it sets its home. */
export const seesAll = (): Visibility => ({ active: false, reader: { kind: "person", slots: ["@operator"], owner: true } }) as unknown as Visibility;
