/**
 * SRV-18: recorded permissions belong to the row stored under a category name
 * and channel name, and only a sync's record or a new row sets them.
 */

import { randomUUID } from 'node:crypto'

import { courses, organizations, projects, type schema } from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let projectId: string

beforeEach(() => {
  testDb = createTestDatabase()
  organizationId = randomUUID()
  organizations.createOrganization(
    organizationId,
    { name: 'Org', isPersonal: false },
    testDb.db
  )
  projectId = projects.createProject(
    organizationId,
    { name: 'Fall' },
    testDb.db
  ).id
})

afterEach(() => {
  testDb.cleanup()
})

const readOnly: schema.StoredPermissions = {
  students: { allow: ['view_channel'], deny: ['send_messages'] },
  members: 1,
}
const other: schema.StoredPermissions = {
  students: { allow: [], deny: ['add_reactions'] },
}

const input = (categories: courses.NewCourseCategory[]) => ({
  projectId,
  title: 'Web',
  enabled: false,
  adminsRole: null,
  studentsRole: null,
  categories,
})

function seed(): courses.CourseWithCategories {
  const result = courses.createCourse(
    organizationId,
    input([
      {
        name: 'Web',
        permissions: readOnly,
        channels: [{ name: 'news', adminsOnly: false, permissions: readOnly }],
      },
    ]),
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

const read = (id: string) => courses.getCourse(organizationId, id, testDb.db)!

function save(id: string, categories: courses.NewCourseCategory[]) {
  const result = courses.updateCourse(
    organizationId,
    id,
    input(categories),
    testDb.db
  )
  if (!result?.ok) throw new Error('save refused')
  return result.course
}

describe('a partial channel record under its category (SRV-18)', () => {
  const view = { allow: ['view_channel'], deny: [] }
  const hidden = { allow: [], deny: ['view_channel'] }
  const noPosting = { allow: [], deny: ['send_messages'] }
  const stored = (adminsOnly: boolean, category: schema.StoredPermissions) => {
    const result = courses.createCourse(
      organizationId,
      input([
        {
          name: 'Web',
          permissions: category,
          channels: [
            {
              name: 'news',
              adminsOnly,
              permissions: { admins: noPosting, students: noPosting },
            },
          ],
        },
      ]),
      testDb.db
    )
    if (!result.ok) throw new Error(result.conflict.message)
    return result.course.categories[0]?.channels[0]?.permissions
  }

  it('takes the category’s view deny where its own entry says nothing of viewing', () => {
    expect(stored(false, { everyone: view, students: hidden })).toEqual({
      everyone: view,
      admins: noPosting,
      students: { allow: [], deny: ['send_messages', 'view_channel'] },
    })
  })

  it('leaves an admins-only channel’s record as it is', () => {
    expect(stored(true, { everyone: view, students: hidden })).toEqual({
      admins: noPosting,
      students: noPosting,
    })
  })
})

describe('recorded permissions on a whole-list save', () => {
  it('keeps them for the same row when the save omits them or says otherwise', () => {
    const course = seed()
    for (const permissions of [undefined, other, null]) {
      const saved = save(course.id, [
        {
          name: 'web',
          permissions,
          channels: [{ name: 'News', adminsOnly: false, permissions }],
        },
      ])
      expect(saved.categories[0]?.permissions).toEqual(readOnly)
      expect(saved.categories[0]?.channels[0]?.permissions).toEqual(readOnly)
    }
  })

  it('never moves them to another row', () => {
    const course = seed()
    const saved = save(course.id, [
      {
        name: 'Web 2',
        channels: [{ name: 'news', adminsOnly: false }],
      },
      {
        name: 'Web',
        channels: [{ name: 'updates', adminsOnly: false }],
      },
    ])
    expect(saved.categories[0]?.permissions).toBeNull()
    expect(saved.categories[0]?.channels[0]?.permissions).toBeNull()
    expect(saved.categories[1]?.channels[0]?.permissions).toBeNull()
  })

  it('takes what the save carries for a new row, and clears a changed admins-only channel', () => {
    const course = seed()
    const saved = save(course.id, [
      {
        name: 'Web',
        channels: [
          { name: 'news', adminsOnly: true, permissions: readOnly },
          { name: 'labs', adminsOnly: false, permissions: other },
          {
            name: 'team',
            adminsOnly: false,
            private: true,
            permissions: other,
          },
        ],
      },
    ])
    expect(saved.categories[0]?.channels.map((c) => c.permissions)).toEqual([
      null,
      other,
      null,
    ])
  })

  it('keeps them through renames by row id, and clears them on a changed admins-only flag', () => {
    const course = seed()
    const category = course.categories[0]!
    const channel = category.channels[0]!
    courses.renameCourseCategory(
      organizationId,
      category.id,
      'Renamed',
      testDb.db
    )
    courses.updateCourseChannel(
      organizationId,
      channel.id,
      { name: 'updates', adminsOnly: false },
      testDb.db
    )
    expect(read(course.id).categories[0]?.permissions).toEqual(readOnly)
    expect(read(course.id).categories[0]?.channels[0]?.permissions).toEqual(
      readOnly
    )

    const changed = courses.updateCourseChannel(
      organizationId,
      channel.id,
      { adminsOnly: true },
      testDb.db
    )
    expect(changed?.permissions).toBeNull()
  })
})

describe('recordCoursePermissions', () => {
  const observed: courses.ObservedCategory[] = [
    {
      name: 'WEB',
      observed: { inherits: false, permissions: other },
      channels: [
        { name: 'news', observed: { inherits: true, permissions: {} } },
      ],
    },
  ]

  it('leaves a place alone while a subject it has an entry for cannot be looked for', () => {
    const course = seed()
    expect(
      courses.recordCoursePermissions(
        organizationId,
        course.id,
        course,
        [
          {
            ...observed[0]!,
            observed: { inherits: false, permissions: { members: 2 } },
          },
        ],
        ['students'],
        testDb.db
      )
    ).toBe(2)
    // Both have a students entry, and neither may be overwritten.
    expect(read(course.id).categories[0]?.permissions).toEqual(readOnly)
    expect(read(course.id).categories[0]?.channels[0]?.permissions).toEqual(
      readOnly
    )
  })

  it('replaces what is stored where every stored subject was looked for', () => {
    const course = seed()
    courses.recordCoursePermissions(
      organizationId,
      course.id,
      course,
      observed,
      ['admins'],
      testDb.db
    )
    expect(read(course.id).categories[0]?.permissions).toEqual(other)
    // A synced channel has nothing of its own, whatever was stored.
    expect(read(course.id).categories[0]?.channels[0]?.permissions).toEqual({})
  })

  it('records nothing on a private channel', () => {
    const course = seed()
    const saved = save(course.id, [
      {
        name: 'Web',
        channels: [{ name: 'team', adminsOnly: false, private: true }],
      },
    ])
    courses.recordCoursePermissions(
      organizationId,
      saved.id,
      saved,
      [
        {
          name: 'Web',
          channels: [
            { name: 'team', observed: { inherits: false, permissions: other } },
          ],
        },
      ],
      [],
      testDb.db
    )
    expect(read(saved.id).categories[0]?.channels[0]?.permissions).toBeNull()
  })

  it('clears them when a same-named channel makes a row private', () => {
    const course = seed()
    const saved = save(course.id, [
      {
        name: 'Web',
        channels: [
          { name: 'news', adminsOnly: false },
          { name: 'News', adminsOnly: false, private: true },
        ],
      },
    ])
    expect(saved.categories[0]?.channels.map((c) => c.permissions)).toEqual([
      null,
      null,
    ])
  })

  it('writes nothing once the course’s roles or server have changed (TEN-2 too)', () => {
    const course = seed()
    const record = (organization: string, readWith: courses.Course) =>
      courses.recordCoursePermissions(
        organization,
        course.id,
        readWith,
        observed,
        [],
        testDb.db
      )
    expect(record(organizationId, { ...course, studentsRole: 'x' })).toBe(false)
    expect(record(organizationId, { ...course, discordServerId: 'x' })).toBe(
      false
    )
    expect(record(randomUUID(), course)).toBe(false)
    expect(read(course.id).categories[0]?.permissions).toEqual(readOnly)
  })
})
