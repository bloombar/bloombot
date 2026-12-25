/**
 * SRV-18/PORT-9: a sync records permissions, scaffolding applies them to what
 * it creates, and a course file carries them to another course. Against a real
 * throwaway database and the loopback fake of Discord's guild endpoints. Role
 * names, member ids and the student channel name are synthetic, and must
 * appear nowhere in the file, a job row or the logs.
 */

import { randomUUID } from 'node:crypto'

import { createPlatformRegistry, dispatch } from '@bloombot/actions'
import {
  accounts,
  courses,
  discordServers,
  jobs,
  organizations,
  projects,
} from '@bloombot/db'
import {
  createDiscordRestClient,
  PERMISSION_NAMES,
  permissionBits,
  type DiscordRestClient,
} from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createDiscordScaffoldHandler } from '../../src/handlers/discord-scaffold.js'
import {
  createDiscordSyncHandler,
  DISCORD_SYNC_JOB_KIND,
  type DiscordSyncReport,
} from '../../src/handlers/discord-sync.js'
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

interface Overwrite {
  id: string
  type: number
  allow: string
  deny: string
}
interface FakeChannel {
  id: string
  type: number
  name: string
  parent_id: string | null
  permission_overwrites?: Overwrite[]
}

const over = (
  id: string,
  allow: string[] = [],
  deny: string[] = [],
  type = 0
): Overwrite => ({
  id,
  type,
  allow: permissionBits(allow),
  deny: permissionBits(deny),
})
const bot = () =>
  over(
    FAKE_BOT_USER_ID,
    ['view_channel', 'send_messages', 'manage_channels'],
    [],
    1
  )

const client = () =>
  createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
const deps = () => ({ discordRestClient: client(), botToken: 'bot-token' })
const context = (organizationId: string) => ({
  organizationId,
  jobId: randomUUID(),
  attempts: 1,
  db: testDb.db,
  logger: createFakeLogger(),
})

type Seeded = { organizationId: string; courseId: string; guildId: string }

const sync = async (seeded: Seeded) =>
  (await createDiscordSyncHandler(deps())(
    { courseId: seeded.courseId },
    context(seeded.organizationId)
  )) as DiscordSyncReport

const scaffold = async (seeded: Seeded) => {
  await createDiscordScaffoldHandler(deps())(
    { courseId: seeded.courseId },
    context(seeded.organizationId)
  )
}

/** Runs the sync as the worker does, returning the stored job row and everything logged. */
async function runAsJob(seeded: Seeded) {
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
  handlers.register(DISCORD_SYNC_JOB_KIND, createDiscordSyncHandler(deps()))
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
    everything:
      JSON.stringify(stored) +
      JSON.stringify([logger.infoCalls, logger.warnCalls, logger.errorCalls]),
  }
}

const storedCourse = (seeded: Seeded) =>
  courses.getCourse(seeded.organizationId, seeded.courseId, testDb.db)!

/** The course's stored permissions, by `category` and `category/channel`. */
function recorded(seeded: Seeded) {
  return Object.fromEntries(
    storedCourse(seeded).categories.flatMap((category) => [
      [category.name, category.permissions],
      ...category.channels.map((channel) => [
        `${category.name}/${channel.name}`,
        channel.permissions,
      ]),
    ])
  )
}

const guildChannels = (guildId: string) =>
  discordServer.guildChannelsFor(guildId) as FakeChannel[]
const rolesIn = (guildId: string) =>
  discordServer.guildRolesFor(guildId) as { id: string; name: string }[]

/**
 * One channel or category of a server as sorted `subject allow/deny` lines,
 * role ids replaced by what they stand for, or `undefined` with none of its own.
 */
function overwritesOf(
  guildId: string,
  name: string,
  names: { admins: string; students: string }
) {
  const target = guildChannels(guildId).find((entry) => entry.name === name)!
  const roleId = (role: string) =>
    rolesIn(guildId).find((entry) => entry.name === role)?.id
  const subjects = new Map<string | undefined, string>([
    [guildId, 'everyone'],
    [roleId(names.admins), 'admins'],
    [roleId(names.students), 'students'],
    [FAKE_BOT_USER_ID, 'bot'],
  ])
  return target.permission_overwrites
    ?.map(
      (entry) =>
        `${subjects.get(entry.id) ?? 'OTHER'} ${entry.allow}/${entry.deny}`
    )
    .sort()
}

/**
 * Gives the bot a role holding `names` in `guildId`, by default everything
 * short of Administrator. Call after `setGuildRoles`, which replaces the list.
 */
function grantBot(
  guildId: string,
  names: readonly string[] = PERMISSION_NAMES.filter(
    (name) => name !== 'administrator'
  )
) {
  discordServer.setGuildRoles(guildId, [
    ...rolesIn(guildId).filter((role) => role.id !== 'r-bot'),
    { id: 'r-bot', name: 'Bloombot', permissions: permissionBits(names) },
  ] as { id: string; name: string }[])
  discordServer.setBotRoles(guildId, ['r-bot'])
}

const VIEW_SEND = ['view_channel', 'send_messages']
const CATEGORY = 'Web - GLOBAL'
const ROLES = {
  admins: 'staff-fa26-secretname',
  students: 'class-fa26-secretname',
}
const LISTED = [
  {
    name: CATEGORY,
    channels: [
      { name: 'announcements', adminsOnly: false },
      { name: 'staff-room', adminsOnly: true },
      { name: 'chat', adminsOnly: false },
    ],
  },
]

/** A course whose server already holds its structure, set up by hand. */
function seedSource(): Seeded {
  const seeded = seedOrganizationWithBoundCourse(testDb.db, LISTED, {
    adminsRole: ROLES.admins,
    studentsRole: ROLES.students,
  })
  const g = seeded.guildId
  discordServer.setGuildRoles(g, [
    { id: 'r-admins', name: ROLES.admins },
    { id: 'r-students', name: ROLES.students },
    { id: 'r-other', name: 'Ada Lovelace helpers' },
  ])
  grantBot(g)
  // A deny on the category, which the synced channel carries as a copy.
  const category = [
    over(g, [], ['view_channel']),
    bot(),
    over('r-admins', [...VIEW_SEND, 'manage_messages']),
    over('r-students', VIEW_SEND, ['create_public_threads']),
  ]
  discordServer.setGuildChannels(g, [
    {
      id: 'cat',
      type: 4,
      name: CATEGORY,
      parent_id: null,
      permission_overwrites: category,
    },
    {
      id: 'c-ann',
      type: 0,
      name: 'announcements',
      parent_id: 'cat',
      permission_overwrites: [
        over(g, [], ['view_channel']),
        bot(),
        over('r-admins', VIEW_SEND),
        over(
          'r-students',
          ['view_channel', 'read_message_history'],
          ['send_messages']
        ),
        over('r-other', ['view_channel']),
        over('member-777000', ['view_channel'], [], 1),
      ],
    },
    {
      id: 'c-staff',
      type: 0,
      name: 'staff-room',
      parent_id: 'cat',
      permission_overwrites: [
        over(g, [], ['view_channel']),
        bot(),
        over('r-admins', VIEW_SEND),
      ],
    },
    {
      id: 'c-chat',
      type: 0,
      name: 'chat',
      parent_id: 'cat',
      permission_overwrites: category,
    },
  ])
  return seeded
}

describe('a sync records permissions (SRV-18)', () => {
  it('stores what the three subjects have, nothing of its own for a synced channel, and counts the rest', async () => {
    const seeded = seedSource()

    const { stored, everything } = await runAsJob(seeded)

    expect(stored.status).toBe('succeeded')
    const saved = recorded(seeded)
    expect(saved[CATEGORY]).toEqual({
      everyone: { allow: [], deny: ['view_channel'] },
      admins: {
        allow: ['view_channel', 'send_messages', 'manage_messages'],
        deny: [],
      },
      students: {
        allow: ['view_channel', 'send_messages'],
        deny: ['create_public_threads'],
      },
    })
    expect(saved[`${CATEGORY}/announcements`]).toEqual({
      everyone: { allow: [], deny: ['view_channel'] },
      admins: { allow: ['view_channel', 'send_messages'], deny: [] },
      students: {
        allow: ['view_channel', 'read_message_history'],
        deny: ['send_messages'],
      },
      otherRoles: 1,
      members: 1,
    })
    expect(saved[`${CATEGORY}/chat`]).toEqual({})
    const written = JSON.stringify(saved)
    for (const secret of ['777000', 'Lovelace', 'r-other', 'secretname']) {
      expect(written).not.toContain(secret)
    }
    for (const secret of ['777000', 'Lovelace', 'secretname']) {
      expect(everything).not.toContain(secret)
    }
    // Existing channels are never edited (SRV-8).
    expect(discordServer.writeRequests()).toEqual([])
  })

  it('replaces an earlier observation, and keeps the value of something no longer in Discord', async () => {
    const seeded = seedSource()
    await sync(seeded)
    const before = recorded(seeded)
    const channels = guildChannels(seeded.guildId).filter(
      (entry) => entry.id !== 'c-staff'
    )
    channels.find((entry) => entry.id === 'c-ann')!.permission_overwrites = [
      over(seeded.guildId, [], ['view_channel']),
    ]
    discordServer.setGuildChannels(seeded.guildId, channels)
    // Listed but gone: the sync creates it again from what is recorded, and
    // reads it back.
    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/announcements`]).toEqual({
      everyone: { allow: [], deny: ['view_channel'] },
    })
    expect(recorded(seeded)[`${CATEGORY}/staff-room`]).toEqual(
      before[`${CATEGORY}/staff-room`]
    )
  })

  it('leaves a place with no counterpart in Discord as it was', async () => {
    const seeded = seedSource()
    await sync(seeded)
    const before = recorded(seeded)
    // A voice channel of the name is nothing the scaffold would create, nor
    // one this sync records.
    discordServer.setGuildChannels(
      seeded.guildId,
      guildChannels(seeded.guildId).map((entry) =>
        entry.id === 'c-ann' ? { ...entry, type: 2 } : entry
      )
    )
    await sync(seeded)
    expect(recorded(seeded)[`${CATEGORY}/announcements`]).toEqual(
      before[`${CATEGORY}/announcements`]
    )
  })

  it('leaves the stored value where an old role still has an overwrite', async () => {
    const seeded = seedSource()
    await sync(seeded)
    const before = recorded(seeded)
    // The students role is cleared: nothing to move to, so it stays pending.
    const course = storedCourse(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...course, studentsRole: null },
      testDb.db
    )
    const chat = guildChannels(seeded.guildId).find((e) => e.id === 'c-ann')!
    chat.permission_overwrites = [
      over(seeded.guildId, [], ['view_channel']),
      over('r-students', VIEW_SEND),
    ]

    const report = await sync(seeded)

    expect(report.roleTransfer?.pending).toBe(true)
    expect(recorded(seeded)[`${CATEGORY}/announcements`]).toEqual(
      before[`${CATEGORY}/announcements`]
    )
    // Where no old role is left, what is seen is stored, keeping the subject
    // there is no role to look for.
    expect(recorded(seeded)[`${CATEGORY}/staff-room`]).toEqual(
      before[`${CATEGORY}/staff-room`]
    )
  })

  it('records the new role after a role transfer', async () => {
    const seeded = seedSource()
    const course = storedCourse(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...course, studentsRole: 'class-sp27' },
      testDb.db
    )

    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/announcements`]?.students).toEqual({
      allow: ['view_channel', 'read_message_history'],
      deny: ['send_messages'],
    })
  })

  it('returns new rows with their permissions, without storing them or naming anyone', async () => {
    const seeded = seedSource()
    discordServer.setGuildChannels(seeded.guildId, [
      ...guildChannels(seeded.guildId),
      {
        id: 'c-new',
        type: 0,
        name: 'resources',
        parent_id: 'cat',
        permission_overwrites: [
          over(seeded.guildId, [], ['view_channel']),
          over(
            'r-students',
            ['view_channel', 'manage_channels'],
            ['send_messages']
          ),
        ],
      },
      {
        id: 'cat-2',
        type: 4,
        name: 'Labs',
        parent_id: null,
        permission_overwrites: [over(seeded.guildId, [], ['send_messages'])],
      },
    ])

    const report = await sync(seeded)

    expect(report.categories).toEqual([
      {
        name: CATEGORY,
        channels: [
          {
            name: 'resources',
            adminsOnly: false,
            permissions: {
              everyone: { allow: [], deny: ['view_channel'] },
              students: { allow: ['view_channel'], deny: ['send_messages'] },
              dropped: 1,
            },
          },
        ],
      },
      {
        name: 'Labs',
        channels: [],
        permissions: { everyone: { allow: [], deny: ['send_messages'] } },
      },
    ])
    expect(storedCourse(seeded).categories).toHaveLength(1)
  })
})

/** A course holding `recordedOn` permissions and nothing yet in Discord. */
function seedRecorded(
  channel: courses.NewCourseChannel,
  categoryPermissions?: courses.NewCourseCategory['permissions']
): Seeded {
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: CATEGORY, permissions: categoryPermissions, channels: [channel] },
  ])
  grantBot(seeded.guildId)
  return seeded
}

describe('creating with recorded permissions (SRV-18)', () => {
  it('never creates an admins-only channel students or everyone can see', async () => {
    const seeded = seedRecorded({
      name: 'staff-room',
      adminsOnly: true,
      permissions: {
        everyone: { allow: ['view_channel'], deny: [] },
        students: {
          allow: ['view_channel', 'send_messages', 'manage_channels'],
          deny: [],
        },
      },
    })

    await scaffold(seeded)

    expect(
      overwritesOf(seeded.guildId, 'staff-room', {
        admins: 'course-admins',
        students: 'course-students',
      })
    ).toEqual(
      [
        `bot ${bot().allow}/0`,
        `everyone 0/${permissionBits(['view_channel'])}`,
        `admins ${permissionBits(VIEW_SEND)}/0`,
        `students ${permissionBits(['send_messages'])}/0`,
      ].sort()
    )
  })

  it('applies no management ALLOW to students or everyone, and no unknown name, whatever is stored', async () => {
    const seeded = seedRecorded(
      {
        name: 'chat',
        adminsOnly: false,
        permissions: {
          everyone: { allow: ['manage_roles', 'nonsense'], deny: [] },
          students: { allow: ['manage_channels', 'view_channel'], deny: [] },
        },
      },
      {
        everyone: { allow: ['mention_everyone'], deny: ['view_channel'] },
        admins: { allow: ['manage_channels'], deny: [] },
      }
    )

    await scaffold(seeded)

    const names = { admins: 'course-admins', students: 'course-students' }
    expect(overwritesOf(seeded.guildId, 'chat', names)).toEqual(
      [
        `bot ${bot().allow}/0`,
        `students ${permissionBits(['view_channel'])}/0`,
      ].sort()
    )
    expect(overwritesOf(seeded.guildId, CATEGORY, names)).toEqual(
      [
        `bot ${bot().allow}/0`,
        `everyone 0/${permissionBits(['view_channel'])}`,
        `admins ${permissionBits(['manage_channels'])}/0`,
      ].sort()
    )
  })

  it('skips a role that cannot be resolved, and reports it as before', async () => {
    const seeded = seedRecorded({
      name: 'chat',
      adminsOnly: false,
      permissions: { students: { allow: [], deny: ['send_messages'] } },
    })
    const course = storedCourse(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...course, studentsRole: null },
      testDb.db
    )

    await scaffold(seeded)

    // Nothing left to apply, so it inherits, as with nothing recorded.
    const chat = guildChannels(seeded.guildId).find((e) => e.name === 'chat')!
    expect(chat.permission_overwrites).toBeUndefined()
  })

  it('creates exactly as before with nothing recorded', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, LISTED)

    await scaffold(seeded)

    const names = { admins: 'course-admins', students: 'course-students' }
    expect(overwritesOf(seeded.guildId, CATEGORY, names)).toHaveLength(4)
    expect(overwritesOf(seeded.guildId, 'chat', names)).toBeUndefined()
    expect(overwritesOf(seeded.guildId, 'staff-room', names)).toEqual(
      [
        `bot ${bot().allow}/0`,
        `everyone 0/${permissionBits(['view_channel'])}`,
        `admins ${permissionBits(VIEW_SEND)}/0`,
      ].sort()
    )
  })

  it('says which recorded permissions were being applied when Discord refuses them', async () => {
    const seeded = seedRecorded(
      { name: 'chat', adminsOnly: false },
      { admins: { allow: ['manage_messages'], deny: [] } }
    )
    discordServer.failNextChannelCreate(403, { code: 50013 })

    await expect(scaffold(seeded)).rejects.toThrow(
      /Could not create the category.*recorded permissions were being applied \(manage_messages\)/
    )
    expect(guildChannels(seeded.guildId)).toEqual([])
  })
})

const registry = createPlatformRegistry()
/** A registered action by name, typed loosely: only its output is read here. */
const run = async <Output>(
  name: string,
  input: unknown,
  actionContext: Parameters<typeof dispatch>[2]
) =>
  (await dispatch(registry.get(name)!, input as never, actionContext)) as Output

describe('what the bot itself holds (SRV-18)', () => {
  const lacking = (...names: string[]) =>
    PERMISSION_NAMES.filter(
      (name) => name !== 'administrator' && !names.includes(name)
    )
  const staffMayPin = {
    admins: { allow: ['view_channel', 'manage_messages'], deny: [] },
  }
  const writes = () => discordServer.writeRequests()
  const askedForBot = () =>
    discordServer.requests.some((request) =>
      request.path.endsWith(`/members/${FAKE_BOT_USER_ID}`)
    )

  function seedTwoPlaces(
    permissions: courses.NewCourseCategory['permissions']
  ) {
    return seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: CATEGORY,
        permissions,
        channels: [{ name: 'chat', adminsOnly: false, permissions }],
      },
    ])
  }

  it('leaves out an ALLOW the bot does not hold, and reports it by name and places', async () => {
    const seeded = seedTwoPlaces(staffMayPin)
    grantBot(seeded.guildId, lacking('manage_messages'))

    const report = await sync(seeded)

    expect(report.leftOutAllows).toEqual([
      { permission: 'manage_messages', places: 2 },
    ])
    for (const name of [CATEGORY, 'chat']) {
      expect(
        overwritesOf(seeded.guildId, name, {
          admins: 'course-admins',
          students: 'course-students',
        })
      ).toEqual(
        [
          `bot ${bot().allow}/0`,
          `admins ${permissionBits(['view_channel'])}/0`,
        ].sort()
      )
    }
  })

  it('reports nothing when the bot holds it, its @everyone role counting', async () => {
    const seeded = seedTwoPlaces(staffMayPin)
    discordServer.setGuildRoles(seeded.guildId, [
      {
        id: seeded.guildId,
        name: '@everyone',
        permissions: permissionBits(['view_channel', 'manage_messages']),
      } as { id: string; name: string },
    ])

    expect((await sync(seeded)).leftOutAllows).toBeUndefined()
  })

  it('fails for good before creating anything over a DENY the bot does not hold', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Labs', channels: [] },
      {
        name: CATEGORY,
        channels: [
          {
            name: 'chat',
            adminsOnly: false,
            permissions: {
              everyone: {
                allow: [],
                deny: ['manage_messages', 'add_reactions'],
              },
            },
          },
        ],
      },
    ])
    grantBot(seeded.guildId, lacking('manage_messages', 'add_reactions'))

    const { stored } = await runAsJob(seeded)

    expect(stored.status).toBe('failed')
    expect(stored.attempts).toBe(1)
    expect(stored.lastError).toMatch(
      /Nothing was created.*“Add Reactions”, “Manage Messages”.*Give the bot’s role .* in Discord, then sync again/
    )
    // Not the roles the course names, nor the earlier category.
    expect(writes()).toEqual([])
  })

  it('treats manage_roles as not held unless the bot is an administrator', async () => {
    const allow = seedTwoPlaces({
      admins: { allow: ['view_channel', 'manage_roles'], deny: [] },
    })
    grantBot(allow.guildId)
    expect((await sync(allow)).leftOutAllows).toEqual([
      { permission: 'manage_roles', places: 2 },
    ])

    const deny = seedTwoPlaces({
      students: { allow: [], deny: ['manage_roles'] },
    })
    grantBot(deny.guildId)
    await expect(sync(deny)).rejects.toThrow(/“Manage Roles”.*Administrator/)

    grantBot(deny.guildId, ['administrator'])
    expect((await sync(deny)).leftOutAllows).toBeUndefined()
    expect(guildChannels(deny.guildId)).toHaveLength(2)
  })

  it('never fails, or asks, for a run that creates nothing with recorded permissions', async () => {
    const seeded = seedTwoPlaces({
      students: { allow: [], deny: ['manage_messages'] },
    })
    discordServer.setGuildChannels(seeded.guildId, [
      { id: 'cat', type: 4, name: CATEGORY, parent_id: null },
      { id: 'c', type: 0, name: 'chat', parent_id: 'cat' },
    ])

    await expect(sync(seeded)).resolves.toMatchObject({
      created: { categories: 0, channels: 0 },
    })
    expect(askedForBot()).toBe(false)
  })

  it('keeps the count of what was left out across a retry', async () => {
    const seeded = seedTwoPlaces(staffMayPin)
    grantBot(seeded.guildId, lacking('manage_messages'))
    const real = client()
    let failed = false
    const flaky: DiscordRestClient = {
      ...real,
      createGuildChannel: async (...args) => {
        if (!failed) {
          failed = true
          throw new Error('connection reset')
        }
        return real.createGuildChannel(...args)
      },
    }
    const job = jobs.enqueueJob(
      seeded.organizationId,
      {
        kind: DISCORD_SYNC_JOB_KIND,
        payload: { courseId: seeded.courseId },
        maxAttempts: 2,
      },
      testDb.db
    )
    const handlers = new HandlerRegistry()
    handlers.register(
      DISCORD_SYNC_JOB_KIND,
      createDiscordSyncHandler({
        discordRestClient: flaky,
        botToken: 'bot-token',
      })
    )
    for (let attempt = 0; attempt < 2; attempt++) {
      await runNextJob({
        db: testDb.db,
        logger: createFakeLogger(),
        handlers,
        owner: 'test-worker',
        leaseMs: 60_000,
        handlerTimeoutMs: 60_000,
        retryPolicy: { baseDelayMs: 0, backoffFactor: 1 },
      })
    }

    const stored = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
    expect(stored.status).toBe('succeeded')
    expect(JSON.parse(stored.result!).leftOutAllows).toEqual([
      { permission: 'manage_messages', places: 2 },
    ])
  })
})

describe('what Discord does not list (SRV-18)', () => {
  it('keeps the stored value, or none, for a channel or category gone from the server as read again', async () => {
    const seeded = seedSource()
    await sync(seeded)
    const before = recorded(seeded)
    const real = client()
    let reads = 0
    // Listed for the scaffold, so nothing is created, and omitted afterwards.
    const hiding: DiscordRestClient = {
      ...real,
      listGuildChannels: async (...args) => {
        const all = await real.listGuildChannels(...args)
        reads += 1
        return reads === 1
          ? all
          : all.filter((entry) => !['cat', 'c-ann'].includes(entry.id))
      },
    }
    await createDiscordSyncHandler({
      discordRestClient: hiding,
      botToken: 'bot-token',
    })({ courseId: seeded.courseId }, context(seeded.organizationId))

    expect(reads).toBeGreaterThan(1)
    expect(recorded(seeded)).toEqual(before)
  })
})

describe('the round trip: sync, export, import, sync elsewhere (SRV-18/PORT-9)', () => {
  it('gives an empty server the same categories, channels and permissions, with the roles mapped', async () => {
    const source = seedSource()
    await sync(source)
    const exported = await run<{
      content: string
      notCarried: Record<string, unknown>
    }>(
      'courses.export',
      { courseId: source.courseId },
      { organizationId: source.organizationId, db: testDb.db }
    )
    expect(exported.notCarried).toMatchObject({
      otherRoleOverwrites: 1,
      memberOverwrites: 1,
    })
    expect(exported.notCarried.unrecordedPermissions).toBeUndefined()
    for (const secret of ['777000', 'Lovelace', 'r-other', 'r-students']) {
      expect(exported.content).not.toContain(secret)
    }

    // Another organization, project, server and pair of role names.
    const organizationId = randomUUID()
    organizations.createOrganization(
      organizationId,
      { name: 'Next term', isPersonal: false },
      testDb.db
    )
    const owner = accounts.createAccount(
      organizationId,
      { email: 'next@example.edu', displayName: 'N', role: 'owner' },
      testDb.db
    )
    const guildId = 'g-next'
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId: guildId, installedByAccountId: owner.id },
      testDb.db
    )
    const project = projects.createProject(
      organizationId,
      { name: 'Spring' },
      testDb.db
    )
    const imported = await run<{ course: { id: string } }>(
      'courses.import',
      {
        projectId: project.id,
        content: exported.content
          .replace(ROLES.admins, 'staff-sp27')
          .replace(ROLES.students, 'class-sp27'),
      },
      { organizationId, db: testDb.db, accountId: owner.id }
    )
    const course = courses.getCourse(
      organizationId,
      imported.course.id,
      testDb.db
    )!
    courses.updateCourse(
      organizationId,
      course.id,
      { ...course, enabled: true },
      testDb.db
    )
    const target = { organizationId, courseId: course.id, guildId }
    grantBot(guildId)

    await sync(target)

    const next = { admins: 'staff-sp27', students: 'class-sp27' }
    for (const name of [CATEGORY, 'announcements', 'staff-room']) {
      expect(overwritesOf(guildId, name, next)).toEqual(
        overwritesOf(source.guildId, name, ROLES)!.filter(
          (line) => !line.startsWith('OTHER')
        )
      )
    }
    // Synced with its category at the source, so created with none of its own.
    expect(overwritesOf(guildId, 'chat', next)).toBeUndefined()
    expect(recorded(target)).toEqual({
      ...recorded(source),
      [`${CATEGORY}/announcements`]: {
        ...recorded(source)[`${CATEGORY}/announcements`],
        otherRoles: undefined,
        members: undefined,
      },
    })
  })
})
