/**
 * WEB-7/WEB-8: the umbrella over the three project/course screens —
 * `Projects.tsx`, `Courses.tsx`, `CourseEditor.tsx` — switched between
 * through `pages/Shell.tsx`'s own `route` prop (WEB-32), not a
 * component-local `view` state as before this slice: each of the four
 * addresses `routing/route.ts#ProjectsRoute` names —
 * `/o/:organizationId/projects`, `/o/:organizationId/projects/:projectId`,
 * `/o/:organizationId/projects/:projectId/courses/new` and
 * `/o/:organizationId/projects/:projectId/courses/:courseId` — is a real,
 * bookmarkable, back-button-reachable screen.
 *
 * A deep link only ever carries the ids the address itself names, never the
 * whole `Project` record `pages/Projects.tsx#onOpenProject` used to hand
 * this component directly — there is no `projects.get` action (`courses.get`
 * exists for a single course, but a single project is only ever read as
 * part of `projects.list`), so `useResolvedProject`, below, reads the
 * organization's whole project list (including archived — a bookmarked or
 * reload-held address should not go dark just because the project was
 * archived since) and searches it for the id the route names. A project id
 * that is not in that list at all (deleted, or never this organization's)
 * renders `pages/NotFound.tsx` rather than a 404 from a deeper fetch that
 * never had a project to make sense of.
 */

import { useEffect, useState } from 'react'

import { ApiError, listProjects } from '../api/client.js'
import type { Course, Project } from '../api/types.js'
import type { ProjectsRoute, Route } from '../routing/route.js'
import { CourseDiscordDeletions } from '../components/CourseDiscordDeletions.js'
import { ErrorMessage } from '../components/ErrorMessage.js'
import { LoadingStatus, Skeleton } from '../components/Skeleton.js'
import { CourseEditor } from './CourseEditor.js'
import { Courses } from './Courses.js'
import { NotFound } from './NotFound.js'
import { Projects } from './Projects.js'

export interface ProjectsPanelProps {
  organizationId: string
  /** COST-8/SURF-10 — threaded straight to `CourseEditor`'s own pending-approval banner (`pages/Shell.tsx`'s own module comment on where this originates). Optional, defaulting to `''` — most of this file's own tests do not care. */
  supportContact?: string
  /** WEB-63/WEB-64 — threaded straight to `CourseEditor`'s own Transcripts tab (`CourseEditor`'s own module comment on why), the same shape `pages/Usage.tsx`/`pages/Transcripts.tsx` already take one level up in `pages/Shell.tsx`. Optional, defaulting to `false` — most of this file's own tests do not care. */
  isOwner?: boolean
  /** WEB-32 — which of the four project/course addresses is current. */
  route: ProjectsRoute
  navigate: (route: Route, options?: { replace?: boolean }) => void
  /** WEB-28: threaded down to `pages/Courses.tsx`'s own Chat button — see `pages/Shell.tsx`'s own module comment for what actually happens once a course id reaches here. */
  onOpenChat: (courseId: string) => void
  /** Rework finding (cheap-fix) — threaded straight to `CourseEditor`'s own Roster tab (that file's own doc comment on why). Optional, defaulting to `undefined` — most of this file's own tests do not care. */
  viewerAccountId?: string
}

/** `useResolvedProject`'s own three shapes — mirrors `pages/Shell.tsx`'s own `DiscordBindingState` (TEN-8): `'loading'` must never be mistaken for "not found," and a failed lookup says so rather than guessing. */
type ProjectResolution =
  | { status: 'loading' }
  | { status: 'ready'; project: Project }
  | { status: 'not-found' }
  | { status: 'error'; error: ApiError }

/**
 * The screens, under the outcome of any course deleted from Discord
 * (WEB-85): kept above them all, since the editor or row that asked is gone.
 */
export function ProjectsPanel(props: ProjectsPanelProps) {
  return (
    <>
      <CourseDiscordDeletions organizationId={props.organizationId} />
      <ProjectsScreen {...props} />
    </>
  )
}

function ProjectsScreen({
  organizationId,
  supportContact = '',
  isOwner = false,
  route,
  navigate,
  onOpenChat,
  viewerAccountId,
}: ProjectsPanelProps) {
  const [resolution, setResolution] = useState<ProjectResolution>({
    status: 'loading',
  })

  // Resolves the route's own `projectId` into the `Project` record
  // `Courses`/`CourseEditor` below still take whole — skipped entirely for
  // plain `'projects'`, which names no project to resolve and renders
  // `Projects` directly, below, without paying for this fetch at all.
  useEffect(() => {
    // Cleared, not merely skipped, on the way back to `'projects'` (review
    // finding): returning early while a previous project's `'ready'`
    // resolution is still in state meant the *next* project opened rendered
    // `<Courses project={previous}>` for one commit — the old project's
    // heading flashed, and its `courses.list` was issued — before this
    // effect's own `setResolution({ status: 'loading' })` below took hold.
    if (route.kind === 'projects') {
      setResolution({ status: 'loading' })
      return
    }
    let stale = false
    setResolution({ status: 'loading' })
    listProjects(organizationId, true).then(
      (result) => {
        if (stale) return
        const project = result.find(
          (candidate) => candidate.id === route.projectId
        )
        setResolution(
          project ? { status: 'ready', project } : { status: 'not-found' }
        )
      },
      (caught: unknown) => {
        if (stale) return
        if (caught instanceof ApiError) {
          setResolution({ status: 'error', error: caught })
        } else throw caught
      }
    )
    return () => {
      stale = true
    }
    // `route.kind === 'projects'` never reaches the fetch above, so its own
    // `projectId` (absent on that variant) never belongs in this list —
    // narrowed explicitly rather than depending on `route` as a whole,
    // which would refetch on every `courseId` change too.
  }, [organizationId, route.kind === 'projects' ? undefined : route.projectId])

  if (route.kind === 'projects') {
    return (
      <Projects
        organizationId={organizationId}
        onOpenProject={(project) =>
          navigate({
            kind: 'project-courses',
            organizationId,
            projectId: project.id,
          })
        }
        // WEB-42: a course listed beneath one of `Projects`' own rows opens
        // straight into the course editor, the same address
        // `onOpenCourse` below builds for `Courses` — `Projects` hands the
        // project back alongside the course id since it lists more than
        // one project's courses at a time and this address needs both.
        onOpenCourse={(project, courseId) =>
          navigate({
            kind: 'course-editor',
            organizationId,
            projectId: project.id,
            courseId,
            tab: 'general',
          })
        }
        onOpenChat={onOpenChat}
      />
    )
  }

  if (resolution.status === 'loading') {
    // WEB-45: this is resolving which project the route names, not any one
    // page's own content — a simple skeleton, not a replica of whichever
    // screen (`Courses`/`CourseEditor`) turns out to be next.
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-4 w-32" />
        <LoadingStatus />
      </div>
    )
  }

  if (resolution.status === 'error') {
    return <ErrorMessage error={resolution.error} />
  }

  if (resolution.status === 'not-found') {
    return (
      <NotFound onHome={() => navigate({ kind: 'projects', organizationId })} />
    )
  }

  const project = resolution.project

  if (route.kind === 'project-courses') {
    return (
      <Courses
        organizationId={organizationId}
        project={project}
        onBack={() => navigate({ kind: 'projects', organizationId })}
        // WEB-61 — an Archive/Restore/Rename/Duplicate from this screen's
        // own kebab (`Courses.tsx`'s own module comment on why this exists)
        // updates the `Project` this component resolved, in place — no
        // refetch, since `renamed`/`restored` already is the fresh record
        // (`hooks/useProjectMenu.tsx`'s own doc comment on where it comes
        // from). Without this, the header above `Courses`' own "New course"
        // row would still read the project's *old* name (or archived state)
        // until the screen was left and reached again.
        onProjectChanged={(changed) =>
          setResolution({ status: 'ready', project: changed })
        }
        onOpenCourse={(courseId) =>
          navigate(
            courseId === undefined
              ? { kind: 'new-course', organizationId, projectId: project.id }
              : {
                  kind: 'course-editor',
                  organizationId,
                  projectId: project.id,
                  courseId,
                  // WEB-35 — opening a course from the list always lands on
                  // its General tab, the same landing point a bare
                  // `/courses/:courseId` URL parses to.
                  tab: 'general',
                }
          )
        }
        onOpenChat={onOpenChat}
      />
    )
  }

  // `route.kind` is `'new-course'` or `'course-editor'` here — `CourseEditor`
  // itself already handles `courseId === undefined` as "define a new one"
  // (its own `courseId` prop's doc comment, unchanged by this slice).
  return (
    <CourseEditor
      organizationId={organizationId}
      project={project}
      supportContact={supportContact}
      isOwner={isOwner}
      {...(viewerAccountId !== undefined ? { viewerAccountId } : {})}
      // WEB-36 — `CoursePeople`'s own transcript link, threaded straight
      // through (`CourseEditor`'s own module comment on why it takes this
      // at all).
      navigate={navigate}
      // WEB-62 — the same Chat handoff `Courses`/`Projects` above already
      // thread through, reused unchanged for this screen's own Chat button.
      onOpenChat={onOpenChat}
      courseId={route.kind === 'course-editor' ? route.courseId : undefined}
      // WEB-35 — omitted entirely on `'new-course'`, rather than passed as
      // `undefined`: a course that does not exist yet has no tab address
      // (`CourseEditor`'s own module comment on why), and `tab`'s own
      // exact-optional type (`tsconfig.base.json`) means "omitted" and
      // "explicitly `undefined`" are not the same key, the same
      // `{...(x ? {...} : {})}` device `pages/CourseEditor.tsx`'s own
      // `fieldErrorProp` already uses for the same reason.
      {...(route.kind === 'course-editor' ? { tab: route.tab } : {})}
      // WEB-35 — a tab click pushes its own address, the same "navigate,
      // don't just re-render" convention this file already applies to
      // every other control here; a no-op on `'new-course'`, which renders
      // no tab bar to click at all.
      onNavigateTab={(tab) => {
        if (route.kind !== 'course-editor') return
        navigate({
          kind: 'course-editor',
          organizationId,
          projectId: project.id,
          courseId: route.courseId,
          tab,
        })
      }}
      onCancel={() =>
        navigate({
          kind: 'project-courses',
          organizationId,
          projectId: project.id,
        })
      }
      // WEB-34 — `replace`, never a push: `CourseEditor` calls `onSaved` on
      // *every* save, not only the first, so pushing would stack one
      // identical entry per save and leave Back apparently dead for as many
      // presses as the instructor made saves. Worse after a *create*: the
      // entry underneath is the blank `new-course` form, so one Back landed
      // on an empty creation screen for a course that already exists, where
      // saving again would create a duplicate. Replacing keeps the address
      // honest (the saved course's own) while leaving the entry behind it
      // the screen the instructor actually came from. WEB-35 — the tab
      // carried through is whatever was already showing (`'general'` for a
      // fresh create, which has no tab of its own yet to preserve).
      onSaved={(course: Course) =>
        navigate(
          {
            kind: 'course-editor',
            organizationId,
            projectId: project.id,
            courseId: course.id,
            tab: route.kind === 'course-editor' ? route.tab : 'general',
          },
          { replace: true }
        )
      }
    />
  )
}
