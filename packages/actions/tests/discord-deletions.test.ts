/**
 * SRV-13: `discordServers.deleteCategory`/`.deleteChannel`, dispatched. Each
 * removes the declaration and queues the Discord deletion together, or does
 * neither.
 */

import { randomUUID } from 'node:crypto'

import {
  accounts,
  courses,
  discordServers,
  jobs,
  people,
  projects,
  rosterChannelAssignments,
} from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { previewDeleteCourseAction } from '../src/actions/courses.js'
import {
  deleteDiscordCategoryAction,
  deleteDiscordChannelAction,
  deleteDiscordCourseAction,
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
/** Dispatches with the names and server as stored now, unless `confirmed` says the person saw something else. */
const deleteCategory = (
  categoryId: string,
  confirmed: { categoryName?: string; serverId?: string } = {}
) => {
  const stored = courses.getCourseCategory(
    organizationId,
    categoryId,
    testDb.db
  )!
  return dispatch(
    deleteDiscordCategoryAction,
    {
      categoryId,
      categoryName: stored.category.name,
      serverId,
      ...confirmed,
    },
    context()
  )
}
const deleteChannel = (
  channelId: string,
  confirmed: {
    channelName?: string
    categoryName?: string
    serverId?: string
    addPlaceholder?: boolean
  } = {}
) => {
  const stored = courses.getCourseChannel(organizationId, channelId, testDb.db)!
  return dispatch(
    deleteDiscordChannelAction,
    {
      channelId,
      channelName: stored.channel.name,
      categoryName: stored.category.name,
      serverId,
      ...confirmed,
    },
    context()
  )
}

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

  it.each([
    [true, { addPlaceholder: true }],
    [false, {}],
  ])(
    'carries a request for a `temp` channel to the job (SRV-20): %s',
    async (addPlaceholder, carried) => {
      await deleteChannel(officeHours().id, { addPlaceholder })

      expect(JSON.parse(queued()[0]!.payload!)).toEqual({
        target: 'channel',
        courseId: course.id,
        guildId: serverId,
        categoryName: 'Week 1',
        channelName: 'office hours',
        ...carried,
      })
    }
  )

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
        { categoryId: firstCategory().id, categoryName: 'Week 1', serverId },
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
        {
          categoryId: firstCategory().id,
          categoryName: 'Week 1',
          serverId,
          guildId: 'x',
        },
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
      /course "Other course" uses this Discord server and still declares a channel/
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
        {
          channelId: officeHours().id,
          channelName: 'office hours',
          categoryName: 'Week 1',
          serverId,
        },
        { organizationId: other.organizationId, db: testDb.db }
      )
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(declared()).toEqual(UNCHANGED)
  })
})

describe('what was confirmed must still be what is stored (SRV-13)', () => {
  const STALE = /changed since the page was loaded\. Reload/

  it('refuses a category renamed since the page was loaded', async () => {
    const category = firstCategory()
    courses.renameCourseCategory(
      organizationId,
      category.id,
      'Week One',
      testDb.db
    )

    await expect(
      deleteCategory(category.id, { categoryName: 'Week 1' })
    ).rejects.toThrow(STALE)
    expect(declared()[0]![0]).toBe('Week One')
    expect(queued()).toEqual([])
  })

  it.each([
    [
      'its channel',
      () => {
        courses.updateCourseChannel(
          organizationId,
          officeHours().id,
          { name: 'help desk' },
          testDb.db
        )
      },
    ],
    [
      'its category',
      () => {
        courses.renameCourseCategory(
          organizationId,
          firstCategory().id,
          'Week One',
          testDb.db
        )
      },
    ],
  ])('refuses a channel when %s was renamed since', async (_, rename) => {
    rename()

    await expect(
      deleteChannel(officeHours().id, {
        channelName: 'office hours',
        categoryName: 'Week 1',
      })
    ).rejects.toThrow(STALE)
    expect(declared()[0]![1]).toHaveLength(2)
    expect(queued()).toEqual([])
  })

  it.each(['category', 'channel'])(
    'refuses a %s when the course has moved to another server since',
    async (target) => {
      const other = randomUUID()
      discordServers.claimDiscordServerBinding(
        organizationId,
        { serverId: other, installedByAccountId: installerAccountId },
        testDb.db
      )
      testDb.db.$client
        .prepare('UPDATE courses SET discord_server_id = ?')
        .run(other)

      // Confirmed against the server the page showed, `serverId`.
      await expectRefusal(
        target === 'category'
          ? deleteCategory(firstCategory().id)
          : deleteChannel(officeHours().id),
        STALE
      )
    }
  )
})

describe('the placeholder channel and unknown servers (SRV-13)', () => {
  it("refuses to delete a category's only channel when it is the placeholder name, since the category would still declare it", async () => {
    const only = createCourse([
      { name: 'Labs', channels: [{ name: 'temp', adminsOnly: false }] },
    ])

    await expect(
      deleteChannel(only.categories[0]!.channels[0]!.id)
    ).rejects.toThrow(/still declares a channel named "temp"/)
    expect(queued()).toEqual([])
  })

  it('refuses `temp` when another course declares the category with no channels', async () => {
    const mine = createCourse([
      {
        name: 'Labs',
        channels: [
          { name: 'temp', adminsOnly: false },
          { name: 'help', adminsOnly: false },
        ],
      },
    ])
    createCourse([{ name: 'Labs', channels: [] }], { title: 'Bare course' })

    await expect(
      deleteChannel(mine.categories[0]!.channels[0]!.id)
    ).rejects.toThrow(/"Bare course"/)
    expect(queued()).toEqual([])
  })

  it('counts a course whose server cannot be told', async () => {
    const otherServer = randomUUID()
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId: otherServer, installedByAccountId: installerAccountId },
      testDb.db
    )
    // Created with no server of its own while two are connected: ambiguous.
    createCourse([{ name: 'Week 1', channels: [] }], { title: 'Undecided' })

    await expectRefusal(
      deleteCategory(firstCategory().id),
      /"Undecided" may use this Discord server/
    )
  })
})

describe('discordServers.deleteCourse (SRV-15)', () => {
  const deleteCourse = (
    confirmed: { serverId?: string; categoryNames?: string[] } = {},
    as: { organizationId?: string; accountId?: string } = {}
  ) =>
    dispatch(
      deleteDiscordCourseAction,
      {
        courseId: course.id,
        serverId,
        categoryNames: ['Week 1', 'Week 2'],
        ...confirmed,
      },
      { ...context(), ...as }
    )
  const stored = () =>
    courses.getCourse(organizationId, course.id, testDb.db) !== undefined

  /** Refused, the course still there, and nothing queued. */
  async function expectKept(promise: Promise<unknown>, reason: RegExp) {
    await expect(promise).rejects.toThrow(reason)
    expect(stored()).toBe(true)
    expect(declared()).toEqual(UNCHANGED)
    expect(queued()).toEqual([])
  }

  it('soft-deletes the course and queues one deletion per category', async () => {
    const result = await deleteCourse()

    expect(stored()).toBe(false)
    expect(result.deletions.map((entry) => entry.categoryName)).toEqual([
      'Week 1',
      'Week 2',
    ])
    expect(
      queued()
        .map((job) => ({
          id: job.id,
          kind: job.kind,
          payload: JSON.parse(job.payload!) as unknown,
        }))
        .sort((a, b) =>
          JSON.stringify(a.payload).localeCompare(JSON.stringify(b.payload))
        )
    ).toEqual(
      result.deletions.map(({ jobId, categoryName }) => ({
        id: jobId,
        kind: 'discordServers.delete',
        payload: {
          target: 'category',
          courseId: course.id,
          guildId: serverId,
          categoryName,
          courseDeletedAt: expect.any(Number) as number,
        },
      }))
    )
    // DATA-7 — reversible: the declaration comes back with the course.
    courses.restoreCourse(organizationId, course.id, testDb.db)
    expect(declared()).toEqual(UNCHANGED)
  })

  it('takes the confirmed names in any order', async () => {
    await expect(
      deleteCourse({ categoryNames: ['Week 2', 'Week 1'] })
    ).resolves.toBeDefined()
  })

  it('queues one deletion for two names Discord matches as the same', async () => {
    // `courses.save` refuses such a pair now; a stored course can still hold
    // one, so it is written directly.
    testDb.db.$client
      .prepare("UPDATE course_categories SET name = 'WEEK1' WHERE name = ?")
      .run('Week 2')

    const result = await deleteCourse({ categoryNames: ['Week 1', 'WEEK1'] })

    expect(result.deletions).toHaveLength(1)
    expect(queued()).toHaveLength(1)
  })

  it.each([
    ['another server', { serverId: 'elsewhere' }],
    ['a renamed category', { categoryNames: ['Week 1', 'Week Two'] }],
    ['a differently cased name', { categoryNames: ['Week 1', 'week 2'] }],
    ['a category added since', { categoryNames: ['Week 1'] }],
    ['a category removed since', { categoryNames: ['Week 1', 'Week 2', 'X'] }],
    ['a repeated name', { categoryNames: ['Week 1', 'Week 1'] }],
  ])('refuses when the person was shown %s', async (_, confirmed) => {
    await expectKept(deleteCourse(confirmed), /changed since the page/)
  })

  it('refuses everything when another course declares one of the categories', async () => {
    createCourse([{ name: 'week2', channels: [] }], { title: 'Other course' })

    await expectKept(
      deleteCourse(),
      /course "Other course".*still declares a category named "Week 2"/
    )
  })

  it('is not blocked by a course that has itself been deleted', async () => {
    const other = createCourse([{ name: 'Week 1', channels: [] }], {
      title: 'Gone',
    })
    courses.softDeleteCourse(
      organizationId,
      other.id,
      installerAccountId,
      testDb.db
    )

    await expect(deleteCourse()).resolves.toBeDefined()
  })

  it('refuses when no single server can be told', async () => {
    discordServers.removeDiscordServerBinding(
      organizationId,
      serverId,
      testDb.db
    )

    await expectKept(deleteCourse(), /no Discord server is connected/)
  })

  it('refuses a course that uses no Discord', async () => {
    course = createCourse([{ name: 'Web', channels: [] }], {
      discordEnabled: false,
    })

    await expect(deleteCourse({ categoryNames: ['Web'] })).rejects.toThrow(
      /uses no Discord/
    )
    expect(stored()).toBe(true)
  })

  it('keeps the course when a later job cannot be queued', async () => {
    testDb.db.$client.exec(
      "CREATE TRIGGER refuse_second BEFORE INSERT ON jobs WHEN (SELECT count(*) FROM jobs) >= 1 BEGIN SELECT RAISE(ABORT, 'no jobs'); END"
    )

    await expect(deleteCourse()).rejects.toThrow()

    expect(stored()).toBe(true)
    expect(queued()).toEqual([])
  })

  it('refuses a member who is not an owner, and a caller with no account', async () => {
    const instructor = accounts.createAccount(
      organizationId,
      {
        email: `${randomUUID()}@example.edu`,
        displayName: 'Teacher',
        role: 'instructor',
      },
      testDb.db
    )

    await expectKept(
      deleteCourse({}, { accountId: instructor.id }),
      /does not exist or you do not have access/
    )
    await expect(
      dispatch(
        deleteDiscordCourseAction,
        { courseId: course.id, serverId, categoryNames: ['Week 1', 'Week 2'] },
        { organizationId, db: testDb.db }
      )
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(stored()).toBe(true)
  })

  it("refuses another organization's course, even from its owner (ACT-3)", async () => {
    const other = seedOrganizationWithBoundServer(testDb.db, 'Other Org')

    await expect(
      deleteCourse(
        {},
        {
          organizationId: other.organizationId,
          accountId: other.installerAccountId,
        }
      )
    ).rejects.toBeInstanceOf(ActionRefusedError)
    expect(stored()).toBe(true)
    expect(queued()).toEqual([])
  })
})

describe('discordServers.deleteCourse with student channels (SRV-15)', () => {
  /** Records one student channel for `forCourse`, as roster import does. */
  function recordStudentChannel(forCourse: string) {
    const person = people.resolvePersonByIdentity(
      organizationId,
      { surface: 'discord', externalId: randomUUID() },
      testDb.db
    )
    rosterChannelAssignments.recordChannelAssignment(
      organizationId,
      {
        courseId: forCourse,
        personId: person.id,
        discordChannelId: randomUUID(),
      },
      testDb.db
    )
  }
  const remove = (categoryNames: string[]) =>
    dispatch(
      deleteDiscordCourseAction,
      { courseId: course.id, serverId, categoryNames },
      context()
    )

  it('queues one job for them, stamped like the others', async () => {
    recordStudentChannel(course.id)

    const result = await remove(['Week 1', 'Week 2'])

    const job = queued().find((row) => row.id === result.studentChannels!.jobId)
    expect(JSON.parse(job!.payload!)).toEqual({
      target: 'student-channels',
      courseId: course.id,
      guildId: serverId,
      courseDeletedAt: expect.any(Number) as number,
      listedCategoryNames: ['Week 1', 'Week 2'],
    })
    expect(queued()).toHaveLength(3)
  })

  it('queues none without a record, even where another course has one', async () => {
    recordStudentChannel(createCourse([], { title: 'Other' }).id)

    const result = await remove(['Week 1', 'Week 2'])

    expect(result.studentChannels).toBeNull()
    expect(queued()).toHaveLength(2)
  })

  it('takes a course that lists no category, and says how many it has', async () => {
    course = createCourse([])
    recordStudentChannel(course.id)

    expect(
      (
        await dispatch(
          previewDeleteCourseAction,
          { courseId: course.id },
          context()
        )
      ).discord
    ).toMatchObject({ categoryNames: [], studentChannelCount: 1 })
    await expect(remove([])).resolves.toMatchObject({ deletions: [] })
  })

  it('refuses when there is nothing at all to delete', async () => {
    course = createCourse([])

    await expect(remove([])).rejects.toThrow(/no student channels on record/)
    expect(
      courses.getCourse(organizationId, course.id, testDb.db)
    ).toBeDefined()
  })
})

describe('courses.previewDelete: what it offers from Discord (SRV-15)', () => {
  const offer = async () =>
    (
      await dispatch(
        previewDeleteCourseAction,
        { courseId: course.id },
        context()
      )
    ).discord

  it('names the server and every listed category', async () => {
    testDb.db.$client
      .prepare('UPDATE discord_server_bindings SET server_name = ?')
      .run('CS Guild')

    expect(await offer()).toEqual({
      uses: true,
      available: true,
      serverId,
      serverName: 'CS Guild',
      categoryNames: ['Week 1', 'Week 2'],
      studentChannelCount: 0,
    })
  })

  it('says nothing for a course that uses no Discord', async () => {
    course = createCourse([WEEK_ONE], { discordEnabled: false })

    expect(await offer()).toEqual({ uses: false })
  })

  it.each([
    [
      'no category',
      () => {
        course = createCourse([])
      },
      'the course lists no categories and has no student channels on record',
    ],
    [
      'no server',
      () => {
        discordServers.removeDiscordServerBinding(
          organizationId,
          serverId,
          testDb.db
        )
      },
      'no Discord server is connected',
    ],
    [
      'a category another course declares',
      () => {
        createCourse([{ name: 'Week 1', channels: [] }], { title: 'Other' })
      },
      'course "Other" uses this Discord server and still declares a category named "Week 1"',
    ],
  ])('gives the reason when there is %s', async (_, arrange, reason) => {
    arrange()

    expect(await offer()).toEqual({ uses: true, available: false, reason })
  })
})
