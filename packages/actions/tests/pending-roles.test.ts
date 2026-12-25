/**
 * SRV-17: every action that changes an existing course's role remembers the
 * old name, and no copy of a course starts with one.
 */

import { accounts, courses } from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  duplicateProjectAction,
  exportCourseAction,
  getCourseAction,
  importCourseAction,
  saveCourseAction,
  updateSettingsCourseAction,
} from '../src/actions/index.js'
import { dispatch } from '../src/dispatch.js'
import { seedOrganizationWithProject } from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let projectId: string

beforeEach(() => {
  testDb = createTestDatabase()
  ;({ organizationId, projectId } = seedOrganizationWithProject(
    testDb.db,
    'Fall'
  ))
})

afterEach(() => {
  testDb.cleanup()
})

const context = () => ({ organizationId, db: testDb.db })

const input = (adminsRole: string) => ({
  projectId,
  title: 'Web',
  enabled: false,
  adminsRole,
  studentsRole: 'pupils',
  categories: [],
})

/** A new course a job has since given both roles access for. */
async function used() {
  const created = await dispatch(saveCourseAction, input('staff'), context())
  for (const [role, name] of [
    ['admins', 'staff'],
    ['students', 'pupils'],
  ] as const) {
    courses.markRoleUsed(
      organizationId,
      created.id,
      role,
      { name, discordServerId: created.discordServerId },
      testDb.db
    )
  }
  return created
}

async function changed() {
  const created = await used()
  await dispatch(
    saveCourseAction,
    { id: created.id, ...input('tutors') },
    context()
  )
  return created.id
}

const pendingAdmins = (courseId: string) =>
  courses.getCourse(organizationId, courseId, testDb.db)!.pendingAdminsRoles

describe('pending role changes', () => {
  it('are recorded by courses.save and reported by courses.get', async () => {
    const id = await changed()

    const read = await dispatch(getCourseAction, { courseId: id }, context())

    expect(read.pendingAdminsRoles).toEqual(['staff'])
    expect(read.pendingStudentsRoles).toBeNull()
  })

  it('are recorded by courses.updateSettings', async () => {
    const created = await used()

    await dispatch(
      updateSettingsCourseAction,
      { id: created.id, studentsRole: 'cohort' },
      context()
    )

    expect(
      courses.getCourse(organizationId, created.id, testDb.db)
    ).toMatchObject({
      pendingAdminsRoles: null,
      pendingStudentsRoles: ['pupils'],
    })
  })

  it('are not carried into a duplicated or imported course', async () => {
    const id = await changed()
    const account = accounts.createAccount(
      organizationId,
      { email: 'i@example.edu', displayName: 'I', role: 'owner' },
      testDb.db
    ).id

    const { project } = await dispatch(
      duplicateProjectAction,
      { projectId, name: 'Spring' },
      context()
    )
    const [copy] = courses.listCourses(organizationId, testDb.db, {
      projectId: project.id,
    })
    const exported = await dispatch(
      exportCourseAction,
      { courseId: id },
      context()
    )
    const imported = await dispatch(
      importCourseAction,
      { projectId, content: exported.content },
      { ...context(), accountId: account }
    )

    expect(pendingAdmins(copy!.id)).toBeNull()
    expect(pendingAdmins(imported.course.id)).toBeNull()
  })
})
