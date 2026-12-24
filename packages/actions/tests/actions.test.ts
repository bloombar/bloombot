/**
 * The ported actions, each exercised through `dispatch` rather than by
 * calling the underlying repo directly — so a regression in the policy or
 * in how `execute` threads its arguments shows up here, not only in
 * `packages/db`'s own tests.
 */

import {
  accounts,
  courseAttachments,
  courses,
  discordServers,
  jobs,
  projects,
} from '@bloombot/db'
import { afterEach, describe, expect, it } from 'vitest'

import {
  archiveProjectAction,
  COURSE_APPROVAL_NOTIFY_PENDING_JOB_KIND,
  createProjectAction,
  deleteCourseAction,
  deleteProjectAction,
  disableCourseAction,
  enableCourseAction,
  previewDeleteCourseAction,
  previewDeleteProjectAction,
  renameProjectAction,
  saveCourseAction,
  unarchiveProjectAction,
  updateSettingsCourseAction,
} from '../src/actions/index.js'
import { dispatch } from '../src/dispatch.js'
import {
  ActionConflictError,
  ActionInputError,
  ActionRefusedError,
} from '../src/errors.js'
import {
  seedOrganizationWithBoundServer,
  seedOrganizationWithProject,
} from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase

afterEach(() => {
  testDb.cleanup()
})

/**
 * A minimal, always-valid `courses.save` input against `projectId`,
 * overridable per test. The four optional fields (`promptId`, `model`,
 * `vectorStoreId`, `maxRequestsPerDay`) and `conversationScope` are only
 * included in the returned input when the caller's own `overrides` object
 * actually has the key — via `in`, not `??` — so a test can tell "omit this
 * field" (finding 2's preserve case) apart from "pass it as `null`"
 * (finding 2's clear case) the same way a real caller's JSON payload would.
 *
 * `instructions` is still an overridable key here (WEB-19: `courses.save`'s
 * own `saveInputSchema` no longer has one) — this helper doubles as the seed
 * shape for direct `courses.createCourse` repo calls in a handful of tests
 * below, and `NewCourse` (`repos/courses.ts`) still has the column. It is
 * never actually included when the result is dispatched *through*
 * `saveCourseAction`, since none of those call sites put it in `overrides`.
 */
function courseSaveInput(
  projectId: string,
  overrides: Partial<{
    id: string
    title: string
    enabled: boolean
    adminsRole: string | null
    studentsRole: string | null
    promptId: string | null
    instructions: string | null
    model: string | null
    vectorStoreId: string | null
    maxRequestsPerDay: number | null
    conversationScope: 'course' | 'course_surface'
    discordServerId: string | null
    categories: {
      name: string
      channels: { name: string; adminsOnly: boolean }[]
    }[]
  }> = {}
) {
  return {
    projectId,
    title: overrides.title ?? 'Web Design',
    enabled: overrides.enabled ?? true,
    // PROJ-7: `'adminsRole' in overrides`, not `??` — a test that overrides
    // with an explicit `null` (naming no role) must keep that `null`, not
    // have it silently replaced by the default the way `??` would.
    adminsRole:
      'adminsRole' in overrides ? overrides.adminsRole : 'admins-wd-fa26',
    studentsRole:
      'studentsRole' in overrides ? overrides.studentsRole : 'students-wd-fa26',
    categories: overrides.categories ?? [
      {
        name: 'Web Design - GLOBAL',
        channels: [{ name: 'chat', adminsOnly: false }],
      },
    ],
    ...(overrides.id ? { id: overrides.id } : {}),
    ...('promptId' in overrides ? { promptId: overrides.promptId } : {}),
    ...('instructions' in overrides
      ? { instructions: overrides.instructions }
      : {}),
    ...('model' in overrides ? { model: overrides.model } : {}),
    ...('vectorStoreId' in overrides
      ? { vectorStoreId: overrides.vectorStoreId }
      : {}),
    ...('maxRequestsPerDay' in overrides
      ? { maxRequestsPerDay: overrides.maxRequestsPerDay }
      : {}),
    ...('conversationScope' in overrides
      ? { conversationScope: overrides.conversationScope }
      : {}),
    ...('discordServerId' in overrides
      ? { discordServerId: overrides.discordServerId }
      : {}),
  }
}

describe('projects.create', () => {
  it("creates a project in the caller's organization", async () => {
    testDb = createTestDatabase()
    const organizationId = seedOrganizationWithProject(testDb.db).organizationId

    const project = await dispatch(
      createProjectAction,
      { name: 'Spring 2027' },
      { organizationId, db: testDb.db }
    )

    expect(project).toMatchObject({ organizationId, name: 'Spring 2027' })
    expect(
      projects.listProjects(organizationId, testDb.db).map((p) => p.name)
    ).toContain('Spring 2027')
  })

  // Finding 3 (rework pass): `createProject` (`repos/projects.ts`) leaves
  // its own name collision unhandled by design (D-12) and lets
  // `SQLITE_CONSTRAINT_UNIQUE` propagate — without the fix, this throws a
  // raw `SqliteError` naming a column, not `ActionConflictError`.
  it('refuses a duplicate project name with a typed conflict, not a raw driver error', async () => {
    testDb = createTestDatabase()
    const organizationId = seedOrganizationWithProject(testDb.db).organizationId
    await dispatch(
      createProjectAction,
      { name: 'Fall 2027' },
      { organizationId, db: testDb.db }
    )

    const attempt = dispatch(
      createProjectAction,
      { name: 'Fall 2027' },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionConflictError)
    let error: ActionConflictError | undefined
    try {
      await attempt
    } catch (caught) {
      error = caught as ActionConflictError
    }
    expect(error?.conflict).toMatchObject({ name: 'Fall 2027' })
  })
})

describe('projects.rename (PROJ-6)', () => {
  it("renames a project in the caller's organization", async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(
      testDb.db,
      'Fall 2026'
    )

    const renamed = await dispatch(
      renameProjectAction,
      { projectId, name: 'Autumn 2026' },
      { organizationId, db: testDb.db }
    )

    expect(renamed).toMatchObject({ id: projectId, name: 'Autumn 2026' })
    expect(
      projects.getProject(organizationId, projectId, testDb.db)
    ).toMatchObject({ name: 'Autumn 2026' })
  })

  // `renameProject` (`repos/projects.ts`) already builds this refusal — see
  // that file's own comments on the rename-or-archive race — this only
  // proves the action converts it into `ActionConflictError` (D-18) rather
  // than letting it reach the caller as `SaveProjectResult`'s own `{ ok:
  // false }` shape unwrapped.
  it('refuses a rename that collides with another active project, naming it', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(
      testDb.db,
      'Fall 2026'
    )
    const other = projects.createProject(
      organizationId,
      { name: 'Spring 2027' },
      testDb.db
    )

    const attempt = dispatch(
      renameProjectAction,
      { projectId, name: 'Spring 2027' },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionConflictError)
    let error: ActionConflictError | undefined
    try {
      await attempt
    } catch (caught) {
      error = caught as ActionConflictError
    }
    expect(error?.conflict).toMatchObject({
      name: 'Spring 2027',
      conflictingProjectId: other.id,
    })
  })

  // TEN-2: a project scoped to a *different* organization is not found at
  // all — `resolveOwnProject` (`actions/projects.ts`) is the same policy
  // `projects.archive`/`projects.unarchive` already use.
  it('cannot rename a project belonging to a different organization', async () => {
    testDb = createTestDatabase()
    const { projectId } = seedOrganizationWithProject(testDb.db, 'Fall 2026')
    const otherOrganizationId = seedOrganizationWithProject(
      testDb.db,
      'Other Org Project'
    ).organizationId

    const attempt = dispatch(
      renameProjectAction,
      { projectId, name: 'Hijacked' },
      { organizationId: otherOrganizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow()
  })
})

describe('projects.archive / projects.unarchive', () => {
  it('archiving a project through the action stops its enabled course from routing', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    expect(courses.listRoutableCourses(organizationId, testDb.db)).toHaveLength(
      1
    )

    const result = await dispatch(
      archiveProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )

    expect(result).toEqual({ archived: true })
    expect(courses.listRoutableCourses(organizationId, testDb.db)).toHaveLength(
      0
    )
    // Nothing deleted — the course is still readable.
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)
    ).toMatchObject({
      title: 'Web Design',
    })
  })

  it('unarchiving through the action resumes routing', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    await dispatch(
      archiveProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )

    const project = await dispatch(
      unarchiveProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )

    expect(project.archivedAt).toBeNull()
    expect(courses.listRoutableCourses(organizationId, testDb.db)).toHaveLength(
      1
    )
  })

  // Finding 4 (rework pass): archiving an already-archived project used to
  // report `{ archived: false }` (rows-changed, `0`) — a caller would
  // reasonably read that as "the write failed," when the project was
  // archived the whole time.
  it('archiving an already-archived project still reports it as archived', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    await dispatch(
      archiveProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )

    const result = await dispatch(
      archiveProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )

    expect(result).toEqual({ archived: true })
  })

  // Finding 6 (rework pass): `findProjectUnarchiveConflict`
  // (`repos/courses.ts`) is what `unarchiveProject` calls to catch a name
  // freed by archiving and reused by another enabled course elsewhere while
  // this project was archived — exercised by no test before this one.
  it('refuses to unarchive a project whose course names were reused while it was archived', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId: projectAId } =
      seedOrganizationWithProject(testDb.db, 'Term A')
    const courseA = courses.createCourse(
      organizationId,
      courseSaveInput(projectAId, {
        title: 'Course A',
        adminsRole: 'admins-shared',
        studentsRole: 'students-a',
        categories: [{ name: 'A-cat', channels: [] }],
      }),
      testDb.db
    )
    if (!courseA.ok) throw new Error('setup failed: unexpected conflict')

    await dispatch(
      archiveProjectAction,
      { projectId: projectAId },
      { organizationId, db: testDb.db }
    )

    // Free while Term A is archived — Term B's course can take the same
    // admin role.
    const projectB = projects.createProject(
      organizationId,
      { name: 'Term B' },
      testDb.db
    )
    const courseB = courses.createCourse(
      organizationId,
      courseSaveInput(projectB.id, {
        title: 'Course B',
        adminsRole: 'admins-shared',
        studentsRole: 'students-b',
        categories: [{ name: 'B-cat', channels: [] }],
      }),
      testDb.db
    )
    if (!courseB.ok) throw new Error('setup failed: unexpected conflict')

    const attempt = dispatch(
      unarchiveProjectAction,
      { projectId: projectAId },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionConflictError)
    // Left archived — the conflicting write never happened.
    expect(
      projects.getProject(organizationId, projectAId, testDb.db)?.archivedAt
    ).not.toBeNull()
  })
})

describe('courses.save', () => {
  it('creates a course when input carries no id', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId),
      { organizationId, db: testDb.db }
    )

    expect(course).toMatchObject({ title: 'Web Design', projectId })
    expect(course.categories).toHaveLength(1)
  })

  // PROJ-7: both roles are optional — a course may name neither, and the
  // stored value is `null`, not an omitted column falling back to some
  // other default.
  it('PROJ-7: creates a course with both roles absent, storing null for each', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { adminsRole: null, studentsRole: null }),
      { organizationId, db: testDb.db }
    )

    expect(course.adminsRole).toBeNull()
    expect(course.studentsRole).toBeNull()
  })

  // The empty-string half of the same rule: an instructor clearing the
  // field in the panel must never store `''` — `pages/CourseEditor.tsx`
  // itself normalizes a blank input to `null` before this ever sees it, but
  // `saveInputSchema`'s own `.min(1)` is what refuses `''` outright for any
  // other caller (an MCP agent, a hand-rolled HTTP body) that tries to send
  // it directly.
  it("PROJ-7: refuses an explicit empty string for a role — an instructor's blank field must arrive as null, never ''", async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    await expect(
      dispatch(
        saveCourseAction,
        courseSaveInput(projectId, { adminsRole: '' }),
        { organizationId, db: testDb.db }
      )
    ).rejects.toThrow()
  })

  // A course naming only one role — the other stays absent, not defaulted
  // to anything, and the one it does name still works as a role match
  // (`routing.test.ts`'s own coverage of the routing half of this).
  it('PROJ-7: creates a course naming only one role, leaving the other null', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { studentsRole: null }),
      { organizationId, db: testDb.db }
    )

    expect(course.adminsRole).toBe('admins-wd-fa26')
    expect(course.studentsRole).toBeNull()
  })

  // Omitted (not sent at all) preserves whatever is already stored, on an
  // update — the same rule `model`/`vectorStoreId` already get.
  it('PROJ-7: an update omitting a role field keeps whatever is already stored', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { adminsRole: null, studentsRole: null }),
      { organizationId, db: testDb.db }
    )

    // Built by hand, not `courseSaveInput` (whose own module comment
    // explains why it always sends both role keys) — this is the one
    // caller in this file that genuinely needs to omit them, past
    // `dispatch`'s own `rawInput: unknown`.
    const updated = await dispatch(
      saveCourseAction,
      {
        id: created.id,
        projectId,
        title: 'Web Design',
        enabled: true,
        categories: [
          {
            name: 'Web Design - GLOBAL',
            channels: [{ name: 'chat', adminsOnly: false }],
          },
        ],
      },
      { organizationId, db: testDb.db }
    )

    expect(updated.adminsRole).toBeNull()
    expect(updated.studentsRole).toBeNull()
  })

  // MDL-8: a stored prompt id is only ever inherited from the Python era
  // (D-3's escape hatch), never newly acquired — even a caller that
  // supplies one explicitly on create (the panel itself no longer offers
  // the field at all, `pages/CourseEditor.tsx`) gets a course with none.
  it('MDL-8: a create ignores an explicit promptId — no new course may acquire one', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { promptId: 'prompt-from-the-python-era' }),
      { organizationId, db: testDb.db }
    )

    expect(course.promptId).toBeNull()
  })

  // WEB-19/D-54 (rework: refused, not silently stripped): `instructions` has
  // no key in `saveInputSchema` at all any more — every write to it has to
  // go through `courseInstructions.save` (FILE-4), which is what records
  // who changed it and when. `saveInputSchema` is `z.strictObject`, not
  // `z.object` (that schema's own comment on why): a plain `z.object` would
  // silently strip an unrecognized key rather than refuse the call, which
  // is exactly the shape that let an MCP agent (or any caller past this
  // test suite's own typed `courseSaveInput` helper) believe an
  // `instructions` it sent through `courses.save` had taken effect. `dispatch`'s
  // own `rawInput: unknown` (`dispatch.ts`) is what lets this test send the
  // field at all, past the static `SaveInput` type — the same "a hand-rolled
  // HTTP body" a caller reaching the route directly could send.
  it('WEB-19: a create is refused outright for an explicit instructions field, not silently stripped', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const attempt = dispatch(
      saveCourseAction,
      {
        ...courseSaveInput(projectId),
        instructions: 'Set through courses.save — must be refused',
      },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionInputError)
    // Refused before ever reaching `execute` — no course exists at all,
    // not one silently created with `instructions` ignored.
    expect(courses.listCourses(organizationId, testDb.db)).toHaveLength(0)
  })

  it('WEB-19: an update is refused outright for an explicit instructions field, leaving the stored value untouched', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, { instructions: 'Be helpful.' }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const attempt = dispatch(
      saveCourseAction,
      {
        ...courseSaveInput(projectId, {
          id: created.course.id,
          title: 'Web Design II',
        }),
        instructions: 'Set through courses.save — must be refused',
      },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionInputError)
    // Refused before `execute` ever ran — title is still the original, and
    // instructions is still exactly what `courseInstructions.save` would
    // have recorded, not the value this call tried to smuggle through.
    const untouched = courses.getCourse(
      organizationId,
      created.course.id,
      testDb.db
    )
    expect(untouched?.title).toBe('Web Design')
    expect(untouched?.instructions).toBe('Be helpful.')
  })

  it('updates an existing course when input carries its id', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, {
        id: created.course.id,
        title: 'Web Design II',
      }),
      { organizationId, db: testDb.db }
    )

    expect(updated.id).toBe(created.course.id)
    expect(updated.title).toBe('Web Design II')
  })

  it('a PROJ-3 collision surfaces as a typed conflict error naming what it collided with', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const first = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        title: 'Web Design',
        adminsRole: 'admins-wd-fa26',
        studentsRole: 'students-wd-fa26',
        categories: [{ name: 'GLOBAL', channels: [] }],
      }),
      testDb.db
    )
    if (!first.ok) throw new Error('setup failed: unexpected conflict')

    const attempt = dispatch(
      saveCourseAction,
      courseSaveInput(projectId, {
        title: 'Data Science',
        adminsRole: 'admins-ds-fa26',
        // Colliding with Web Design's admins role — PROJ-3's shared pool of
        // role names, not a self-conflict (its own admin role is distinct).
        studentsRole: 'admins-wd-fa26',
        categories: [{ name: 'DS GLOBAL', channels: [] }],
      }),
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionConflictError)
    let error: ActionConflictError | undefined
    try {
      await attempt
    } catch (caught) {
      error = caught as ActionConflictError
    }
    expect(error?.conflict).toMatchObject({
      field: 'studentsRole',
      name: 'admins-wd-fa26',
      conflictingCourseTitle: 'Web Design',
    })
  })

  // Finding 2 (rework pass): `promptId`, `instructions`, `model`,
  // `vectorStoreId` and `maxRequestsPerDay` are optional in the input
  // schema so a partial update (e.g. renaming a course) does not have to
  // repeat every field — but that means an *omitted* field must keep its
  // stored value, not get wiped to `null`.
  it('omitting an optional field on update keeps its stored value', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        promptId: 'prompt-1',
        instructions: 'Be helpful.',
        model: 'gpt-5',
        vectorStoreId: 'vs-1',
        maxRequestsPerDay: 50,
      }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    // Only `title` changes — every optional field is left out of the raw
    // input entirely, not set to `null`.
    const updated = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, {
        id: created.course.id,
        title: 'Web Design II',
      }),
      { organizationId, db: testDb.db }
    )

    expect(updated.title).toBe('Web Design II')
    expect(updated.promptId).toBe('prompt-1')
    expect(updated.instructions).toBe('Be helpful.')
    expect(updated.model).toBe('gpt-5')
    expect(updated.vectorStoreId).toBe('vs-1')
    expect(updated.maxRequestsPerDay).toBe(50)
  })

  it('an explicit null on update clears a previously set optional field', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        promptId: 'prompt-1',
        maxRequestsPerDay: 50,
      }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, {
        id: created.course.id,
        promptId: null,
        maxRequestsPerDay: null,
      }),
      { organizationId, db: testDb.db }
    )

    expect(updated.promptId).toBeNull()
    expect(updated.maxRequestsPerDay).toBeNull()
  })

  // The reproduction named in the brief: `conversationScope` is not
  // nullable, so it has no separate "clear" case, but an omitted
  // `conversationScope` on update still has to preserve `course_surface`
  // rather than resetting to the `'course'` default (CONV-1) — silently
  // re-grouping every future conversation.
  it('omitting conversationScope on update keeps its stored value instead of resetting to the default', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, { conversationScope: 'course_surface' }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    expect(created.course.conversationScope).toBe('course_surface')

    const updated = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { id: created.course.id, title: 'Renamed' }),
      { organizationId, db: testDb.db }
    )

    expect(updated.conversationScope).toBe('course_surface')
  })

  // TEN-9 — `discordServerId` accepts only a server actively bound to the
  // *caller's own* organization.
  it("accepts a discordServerId that is actively bound to the caller's own organization", async () => {
    testDb = createTestDatabase()
    const { organizationId, serverId } = seedOrganizationWithBoundServer(
      testDb.db
    )
    const project = projects.createProject(
      organizationId,
      { name: 'Fall 2026' },
      testDb.db
    )

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(project.id, { discordServerId: serverId }),
      { organizationId, db: testDb.db }
    )

    expect(course.discordServerId).toBe(serverId)
  })

  // TEN-5: a server id belonging to a *different* organization is refused
  // as not-found (`ActionRefusedError`), the same way a foreign `projectId`
  // is — never surfaced as "that server belongs to someone else."
  it('refuses a discordServerId that belongs to a different organization, as not-found', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const other = seedOrganizationWithBoundServer(testDb.db, 'Other Org')

    const attempt = dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { discordServerId: other.serverId }),
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionRefusedError)
    expect(courses.listCourses(organizationId, testDb.db)).toHaveLength(0)
  })

  // A removed binding is refused the same way — active bound is the only
  // acceptable state, matching `resolveCourseDiscordServer`'s own "removed"
  // treatment one layer down.
  it('refuses a discordServerId whose binding has been removed', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const installer = accounts.createAccount(
      organizationId,
      {
        email: `${crypto.randomUUID()}@example.edu`,
        displayName: 'Installer',
        role: 'owner',
      },
      testDb.db
    )
    const serverId = crypto.randomUUID()
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId, installedByAccountId: installer.id },
      testDb.db
    )
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )

    const attempt = dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { discordServerId: serverId }),
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionRefusedError)
  })
})

describe('courses.save (COST-8): a new course is approved automatically only when it is an administrator’s', () => {
  it('approves a course created by a platform administrator actor', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const admin = accounts.createAccount(
      organizationId,
      { email: 'admin@example.edu', displayName: 'Admin', role: 'instructor' },
      testDb.db
    )

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId),
      {
        organizationId,
        db: testDb.db,
        accountId: admin.id,
        isPlatformAdministratorEmail: (email) => email === admin.email,
      }
    )

    expect(course.aiApprovedAt).not.toBeNull()
    expect(course.aiApprovedByAccountId).toBeNull()
    // ADMIN-14 — approved on creation, so no support-address notification is
    // needed: this course never became pending in the first place.
    const queued = jobs.listJobsForOrganization(organizationId, 10, testDb.db)
    expect(
      queued.some((job) => job.kind === COURSE_APPROVAL_NOTIFY_PENDING_JOB_KIND)
    ).toBe(false)
  })

  it('leaves a course created by a non-administrator in a non-administrator-owned organization pending', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const instructor = accounts.createAccount(
      organizationId,
      {
        email: 'instructor@example.edu',
        displayName: 'Instructor',
        role: 'owner',
      },
      testDb.db
    )

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId),
      {
        organizationId,
        db: testDb.db,
        accountId: instructor.id,
        // No email here is an administrator's — the same "safe default"
        // `answer.ts`'s own `NO_ADMINISTRATOR` takes when nothing is wired.
        isPlatformAdministratorEmail: () => false,
      }
    )

    expect(course.aiApprovedAt).toBeNull()
    // ADMIN-14 — this course landed pending: `courses.save` must enqueue
    // one `courseApproval.notifyPending` job naming it, so the support
    // address hears about it (`docs/SPEC.md` §45).
    const queued = jobs.listJobsForOrganization(organizationId, 10, testDb.db)
    const notifyJob = queued.find(
      (job) => job.kind === COURSE_APPROVAL_NOTIFY_PENDING_JOB_KIND
    )
    expect(notifyJob).toBeDefined()
    expect(JSON.parse(notifyJob?.payload ?? '{}')).toMatchObject({
      courseId: course.id,
    })
  })

  it('approves a course landing in an organization a platform administrator owns, even when the actor creating it is not one', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const owner = accounts.createAccount(
      organizationId,
      { email: 'owner@example.edu', displayName: 'Owner', role: 'owner' },
      testDb.db
    )
    const assistant = accounts.createAccount(
      organizationId,
      { email: 'assistant@example.edu', displayName: 'TA', role: 'assistant' },
      testDb.db
    )

    const course = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId),
      {
        organizationId,
        db: testDb.db,
        accountId: assistant.id,
        isPlatformAdministratorEmail: (email) => email === owner.email,
      }
    )

    expect(course.aiApprovedAt).not.toBeNull()
  })

  it('never accepts an approval field on courses.save — the input schema does not declare one', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    const attempt = dispatch(
      saveCourseAction,
      { ...courseSaveInput(projectId), aiApprovedAt: Date.now() },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionInputError)
  })

  it('does not auto-approve on an update, even when the actor is a platform administrator', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const admin = accounts.createAccount(
      organizationId,
      { email: 'admin@example.edu', displayName: 'Admin', role: 'instructor' },
      testDb.db
    )
    // Created with no administrator predicate wired — stays pending.
    const created = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId),
      { organizationId, db: testDb.db }
    )
    expect(created.aiApprovedAt).toBeNull()

    const updated = await dispatch(
      saveCourseAction,
      courseSaveInput(projectId, { id: created.id, title: 'Renamed' }),
      {
        organizationId,
        db: testDb.db,
        accountId: admin.id,
        isPlatformAdministratorEmail: (email) => email === admin.email,
      }
    )

    expect(updated.aiApprovedAt).toBeNull()
  })
})

describe('courses.updateSettings (ACT-7)', () => {
  // The central test of this requirement: a settings-only change must never
  // replace a course's categories or channels — this must fail if
  // `updateSettingsCourseAction` were implemented by delegating to
  // `courses.save`'s own `execute` (or `updateCourse`'s replace path)
  // instead of `courses.updateCourseSettings`.
  it('changes a setting, leaving categories and channels byte-for-byte untouched', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        categories: [
          {
            name: 'Web Design - GLOBAL',
            channels: [{ name: 'chat', adminsOnly: false }],
          },
        ],
      }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, title: 'Web Design II' },
      { organizationId, db: testDb.db }
    )

    expect(updated.title).toBe('Web Design II')
    expect(updated.categories).toEqual(created.course.categories)
  })

  it('omitting a field keeps its stored value', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        model: 'gpt-5',
        vectorStoreId: 'vs-1',
        maxRequestsPerDay: 50,
      }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, title: 'Web Design II' },
      { organizationId, db: testDb.db }
    )

    expect(updated.title).toBe('Web Design II')
    expect(updated.model).toBe('gpt-5')
    expect(updated.vectorStoreId).toBe('vs-1')
    expect(updated.maxRequestsPerDay).toBe(50)
  })

  it('an explicit null clears a previously set nullable field', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, { model: 'gpt-5', maxRequestsPerDay: 50 }),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, model: null, maxRequestsPerDay: null },
      { organizationId, db: testDb.db }
    )

    expect(updated.model).toBeNull()
    expect(updated.maxRequestsPerDay).toBeNull()
  })

  // `projectId`, `categories`, `instructions` and `promptId` are not on this
  // action's schema at all — `z.strictObject` refuses any of them outright,
  // the same "not silently stripped" reasoning `saveInputSchema`'s own
  // comment gives.
  it.each(['projectId', 'categories', 'instructions', 'promptId'])(
    'refuses an explicit %s field outright, not silently stripping it',
    async (field) => {
      testDb = createTestDatabase()
      const { organizationId, projectId } = seedOrganizationWithProject(
        testDb.db
      )
      const created = courses.createCourse(
        organizationId,
        courseSaveInput(projectId),
        testDb.db
      )
      if (!created.ok) throw new Error('setup failed: unexpected conflict')

      const attempt = dispatch(
        updateSettingsCourseAction,
        { id: created.course.id, [field]: 'anything' },
        { organizationId, db: testDb.db }
      )

      await expect(attempt).rejects.toThrow(ActionInputError)
    }
  )

  it('refuses an id belonging to another organization (ACT-2)', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    const otherOrgId = crypto.randomUUID()

    const attempt = dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, title: 'Hijacked' },
      { organizationId: otherOrgId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionRefusedError)
  })

  // TEN-9 — reuses `courses.save`'s own policy check.
  it("accepts a discordServerId that is actively bound to the caller's own organization", async () => {
    testDb = createTestDatabase()
    const { organizationId, serverId } = seedOrganizationWithBoundServer(
      testDb.db
    )
    const project = projects.createProject(
      organizationId,
      { name: 'Fall 2026' },
      testDb.db
    )
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(project.id),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const updated = await dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, discordServerId: serverId },
      { organizationId, db: testDb.db }
    )

    expect(updated.discordServerId).toBe(serverId)
  })

  // TEN-5 — a server id belonging to a different organization is refused as
  // not-found, the same way `courses.save`'s own policy refuses one.
  it('refuses a discordServerId that belongs to a different organization, as not-found', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    const other = seedOrganizationWithBoundServer(testDb.db, 'Other Org')

    const attempt = dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, discordServerId: other.serverId },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionRefusedError)
  })

  // COST-8 — no course owner can set approval through any action; the input
  // schema simply does not declare the field (`courses.ts`'s own
  // `updateSettingsInputSchema`, `z.strictObject`), the same enforcement
  // `courses.save`'s own identical test already gives.
  it('never accepts an approval field — the input schema does not declare one', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const attempt = dispatch(
      updateSettingsCourseAction,
      { id: created.course.id, aiApprovedAt: Date.now() },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionInputError)
  })
})

describe('courses.enable / courses.disable', () => {
  // `listRoutableCourses` (`repos/courses.ts`) reports a disabled course's
  // own `enabled` flag rather than excluding it — filtering it out of what
  // actually routes is `packages/core`'s `routeMessage` job (CORE-2), not
  // this repo's — so the flag itself, not routable count, is what these
  // actions are checked against.
  it('disabling then enabling a course through the action toggles its enabled flag', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const disabled = await dispatch(
      disableCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )
    expect(disabled).toEqual({ disabled: true })
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)?.enabled
    ).toBe(false)

    const enabled = await dispatch(
      enableCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )
    expect(enabled).toEqual({ enabled: true })
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)?.enabled
    ).toBe(true)
  })

  // Finding 4 (rework pass): enabling an already-enabled course used to
  // report `{ enabled: false }` (rows-changed, `0`) while the course stayed
  // enabled the whole time — a caller would reasonably read that as "the
  // write failed."
  it('enabling an already-enabled course still reports it as enabled', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const result = await dispatch(
      enableCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )

    expect(result).toEqual({ enabled: true })
  })

  it('disabling an already-disabled course still reports it as disabled', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    await dispatch(
      disableCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )

    const result = await dispatch(
      disableCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )

    expect(result).toEqual({ disabled: true })
  })

  // Finding 6 (rework pass): `enableCourse` (`repos/courses.ts`) re-runs
  // PROJ-3's check specifically because a course disabled while another
  // course took its names, then re-enabled, would otherwise produce two
  // enabled courses sharing a role name — exercised by no test before this
  // one.
  it('refuses to enable a course whose role name was reused while it was disabled', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const courseA = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        title: 'Course A',
        adminsRole: 'admins-shared',
        studentsRole: 'students-a',
        categories: [{ name: 'A-cat', channels: [] }],
      }),
      testDb.db
    )
    if (!courseA.ok) throw new Error('setup failed: unexpected conflict')

    await dispatch(
      disableCourseAction,
      { courseId: courseA.course.id },
      { organizationId, db: testDb.db }
    )

    // Free while Course A is disabled — Course B can take the same admin
    // role.
    const courseB = courses.createCourse(
      organizationId,
      courseSaveInput(projectId, {
        title: 'Course B',
        adminsRole: 'admins-shared',
        studentsRole: 'students-b',
        categories: [{ name: 'B-cat', channels: [] }],
      }),
      testDb.db
    )
    if (!courseB.ok) throw new Error('setup failed: unexpected conflict')

    const attempt = dispatch(
      enableCourseAction,
      { courseId: courseA.course.id },
      { organizationId, db: testDb.db }
    )

    await expect(attempt).rejects.toThrow(ActionConflictError)
    // Left disabled — the conflicting write never happened.
    expect(
      courses.getCourse(organizationId, courseA.course.id, testDb.db)?.enabled
    ).toBe(false)
  })
})

describe('courses.previewDelete / courses.delete (PROJ-8)', () => {
  it('previews, then deletes, a course — the row is gone afterward and the preview matches what was removed', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const owner = accounts.createAccount(
      organizationId,
      {
        email: `${organizationId}@example.edu`,
        displayName: 'Owner',
        role: 'owner',
      },
      testDb.db
    )
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const preview = await dispatch(
      previewDeleteCourseAction,
      { courseId: created.course.id },
      { organizationId, db: testDb.db }
    )
    expect(preview).toMatchObject({ courseId: created.course.id })
    // A preview reads, it does not delete.
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)
    ).toBeDefined()

    const result = await dispatch(
      deleteCourseAction,
      { courseId: created.course.id },
      { organizationId, accountId: owner.id, db: testDb.db }
    )
    // `discord` (SRV-15) is the preview's own: what else could be asked for.
    const counts: Record<string, unknown> = { ...preview }
    delete counts.discord
    expect(result).toMatchObject(counts)
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)
    ).toBeUndefined()
  })

  it('enqueues a bytes-cleanup job naming the attachment ids the deleted course owned', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const owner = accounts.createAccount(
      organizationId,
      {
        email: `${organizationId}@example.edu`,
        displayName: 'Owner',
        role: 'owner',
      },
      testDb.db
    )
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')
    const attachment = courseAttachments.createPendingAttachment(
      organizationId,
      {
        courseId: created.course.id,
        filename: 'syllabus.pdf',
        contentType: 'application/pdf',
        sizeBytes: 1,
      },
      testDb.db
    )

    await dispatch(
      deleteCourseAction,
      { courseId: created.course.id },
      { organizationId, accountId: owner.id, db: testDb.db }
    )

    const queued = jobs.listJobsForOrganization(organizationId, 10, testDb.db)
    const cleanupJob = queued.find(
      (job) => job.kind === 'contentDeletions.removeBytes'
    )
    expect(cleanupJob).toBeDefined()
    expect(JSON.parse(cleanupJob?.payload ?? '{}')).toMatchObject({
      courses: [
        {
          courseId: created.course.id,
          attachments: [{ attachmentId: attachment.id, providerFileId: null }],
          exportIds: [],
        },
      ],
    })
  })

  it('refuses to delete a course with no authenticated caller (no accountId)', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    await expect(
      dispatch(
        deleteCourseAction,
        { courseId: created.course.id },
        { organizationId, db: testDb.db }
      )
    ).rejects.toThrow(ActionRefusedError)
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)
    ).toBeDefined()
  })
})

describe('projects.previewDelete / projects.delete (PROJ-9)', () => {
  it('previews, then deletes, a project and every course in it', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const owner = accounts.createAccount(
      organizationId,
      {
        email: `${organizationId}@example.edu`,
        displayName: 'Owner',
        role: 'owner',
      },
      testDb.db
    )
    const created = courses.createCourse(
      organizationId,
      courseSaveInput(projectId),
      testDb.db
    )
    if (!created.ok) throw new Error('setup failed: unexpected conflict')

    const preview = await dispatch(
      previewDeleteProjectAction,
      { projectId },
      { organizationId, db: testDb.db }
    )
    expect(preview).toMatchObject({ projectId, courses: 1 })
    expect(
      projects.getProject(organizationId, projectId, testDb.db)
    ).toBeDefined()

    const result = await dispatch(
      deleteProjectAction,
      { projectId },
      { organizationId, accountId: owner.id, db: testDb.db }
    )
    expect(result).toMatchObject(preview as object)
    expect(
      projects.getProject(organizationId, projectId, testDb.db)
    ).toBeUndefined()
    expect(
      courses.getCourse(organizationId, created.course.id, testDb.db)
    ).toBeUndefined()
  })

  it('refuses to delete a project with no authenticated caller (no accountId)', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)

    await expect(
      dispatch(
        deleteProjectAction,
        { projectId },
        { organizationId, db: testDb.db }
      )
    ).rejects.toThrow(ActionRefusedError)
    expect(
      projects.getProject(organizationId, projectId, testDb.db)
    ).toBeDefined()
  })
})
