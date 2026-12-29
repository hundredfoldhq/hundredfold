import { initDb } from "../../shared/db.js";
import { employeeStanding, personalSlots } from "./personal-employees.js";
import { starterOfReader, type Reader } from "./readable.js";

/**
 * Whether the reader may read this employee's persona, and the role made from it. Everybody may, except for a person's own
 * employee: its persona can say private things, so it is the person's alone. Others see its name, display name and engine.
 * Every route that hands a persona on (the organisation's reads, search, a knowledge file) asks one of these.
 */
export type PersonaReader = (employee: string) => boolean;

/** What a caller with no person behind it reads: no personal employee's persona. */
export const NO_PERSONAL_PERSONAS: PersonaReader = (employee) => employeeStanding(initDb(), employee).kind === "ordinary";

/** The personas a person under these slots may read: everybody's ordinary ones, and their own employees'. */
export function personaReaderFor(slots: readonly string[] | undefined): PersonaReader {
  return (employee) => {
    const db = initDb();
    const standing = employeeStanding(db, employee);
    if (standing.kind === "ordinary") return true;
    return standing.kind === "personal" && !!slots && personalSlots(db, standing.person).some((slot) => slots.includes(slot));
  };
}

/** The personas whoever `reader` is may read: a person's under their slots, and no session's or stranger's. */
export function personaReaderOfReader(reader: Reader): PersonaReader {
  const who = starterOfReader(reader);
  return personaReaderFor(who.kind === "person" ? who.slots : undefined);
}
