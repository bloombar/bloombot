/**
 * SRV-17: a save that changes a course's admins or students role remembers the
 * name it had, until a Discord sync has moved that role's channel access.
 */

import { randomUUID } from 'node:crypto'

import {
  accounts,
  courses,
  discordServers,
  organizations,
  projects,
} from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let projectId: string
let accountId: string

beforeEach(() => {
  testDb = createTestDatabase()
  organizationId = randomUUID()
  organizations.createOrganization(
    organizationId,
    { name: 'Org', isPersonal: false },
    testDb.db
  )
  accountId = accounts.createAccount(
    organizationId,
    { email: 'a@example.edu', displayName: 'A', role: 'owner' },
    testDb.db
  ).id
  projectId = projects.createProject(
    organizationId,
    { name: 'Fall' },
    testDb.db
  ).id
})

afterEach(() => {
  testDb.cleanup()
})

function bind(serverId: string): void {
  discordServers.claimDiscordServerBinding(
    organizationId,
    { serverId, installedByAccountId: accountId },
    testDb.db
  )
}

const base = (
  overrides: Partial<courses.NewCourse> = {}
): courses.NewCourse => ({
  projectId,
  title: 'Web',
  enabled: false,
  adminsRole: 'Staff',
  studentsRole: 'Pupils',
  categories: [],
  ...overrides,
})

function seed(overrides: Partial<courses.NewCourse> = {}): string {
  const result = courses.createCourse(
    organizationId,
    base(overrides),
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course.id
}

type Path = 'save' | 'settings'

/** Changes the course through one of the two writers of an existing role. */
function change(
  path: Path,
  courseId: string,
  overrides: Partial<courses.NewCourse>
): courses.CourseWithCategories {
  const stored = courses.getCourse(organizationId, courseId, testDb.db)!
  const next = {
    projectId,
    title: stored.title,
    enabled: stored.enabled,
    adminsRole: stored.adminsRole,
    studentsRole: stored.studentsRole,
    discordEnabled: stored.discordEnabled,
    discordServerId: stored.discordServerId,
    categories: [],
    ...overrides,
  }
  const result =
    path === 'save'
      ? courses.updateCourse(organizationId, courseId, next, testDb.db)
      : courses.updateCourseSettings(
          organizationId,
          courseId,
          {
            ...next,
            model: null,
            vectorStoreId: null,
            maxRequestsPerDay: null,
            conversationScope: 'course',
            selfEnrolFromDiscord: false,
            answerUnenrolled: true,
          },
          testDb.db
        )
  if (!result?.ok) throw new Error('refused')
  return result.course
}

const pending = (courseId: string) => {
  const course = courses.getCourse(organizationId, courseId, testDb.db)!
  return [course.pendingAdminsRole, course.pendingStudentsRole]
}

describe.each<Path>(['save', 'settings'])('pending roles by %s', (path) => {
  it('starts with none, and remembers each changed role on its own', () => {
    const id = seed()
    expect(pending(id)).toEqual([null, null])

    const saved = change(path, id, { adminsRole: 'Tutors' })

    expect(saved.pendingAdminsRole).toBe('Staff')
    expect(pending(id)).toEqual(['Staff', null])
    change(path, id, { studentsRole: 'Cohort' })
    expect(pending(id)).toEqual(['Staff', 'Pupils'])
  })

  it('keeps the first name over a second change, and clears on changing back', () => {
    const id = seed()
    change(path, id, { adminsRole: 'Tutors' })
    change(path, id, { adminsRole: 'Mentors' })
    expect(pending(id)).toEqual(['Staff', null])

    // Back to it, as Discord compares names.
    change(path, id, { adminsRole: ' staff ' })
    expect(pending(id)).toEqual([null, null])
  })

  it('treats a change of case or surrounding space as no change', () => {
    const id = seed()
    change(path, id, { adminsRole: 'STAFF ', studentsRole: 'pupils' })
    expect(pending(id)).toEqual([null, null])
  })

  it('keeps the old name while the role is cleared, and after it is named again', () => {
    const id = seed()
    change(path, id, { studentsRole: null })
    expect(pending(id)).toEqual([null, 'Pupils'])
    change(path, id, { studentsRole: 'Cohort' })
    expect(pending(id)).toEqual([null, 'Pupils'])
  })

  it('remembers nothing for a role that had no name', () => {
    const id = seed({ adminsRole: null })
    change(path, id, { adminsRole: 'Tutors' })
    expect(pending(id)).toEqual([null, null])
  })

  it('clears them when the Discord server changes, or Discord is turned off', () => {
    bind('guild-1')
    bind('guild-2')
    const moved = seed({ discordServerId: 'guild-1' })
    change(path, moved, { adminsRole: 'Tutors' })
    change(path, moved, { discordServerId: 'guild-2' })
    expect(pending(moved)).toEqual([null, null])

    const off = seed({ title: 'Off', discordServerId: 'guild-1' })
    change(path, off, { adminsRole: 'Tutors' })
    change(path, off, { discordEnabled: false, discordServerId: null })
    expect(pending(off)).toEqual([null, null])
    change(path, off, { adminsRole: 'Mentors' })
    expect(pending(off)).toEqual([null, null])
  })

  it('keeps them when the only server is named where none was', () => {
    bind('guild-1')
    const id = seed()
    change(path, id, { adminsRole: 'Tutors' })
    change(path, id, { discordServerId: 'guild-1' })
    expect(pending(id)).toEqual(['Staff', null])
  })
})

describe('clearPendingRole', () => {
  const clear = (courseId: string, current: string | null, org?: string) =>
    courses.clearPendingRole(
      org ?? organizationId,
      courseId,
      'admins',
      { pending: 'Staff', current },
      testDb.db
    )

  it('clears only while both names are the ones read', () => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })

    expect(clear(id, 'Mentors')).toBe(false)
    expect(clear(id, null)).toBe(false)
    expect(clear(id, 'Tutors', randomUUID())).toBe(false)
    expect(pending(id)).toEqual(['Staff', null])
    expect(clear(id, 'Tutors')).toBe(true)
    expect(pending(id)).toEqual([null, null])
  })
})
