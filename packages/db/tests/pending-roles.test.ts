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

/** What a job records before it gives a role's current name access. */
function use(courseId: string, role: 'admins' | 'students' = 'admins'): void {
  const course = courses.getCourse(organizationId, courseId, testDb.db)!
  expect(
    courses.markRoleUsed(
      organizationId,
      courseId,
      role,
      {
        name: (role === 'admins' ? course.adminsRole : course.studentsRole)!,
        discordServerId: course.discordServerId,
      },
      testDb.db
    )
  ).toBe(true)
}

/** A course a sync has run for, unless `used` says not. */
function seed(overrides: Partial<courses.NewCourse> = {}, used = true): string {
  const result = courses.createCourse(
    organizationId,
    base(overrides),
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  const { id, adminsRole, studentsRole } = result.course
  if (used && adminsRole !== null) use(id, 'admins')
  if (used && studentsRole !== null) use(id, 'students')
  return id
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

const admins = (courseId: string) => pending(courseId)[0]

describe.each<Path>(['save', 'settings'])(
  'roles used on Discord, by %s',
  (path) => {
    const to = (id: string, adminsRole: string | null) =>
      change(path, id, { adminsRole })

    it('never counts a name that was not used', () => {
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
      use(id)
      // Nothing changes until the role does.
      expect(admins(id)).toEqual(['Staff'])
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff', 'B'])
      // C was never used.
      to(id, 'D')
      expect(admins(id)).toEqual(['Staff', 'B'])
    })

    it('leaves it to be moved back on changing back', () => {
      const id = seed()
      to(id, 'B')
      use(id)
      to(id, 'staff')
      expect(admins(id)).toEqual(['B'])
      // Staff still has whatever was never moved, so it is remembered again.
      to(id, 'C')
      expect(admins(id)).toEqual(['B', 'staff'])
    })

    it('holds for any number of changes', () => {
      const id = seed()
      to(id, 'B')
      use(id)
      to(id, 'C')
      use(id)
      to(id, 'D')
      expect(admins(id)).toEqual(['Staff', 'B', 'C'])
      to(id, 'b')
      expect(admins(id)).toEqual(['Staff', 'C'])
      to(id, 'E')
      expect(admins(id)).toEqual(['Staff', 'C', 'b'])
    })

    it('remembers nothing for a course no job has run for', () => {
      const id = seed({}, false)
      to(id, 'B')
      expect(admins(id)).toBeNull()
    })

    it('remembers a name returned to from the list', () => {
      const id = seed()
      to(id, 'B')
      to(id, 'Staff')
      expect(admins(id)).toBeNull()
      // It was used before, so moving on again remembers it.
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff'])
    })

    it('keeps them while the role is cleared', () => {
      const id = seed()
      to(id, 'B')
      use(id)
      to(id, null)
      to(id, 'C')
      expect(admins(id)).toEqual(['Staff', 'B'])
    })

    it('forgets all of it on a change of Discord server', () => {
      bind('guild-1')
      bind('guild-2')
      const id = seed({ discordServerId: 'guild-1' })
      to(id, 'B')
      use(id)
      change(path, id, { discordServerId: 'guild-2' })
      expect(admins(id)).toBeNull()
      to(id, 'C')
      expect(admins(id)).toBeNull()
      use(id)
      to(id, 'D')
      expect(admins(id)).toEqual(['C'])
    })
  }
)

describe('markRoleUsed', () => {
  const flag = (courseId: string) =>
    courses.getCourse(organizationId, courseId, testDb.db)!.adminsRoleUsed

  it.each([
    ['name', { name: 'Tutors', discordServerId: 'guild-1' }, undefined],
    ['server', { name: 'Staff', discordServerId: 'guild-2' }, undefined],
    ['unnamed server', { name: 'Staff', discordServerId: null }, undefined],
    [
      'organization',
      { name: 'Staff', discordServerId: 'guild-1' },
      randomUUID(),
    ],
  ])('writes nothing for another %s', (_case, read, org) => {
    bind('guild-1')
    const id = seed({ discordServerId: 'guild-1' }, false)

    expect(
      courses.markRoleUsed(org ?? organizationId, id, 'admins', read, testDb.db)
    ).toBe(false)
    expect(flag(id)).toBe(false)
  })

  it('is forgotten when the name changes, and by a new course', () => {
    const id = seed({}, false)
    expect(flag(id)).toBe(false)
    use(id)
    expect(flag(id)).toBe(true)

    change('save', id, { adminsRole: 'Tutors' })

    expect(flag(id)).toBe(false)
  })
})

describe('clearPendingRole', () => {
  const clear = (
    courseId: string,
    read: { pending: string[]; current: string | null },
    org = organizationId
  ) =>
    courses.clearPendingRole(
      org,
      courseId,
      'admins',
      read,
      () => true,
      testDb.db
    )

  it('clears only while the names are the ones read', () => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })
    const read = { pending: ['Staff'], current: 'Tutors' }

    expect(clear(id, { ...read, current: 'Mentors' })).toBe(false)
    expect(clear(id, { ...read, current: null })).toBe(false)
    expect(clear(id, { ...read, pending: ['Staff', 'Other'] })).toBe(false)
    expect(clear(id, read, randomUUID())).toBe(false)
    expect(admins(id)).toEqual(['Staff'])
    expect(clear(id, read)).toBe(true)
    expect(admins(id)).toBeNull()
  })

  it('leaves the current name used', () => {
    const id = seed()
    change('save', id, { adminsRole: 'Tutors' })
    use(id)

    clear(id, { pending: ['Staff'], current: 'Tutors' })

    expect(
      courses.getCourse(organizationId, id, testDb.db)!.adminsRoleUsed
    ).toBe(true)
  })
})
