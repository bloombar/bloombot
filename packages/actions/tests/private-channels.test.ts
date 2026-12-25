/**
 * SRV-16: `courses.save` — the panel's and MCP's one whole-course write —
 * stores the private flag and never loses it to an input that omits it.
 */

import { courses } from '@bloombot/db'
import { afterEach, describe, expect, it } from 'vitest'

import {
  addCourseChannelAction,
  getCourseAction,
  saveCourseAction,
  updateCourseChannelAction,
} from '../src/actions/index.js'
import { dispatch } from '../src/dispatch.js'
import { ActionConflictError } from '../src/errors.js'
import { seedOrganizationWithProject } from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase

afterEach(() => {
  testDb.cleanup()
})

describe('private channels through the actions (SRV-16)', () => {
  it('stores it, keeps it through a save that omits it and through updateChannel', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const context = { organizationId, db: testDb.db }
    const save = (channel: object, id?: string) =>
      dispatch(
        saveCourseAction,
        {
          ...(id ? { id } : {}),
          projectId,
          title: 'Web',
          enabled: false,
          categories: [{ name: 'TEAMS 01', channels: [channel] }],
        },
        context
      )
    const plain = { name: 'team-a', adminsOnly: false }

    const created = await save({ ...plain, private: true })
    await save(plain, created.id)
    const read = await dispatch(
      getCourseAction,
      { courseId: created.id },
      context
    )
    expect(read.categories[0]!.channels[0]).toMatchObject({ private: true })

    await dispatch(
      updateCourseChannelAction,
      { channelId: read.categories[0]!.channels[0]!.id, name: 'team-b' },
      context
    )
    expect(
      courses.getCourse(organizationId, created.id, testDb.db)!.categories[0]!
        .channels[0]
    ).toMatchObject({ name: 'team-b', private: true })
  })

  it('refuses an unstated flag through courses.save and addChannel, and accepts it stated', async () => {
    testDb = createTestDatabase()
    const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
    const context = { organizationId, db: testDb.db }
    const save = (categories: object[], id?: string) =>
      dispatch(
        saveCourseAction,
        {
          ...(id ? { id } : {}),
          projectId,
          title: 'Web',
          enabled: false,
          categories,
        },
        context
      )
    const teams = (name: string, extra: object = {}) => ({
      name,
      channels: [{ name: 'team-a', adminsOnly: false, ...extra }],
    })
    const course = await save([teams('TEAMS 01', { private: true })])

    await expect(save([teams('TEAMS 02')], course.id)).rejects.toThrow(
      ActionConflictError
    )
    const moved = await save(
      [teams('TEAMS 02', { private: false }), { name: 'W', channels: [] }],
      course.id
    )
    expect(moved.categories[0]!.channels[0]).toMatchObject({ private: false })

    await save(
      [teams('TEAMS 01', { private: true }), { name: 'W', channels: [] }],
      course.id
    )
    const empty = courses.getCourse(organizationId, course.id, testDb.db)!
      .categories[1]!
    const add = (extra: object) =>
      dispatch(
        addCourseChannelAction,
        { categoryId: empty.id, name: 'team-a', adminsOnly: false, ...extra },
        context
      )
    await expect(add({})).rejects.toThrow(ActionConflictError)
    await expect(add({ private: true })).resolves.toMatchObject({
      private: true,
    })
  })
})
