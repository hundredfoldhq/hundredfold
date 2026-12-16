import type { DepartmentRowWire } from "@/lib/department-api"

/* The one place a department's name is decided. A department with a display name
 * shows it; one without shows its slug read as words ("side-project" → "Side Project").
 * Every surface that names a department goes through here, so the board header, the
 * breadcrumb, the filters, the dialogs and the Todo rail cannot disagree. */

/** A slug read as words: hyphens become spaces and each word is capitalised. */
export function slugTitle(slug: string): string {
  return slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
}

/** The name to show for one department row, given its slug. */
export function departmentTitleOf(dept: Pick<DepartmentRowWire, "displayName" | "personal"> | undefined, slug: string): string {
  // A personal board's slug is whatever was free; to its owner, the only one who sees it, it is "Personal".
  if (dept?.personal) return "Personal"
  const name = dept?.displayName?.trim()
  return name || slugTitle(slug)
}

/** The name to show for `slug`, looked up in the department rows (which carry `displayName`). Rows still loading, or without the slug, fall back to the slug. */
export function departmentNameIn(rows: ReadonlyArray<Pick<DepartmentRowWire, "slug" | "displayName" | "personal">> | undefined, slug: string): string {
  return departmentTitleOf(rows?.find((dept) => dept.slug === slug), slug)
}
