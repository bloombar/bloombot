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
  return [course.pendingAdminsRoles, course.pendingStudentsRoles]
}

describe.each<Path>(['save', 'settings'])('pending roles by %s', (path) => {
  it('starts with none, and remembers each changed role on its own', () => {
    const id = seed()
    expect(pending(id)).toEqual([null, null])

    const saved = change(path, id, { adminsRole: 'Tutors' })

    expect(saved.pendingAdminsRoles).toEqual(['Staff'])
    expect(pending(id)).toEqual([['Staff'], null])
    change(path, id, { studentsRole: 'Cohort' })
    expect(pending(id)).toEqual([['Staff'], ['Pupils']])
  })

  it('keeps the first name over a second change, and clears on changing back', () => {
    const id = seed()
    change(path, id, { adminsRole: 'Tutors' })
    change(path, id, { adminsRole: 'Mentors' })
    expect(pending(id)).toEqual([['Staff'], null])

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
    expect(pending(id)).toEqual([null, ['Pupils']])
    change(path, id, { studentsRole: 'Cohort' })
    expect(pending(id)).toEqual([null, ['Pupils']])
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
    expect(pending(id)).toEqual([['Staff'], null])
  })
})

/** What a sync records just before it first writes for the admins role. */
function begin(courseId: string): void {
  const course = courses.getCourse(organizationId, courseId, testDb.db)!
  expect(
    courses.markRoleTransferBegun(
      organizationId,
      courseId,
      'admins',
      { pending: course.pendingAdminsRoles!, current: course.adminsRole },
      testDb.db
    )
  ).toBe(true)
}

const admins = (courseId: string) => pending(courseId)[0]

describe.each<Path>(['save', 'settings'])(
  'roles a sync had begun to give access to, by %s',
  (path) => {
    const to = (id: string, adminsRole: string | null) =>
      change(path, id, { adminsRole })

    it('never counts a name no transfer began for', () => {
      const id = seed()
      to(id, 'B')
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff'])
      to(id, 'staff')
      expect(admins(id)).toBeNull()
    })

    it('remembers it too once the role moves on', () => {
      const id = seed()
      to(id, 'B')
      begin(id)
      // Nothing changes until the role does.
      expect(admins(id)).toEqual(['Staff'])
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff', 'B'])
      // No transfer to C began.
      to(id, 'D')
      expect(admins(id)).toEqual(['Staff', 'B'])
    })

    it('leaves it to be moved back on changing back', () => {
      const id = seed()
      to(id, 'B')
      begin(id)
      to(id, 'staff')
      expect(admins(id)).toEqual(['B'])
      // Staff still has whatever was never moved, so it is remembered again.
      to(id, 'C')
      expect(admins(id)).toEqual(['B', 'staff'])
    })

    it('holds for any number of changes', () => {
      const id = seed()
      to(id, 'B')
      begin(id)
      to(id, 'C')
      begin(id)
      to(id, 'D')
      expect(admins(id)).toEqual(['Staff', 'B', 'C'])
      to(id, 'b')
      expect(admins(id)).toEqual(['Staff', 'C'])
      to(id, 'E')
      expect(admins(id)).toEqual(['Staff', 'C', 'b'])
    })

    it('keeps them while the role is cleared', () => {
      const id = seed()
      to(id, 'B')
      begin(id)
      to(id, null)
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff', 'B'])
    })

    it('forgets all of it on a change of Discord server', () => {
      bind('guild-1')
      bind('guild-2')
      const id = seed({ discordServerId: 'guild-1' })
      to(id, 'B')
      begin(id)
      change(path, id, { discordServerId: 'guild-2' })
      expect(admins(id)).toBeNull()
      to(id, 'C')
      to(id, 'D')
      expect(admins(id)).toEqual(['B'])
    })
  }
)

describe('markRoleTransferBegun and clearPendingRole', () => {
  const read = (current: string | null) => ({ pending: ['Staff'], current })
  const mark = (courseId: string, current: string | null, org?: string) =>
    courses.markRoleTransferBegun(
      org ?? organizationId,
      courseId,
      'admins',
      read(current),
      testDb.db
    )
  const clear = (courseId: string, current: string | null, org?: string) =>
    courses.clearPendingRole(
      org ?? organizationId,
      courseId,
      'admins',
      read(current),
      testDb.db
    )

  it.each([
    ['mark', mark],
    ['clear', clear],
  ])('%s only while both names are the ones read', (_name, act) => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })

    expect(act(id, 'Mentors')).toBe(false)
    expect(act(id, null)).toBe(false)
    expect(act(id, 'Tutors', randomUUID())).toBe(false)
    expect(courses.getCourse(organizationId, id, testDb.db)).toMatchObject({
      pendingAdminsRoles: ['Staff'],
      adminsRoleTransferBegun: false,
    })
    expect(act(id, 'Tutors')).toBe(true)
  })

  it.each([
    ['mark', courses.markRoleTransferBegun],
    ['clear', courses.clearPendingRole],
  ])('%s only while the remembered names are the ones read', (_name, act) => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })

    expect(
      act(
        organizationId,
        id,
        'admins',
        { pending: ['Staff', 'Other'], current: 'Tutors' },
        testDb.db
      )
    ).toBe(false)
    expect(admins(id)).toEqual(['Staff'])
  })

  it('a cleared change leaves nothing begun', () => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })
    mark(id, 'Tutors')

    clear(id, 'Tutors')

    expect(courses.getCourse(organizationId, id, testDb.db)).toMatchObject({
      pendingAdminsRoles: null,
      adminsRoleTransferBegun: false,
    })
  })
})
