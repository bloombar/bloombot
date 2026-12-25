/**
 * SRV-15/SRV-13: deleting a course from Discord too, from the real roster
 * import and action to the guild — `roster.import` makes the student
 * channels, `discordServers.deleteCourse` queues the jobs, and the
 * `discordServers.delete` handler carries them out against the fake guild.
 */

import { inspect } from 'node:util'

import {
  deleteDiscordCategoryAction,
  deleteDiscordChannelAction,
  deleteDiscordCourseAction,
  dispatch,
} from '@bloombot/actions'
import {
  accounts,
  courses,
  discordServers,
  jobs,
  people,
  projects,
  rosterChannelAssignments,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createDiscordDeleteHandler,
  DISCORD_DELETE_JOB_KIND,
} from '../../src/handlers/discord-delete.js'
import { createRosterImportHandler } from '../../src/handlers/roster-import.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import { FakeDiscordGuildServer } from '../helpers/fake-discord-guild-server.js'
import { seedOrganizationWithBoundCourse } from '../helpers/seed.js'
import { createTestDatabase, type TestDatabase } from '../helpers/test-db.js'

let testDb: TestDatabase
let discordServer: FakeDiscordGuildServer
let organizationId: string
let guildId: string
let courseId: string
let ownerId: string
let logger: ReturnType<typeof createFakeLogger>

/** The title both terms' courses share, so roster import's categories do too. */
const TITLE = 'Test Course'
const STUDENTS = `${TITLE} - STUDENTS 01`

const category = (id: string, name: string) => ({
  id,
  type: 4,
  name,
  parent_id: null,
})
const channel = (id: string, name: string, parent: string | null) => ({
  id,
  type: 0,
  name,
  parent_id: parent,
})

interface GuildChannel {
  id: string
  type: number
  name: string
  parent_id: string | null
}
const guild = () =>
  discordServer.guildChannelsFor(guildId) as unknown as GuildChannel[]
const remaining = () => guild().map((entry) => entry.id)
const namesIn = (categoryName: string) => {
  const parent = guild().find(
    (entry) => entry.type === 4 && entry.name === categoryName
  )
  return guild()
    .filter((entry) => parent && entry.parent_id === parent.id)
    .map((entry) => entry.name)
    .sort()
}
const hasCategory = (name: string) =>
  guild().some((entry) => entry.type === 4 && entry.name === name)

const client = () =>
  createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })

beforeEach(async () => {
  testDb = createTestDatabase()
  discordServer = await FakeDiscordGuildServer.start()
  logger = createFakeLogger()
  ;({ organizationId, guildId, courseId } = seedOrganizationWithBoundCourse(
    testDb.db,
    [{ name: 'General', channels: [{ name: 'general', adminsOnly: false }] }]
  ))
  ownerId = accounts.createAccount(
    organizationId,
    { email: 'owner-2@example.edu', displayName: 'Owner', role: 'owner' },
    testDb.db
  ).id
  discordServer.setGuildChannels(guildId, [
    category('cat-general', 'General'),
    channel('c-general', 'general', 'cat-general'),
    category('cat-other', 'Other'),
    channel('c-loose', 'general', null),
  ])
})

afterEach(async () => {
  testDb.cleanup()
  await discordServer.stop()
})

/** Another course of the same title, in next term's project. */
function nextTerm(categories: courses.NewCourseCategory[] = []) {
  const project = projects.createProject(
    organizationId,
    { name: 'Spring 2027' },
    testDb.db
  )
  const result = courses.createCourse(
    organizationId,
    {
      projectId: project.id,
      title: TITLE,
      enabled: false,
      adminsRole: 'spring-admins',
      studentsRole: 'spring-students',
      categories,
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course.id
}

/** Runs the real `roster.import` handler, one private channel per address. */
async function importRoster(forCourse: string, ...students: string[]) {
  const handler = createRosterImportHandler({
    discordRestClient: client(),
    botToken: 'bot-token',
  })
  const csv = [
    'First,Last,Email,Discord,GitHub',
    ...students.map((name) => `${name},X,${name}@example.edu,${name},${name}`),
  ].join('\n')
  await handler(
    { courseId: forCourse, csvText: csv, createStudentCategories: true },
    {
      organizationId,
      jobId: 'import',
      attempts: 1,
      db: testDb.db,
      logger: createFakeLogger(),
    }
  )
}

/** Gives a course a category, as an instructor listing it would. */
function listCategory(forCourse: string, name: string) {
  const added = courses.addCourseCategory(
    organizationId,
    forCourse,
    name,
    testDb.db
  )
  if (!added?.ok) throw new Error('setup: could not add the category')
  return added.category.id
}

const context = () => ({ organizationId, db: testDb.db, accountId: ownerId })

/** Deletes the course as its owner, confirming what is stored. */
function deleteCourse() {
  const course = courses.getCourse(organizationId, courseId, testDb.db)!
  return dispatch(
    deleteDiscordCourseAction,
    {
      courseId,
      serverId: guildId,
      categoryNames: course.categories.map((entry) => entry.name),
    },
    context()
  )
}

function handler(afterDelete?: () => void) {
  const rest = client()
  return createDiscordDeleteHandler({
    discordRestClient: {
      ...rest,
      async deleteGuildChannel(token, channelId) {
        await rest.deleteGuildChannel(token, channelId)
        afterDelete?.()
      },
    },
    botToken: 'bot-token',
    rateLimitMinWaitMs: 1,
  })
}

/** Runs the worker until no deletion job is pending. */
async function runJobs(afterDelete?: () => void) {
  const handlers = new HandlerRegistry()
  handlers.register(DISCORD_DELETE_JOB_KIND, handler(afterDelete))
  for (let attempt = 0; attempt < 10; attempt++) {
    await runNextJob({
      db: testDb.db,
      logger,
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      retryPolicy: { baseDelayMs: 0, backoffFactor: 1 },
    })
  }
  return jobs
    .listJobsForOrganization(organizationId, 50, testDb.db)
    .filter((job) => job.kind === DISCORD_DELETE_JOB_KIND)
}

type Target = 'category' | 'student-channels'
/** Runs the queued jobs' payloads directly, `first` first. */
async function runInOrder(first: Target) {
  const payloads = jobs
    .listJobsForOrganization(organizationId, 50, testDb.db)
    .map((job) => JSON.parse(job.payload!) as { target: Target })
    .sort((a, b) => Number(b.target === first) - Number(a.target === first))
  const reports = []
  for (const payload of payloads) {
    reports.push(
      await handler()(payload, {
        organizationId,
        jobId: 'direct',
        attempts: 1,
        db: testDb.db,
        logger,
      })
    )
  }
  return reports
}

/** All a deletion leaves behind: job rows and log lines, errors spelled out. */
const everything = () =>
  JSON.stringify(jobs.listJobsForOrganization(organizationId, 50, testDb.db)) +
  inspect([logger.infoCalls, logger.warnCalls, logger.errorCalls], {
    depth: 10,
  })

describe('another course’s student channels (SRV-13, SRV-15)', () => {
  /** Last term lists the students category; this term's import then fills it. */
  async function sharedCategory() {
    await importRoster(courseId, 'ada')
    listCategory(courseId, STUDENTS)
    const spring = nextTerm()
    await importRoster(spring, 'grace')
    expect(namesIn(STUDENTS)).toEqual(['ada', 'grace'])
    return spring
  }

  it('survive deleting last term’s course, whose category they are in', async () => {
    await sharedCategory()

    await deleteCourse()
    const finished = await runJobs()

    // The whole category is left, this course's own channel in it going
    // through its record instead.
    expect(namesIn(STUDENTS)).toEqual(['grace'])
    const refused = finished.find((job) => job.status === 'failed')!
    expect(refused.lastError).toBe(
      `discordServers.delete: stopped deleting the category "${STUDENTS}": it holds a student channel of course "${TITLE}"`
    )
    expect(refused.attempts).toBe(1)
    expect(finished.map((job) => job.status).sort()).toEqual([
      'failed',
      'succeeded',
      'succeeded',
    ])
  })

  it('survive deleting just the category, with nothing in it deleted', async () => {
    await sharedCategory()
    const course = courses.getCourse(organizationId, courseId, testDb.db)!
    const listed = course.categories.find((entry) => entry.name === STUDENTS)!
    const before = remaining()

    await dispatch(
      deleteDiscordCategoryAction,
      { categoryId: listed.id, categoryName: STUDENTS, serverId: guildId },
      context()
    )
    const [job] = await runJobs()

    expect(remaining()).toEqual(before)
    expect(job!.status).toBe('failed')
    expect(job!.lastError).not.toContain('grace')
  })

  it('survive a single channel deletion that names one, without naming it', async () => {
    await sharedCategory()
    const course = courses.getCourse(organizationId, courseId, testDb.db)!
    const listed = course.categories.find((entry) => entry.name === STUDENTS)!
    const added = courses.addCourseChannel(
      organizationId,
      listed.id,
      { name: 'grace', adminsOnly: false },
      testDb.db
    )
    if (!added?.ok) throw new Error('setup failed')

    await dispatch(
      deleteDiscordChannelAction,
      {
        channelId: added.channel.id,
        channelName: 'grace',
        categoryName: STUDENTS,
        serverId: guildId,
      },
      context()
    )
    const [job] = await runJobs()

    expect(namesIn(STUDENTS)).toEqual(['ada', 'grace'])
    expect(job!.status).toBe('failed')
    expect(job!.lastError).not.toContain('grace')
  })

  it('do not stop a category deletion asked for by their own course', async () => {
    await importRoster(courseId, 'ada')
    listCategory(courseId, STUDENTS)
    const course = courses.getCourse(organizationId, courseId, testDb.db)!

    await dispatch(
      deleteDiscordCategoryAction,
      {
        categoryId: course.categories[1]!.id,
        categoryName: STUDENTS,
        serverId: guildId,
      },
      context()
    )
    const [job] = await runJobs()

    expect(job!.status).toBe('succeeded')
    expect(hasCategory(STUDENTS)).toBe(false)
  })

  it('stop mattering once their course is deleted', async () => {
    const spring = await sharedCategory()
    courses.softDeleteCourse(organizationId, spring, ownerId, testDb.db)

    await deleteCourse()
    await runJobs()

    expect(hasCategory(STUDENTS)).toBe(false)
  })

  it('stop a deletion already under way, once they are recorded', async () => {
    listCategory(courseId, STUDENTS)
    discordServer.setGuildChannels(guildId, [
      category('cat-s', STUDENTS),
      channel('one', 'one', 'cat-s'),
      channel('two', 'two', 'cat-s'),
    ])
    const spring = nextTerm()
    await deleteCourse()
    const student = people.resolvePersonByIdentity(
      organizationId,
      { surface: 'discord', externalId: 'late' },
      testDb.db
    )

    await runJobs(() => {
      rosterChannelAssignments.recordChannelAssignment(
        organizationId,
        { courseId: spring, personId: student.id, discordChannelId: 'two' },
        testDb.db
      )
    })

    expect(remaining()).toContain('two')
    expect(remaining()).not.toContain('one')
  })
})

describe('student channels roster import made (SRV-15)', () => {
  it('go with the course, and the categories they leave empty', async () => {
    await importRoster(courseId, 'ada', 'grace')
    expect(namesIn(STUDENTS)).toEqual(['ada', 'grace'])

    const result = await deleteCourse()
    const finished = await runJobs()

    expect(result.studentChannels).not.toBeNull()
    expect(finished.map((job) => job.status)).toEqual([
      'succeeded',
      'succeeded',
    ])
    expect(remaining()).toEqual(['cat-other', 'c-loose'])
    const report = finished.find(
      (job) => job.id === result.studentChannels!.jobId
    )!.result!
    expect(JSON.parse(report)).toEqual({
      courseId,
      guildId,
      target: 'student-channels',
      notFound: false,
      deletedChannelCount: 2,
      deletedCategoryCount: 1,
    })
    expect(everything()).not.toMatch(/\bada\b|grace/)
  })

  it('are not named by a deletion that fails either', async () => {
    await importRoster(courseId, 'ada', 'grace')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')
    await deleteCourse()
    discordServer.failChannelDelete(403, { code: 50013 })

    const [job] = await runJobs()

    expect(job!.status).toBe('failed')
    expect(everything()).toContain(job!.lastError)
    expect(everything()).not.toMatch(/\bada\b|grace/)
  })

  it('go even when the course lists no category', async () => {
    await importRoster(courseId, 'ada')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')

    const result = await deleteCourse()
    await runJobs()

    expect(result.deletions).toEqual([])
    expect(hasCategory(STUDENTS)).toBe(false)
  })

  it('are found wherever they are, and nothing else is deleted', async () => {
    await importRoster(courseId, 'ada', 'grace', 'alan')
    const channels = guild()
    const id = (name: string) => channels.find((c) => c.name === name)!.id
    discordServer.setGuildChannels(guildId, [
      // One moved out of every category, one beside a handmade channel.
      ...channels.map((entry) =>
        entry.id === id('ada')
          ? { ...entry, parent_id: null }
          : entry.id === id('grace')
            ? { ...entry, parent_id: 'cat-other' }
            : entry
      ),
      channel('handmade', 'ada-notes', 'cat-other'),
    ])

    await deleteCourse()
    await runJobs()

    expect(remaining()).toEqual(['cat-other', 'c-loose', 'handmade'])
  })

  it('leave a category a live course lists', async () => {
    await importRoster(courseId, 'ada')
    nextTerm([{ name: STUDENTS, channels: [] }])

    await deleteCourse()
    const finished = await runJobs()

    expect(finished.map((job) => job.status)).toEqual([
      'succeeded',
      'succeeded',
    ])
    expect(hasCategory(STUDENTS)).toBe(true)
    expect(namesIn(STUDENTS)).toEqual([])
  })

  it.each<Target>(['category', 'student-channels'])(
    'are cleared cleanly from a listed category when the %s job runs first',
    async (first) => {
      await importRoster(courseId, 'ada', 'grace')
      listCategory(courseId, STUDENTS)
      await deleteCourse()

      const reports = await runInOrder(first)

      expect(remaining()).toEqual(['cat-other', 'c-loose'])
      // Neither category job reports its category as missing.
      expect(
        (reports as { target: string }[]).filter(
          (report) => report.target === 'category'
        )
      ).toMatchObject([{ notFound: false }, { notFound: false }])
    }
  )

  it('take the emptied category on a retry, after its deletion failed', async () => {
    await importRoster(courseId, 'ada')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')
    await deleteCourse()
    // The channel goes; the category's deletion then fails once.
    discordServer.failChannelDelete(500, {}, 1)

    const [job] = await runJobs()

    expect(job!.attempts).toBe(2)
    expect(job!.status).toBe('succeeded')
    expect(hasCategory(STUDENTS)).toBe(false)
  })

  it('count one deleted by somebody else meanwhile as done', async () => {
    await importRoster(courseId, 'ada', 'grace')
    await deleteCourse()
    discordServer.failChannelDelete(404, { code: 10003 })

    const finished = await runJobs()

    expect(finished.map((job) => job.status)).toEqual([
      'succeeded',
      'succeeded',
    ])
  })

  it('wait out a rate limit', async () => {
    await importRoster(courseId, 'ada')
    await deleteCourse()
    discordServer.failChannelDelete(429, { retry_after: 0 })

    const finished = await runJobs()

    expect(finished.map((job) => job.attempts)).toEqual([1, 1])
    expect(hasCategory(STUDENTS)).toBe(false)
  })

  it('stop going once the server is disconnected', async () => {
    await importRoster(courseId, 'ada', 'grace')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')
    await deleteCourse()

    const [job] = await runJobs(() => {
      discordServers.removeDiscordServerBinding(
        organizationId,
        guildId,
        testDb.db
      )
    })

    expect(job!.status).toBe('failed')
    expect(namesIn(STUDENTS)).toHaveLength(1)
  })

  it('stay if the server has been disconnected', async () => {
    await importRoster(courseId, 'ada')
    await deleteCourse()
    discordServers.removeDiscordServerBinding(
      organizationId,
      guildId,
      testDb.db
    )

    const finished = await runJobs()

    expect(finished.map((job) => job.status)).toEqual(['failed', 'failed'])
    expect(namesIn(STUDENTS)).toEqual(['ada'])
  })
})

describe('a course restored before its jobs run (SRV-15)', () => {
  beforeEach(async () => {
    await importRoster(courseId, 'ada')
    await deleteCourse()
  })

  it('keeps everything', async () => {
    courses.restoreCourse(organizationId, courseId, testDb.db)
    const before = remaining()

    const finished = await runJobs()

    expect(remaining()).toEqual(before)
    expect(finished.map((job) => job.status)).toEqual(['failed', 'failed'])
    expect(finished[0]!.lastError).toContain('has been restored')
  })

  it.each([
    [
      'from Bloombot only',
      () => {
        courses.softDeleteCourse(organizationId, courseId, ownerId, testDb.db)
      },
    ],
    [
      'with Discord turned off',
      () => {
        testDb.db.$client.exec('UPDATE courses SET discord_enabled = 0')
      },
    ],
  ])(
    'keeps everything when it is then changed, deleted again %s',
    async (_, change) => {
      courses.restoreCourse(organizationId, courseId, testDb.db)
      // A later deletion, so its timestamp differs.
      await new Promise((resolve) => setTimeout(resolve, 5))
      change()
      const before = remaining()

      await runJobs()

      expect(remaining()).toEqual(before)
    }
  )

  it('stops between two deletions', async () => {
    await runJobs(() => {
      courses.restoreCourse(organizationId, courseId, testDb.db)
    })

    // One deletion happened before the restore; nothing after it.
    expect(guild()).toHaveLength(5)
  })
})

describe('a course restored and deleted again while a job runs (SRV-15)', () => {
  /** Once, after the first deletion: restore, then delete from Bloombot only. */
  function redelete() {
    let done = false
    return () => {
      if (done) return
      done = true
      const stamp = Date.now()
      courses.restoreCourse(organizationId, courseId, testDb.db)
      while (Date.now() === stamp) continue
      courses.softDeleteCourse(organizationId, courseId, ownerId, testDb.db)
    }
  }

  it('stops a category job between two deletions', async () => {
    await deleteCourse()

    const [job] = await runJobs(redelete())

    expect(job!.status).toBe('failed')
    expect(remaining()).toContain('cat-general')
  })

  it('stops the student channel job between two deletions', async () => {
    await importRoster(courseId, 'ada', 'grace')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')
    await deleteCourse()

    const [job] = await runJobs(redelete())

    expect(job!.status).toBe('failed')
    expect(namesIn(STUDENTS)).toHaveLength(1)
  })

  it('keeps an emptied category once the course is restored', async () => {
    await importRoster(courseId, 'ada')
    testDb.db.$client.exec('DELETE FROM course_channels')
    testDb.db.$client.exec('DELETE FROM course_categories')
    await deleteCourse()

    // Its one student channel goes, then the restore, before the category.
    const [job] = await runJobs(redelete())

    expect(job!.status).toBe('failed')
    expect(hasCategory(STUDENTS)).toBe(true)
    expect(namesIn(STUDENTS)).toEqual([])
  })
})
