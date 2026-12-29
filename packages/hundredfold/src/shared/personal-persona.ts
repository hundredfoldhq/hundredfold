/**
 * Whether a person's own employee's persona is kept from a reader that is no person: a session's prompt, a custom app. Installed
 * at boot by the organisation's personal-employee module, so code that must not load the database can still ask. Until
 * installed (a test, a command-line run) nothing is hidden.
 */
let hidden: (employee: string) => boolean = () => false;

export function setPersonaHidden(next: (employee: string) => boolean): void {
  hidden = next;
}

/** True when `employee` is one of a person's own (or sits in a personal department), whose persona nobody but the person reads. */
export const personaIsHidden = (employee: string): boolean => hidden(employee);

/**
 * Whether an employee is a board member's own (or a disabled account's): its name, display name and everything else of it stay out of any turn that
 * is not held, since the member chose the words (call C94). Installed at boot like the persona's, and read live. Until installed nothing is hidden.
 */
let memberHidden: (employee: string) => boolean = () => false;

export function setMemberEmployeeHidden(next: (employee: string) => boolean): void {
  memberHidden = next;
}

export const memberEmployeeIsHidden = (employee: string): boolean => memberHidden(employee);

/** The roster without a member's own employees: a map as the registry has it, with those left out. */
export function withoutMemberEmployees<T>(registry: Map<string, T>): Map<string, T> {
  return new Map([...registry].filter(([name]) => !memberHidden(name)));
}
