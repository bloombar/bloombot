/**
 * SRV-19: a course keeps the Discord ids of its roles beside their names, and
 * takes a role's new name when a job finds it renamed.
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

const bind = (serverId: string) =>
  discordServers.claimDiscordServerBinding(
    organizationId,
    { serverId, installedByAccountId: accountId },
    testDb.db
  )

const input = (
  overrides: Partial<courses.NewCourse> = {}
): courses.NewCourse => ({
  projectId,
  title: 'Web',
  enabled: true,
  adminsRole: 'Staff',
  studentsRole: 'Pupils',
  categories: [],
  ...overrides,
})

function create(overrides: Partial<courses.NewCourse> = {}): string {
  const result = courses.createCourse(
    organizationId,
    input(overrides),
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course.id
}

const read = (id: string) => courses.getCourse(organizationId, id, testDb.db)!
const ids = (id: string) => courses.getRoleIds(organizationId, id, testDb.db)!

/** What a job records before it gives a role access. */
function use(id: string, role: 'admins' | 'students', roleId: string): void {
  const course = read(id)
  const name = role === 'admins' ? course.adminsRole : course.studentsRole
  expect(
    courses.markRoleUsed(
      organizationId,
      id,
      role,
      { name: name!, discordServerId: course.discordServerId, roleId },
      testDb.db
    )
  ).toBe(true)
}

/** A course whose two roles a job has used, as ids `a1` and `s1`. */
function used(overrides: Partial<courses.NewCourse> = {}): string {
  const id = create(overrides)
  use(id, 'admins', 'a1')
  use(id, 'students', 's1')
  return id
}

function save(id: string, overrides: Partial<courses.NewCourse>) {
  const { adminsRole, studentsRole, enabled, title, discordServerId } = read(id)
  const result = courses.updateCourse(
    organizationId,
    id,
    input({
      adminsRole,
      studentsRole,
      enabled,
      title,
      discordServerId,
      ...overrides,
    }),
    testDb.db
  )
  if (!result?.ok) throw new Error(JSON.stringify(result))
}

const adopt = (
  id: string,
  renames: courses.RoleRename[],
  discordServerId: string | null = null
) =>
  courses.adoptRoleNames(
    organizationId,
    id,
    { discordServerId, renames },
    testDb.db
  )

const staff = (to: string): courses.RoleRename => ({
  role: 'admins',
  id: 'a1',
  from: 'Staff',
  to,
})

describe('the role ids', () => {
  it('are on no read of a course', () => {
    const id = used()
    expect(ids(id)).toMatchObject({ admins: 'a1', students: 's1' })
    for (const course of [
      read(id),
      ...courses.listCourses(organizationId, testDb.db),
    ]) {
      expect(course).not.toHaveProperty('adminsRoleId')
      expect(course).not.toHaveProperty('studentsRoleId')
    }
  })

  it('are none of another organization’s to read or change', () => {
    const id = used()
    expect(courses.getRoleIds(randomUUID(), id, testDb.db)).toBeUndefined()
    expect(
      courses.adoptRoleNames(
        randomUUID(),
        id,
        { discordServerId: null, renames: [staff('Crew')] },
        testDb.db
      )
    ).toEqual({ ok: false, reason: 'changed' })
    expect(read(id).adminsRole).toBe('Staff')
  })

  it('stay through a save that keeps the name, or changes only its case', () => {
    const id = used()
    save(id, { title: 'Renamed', adminsRole: 'STAFF ' })
    expect(ids(id)).toMatchObject({ admins: 'a1', students: 's1' })
  })

  it('are forgotten by a save that changes the name', () => {
    const id = used()
    save(id, { adminsRole: 'Crew' })
    expect(ids(id)).toMatchObject({ admins: null, students: 's1' })
    courses.updateCourseSettings(
      organizationId,
      id,
      {
        title: 'Web',
        enabled: true,
        adminsRole: 'Crew',
        studentsRole: null,
        model: null,
        vectorStoreId: null,
        maxRequestsPerDay: null,
        conversationScope: 'course',
        selfEnrolFromDiscord: false,
        answerUnenrolled: true,
        discordServerId: null,
        discordEnabled: true,
      },
      testDb.db
    )
    expect(ids(id)).toMatchObject({ admins: null, students: null })
  })

  it('are forgotten by a change of server, not by naming the same one', () => {
    bind('g1')
    const id = used()
    save(id, { discordServerId: 'g1' })
    expect(ids(id)).toMatchObject({ admins: 'a1', students: 's1' })
    bind('g2')
    save(id, { discordServerId: 'g2' })
    expect(ids(id)).toMatchObject({ admins: null, students: null })
  })

  it('are forgotten when Discord is turned off', () => {
    const id = used()
    save(id, { discordEnabled: false })
    expect(ids(id)).toMatchObject({ admins: null, students: null })
  })
})

describe('adoptRoleNames', () => {
  it('takes the new names without that being a change of role', () => {
    const id = used()
    expect(
      adopt(id, [
        staff('Crew'),
        { role: 'students', id: 's1', from: 'Pupils', to: 'Cohort' },
      ])
    ).toMatchObject({ ok: true })
    expect(read(id)).toMatchObject({
      adminsRole: 'Crew',
      studentsRole: 'Cohort',
      adminsRoleUsed: true,
      pendingAdminsRoles: null,
      pendingStudentsRoles: null,
    })
    expect(ids(id)).toMatchObject({ admins: 'a1', students: 's1' })
  })

  it('leaves a change already waiting as it is', () => {
    const id = used()
    save(id, { adminsRole: 'Tutors' })
    use(id, 'admins', 'a2')
    adopt(id, [{ role: 'admins', id: 'a2', from: 'Tutors', to: 'Crew' }])
    expect(read(id).pendingAdminsRoles).toEqual(['Staff'])
  })

  it('counts a return to a waiting name as a save does', () => {
    const id = used()
    save(id, { adminsRole: 'Tutors' })
    use(id, 'admins', 'a2')
    adopt(id, [{ role: 'admins', id: 'a2', from: 'Tutors', to: 'staff' }])
    expect(read(id)).toMatchObject({
      adminsRole: 'staff',
      pendingAdminsRoles: null,
      adminsRoleUsed: true,
    })
  })

  it('writes nothing once a name, id or server is not the one read', () => {
    const id = used()
    for (const rename of [
      { ...staff('Crew'), from: 'Tutors' },
      { ...staff('Crew'), id: 'other' },
    ]) {
      expect(adopt(id, [rename])).toEqual({ ok: false, reason: 'changed' })
    }
    expect(adopt(id, [staff('Crew')], 'g9')).toEqual({
      ok: false,
      reason: 'changed',
    })
    expect(read(id).adminsRole).toBe('Staff')
  })

  it('refuses the name of the course’s other role, storing neither', () => {
    const id = used()
    expect(adopt(id, [staff('pupils')])).toMatchObject({
      ok: false,
      reason: 'refused',
      conflict: { field: 'studentsRole' },
    })
    expect(read(id).adminsRole).toBe('Staff')
  })

  it('refuses another course’s role name, unless the course is disabled', () => {
    create({ title: 'Other', adminsRole: 'Crew', studentsRole: null })
    const id = used()
    expect(adopt(id, [staff('crew')])).toMatchObject({
      ok: false,
      reason: 'refused',
      conflict: { conflictingCourseTitle: 'Other' },
    })
    courses.disableCourse(organizationId, id, testDb.db)
    expect(adopt(id, [staff('crew')])).toMatchObject({ ok: true })
  })

  it('refuses a name the other role had while that change waits', () => {
    const id = used()
    save(id, { studentsRole: 'Cohort' })
    expect(adopt(id, [staff('Pupils')])).toMatchObject({
      ok: false,
      reason: 'refused',
    })
  })
})

describe('the ids a role has been used with', () => {
  const usedBy = (id: string) => {
    const { usedAdmins, usedStudents } = ids(id)
    return { usedAdmins, usedStudents }
  }
  const clear = (
    id: string,
    role: 'admins' | 'students',
    mayForget: (roleId: string) => boolean = () => true
  ) => {
    const course = read(id)
    return courses.clearPendingRole(
      organizationId,
      id,
      role,
      role === 'admins'
        ? { pending: course.pendingAdminsRoles!, current: course.adminsRole }
        : {
            pending: course.pendingStudentsRoles!,
            current: course.studentsRole,
          },
      mayForget,
      testDb.db
    )
  }

  it('keeps an applied change’s ids the caller cannot vouch for', () => {
    const id = used()
    save(id, { studentsRole: 'Cohort' })
    use(id, 'students', 's2')
    clear(id, 'students', (roleId) => roleId !== 's1')
    expect(usedBy(id).usedStudents).toEqual(['s1', 's2'])
  })

  it('are all kept through changes in a row, clearing and a return', () => {
    const id = used()
    save(id, { studentsRole: 'Cohort' })
    use(id, 'students', 's2')
    save(id, { studentsRole: null })
    save(id, { studentsRole: 'Pupils' })
    expect(usedBy(id)).toEqual({
      usedAdmins: ['a1'],
      usedStudents: ['s1', 's2'],
    })
  })

  it('cannot be recorded for the other role', () => {
    const id = used()
    save(id, { studentsRole: 'Cohort' })
    expect(
      courses.markRoleUsed(
        organizationId,
        id,
        'admins',
        { name: 'Staff', discordServerId: null, roleId: 's1' },
        testDb.db
      )
    ).toBe(false)
    expect(ids(id).admins).toBe('a1')
  })

  it('or adopted for it', () => {
    const id = create()
    use(id, 'students', 's1')
    save(id, { studentsRole: 'Cohort' })
    use(id, 'admins', 'a1')
    // As if an id got there before this check existed.
    testDb.db.$client
      .prepare('update courses set admins_role_id = ? where id = ?')
      .run('s1', id)
    expect(adopt(id, [{ ...staff('Crew'), id: 's1' }])).toMatchObject({
      ok: false,
      reason: 'refused',
    })
  })

  it('are forgotten once a change has been applied to a new role', () => {
    const id = used()
    save(id, { studentsRole: 'Cohort' })
    use(id, 'students', 's2')
    expect(clear(id, 'students')).toBe(true)
    expect(usedBy(id)).toEqual({ usedAdmins: ['a1'], usedStudents: ['s2'] })
  })

  it('are kept when a change is settled with no new role', () => {
    const id = used()
    save(id, { studentsRole: null })
    expect(clear(id, 'students', () => false)).toBe(true)
    expect(usedBy(id).usedStudents).toEqual(['s1'])
  })

  it('are forgotten with a change of server, and by Discord off and on', () => {
    bind('g1')
    const id = used()
    save(id, { discordEnabled: false })
    expect(usedBy(id)).toEqual({ usedAdmins: [], usedStudents: [] })
  })
})
