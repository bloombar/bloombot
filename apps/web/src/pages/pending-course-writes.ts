/**
 * Saves and deletions still in flight, by course. The course editor waits for
 * them before reading a course it has been brought back to: a form read before
 * they land would show, and could later save, what they replaced. Kept outside
 * the component because leaving through the course list unmounts it.
 */

const pending = new Map<string, Promise<void>>()

const keyOf = (organizationId: string, courseId: string) =>
  `${organizationId}/${courseId}`

/** Remembers a request that changes a course until it settles, either way. */
export function trackCourseWrite(
  organizationId: string,
  courseId: string,
  request: Promise<unknown>
): void {
  const key = keyOf(organizationId, courseId)
  const settled: Promise<void> = Promise.allSettled([
    pending.get(key),
    request,
  ]).then(() => {
    if (pending.get(key) === settled) pending.delete(key)
  })
  pending.set(key, settled)
}

/** Resolves once every tracked write has settled; `undefined` when there is none. */
export function pendingCourseWrite(
  organizationId: string,
  courseId: string
): Promise<void> | undefined {
  return pending.get(keyOf(organizationId, courseId))
}

/** Test-only: a request a test left unanswered must not hold up the next one. */
export function forgetCourseWrites(): void {
  pending.clear()
}
