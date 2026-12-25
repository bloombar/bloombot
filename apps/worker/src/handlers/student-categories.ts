/**
 * The names of numbered categories, in one place. Student categories (CFG-4's
 * "several numbered `… - STUDENTS NN` categories"): roster import finds its
 * categories by it, and the Discord sync (SRV-14) never imports from one,
 * since the channels inside are named after students. Team categories
 * (`… - TEAMS NN`): the sync imports their channels as private (SRV-16).
 */

/**
 * Matches a category name ending in the word "students" followed by a number
 * — case-insensitively, tolerant of the exact separator an instructor used
 * (`Python - STUDENTS 01`, `Python-Students-2`, …) and of zero-padding — and
 * returns that number, or `undefined` for a category this convention does not
 * apply to (a course's `… - GLOBAL` category, say). `docs/DECISIONS.md` has
 * why student categories are discovered by name rather than a flag on
 * `course_categories`.
 */
const STUDENT_CATEGORY_SUFFIX = /students[\s-]*(\d+)\s*$/i
export function studentCategoryNumber(name: string): number | undefined {
  const match = STUDENT_CATEGORY_SUFFIX.exec(name.trim())
  if (!match?.[1]) return undefined
  return Number(match[1])
}

/** SRV-16 — the same tolerant pattern as above, for a `… - TEAMS NN` category. */
const TEAM_CATEGORY_SUFFIX = /teams[\s-]*(\d+)\s*$/i
export function teamCategoryNumber(name: string): number | undefined {
  const match = TEAM_CATEGORY_SUFFIX.exec(name.trim())
  if (!match?.[1]) return undefined
  return Number(match[1])
}
