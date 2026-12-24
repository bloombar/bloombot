/**
 * WEB-85: what became of courses deleted from Discord too. Kept outside any
 * component because the screen that asked is gone by the time there is
 * something to show: the editor leaves, and the row (with its whole list, if it
 * was the last) goes on the refetch. `components/CourseDiscordDeletions.tsx`
 * reads it. Held in memory only, so a page reload forgets it.
 */

import { useSyncExternalStore } from 'react'

export interface CourseDeletionOutcome {
  organizationId: string
  courseId: string
  courseTitle: string
  /** One job per category being deleted, or `undefined` when no answer came back. */
  jobs: { jobId: string; categoryName: string }[] | undefined
}

let outcomes: CourseDeletionOutcome[] = []
const listeners = new Set<() => void>()

function publish(next: CourseDeletionOutcome[]): void {
  outcomes = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Records an outcome, replacing any earlier one for the same course. */
export function recordCourseDeletion(outcome: CourseDeletionOutcome): void {
  publish([
    ...outcomes.filter((other) => other.courseId !== outcome.courseId),
    outcome,
  ])
}

export function dismissCourseDeletion(courseId: string): void {
  publish(outcomes.filter((outcome) => outcome.courseId !== courseId))
}

/** Every outcome not yet dismissed, for all organizations. */
export function useCourseDeletions(): CourseDeletionOutcome[] {
  return useSyncExternalStore(subscribe, () => outcomes)
}

/** Test-only: one test's outcomes must not show in the next. */
export function forgetCourseDeletions(): void {
  publish([])
}
