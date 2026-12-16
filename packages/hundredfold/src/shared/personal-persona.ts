/**
 * Whether a person's own employee's persona is kept from a reader that is no person: a session's prompt, a plugin. Installed
 * at boot by the organisation's personal-employee module, so code that must not load the database can still ask. Until
 * installed (a test, a command-line run) nothing is hidden.
 */
let hidden: (employee: string) => boolean = () => false;

export function setPersonaHidden(next: (employee: string) => boolean): void {
  hidden = next;
}

/** True when `employee` is one of a person's own (or sits in a personal department), whose persona nobody but the person reads. */
export const personaIsHidden = (employee: string): boolean => hidden(employee);
