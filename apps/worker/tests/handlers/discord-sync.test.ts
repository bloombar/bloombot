/**
 * SRV-14: the `discordServers.sync` handler, against a real throwaway
 * database and the loopback fake of Discord's guild endpoints. The student
 * names below are synthetic, and must appear nowhere in what a run returns,
 * stores or logs.
 */

import { randomUUID } from 'node:crypto'

import {
  courses,
  jobs,
  people,
  projects,
  rosterChannelAssignments,
  schema,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createDiscordSyncHandler,
  DISCORD_SYNC_JOB_KIND,
  type DiscordSyncReport,
} from '../../src/handlers/discord-sync.js'
import {
  createRosterImportHandler,
  type RosterImportReport,
} from '../../src/handlers/roster-import.js'
import {
  createDiscordScaffoldHandler,
  type ScaffoldReport,
} from '../../src/handlers/discord-scaffold.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import {
  FAKE_BOT_USER_ID,
  FakeDiscordGuildServer,
} from '../helpers/fake-discord-guild-server.js'
import { seedOrganizationWithBoundCourse } from '../helpers/seed.js'
import { createTestDatabase, type TestDatabase } from '../helpers/test-db.js'

let testDb: TestDatabase
let discordServer: FakeDiscordGuildServer

beforeEach(async () => {
  testDb = createTestDatabase()
  discordServer = await FakeDiscordGuildServer.start()
})

afterEach(async () => {
  testDb.cleanup()
  await discordServer.stop()
})

const VIEW = '1024'
const category = (id: string, name: string, overwrites: unknown[] = []) => ({
  id,
  type: 4,
  name,
  parent_id: null,
  permission_overwrites: overwrites,
})
const channel = (
  id: string,
  name: string,
  parent: string | null,
  extra: Record<string, unknown> = {}
) => ({ id, type: 0, name, parent_id: parent, ...extra })
const member = (id: string) => ({ id, type: 1, allow: VIEW, deny: '0' })

function client() {
  return createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
}

function handler() {
  return createDiscordSyncHandler({
    discordRestClient: client(),
    botToken: 'bot-token',
  })
}

/** SRV-18 — a report without the permissions new rows carry, which `channel-permissions.test.ts` covers. */
const withoutPermissions = (json: string) =>
  JSON.parse(json, (key, value: unknown) =>
    key === 'permissions' ? undefined : value
  ) as DiscordSyncReport

async function sync(seeded: {
  organizationId: string
  courseId: string
}): Promise<DiscordSyncReport> {
  return withoutPermissions(
    JSON.stringify(
      await handler()(
        { courseId: seeded.courseId },
        {
          organizationId: seeded.organizationId,
          jobId: randomUUID(),
          attempts: 1,
          db: testDb.db,
          logger: createFakeLogger(),
        }
      )
    )
  )
}

const creates = () =>
  discordServer.requests.filter(
    (request) => request.method === 'POST' && /channels$/.test(request.path)
  )

function addCourse(
  organizationId: string,
  title: string,
  categories: courses.NewCourseCategory[],
  enabled = false
) {
  const project = projects.createProject(
    organizationId,
    { name: `${title} term` },
    testDb.db
  )
  const result = courses.createCourse(
    organizationId,
    {
      projectId: project.id,
      title,
      enabled,
      adminsRole: null,
      studentsRole: null,
      categories,
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

/** Runs the sync as the worker does, returning the stored job row and everything logged. */
async function runAsJob(seeded: { organizationId: string; courseId: string }) {
  const job = jobs.enqueueJob(
    seeded.organizationId,
    {
      kind: DISCORD_SYNC_JOB_KIND,
      payload: { courseId: seeded.courseId },
      maxAttempts: 1,
    },
    testDb.db
  )
  const logger = createFakeLogger()
  const handlers = new HandlerRegistry()
  handlers.register(DISCORD_SYNC_JOB_KIND, handler())
  await runNextJob({
    db: testDb.db,
    logger,
    handlers,
    owner: 'test-worker',
    leaseMs: 60_000,
    handlerTimeoutMs: 60_000,
    retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
  })
  const stored = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
  return {
    stored,
    everything: JSON.stringify(stored) + JSON.stringify(logger),
  }
}

const storedCourse = (seeded: { organizationId: string; courseId: string }) =>
  courses.getCourse(seeded.organizationId, seeded.courseId, testDb.db)!

/** Saves what a sync found into the course, as the editor would. */
function saveFound(
  seeded: { organizationId: string; courseId: string },
  found: DiscordSyncReport['categories']
) {
  const stored = storedCourse(seeded)
  const result = courses.updateCourse(
    seeded.organizationId,
    seeded.courseId,
    {
      projectId: stored.projectId,
      title: stored.title,
      enabled: stored.enabled,
      adminsRole: stored.adminsRole,
      studentsRole: stored.studentsRole,
      categories: stored.categories.map((entry) => ({
        name: entry.name,
        channels: [
          ...entry.channels,
          ...(
            found.find((other) => other.name === entry.name)?.channels ?? []
          ).map((added) => ({ ...added, private: true })),
        ],
      })),
    },
    testDb.db
  )
  expect(result?.ok).toBe(true)
}

const denyEveryone = (guildId: string) => ({
  id: guildId,
  type: 0,
  allow: '0',
  deny: VIEW,
})

/** Marks `discordChannelId` as one student's own, as roster import records it. */
function recordStudentChannel(
  seeded: { organizationId: string; courseId: string },
  discordChannelId: string
) {
  const person = people.createPerson(seeded.organizationId, {}, testDb.db)
  rosterChannelAssignments.recordChannelAssignment(
    seeded.organizationId,
    { courseId: seeded.courseId, personId: person.id, discordChannelId },
    testDb.db
  )
}

describe('discordServers.sync: team and student channels (SRV-16)', () => {
  it('imports the channels of a TEAMS category, private where they name people', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web - TEAMS 01', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - TEAMS 01'),
      channel('c-a', 'team-alpha', 'cat-1', {
        permission_overwrites: [
          denyEveryone(seeded.guildId),
          member('u-1'),
          member('u-2'),
        ],
      }),
      // One member is enough in a team category.
      channel('c-b', 'team-beta', 'cat-1', {
        permission_overwrites: [member('u-3')],
      }),
      // Admins-only beside those: a team whose members were never added.
      channel('c-c', 'team-gamma', 'cat-1', {
        permission_overwrites: [denyEveryone(seeded.guildId)],
      }),
      channel('c-d', 'lounge', 'cat-1'),
      channel('c-rec', 'ada-lovelace', 'cat-1', {
        permission_overwrites: [member('u-ada')],
      }),
    ])
    recordStudentChannel(seeded, 'c-rec')

    const { stored, everything } = await runAsJob(seeded)

    expect(stored.status).toBe('succeeded')
    const report = withoutPermissions(stored.result!)
    expect(report.categories).toEqual([
      {
        name: 'Web - TEAMS 01',
        channels: [{ name: 'lounge', adminsOnly: false }],
      },
    ])
    // A panel from before this reads `categories` alone, and would save what
    // it found as ordinary channels: no private one may be there.
    expect(report.privateChannels).toEqual([
      {
        name: 'Web - TEAMS 01',
        channels: [
          { name: 'team-alpha', adminsOnly: true },
          { name: 'team-beta', adminsOnly: false },
          { name: 'team-gamma', adminsOnly: true },
        ],
      },
    ])
    expect(JSON.stringify(report.categories)).not.toMatch(
      /team-(alpha|beta|gamma)/
    )
    expect(report.notListed).toEqual([{ category: 'Web - TEAMS 01', count: 1 }])
    expect(everything).not.toContain('ada-lovelace')
  })

  it('leaves an admins-only channel of a TEAMS category alone when no channel there names anyone', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web-Teams-2', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web-Teams-2'),
      channel('c-c', 'staff', 'cat-1', {
        permission_overwrites: [denyEveryone(seeded.guildId)],
      }),
    ])
    expect((await sync(seeded)).categories[0]?.channels).toEqual([
      { name: 'staff', adminsOnly: true },
    ])
  })

  it.each(['Project rooms', 'Web - TEAMS 09'])(
    'offers nothing from the unlisted category "%s" holding a recorded channel',
    async (name) => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
      discordServer.setGuildChannels(seeded.guildId, [
        category('cat-1', name),
        channel('c-rec', 'ada-lovelace', 'cat-1'),
        channel('c-other', 'alan-turing', 'cat-1'),
      ])
      recordStudentChannel(seeded, 'c-rec')

      expect((await sync(seeded)).categories).toEqual([])
    }
  )

  it('counts a student category per category, naming nothing anywhere', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web - STUDENTS 01', channels: [] },
      {
        name: 'Web - STUDENTS 02',
        channels: [{ name: 'Start Here', adminsOnly: false }],
      },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - STUDENTS 01'),
      channel('c-temp', 'temp', 'cat-1'),
      channel('c-voice', 'zz-voice', 'cat-1', { type: 2 }),
      channel('c-ada', 'ada-lovelace', 'cat-1', {
        permission_overwrites: [member('u-ada')],
      }),
      channel('c-alan', 'alan-turing', 'cat-1'),
      category('cat-2', 'Web - STUDENTS 02'),
      channel('c-start', 'start-here', 'cat-2'),
      channel('c-grace', 'grace-hopper', 'cat-2', {
        permission_overwrites: [member('u-g'), member('u-ta')],
      }),
    ])

    const { stored, everything } = await runAsJob(seeded)

    expect(stored.status).toBe('succeeded')
    const report = withoutPermissions(stored.result!)
    expect(report.categories).toEqual([])
    expect(report.notListed).toEqual([
      { category: 'Web - STUDENTS 01', count: 2 },
      { category: 'Web - STUDENTS 02', count: 1 },
    ])
    for (const name of ['ada-lovelace', 'alan-turing', 'grace-hopper']) {
      expect(everything).not.toContain(name)
    }
  })

  // A student's channel with a tutor added names two people.
  it('in any other listed category, leaves out every channel naming people, however many', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Projects', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Projects'),
      channel('c-pair', 'grace-hopper', 'cat-1', {
        permission_overwrites: [
          member(FAKE_BOT_USER_ID),
          member('u-1'),
          member('u-2'),
        ],
      }),
      // The bot is not a person.
      channel('c-one', 'ada-lovelace', 'cat-1', {
        permission_overwrites: [member(FAKE_BOT_USER_ID), member('u-ada')],
      }),
      channel('c-staff', 'hidden-room', 'cat-1', {
        permission_overwrites: [denyEveryone(seeded.guildId)],
      }),
      channel('c-open', 'open-room', 'cat-1'),
    ])

    const { stored, everything } = await runAsJob(seeded)

    const report = withoutPermissions(stored.result!)
    expect(report.categories[0]?.channels).toEqual([
      { name: 'open-room', adminsOnly: false },
    ])
    expect(report.notListed).toEqual([{ category: 'Projects', count: 3 }])
    expect(everything).not.toContain('grace-hopper')
    expect(everything).not.toContain('ada-lovelace')
    expect(everything).not.toContain('hidden-room')
  })

  it('adds nothing twice, and never recreates a private channel deleted on Discord', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web - TEAMS 01', channels: [] },
    ])
    const teams = [
      category('cat-1', 'Web - TEAMS 01'),
      channel('c-a', 'team-alpha', 'cat-1', {
        permission_overwrites: [member(FAKE_BOT_USER_ID), member('u-1')],
      }),
    ]
    discordServer.setGuildChannels(seeded.guildId, teams)
    saveFound(seeded, (await sync(seeded)).privateChannels)
    expect(storedCourse(seeded).categories[0]!.channels).toMatchObject([
      { name: 'team-alpha', private: true },
    ])

    const second = await sync(seeded)
    expect(second.categories).toEqual([])
    expect(second.privateChannels).toEqual([])
    expect(second.notListed).toEqual([])
    expect(creates()).toEqual([])

    // Deleted in Discord: only the placeholder goes into the emptied category.
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - TEAMS 01'),
    ])
    const third = await sync(seeded)
    expect(creates().map((request) => request.body?.['name'])).toEqual(['temp'])
    expect(third.created).toEqual({ categories: 0, channels: 1 })

    const scaffolded = (await createDiscordScaffoldHandler({
      discordRestClient: client(),
      botToken: 'bot-token',
    })(
      { courseId: seeded.courseId },
      {
        organizationId: seeded.organizationId,
        jobId: randomUUID(),
        attempts: 1,
        db: testDb.db,
        logger: createFakeLogger(),
      }
    )) as ScaffoldReport
    expect(scaffolded.categories[0]?.privateNotCreated).toEqual(['team-alpha'])
    expect(scaffolded.categories[0]?.channels.map((c) => c.name)).toEqual([
      'temp',
    ])
    // The placeholder is ours, not a stray.
    expect(scaffolded.undeclaredChannels).toEqual([])
    expect(creates()).toHaveLength(1)
  })

  it('recreates a missing category with its ordinary channels, not its private ones', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: 'Web - TEAMS 01',
        channels: [
          { name: 'team-alpha', adminsOnly: false, private: true },
          { name: 'briefing', adminsOnly: false },
        ],
      },
    ])
    await sync(seeded)
    expect(creates().map((request) => request.body?.['name'])).toEqual([
      'Web - TEAMS 01',
      'briefing',
    ])
  })

  it("repairs the bot's access to a private channel that exists, and changes nothing else", async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: 'Web - TEAMS 01',
        channels: [{ name: 'team-alpha', adminsOnly: false, private: true }],
      },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - TEAMS 01', [member(FAKE_BOT_USER_ID)]),
      channel('c-a', 'team-alpha', 'cat-1', {
        permission_overwrites: [member('u-1')],
      }),
    ])
    await sync(seeded)
    // Roles aside, which the scaffold creates for any course.
    expect(
      discordServer
        .writeRequests()
        .filter((request) => !request.path.endsWith('/roles'))
        .map((request) => `${request.method} ${request.path}`)
    ).toEqual([`PUT /channels/c-a/permissions/${FAKE_BOT_USER_ID}`])
  })
})

describe('the scaffold report never names a possibly private channel (SRV-16)', () => {
  it('counts them instead, in the stored job row and the logs', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web - STUDENTS 01', channels: [] },
      { name: 'Web - TEAMS 01', channels: [] },
      { name: 'Projects', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - STUDENTS 01'),
      channel('c-ada', 'ada-lovelace', 'cat-1'),
      channel('c-voice', 'alan-turing', 'cat-1', { type: 2 }),
      category('cat-2', 'Web - TEAMS 01'),
      channel('c-team', 'team-hopper', 'cat-2', {
        permission_overwrites: [member('u-g'), member('u-h')],
      }),
      channel('c-rec', 'katherine-johnson', 'cat-2'),
      channel('c-lounge', 'lounge', 'cat-2'),
      category('cat-3', 'Projects'),
      channel('c-mine', 'edsger-dijkstra', 'cat-3', {
        permission_overwrites: [member('u-e')],
      }),
      channel('c-hidden', 'mary-jackson', 'cat-3', {
        permission_overwrites: [denyEveryone(seeded.guildId)],
      }),
      channel('c-old', 'old-stuff', 'cat-3'),
      // Unlisted: one named for a person, one not.
      category('cat-4', 'annie-easley', [member('u-a')]),
      category('cat-5', 'Leftover'),
    ])
    recordStudentChannel(seeded, 'c-rec')
    // Undeclared categories holding a person's channel, by record or by name.
    discordServer.setGuildChannels(seeded.guildId, [
      ...discordServer.guildChannelsFor(seeded.guildId),
      category('cat-6', 'hedy-lamarr'),
      channel('c-hedy', 'notes', 'cat-6'),
      category('cat-7', 'joan-clarke'),
      channel('c-joan', 'desk', 'cat-7', {
        permission_overwrites: [member('u-j')],
      }),
    ])
    recordStudentChannel(seeded, 'c-hedy')

    const job = jobs.enqueueJob(
      seeded.organizationId,
      {
        kind: 'discordServers.scaffold',
        payload: { courseId: seeded.courseId },
        maxAttempts: 1,
      },
      testDb.db
    )
    const logger = createFakeLogger()
    const handlers = new HandlerRegistry()
    handlers.register(
      'discordServers.scaffold',
      createDiscordScaffoldHandler({
        discordRestClient: client(),
        botToken: 'bot-token',
      })
    )
    await runNextJob({
      db: testDb.db,
      logger,
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
    })

    const stored = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
    expect(stored.status).toBe('succeeded')
    const report = JSON.parse(stored.result!) as ScaffoldReport
    expect(report.undeclaredChannels).toEqual(['lounge', 'old-stuff'])
    expect(report.undeclaredCategories).toEqual(['Leftover'])
    expect(report.undeclaredPrivate).toBe(9)
    const everything = JSON.stringify(stored) + JSON.stringify(logger)
    for (const name of [
      'ada-lovelace',
      'alan-turing',
      'team-hopper',
      'katherine-johnson',
      'edsger-dijkstra',
      'mary-jackson',
      'annie-easley',
      'hedy-lamarr',
      'joan-clarke',
    ]) {
      expect(everything).not.toContain(name)
    }
  })
})

describe("the scaffold report's `temp` exemption (SRV-4, SRV-16)", () => {
  // In a student category every other undeclared channel is only counted.
  it('still names an undeclared `temp` where its siblings are not named', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: 'Web - STUDENTS 01',
        channels: [{ name: 'start-here', adminsOnly: false }],
      },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - STUDENTS 01'),
      channel('c-start', 'start-here', 'cat-1'),
      channel('c-temp', 'temp', 'cat-1'),
      channel('c-ada', 'ada-lovelace', 'cat-1'),
    ])

    const report = (await createDiscordScaffoldHandler({
      discordRestClient: client(),
      botToken: 'bot-token',
    })(
      { courseId: seeded.courseId },
      {
        organizationId: seeded.organizationId,
        jobId: randomUUID(),
        attempts: 1,
        db: testDb.db,
        logger: createFakeLogger(),
      }
    )) as ScaffoldReport

    expect(report.undeclaredChannels).toEqual(['temp'])
    expect(report.undeclaredPrivate).toBe(1)
  })
})

describe('discordServers.sync handler (SRV-14)', () => {
  it('creates what Discord lacks, and reports what the course lacks without storing it', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: 'Week 1',
        channels: [
          { name: 'General Chat', adminsOnly: false },
          { name: 'labs', adminsOnly: false },
        ],
      },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'week1'),
      channel('c-general', 'general-chat', 'cat-1'),
      channel('c-office', 'office-hours', 'cat-1'),
      channel('c-news', 'news', 'cat-1', { type: 5 }),
      channel('c-voice', 'lounge', 'cat-1', { type: 2 }),
      channel('c-loose', 'loose', null),
      category('cat-2', 'Week 2'),
      channel('c-read', 'reading', 'cat-2'),
    ])

    const report = await sync(seeded)

    expect(report).toEqual({
      courseId: seeded.courseId,
      guildId: seeded.guildId,
      created: { categories: 0, channels: 1 },
      notListed: [],
      privateChannels: [],
      categories: [
        {
          name: 'Week 1',
          channels: [
            { name: 'office-hours', adminsOnly: false },
            { name: 'news', adminsOnly: false },
          ],
        },
        {
          name: 'Week 2',
          channels: [{ name: 'reading', adminsOnly: false }],
        },
      ],
    })
    expect(creates().map((request) => request.body?.['name'])).toEqual(['labs'])
    const stored = courses.getCourse(
      seeded.organizationId,
      seeded.courseId,
      testDb.db
    )!
    expect(stored.categories.map((entry) => entry.name)).toEqual(['Week 1'])
    expect(stored.categories[0]!.channels).toHaveLength(2)
  })

  it('finds nothing on a second run once what it found is saved', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-9', 'Extras'),
      channel('c-extra', 'extra', 'cat-9'),
    ])
    const first = await sync(seeded)
    expect(first.created).toEqual({ categories: 1, channels: 1 })
    expect(first.categories.map((entry) => entry.name)).toEqual(['Extras'])
    const made = creates().length

    const stored = courses.getCourse(
      seeded.organizationId,
      seeded.courseId,
      testDb.db
    )!
    const updated = courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      {
        projectId: stored.projectId,
        title: stored.title,
        enabled: stored.enabled,
        adminsRole: stored.adminsRole,
        studentsRole: stored.studentsRole,
        categories: [
          { name: 'Week 1', channels: [] },
          { name: 'Extras', channels: [{ name: 'extra', adminsOnly: false }] },
        ],
      },
      testDb.db
    )
    expect(updated?.ok).toBe(true)

    const second = await sync(seeded)
    expect(second).toMatchObject({
      created: { categories: 0, channels: 0 },
      categories: [],
    })
    expect(creates()).toHaveLength(made)
  })

  // The reported failure: a full student category, listed with no channels.
  it('adds no placeholder to a listed category that already holds channels, full or not', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Web - STUDENTS 01', channels: [] },
      { name: 'Web - TEAMS 01', channels: [] },
      { name: 'Week 1', channels: [{ name: 'labs', adminsOnly: false }] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Web - STUDENTS 01'),
      ...Array.from({ length: 50 }, (_, index) =>
        channel(`c-${index}`, `student-${index}`, 'cat-1', {
          permission_overwrites: [member(`member-${index}`)],
        })
      ),
      category('cat-2', 'Web - TEAMS 01'),
      channel('c-team', 'team-a', 'cat-2'),
      category('cat-3', 'Week 1'),
    ])

    const report = await sync(seeded)

    expect(creates().map((request) => request.body?.['name'])).toEqual(['labs'])
    expect(report.created).toEqual({ categories: 0, channels: 1 })
    expect(report.categories).toEqual([
      {
        name: 'Web - TEAMS 01',
        channels: [{ name: 'team-a', adminsOnly: false }],
      },
    ])
  })

  it('still adds the placeholder to a listed category that is empty on Discord', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1'),
    ])
    await sync(seeded)
    expect(creates().map((request) => request.body?.['name'])).toEqual(['temp'])
  })

  it("still repairs the bot's access to a placeholder that has company", async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1', [member(FAKE_BOT_USER_ID)]),
      channel('c-temp', 'temp', 'cat-1', {
        permission_overwrites: [
          { id: seeded.guildId, type: 0, allow: '0', deny: VIEW },
        ],
      }),
      channel('c-room', 'room', 'cat-1'),
    ])

    await sync(seeded)

    expect(
      discordServer.requests
        .filter((request) => request.method === 'PUT')
        .map((request) => request.path)
    ).toEqual([`/channels/c-temp/permissions/${FAKE_BOT_USER_ID}`])
    expect(creates()).toEqual([])
  })

  it('names what Discord refused, with its code but not its response', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [{ name: 'labs', adminsOnly: false }] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1'),
    ])
    discordServer.failNextChannelCreate(400, {
      code: 30013,
      message: 'secret detail',
    })

    const error = await sync(seeded).catch((caught: unknown) => caught)

    expect(error).toMatchObject({ permanent: true })
    expect(String(error)).toContain(
      'Could not create the channel “labs” in “Week 1”.'
    )
    expect(String(error)).toContain('(Discord error 30013)')
    expect(String(error)).not.toContain('secret detail')

    // A failure that may clear on its own is still retried.
    discordServer.failNextChannelCreate(503, {})
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: false })
  })

  it('says which category is full when a channel the course lists cannot fit', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [{ name: 'labs', adminsOnly: false }] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1'),
      ...Array.from({ length: 50 }, (_, index) =>
        channel(`c-${index}`, `room-${index}`, 'cat-1')
      ),
    ])
    await expect(sync(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringMatching(/“labs”.*“Week 1”.*50 channels/) as string,
    })
    expect(creates()).toEqual([])
  })

  it("leaves the temp placeholder of a bare category alone, and doesn't import it", async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1'),
      channel('c-temp', 'temp', 'cat-1'),
      category('cat-2', 'Empty'),
      channel('c-temp-2', 'temp', 'cat-2'),
    ])

    const report = await sync(seeded)
    expect(report.categories).toEqual([{ name: 'Empty', channels: [] }])
  })

  it('reads admins-only from the real permissions', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
    discordServer.setGuildRoles(seeded.guildId, [
      { id: 'role-students', name: seeded.studentsRole },
    ])
    const denyEveryone = {
      id: seeded.guildId,
      type: 0,
      allow: '0',
      deny: VIEW,
    }
    const students = {
      id: 'role-students',
      type: 0,
      allow: VIEW,
      deny: '0',
    }
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Mixed', [denyEveryone, students]),
      channel('c-open', 'open', 'cat-1'),
      channel('c-staff', 'staff', 'cat-1', {
        permission_overwrites: [denyEveryone, member(FAKE_BOT_USER_ID)],
      }),
    ])

    const report = await sync(seeded)
    expect(report.categories[0]?.channels).toEqual([
      { name: 'open', adminsOnly: false },
      { name: 'staff', adminsOnly: true },
    ])
  })

  it('skips categories another course declares in this server, enabled or not', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
    addCourse(seeded.organizationId, 'Last term', [
      { name: 'Old Week', channels: [{ name: 'general', adminsOnly: false }] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'oldweek'),
      channel('c-1', 'general', 'cat-1'),
    ])

    expect((await sync(seeded)).categories).toEqual([])
  })

  it('imports only the first of two Discord categories named alike', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Projects'),
      channel('c-1', 'one', 'cat-1'),
      category('cat-2', 'projects'),
      channel('c-2', 'two', 'cat-2'),
    ])

    expect((await sync(seeded)).categories).toEqual([
      { name: 'Projects', channels: [{ name: 'one', adminsOnly: false }] },
    ])
  })

  // The whole point of the skip: a private channel's name can be a student's.
  it("never names a student's private channel, in the stored result or the logs", async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Students', channels: [{ name: 'welcome', adminsOnly: false }] },
    ])
    const other = addCourse(seeded.organizationId, 'Other', [])
    const person = people.createPerson(seeded.organizationId, {}, testDb.db)
    rosterChannelAssignments.recordChannelAssignment(
      seeded.organizationId,
      {
        courseId: other.id,
        personId: person.id,
        discordChannelId: 'c-recorded',
      },
      testDb.db
    )
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Students'),
      channel('c-welcome', 'welcome', 'cat-1'),
      channel('c-recorded', 'ada-lovelace', 'cat-1'),
      channel('c-member', 'alan-turing', 'cat-1', {
        permission_overwrites: [member(FAKE_BOT_USER_ID), member('u-alan')],
      }),
      category('cat-2', 'Students 2'),
      channel('c-temp', 'temp', 'cat-2'),
      channel('c-grace', 'grace-hopper', 'cat-2', {
        permission_overwrites: [member('u-grace')],
      }),
      // A private category, whose own name is the student's.
      category('cat-3', 'katherine-johnson', [member('u-kj')]),
      channel('c-inherits', 'edsger-dijkstra', 'cat-3'),
      category('cat-4', 'mary-jackson', [member('u-mj')]),
    ])

    const job = jobs.enqueueJob(
      seeded.organizationId,
      {
        kind: DISCORD_SYNC_JOB_KIND,
        payload: { courseId: seeded.courseId },
        maxAttempts: 1,
      },
      testDb.db
    )
    const logger = createFakeLogger()
    const handlers = new HandlerRegistry()
    handlers.register(DISCORD_SYNC_JOB_KIND, handler())
    await runNextJob({
      db: testDb.db,
      logger,
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
    })

    const stored = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
    expect(stored.status).toBe('succeeded')
    const everything = JSON.stringify(stored) + JSON.stringify(logger)
    for (const name of [
      'ada-lovelace',
      'alan-turing',
      'grace-hopper',
      'katherine-johnson',
      'edsger-dijkstra',
      'mary-jackson',
    ]) {
      expect(everything).not.toContain(name)
    }
    expect(JSON.stringify(stored)).not.toContain('undeclared')
  })

  // Permanently deleting a course or person drops the record of whose channel
  // it was, and an unresolved handle's channel never had a member overwrite:
  // nothing on the channel then says it is a student's.
  describe('a student channel with no record and no member overwrite', () => {
    it.each([
      'Old Course - STUDENTS 01',
      'old course-students-2',
      'PYTHON STUDENTS 7 ',
    ])('is not offered from the unlisted category "%s"', async (name) => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
      discordServer.setGuildChannels(seeded.guildId, [
        category('cat-1', name),
        channel('c-ada', 'ada-lovelace', 'cat-1'),
      ])

      const report = await sync(seeded)
      expect(report.categories).toEqual([])
      expect(JSON.stringify(report)).not.toContain('ada-lovelace')
    })

    it('is not offered from a listed student category, however padded its number', async () => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [
        { name: 'Web - STUDENTS 01', channels: [] },
      ])
      discordServer.setGuildChannels(seeded.guildId, [
        category('cat-1', 'web - students 01'),
        channel('c-ada', 'ada-lovelace', 'cat-1'),
      ])

      const report = await sync(seeded)
      expect(report.categories).toEqual([])
      expect(JSON.stringify(report)).not.toContain('ada-lovelace')
    })

    it.each([
      { listed: true, name: 'Project rooms' },
      { listed: false, name: 'Project rooms' },
    ])(
      'is not offered beside a known private channel (listed: $listed)',
      async ({ listed, name }) => {
        const seeded = seedOrganizationWithBoundCourse(
          testDb.db,
          listed ? [{ name, channels: [] }] : []
        )
        discordServer.setGuildChannels(seeded.guildId, [
          category('cat-1', name),
          // What roster import makes for a handle that did not resolve.
          channel('c-ada', 'ada-lovelace', 'cat-1', {
            permission_overwrites: [
              { id: seeded.guildId, type: 0, allow: '0', deny: VIEW },
            ],
          }),
          channel('c-alan', 'alan-turing', 'cat-1', {
            permission_overwrites: [member('u-alan')],
          }),
        ])

        const report = await sync(seeded)
        expect(report.categories).toEqual([])
        expect(JSON.stringify(report)).not.toContain('ada-lovelace')
      }
    )
  })

  it('imports the ordinary channels beside one naming a person, in a listed category', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Week 1'),
      channel('c-office', 'office', 'cat-1'),
      channel('c-ta', 'ta-desk', 'cat-1', {
        permission_overwrites: [member('u-instructor')],
      }),
    ])

    const report = await sync(seeded)
    expect(report.categories).toEqual([
      { name: 'Week 1', channels: [{ name: 'office', adminsOnly: false }] },
    ])
    expect(report.notListed).toEqual([{ category: 'Week 1', count: 1 }])
    expect(JSON.stringify(report)).not.toContain('ta-desk')
  })

  // The real shapes: roster import makes the channels, under a base name the
  // `STUDENTS NN` rule does not know, and the records are then gone (a
  // permanent deletion).
  it.each([
    { adminsRole: 'course-admins', studentsRole: 'course-students' },
    { adminsRole: null, studentsRole: null },
  ])(
    'withholds an unresolved student in a custom-named listed category (students role: $studentsRole)',
    async ({ adminsRole, studentsRole }) => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [
        { name: 'Web Rooms 01', channels: [] },
      ])
      testDb.db.update(schema.courses).set({ adminsRole, studentsRole }).run()
      discordServer.setGuildChannels(seeded.guildId, [
        category('cat-1', 'Web Rooms 01'),
      ])
      discordServer.setGuildMembers(seeded.guildId, [
        { user: { id: 'u-grace', username: 'gracehopper' } },
      ])
      const imported = (await createRosterImportHandler({
        discordRestClient: client(),
        botToken: 'bot-token',
      })(
        {
          courseId: seeded.courseId,
          csvText: [
            'First,Last,Email,Discord,GitHub',
            'Grace,Hopper,gracehopper@example.edu,gracehopper,g',
            'Ada,Lovelace,adalovelace@example.edu,nobody-by-this-name,a',
          ].join('\n'),
          createStudentCategories: true,
          studentCategoryBaseName: 'Web Rooms',
        },
        {
          organizationId: seeded.organizationId,
          jobId: randomUUID(),
          attempts: 1,
          db: testDb.db,
          logger: createFakeLogger(),
        }
      )) as RosterImportReport
      expect(imported.channelsCreated.map((c) => c.channelName)).toEqual([
        'gracehopper',
        'adalovelace',
      ])
      testDb.db.delete(schema.rosterChannelAssignments).run()
      discordServer.setGuildChannels(seeded.guildId, [
        ...discordServer.guildChannelsFor(seeded.guildId),
        // Open in its own right: roster import closed the category.
        channel('c-welcome', 'welcome', 'cat-1', {
          permission_overwrites: [member(FAKE_BOT_USER_ID)],
        }),
      ])

      const report = await sync(seeded)

      expect(report.categories).toEqual([
        {
          name: 'Web Rooms 01',
          channels: [{ name: 'welcome', adminsOnly: false }],
        },
      ])
      expect(report.notListed).toEqual([{ category: 'Web Rooms 01', count: 2 }])
      expect(JSON.stringify(report)).not.toContain('adalovelace')
      expect(JSON.stringify(report)).not.toContain('gracehopper')
    }
  )

  it('skips a new category holding only voice and forum channels, not an empty one', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-1', 'Voice Channels'),
      channel('c-voice', 'General', 'cat-1', { type: 2 }),
      channel('c-forum', 'questions', 'cat-1', { type: 15 }),
      category('cat-2', 'Empty'),
    ])

    expect((await sync(seeded)).categories).toEqual([
      { name: 'Empty', channels: [] },
    ])
  })

  describe('while a Discord deletion is unfinished', () => {
    function enqueueDeletion(
      organizationId: string,
      payload: { courseId: string; guildId: string }
    ) {
      return jobs.enqueueJob(
        organizationId,
        { kind: 'discordServers.delete', payload, maxAttempts: 5 },
        testDb.db
      )
    }

    it.each(['this course', 'another course in this server'])(
      'fails for good before creating anything (%s)',
      async (whose) => {
        const seeded = seedOrganizationWithBoundCourse(testDb.db, [
          { name: 'Week 1', channels: [] },
        ])
        enqueueDeletion(
          seeded.organizationId,
          whose === 'this course'
            ? { courseId: seeded.courseId, guildId: 'elsewhere' }
            : { courseId: 'other', guildId: seeded.guildId }
        )

        await expect(sync(seeded)).rejects.toMatchObject({
          permanent: true,
          message: expect.stringContaining('still in progress'),
        })
        expect(discordServer.writeRequests()).toEqual([])
      }
    )

    it('reports nothing when one is asked for while it runs', async () => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [
        { name: 'Week 1', channels: [] },
      ])
      const client = createDiscordRestClient({
        clientId: 'unused',
        clientSecret: 'unused',
        apiBase: discordServer.baseUrl,
        oauthBase: discordServer.baseUrl,
      })
      const run = createDiscordSyncHandler({
        discordRestClient: {
          ...client,
          async createGuildCategory(...args) {
            enqueueDeletion(seeded.organizationId, {
              courseId: seeded.courseId,
              guildId: seeded.guildId,
            })
            return client.createGuildCategory(...args)
          },
        },
        botToken: 'bot-token',
      })

      await expect(
        run(
          { courseId: seeded.courseId },
          {
            organizationId: seeded.organizationId,
            jobId: randomUUID(),
            attempts: 1,
            db: testDb.db,
            logger: createFakeLogger(),
          }
        )
      ).rejects.toThrow('still in progress')
    })
  })
})
