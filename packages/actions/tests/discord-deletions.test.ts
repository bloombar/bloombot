/**
 * SRV-13: `discordServers.deleteCategory`/`.deleteChannel`, dispatched. Each
 * removes the declaration and queues the Discord deletion together, or does
 * neither.
 */

import { randomUUID } from 'node:crypto'

import { courses, discordServers, jobs, projects } from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  deleteDiscordCategoryAction,
  deleteDiscordChannelAction,
} from '../src/actions/discord-deletions.js'
import { dispatch } from '../src/dispatch.js'
import {
  ActionConflictError,
  ActionInputError,
  ActionRefusedError,
} from '../src/errors.js'
import {
  seedOrganization,
  seedOrganizationWithBoundServer,
  seedOrganizationWithCourse,
} from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let serverId: string
let installerAccountId: string
let projectId: string
let course: courses.CourseWithCategories

/** A course in `projectId` declaring `categories`; role names unique so PROJ-3 does not interfere. */
function createCourse(
  categories: courses.NewCourseCategory[],
  options: {
    title?: string
    enabled?: boolean
    discordEnabled?: boolean
  } = {}
) {
  const result = courses.createCourse(
    organizationId,
    {
      projectId,
      title: options.title ?? 'Web Design',
      enabled: options.enabled ?? false,
      discordEnabled: options.discordEnabled ?? true,
      adminsRole: `admins-${randomUUID()}`,
      studentsRole: `students-${randomUUID()}`,
      categories,
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

const WEEK_ONE = {
  name: 'Week 1',
  channels: [
    { name: 'general', adminsOnly: false },
    { name: 'office hours', adminsOnly: false },
  ],
}

beforeEach(() => {
  testDb = createTestDatabase()
  ;({ organizationId, serverId, installerAccountId } =
    seedOrganizationWithBoundServer(testDb.db))
  projectId = projects.createProject(
    organizationId,
    { name: 'Fall 2026' },
    testDb.db
  ).id
  course = createCourse([WEEK_ONE, { name: 'Week 2', channels: [] }])
})

afterEach(() => {
  testDb.cleanup()
})

const context = () => ({
  organizationId,
  db: testDb.db,
  accountId: installerAccountId,
})
const deleteCategory = (categoryId: string) =>
  dispatch(deleteDiscordCategoryAction, { categoryId }, context())
const deleteChannel = (channelId: string) =>
  dispatch(deleteDiscordChannelAction, { channelId }, context())

const firstCategory = () => course.categories[0]!
const officeHours = () => firstCategory().channels[1]!

const declared = () =>
  courses
    .getCourse(organizationId, course.id, testDb.db)!
    .categories.map((category) => [
      category.name,
      category.channels.map((channel) => channel.name),
    ])
const queued = () => jobs.listJobsForOrganization(organizationId, 50, testDb.db)

const UNCHANGED = [
  ['Week 1', ['general', 'office hours']],
  ['Week 2', []],
]

/** Refused with a message matching `reason`, and nothing changed or queued. */
async function expectRefusal(promise: Promise<unknown>, reason: RegExp) {
  await expect(promise).rejects.toThrow(reason)
  expect(declared()).toEqual(UNCHANGED)
  expect(queued()).toEqual([])
}

describe('discordServers.deleteCategory (SRV-13)', () => {
  it('removes the declaration and queues the Discord deletion with a snapshot of the names', async () => {
    const result = await deleteCategory(firstCategory().id)

    expect(declared()).toEqual([['Week 2', []]])
    const [job] = queued()
    expect(job).toMatchObject({
      id: result.jobId,
      kind: 'discordServers.delete',
      status: 'pending',
    })
    expect(JSON.parse(job!.payload!)).toEqual({
      target: 'category',
      courseId: course.id,
      guildId: serverId,
      categoryName: 'Week 1',
    })
  })

  it('changes nothing when the job cannot be queued', async () => {
    testDb.db.$client.exec(
      "CREATE TRIGGER refuse_jobs BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'no jobs'); END"
    )

    await expect(deleteCategory(firstCategory().id)).rejects.toThrow()

    expect(declared()).toEqual(UNCHANGED)
  })

  it.each([true, false])(
    'refuses when another course in the server declares the category (enabled: %s)',
    async (enabled) => {
      // Enabled courses cannot share a category name (PROJ-3), so the
      // original is disabled; it already is.
      createCourse([{ name: 'WEEK1', channels: [] }], {
        title: 'Other course',
        enabled,
      })

      await expectRefusal(
        deleteCategory(firstCategory().id),
        /course "Other course".*still declares a category/
      )
    }
  )

  it('ignores a course that uses no Discord', async () => {
    createCourse([{ name: 'Week 1', channels: [] }], {
      title: 'Web only',
      discordEnabled: false,
    })

    await expect(deleteCategory(firstCategory().id)).resolves.toBeDefined()
  })

  it('refuses when the course uses no Discord', async () => {
    const webOnly = createCourse([WEEK_ONE], { discordEnabled: false })

    await expect(deleteCategory(webOnly.categories[0]!.id)).rejects.toThrow(
      /uses no Discord/
    )
    expect(queued()).toEqual([])
  })

  it('refuses when there are two servers and the course names neither', async () => {
    // TEN-9 pins existing courses when a second server is claimed; undo that
    // to reach the ambiguous state a course can still be in.
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId: randomUUID(), installedByAccountId: installerAccountId },
      testDb.db
    )
    testDb.db.$client
      .prepare('UPDATE courses SET discord_server_id = NULL')
      .run()

    await expectRefusal(
      deleteCategory(firstCategory().id),
      /more than one Discord server/
    )
  })

  it('refuses when the server is no longer connected', async () => {
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )

    await expectRefusal(
      deleteCategory(firstCategory().id),
      /no Discord server is connected/
    )
  })

  it("refuses when the course's own server has been removed", async () => {
    // A second server first, so TEN-9 pins the course to the first.
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId: randomUUID(), installedByAccountId: installerAccountId },
      testDb.db
    )
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )

    await expectRefusal(
      deleteCategory(firstCategory().id),
      /no longer connected/
    )
  })

  it('raises a conflict, not a generic error', async () => {
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )

    await expect(deleteCategory(firstCategory().id)).rejects.toBeInstanceOf(
      ActionConflictError
    )
  })

  it("refuses another organization's category without changing it (ACT-3)", async () => {
    const otherOrg = seedOrganization(testDb.db, 'Other Org')

    await expect(
      dispatch(
        deleteDiscordCategoryAction,
        { categoryId: firstCategory().id },
        { organizationId: otherOrg, db: testDb.db }
      )
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(declared()).toEqual(UNCHANGED)
    expect(queued()).toEqual([])
  })

  it('rejects an unknown key (z.strictObject)', async () => {
    await expect(
      dispatch(
        deleteDiscordCategoryAction,
        { categoryId: firstCategory().id, guildId: 'x' },
        context()
      )
    ).rejects.toBeInstanceOf(ActionInputError)
  })
})

describe('discordServers.deleteChannel (SRV-13)', () => {
  it('removes only that channel and queues its deletion inside its category', async () => {
    await deleteChannel(officeHours().id)

    expect(declared()).toEqual([
      ['Week 1', ['general']],
      ['Week 2', []],
    ])
    expect(JSON.parse(queued()[0]!.payload!)).toEqual({
      target: 'channel',
      courseId: course.id,
      guildId: serverId,
      categoryName: 'Week 1',
      channelName: 'office hours',
    })
  })

  it('changes nothing when the job cannot be queued', async () => {
    testDb.db.$client.exec(
      "CREATE TRIGGER refuse_jobs BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'no jobs'); END"
    )

    await expect(deleteChannel(officeHours().id)).rejects.toThrow()

    expect(declared()).toEqual(UNCHANGED)
  })

  it('refuses when another course declares the same channel in the same category', async () => {
    createCourse(
      [
        {
          name: 'week 1',
          channels: [{ name: 'Office-Hours', adminsOnly: false }],
        },
      ],
      { title: 'Other course' }
    )

    await expectRefusal(
      deleteChannel(officeHours().id),
      /course "Other course" still declares a channel/
    )
  })

  it('allows it when another course declares the category with different channels', async () => {
    createCourse(
      [{ name: 'Week 1', channels: [{ name: 'labs', adminsOnly: false }] }],
      { title: 'Other course' }
    )

    await expect(deleteChannel(officeHours().id)).resolves.toBeDefined()
  })

  it('refuses when a sibling entry declares the same channel', async () => {
    const twice = createCourse([
      {
        name: 'Labs',
        channels: [
          { name: 'help', adminsOnly: false },
          { name: 'Help', adminsOnly: true },
        ],
      },
    ])

    await expect(
      deleteChannel(twice.categories[0]!.channels[0]!.id)
    ).rejects.toThrow(/still declares a channel/)
    expect(queued()).toEqual([])
  })

  it("refuses another organization's channel (ACT-3)", async () => {
    const other = seedOrganizationWithCourse(testDb.db)

    await expect(
      dispatch(
        deleteDiscordChannelAction,
        { channelId: officeHours().id },
        { organizationId: other.organizationId, db: testDb.db }
      )
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(declared()).toEqual(UNCHANGED)
  })
})
