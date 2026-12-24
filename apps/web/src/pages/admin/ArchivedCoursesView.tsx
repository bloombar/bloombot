/**
 * ADMIN-16's `'admin-courses-archived'` screen — the courses whose approval a
 * platform administrator denied, each still approvable from here. Read from
 * the same response as `CoursesView`, which leaves these out.
 */

import type { AdminCourseSummary } from '../../api/types.js'
import { Button } from '../../components/Button.js'
import { LoadingStatus, SkeletonRow } from '../../components/Skeleton.js'
import type { Route } from '../../routing/route.js'
import { courseSearchText, CourseRowDetail } from './CoursesView.js'
import { SearchField, useListSearch } from './SearchField.js'

export function ArchivedCoursesView({
  courses,
  failed,
  decidingCourseId,
  navigate,
  onApprove,
  onBack,
}: {
  courses: AdminCourseSummary[] | undefined
  /** See `OrganizationsList`'s own `failed` — same reason, same treatment. */
  failed: boolean
  decidingCourseId: string | undefined
  navigate: (route: Route, options?: { replace?: boolean }) => void
  onApprove: (course: { courseId: string; courseTitle: string }) => void
  onBack: () => void
}) {
  // `!= null`: an API still on the previous release sends no such field, which
  // is not a denial.
  const archived = courses?.filter(
    (course) => course.aiApprovalDeniedAt != null
  )
  const search = useListSearch(archived, courseSearchText)

  const back = (
    <Button variant="secondary" onClick={onBack}>
      ← Courses
    </Button>
  )

  if (archived === undefined) {
    if (failed) return back
    return (
      <div className="flex flex-col gap-3">
        <SkeletonRow />
        <SkeletonRow />
        <LoadingStatus />
      </div>
    )
  }

  const rows = search.filtered ?? []

  return (
    <div className="flex flex-col gap-4">
      {back}

      {archived.length > 0 && (
        <SearchField
          id="admin-courses-archived"
          label="Search archived courses"
          placeholder="Search by title, project, organization or owner"
          query={search.query}
          onChange={search.setQuery}
          matchCount={search.matchCount}
          totalCount={search.totalCount}
          itemLabel="courses"
        />
      )}

      <h2 className="text-sm font-semibold text-neutral-900">
        Archived courses
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-neutral-500">
          {search.query !== ''
            ? `No archived courses match “${search.query}”.`
            : 'No archived courses.'}
        </p>
      ) : (
        <ul
          className="flex flex-col gap-2"
          data-testid="admin-courses-archived"
        >
          {rows.map((course) => (
            <li
              key={course.courseId}
              data-testid={`admin-course-${course.courseId}`}
              className="flex flex-col gap-2 rounded-md border border-neutral-200 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <CourseRowDetail course={course} navigate={navigate} />
              <Button
                variant="primary"
                onClick={() => onApprove(course)}
                disabled={decidingCourseId === course.courseId}
              >
                {decidingCourseId === course.courseId
                  ? 'Approving…'
                  : 'Approve'}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
