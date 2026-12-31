/**
 * SRV-21: `discordServers.listRemovals`, `.deleteRemoved` and
 * `.forgetRemoved`, dispatched, and `courses.save` saying what it removed.
 */

import { randomUUID } from 'node:crypto'

import {
  courseDiscordRemovals,
  courses,
  discordServers,
  jobs,
  projects,
} from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { saveCourseAction } from '../src/actions/courses.js'
import {
  deleteDiscordCategoryAction,
  deleteDiscordChannelAction,
  deleteRemovedFromDiscordAction,
  forgetDiscordRemovalsAction,
  listDiscordRemovalsAction,
} from '../src/actions/discord-deletions.js'
import { dispatch } from '../src/dispatch.js'
import { ActionConflictError, ActionRefusedError } from '../src/errors.js'
import {
  seedOrganizationWithBoundServer,
  seedOrganizationWithCourse,
} from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let serverId: string
let accountId: string
let projectId: string
let course: courses.CourseWithCategories

function createCourse(
  categories: courses.NewCourseCategory[],
  title = 'Web Design'
) {
  const result = courses.createCourse(
    organizationId,
    {
      projectId,
      title,
      enabled: false,
      adminsRole: `admins-${randomUUID()}`,
      studentsRole: `students-${randomUUID()}`,
      categories,
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

const plain = (name: string) => ({ name, adminsOnly: false, private: false })

beforeEach(() => {
  testDb = createTestDatabase()
  ;({
    organizationId,
    serverId,
    installerAccountId: accountId,
  } = seedOrganizationWithBoundServer(testDb.db))
  projectId = projects.createProject(
    organizationId,
    { name: 'Fall 2026' },
    testDb.db
  ).id
  course = createCourse([
    { name: 'Week 1', channels: [plain('general'), plain('office')] },
    { name: 'Week 2', channels: [plain('labs')] },
  ])
})

afterEach(() => {
  testDb.cleanup()
})

const context = () => ({ organizationId, db: testDb.db, accountId })

/** `courses.save` leaving only `general`, saying what went. */
const save = (removed?: { categoryName: string; channelName?: string }[]) =>
  dispatch(
    saveCourseAction,
    {
      id: course.id,
      projectId,
      title: 'Web Design',
      enabled: false,
      categories: [{ name: 'Week 1', channels: [plain('general')] }],
      ...(removed ? { removed } : {}),
    },
    context()
  )
const OFFICE = { categoryName: 'Week 1', channelName: 'office' }
const WEEK_TWO = { categoryName: 'Week 2' }
const BOTH = [WEEK_TWO, OFFICE]

const list = () =>
  dispatch(listDiscordRemovalsAction, { courseId: course.id }, context())
const deleteRemoved = (
  items: { categoryName: string; channelName?: string }[],
  server = serverId
) =>
  dispatch(
    deleteRemovedFromDiscordAction,
    { courseId: course.id, serverId: server, items },
    context()
  )
const forget = (items: { categoryName: string; channelName?: string }[]) =>
  dispatch(
    forgetDiscordRemovalsAction,
    { courseId: course.id, serverId, items },
    context()
  )
const queued = () =>
  jobs
    .listJobsForOrganization(organizationId, 50, testDb.db)
    .filter((job) => job.kind === 'discordServers.delete')
    .map((job) => JSON.parse(job.payload!) as Record<string, unknown>)
const remembered = () =>
  courseDiscordRemovals.listRemovals(organizationId, course.id, testDb.db)
    .length

describe('courses.save says what it removed (SRV-21)', () => {
  it('remembers what is stated', async () => {
    await save(BOTH)
    const found = await list()
    expect(found).toMatchObject({ serverId, serverName: null, blocked: [] })
    expect(found.removals).toHaveLength(2)
    expect(found.removals).toEqual(expect.arrayContaining(BOTH))
  })

  it('saves as before when nothing is stated', async () => {
    await save()
    expect((await list()).removals).toEqual([])
  })

  it('does not remember what SRV-13 deletes itself', async () => {
    await dispatch(
      deleteDiscordChannelAction,
      {
        channelId: course.categories[0]!.channels[1]!.id,
        channelName: 'office',
        categoryName: 'Week 1',
        serverId,
      },
      context()
    )
    expect(remembered()).toBe(0)
  })
})

describe('discordServers.listRemovals (SRV-21)', () => {
  it('leaves out, with the reason, what another course still declares', async () => {
    await save(BOTH)
    createCourse([{ name: 'week2', channels: [] }], 'Other course')

    const found = await list()

    expect(found.removals).toEqual([OFFICE])
    expect(found.blocked).toEqual([
      {
        categoryName: 'Week 2',
        reason:
          'course "Other course" uses this Discord server and still declares a category named "Week 2"',
      },
    ])
  })

  it('shows a category, not the channels removed from it earlier', async () => {
    courses.removeCourseChannel(
      organizationId,
      course.categories[1]!.channels[0]!.id,
      testDb.db
    )
    courses.removeCourseCategory(
      organizationId,
      course.categories[1]!.id,
      testDb.db
    )
    expect((await list()).removals).toEqual([WEEK_TWO])
  })

  it('has nothing to offer once the server is disconnected', async () => {
    await save(BOTH)
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )
    expect(await list()).toEqual({
      serverId: null,
      serverName: null,
      removals: [],
      blocked: [],
      deletionInProgress: false,
    })
  })
})

describe('discordServers.deleteRemoved (SRV-21)', () => {
  it('queues one job per item and keeps them remembered until they run', async () => {
    await save(BOTH)

    const { deletions } = await deleteRemoved(BOTH)

    expect(deletions).toHaveLength(2)
    expect(deletions).toEqual(
      expect.arrayContaining(BOTH.map((item) => expect.objectContaining(item)))
    )
    expect(queued()).toEqual(
      expect.arrayContaining([
        {
          target: 'category',
          courseId: course.id,
          guildId: serverId,
          categoryName: 'Week 2',
        },
        {
          target: 'channel',
          courseId: course.id,
          guildId: serverId,
          categoryName: 'Week 1',
          channelName: 'office',
        },
      ])
    )
    expect(queued()).toHaveLength(2)
    expect(remembered()).toBe(2)
  })

  it('queues none when a second job cannot be queued', async () => {
    await save(BOTH)
    testDb.db.$client.exec(
      "CREATE TRIGGER refuse_jobs BEFORE INSERT ON jobs WHEN (SELECT count(*) FROM jobs WHERE kind = 'discordServers.delete') > 0 BEGIN SELECT RAISE(ABORT, 'no jobs'); END"
    )
    await expect(deleteRemoved(BOTH)).rejects.toThrow()
    expect(queued()).toEqual([])
  })

  it('refuses when a course lists the name again since it was shown', async () => {
    await save(BOTH)
    courses.addCourseChannel(
      organizationId,
      courses.getCourse(organizationId, course.id, testDb.db)!.categories[0]!
        .id,
      plain('Office'),
      testDb.db
    )

    await expect(deleteRemoved(BOTH)).rejects.toThrow(/changed since/)
    expect(queued()).toEqual([])
  })

  it('refuses when another course has declared one since it was shown', async () => {
    await save(BOTH)
    createCourse([{ name: 'Week 2', channels: [] }], 'Other course')

    await expect(deleteRemoved(BOTH)).rejects.toBeInstanceOf(
      ActionConflictError
    )
    expect(queued()).toEqual([])
  })

  it('refuses a server other than the one shown', async () => {
    await save(BOTH)
    await expect(deleteRemoved(BOTH, 'another')).rejects.toThrow(
      /changed since/
    )
    expect(queued()).toEqual([])
  })

  it('deletes only what was named', async () => {
    await save(BOTH)
    await deleteRemoved([OFFICE])
    expect(queued()).toHaveLength(1)
  })
})

describe('discordServers.forgetRemoved (SRV-21)', () => {
  it('forgets exactly the named items and queues nothing', async () => {
    await save(BOTH)
    expect(await forget([OFFICE])).toEqual({ forgotten: 1 })
    expect((await list()).removals).toEqual([WEEK_TWO])
    expect(queued()).toEqual([])
  })

  it('refuses an item that is not remembered, forgetting nothing', async () => {
    await save(BOTH)
    await expect(
      forget([OFFICE, { categoryName: 'Week 1', channelName: 'nope' }])
    ).rejects.toThrow(/changed since/)
    expect(remembered()).toBe(2)
  })
})

/** Claims the next queued deletion and fails it for good. */
function failNextDeletion() {
  const job = jobs.claimNextJob(
    ['discordServers.delete'],
    { owner: 'test', leaseMs: 60_000 },
    testDb.db
  )!
  jobs.markJobFailed(
    organizationId,
    job.id,
    { owner: 'test', claimExpiresAt: job.claimExpiresAt! },
    'gave up',
    testDb.db
  )
}

const IN_PROGRESS = /deletion from Discord is still in progress/

describe('while a deletion is unfinished (SRV-21)', () => {
  it('neither deletes nor forgets again', async () => {
    await save(BOTH)
    await deleteRemoved(BOTH)

    await expect(deleteRemoved(BOTH)).rejects.toThrow(IN_PROGRESS)
    await expect(forget(BOTH)).rejects.toThrow(IN_PROGRESS)
    expect(queued()).toHaveLength(2)
    expect(remembered()).toBe(2)
  })

  it("counts another course's deletion from the same server", async () => {
    await save(BOTH)
    jobs.enqueueJob(
      organizationId,
      {
        kind: 'discordServers.delete',
        payload: { courseId: 'other', guildId: serverId },
        maxAttempts: 5,
      },
      testDb.db
    )

    expect(await list()).toMatchObject({ deletionInProgress: true })
    await expect(forget(BOTH)).rejects.toThrow(IN_PROGRESS)
    await expect(deleteRemoved(BOTH)).rejects.toThrow(IN_PROGRESS)
  })

  it('no longer counts a job that has finally failed', async () => {
    await save(BOTH)
    await deleteRemoved([OFFICE])
    expect(await list()).toMatchObject({ deletionInProgress: true })

    failNextDeletion()

    expect(await list()).toMatchObject({ deletionInProgress: false })
    await expect(deleteRemoved([OFFICE])).resolves.toBeDefined()
  })
})

describe('asking SRV-13 for something already queued', () => {
  const stored = () =>
    courses.getCourse(organizationId, course.id, testDb.db)!.categories
  const deleteChannel = (name: string) => {
    const category = stored().find((entry) => entry.name === 'Week 1')!
    return dispatch(
      deleteDiscordChannelAction,
      {
        channelId: category.channels.find((entry) => entry.name === name)!.id,
        channelName: name,
        categoryName: 'Week 1',
        serverId,
      },
      context()
    )
  }
  const deleteCategory = () =>
    dispatch(
      deleteDiscordCategoryAction,
      {
        categoryId: stored().find((entry) => entry.name === 'Week 1')!.id,
        categoryName: 'Week 1',
        serverId,
      },
      context()
    )
  const addOffice = () =>
    courses.addCourseChannel(
      organizationId,
      stored().find((entry) => entry.name === 'Week 1')!.id,
      plain('office'),
      testDb.db
    )

  it('refuses the same channel, leaving its row, but not another', async () => {
    await deleteChannel('office')
    addOffice()

    await expect(deleteChannel('office')).rejects.toThrow(IN_PROGRESS)
    expect(stored()[0]!.channels.map((entry) => entry.name)).toContain('office')
    await deleteChannel('general')
    expect(queued()).toHaveLength(2)
  })

  it('refuses the same category, and a channel in it', async () => {
    await deleteCategory()
    courses.addCourseCategory(organizationId, course.id, 'Week 1', testDb.db)
    addOffice()

    await expect(deleteCategory()).rejects.toThrow(IN_PROGRESS)
    await expect(deleteChannel('office')).rejects.toThrow(IN_PROGRESS)
    expect(queued()).toHaveLength(1)
  })

  it('allows it once the earlier job has finally failed', async () => {
    await deleteChannel('office')
    addOffice()
    failNextDeletion()

    await expect(deleteChannel('office')).resolves.toBeDefined()
  })
})

describe("another organization's course (ACT-3)", () => {
  it('can be neither read, deleted from nor forgotten', async () => {
    await save(BOTH)
    const other = seedOrganizationWithCourse(testDb.db)
    const theirs = { organizationId: other.organizationId, db: testDb.db }
    const input = { courseId: course.id, serverId, items: BOTH }

    await expect(
      dispatch(listDiscordRemovalsAction, { courseId: course.id }, theirs)
    ).rejects.toBeInstanceOf(ActionRefusedError)
    await expect(
      dispatch(deleteRemovedFromDiscordAction, input, theirs)
    ).rejects.toBeInstanceOf(ActionRefusedError)
    await expect(
      dispatch(forgetDiscordRemovalsAction, input, theirs)
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(remembered()).toBe(2)
    expect(queued()).toEqual([])
  })
})
