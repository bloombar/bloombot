/**
 * WEB-85: says what became of each course deleted from Discord too, after the
 * screen that asked has gone — one `DiscordDeletionStatus` per job (each
 * category, and the student channels), or that no answer came back.
 */

import {
  dismissCourseDeletion,
  useCourseDeletions,
} from '../hooks/course-deletion-outcomes.js'
import { Button } from './Button.js'
import { DiscordDeletionStatus } from './DiscordDeletionStatus.js'

export function CourseDiscordDeletions({
  organizationId,
}: {
  organizationId: string
}) {
  const outcomes = useCourseDeletions().filter(
    (outcome) => outcome.organizationId === organizationId
  )
  return outcomes.map(({ courseId, courseTitle, jobs }) => (
    <section
      key={courseId}
      aria-label={`Deletion of “${courseTitle}”`}
      className="mb-4 flex flex-col items-start gap-2 rounded-md border border-neutral-200 p-4"
    >
      {jobs ? (
        <>
          <p className="text-sm font-medium text-neutral-900">
            The course “{courseTitle}” was deleted from Bloombot.
          </p>
          {jobs.map(({ jobId, categoryName }) => (
            <DiscordDeletionStatus
              key={jobId}
              organizationId={organizationId}
              jobId={jobId}
              {...(categoryName === undefined
                ? {
                    target: 'student-channels' as const,
                    label: 'the private student channels',
                  }
                : {
                    target: 'category' as const,
                    label: `the category “${categoryName}”`,
                  })}
            />
          ))}
        </>
      ) : (
        <p role="alert" className="text-sm text-danger-700">
          No answer came back, so it is not known whether “{courseTitle}” was
          deleted, from Bloombot or from Discord. Check the course list
          (reloading the page) and the Discord server before trying again.
        </p>
      )}
      <Button variant="ghost" onClick={() => dismissCourseDeletion(courseId)}>
        Dismiss
      </Button>
    </section>
  ))
}
