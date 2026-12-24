/**
 * WEB-85: what became of courses deleted from Discord too. Kept outside any
 * component because the screen that asked is gone by the time there is
 * something to show: the editor leaves, and the row (with its whole list, if it
 * was the last) goes on the refetch. `components/CourseDiscordDeletions.tsx`
 * reads it. Held in memory only: a page reload forgets it, and so do signing
 * out and signing in as somebody else (`App.tsx`).
 */

import { useSyncExternalStore } from 'react'

export interface CourseDeletionOutcome {
  organizationId: string
  courseId: string
  courseTitle: string
  /**
   * One job per category being deleted, and one without a `categoryName` for
   * the student channels; `undefined` when no answer came back.
   */
  jobs: { jobId: string; categoryName?: string }[] | undefined
}

let outcomes: CourseDeletionOutcome[] = []
/** Moves on each time everything is forgotten, so a late answer is dropped. */
let session = 0
const listeners = new Set<() => void>()

function publish(next: CourseDeletionOutcome[]): void {
  outcomes = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Taken before the request is sent: records its outcome, replacing any earlier
 * one for the same course, unless everything has been forgotten meanwhile.
 */
export function courseDeletionRecorder(): (
  outcome: CourseDeletionOutcome
) => void {
  const asked = session
  return (outcome) => {
    if (asked !== session) return
    publish([
      ...outcomes.filter((other) => other.courseId !== outcome.courseId),
      outcome,
    ])
  }
}

export function dismissCourseDeletion(courseId: string): void {
  publish(outcomes.filter((outcome) => outcome.courseId !== courseId))
}

/** Every outcome not yet dismissed, for all organizations. */
export function useCourseDeletions(): CourseDeletionOutcome[] {
  return useSyncExternalStore(subscribe, () => outcomes)
}

/** Forgets every outcome: the person they were for is no longer signed in. */
export function forgetCourseDeletions(): void {
  session += 1
  publish([])
}
