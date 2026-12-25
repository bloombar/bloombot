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
import { recordedOverwrites } from '../../src/handlers/channel-permissions.js'
import {
  createDiscordSyncHandler,
  DISCORD_SYNC_JOB_KIND,
  type DiscordSyncReport,
} from '../../src/handlers/discord-sync.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import {
  DEFAULT_EVERYONE_PERMISSIONS,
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
  discordServer.copyParentOverwrites = true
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
async function runAsJob(seeded: Seeded, maxAttempts = 1) {
  const job = jobs.enqueueJob(
    seeded.organizationId,
    {
      kind: DISCORD_SYNC_JOB_KIND,
      payload: { courseId: seeded.courseId },
      maxAttempts,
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

/** As after a run that gave the students role access. */
function markUsed(seeded: Seeded) {
  const course = storedCourse(seeded)
  courses.markRoleUsed(
    seeded.organizationId,
    seeded.courseId,
    'students',
    {
      name: course.studentsRole!,
      discordServerId: course.discordServerId,
    },
    testDb.db
  )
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
/** The overwrites a run posted for a new channel: `undefined` with none. */
const sentOverwrites = (name: string) =>
  discordServer
    .writeRequests()
    .find((request) => request.body?.['name'] === name)?.body?.[
    'permission_overwrites'
  ]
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
    markUsed(seeded)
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
        permissions: {
          everyone: { allow: ['view_channel'], deny: ['send_messages'] },
          admins: { allow: [], deny: ['send_messages'] },
          students: { allow: [], deny: ['send_messages'] },
        },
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

  it('skips a named role that cannot be resolved where nothing records it', async () => {
    const seeded = seedRecorded({ name: 'chat', adminsOnly: false })
    discordServer.failNextRoleCreate(403, { code: 50013 })
    discordServer.failNextRoleCreate(403, { code: 50013 })

    const report = await sync(seeded)

    expect(report.unresolvedRoles).toEqual(['course-admins', 'course-students'])
    expect(guildChannels(seeded.guildId)).toHaveLength(2)
  })

  it('creates exactly as before with nothing recorded', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, LISTED)

    await scaffold(seeded)

    const names = { admins: 'course-admins', students: 'course-students' }
    expect(overwritesOf(seeded.guildId, CATEGORY, names)).toHaveLength(4)
    expect(sentOverwrites('chat')).toBeUndefined()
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

/** Exports `source`, imports it into a new organization and an empty server. */
async function importElsewhere(source: Seeded, n: number): Promise<Seeded> {
  const exported = await run<{ content: string }>(
    'courses.export',
    { courseId: source.courseId },
    { organizationId: source.organizationId, db: testDb.db }
  )
  const organizationId = randomUUID()
  organizations.createOrganization(
    organizationId,
    { name: 'Next', isPersonal: false },
    testDb.db
  )
  const owner = accounts.createAccount(
    organizationId,
    { email: `next${n}@example.edu`, displayName: 'N', role: 'owner' },
    testDb.db
  )
  const guildId = `g-next-${n}`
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
    { projectId: project.id, content: exported.content },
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
  grantBot(guildId)
  return { organizationId, courseId: course.id, guildId }
}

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
    // The server's `@everyone` role counts too, so it must not give them.
    discordServer.setGuildRoles(seeded.guildId, [
      {
        id: seeded.guildId,
        name: '@everyone',
        permissions: permissionBits(VIEW_SEND),
      } as { id: string; name: string },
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
    expect(sentOverwrites('chat')).toBeUndefined()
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

/** A source course with the given channels, in a server set up by hand. */
function seedServer(
  channels: courses.NewCourseChannel[],
  server: {
    everyone?: string[]
    students?: string[]
    category: Overwrite[]
    own: Record<string, Overwrite[]>
  },
  categoryName = CATEGORY
): Seeded {
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: categoryName, channels },
  ])
  const g = seeded.guildId
  discordServer.setGuildRoles(g, [
    ...(server.everyone
      ? [
          {
            id: g,
            name: '@everyone',
            permissions: permissionBits(server.everyone),
          },
        ]
      : []),
    { id: 'ra', name: 'course-admins' },
    {
      id: 'rs',
      name: 'course-students',
      permissions: permissionBits(server.students ?? []),
    },
    { id: 'ta', name: 'TA' },
  ] as { id: string; name: string }[])
  grantBot(g)
  // The fixtures write `@everyone` as `G`.
  const here = (list: Overwrite[]) =>
    list.map((entry) => (entry.id === 'G' ? { ...entry, id: g } : entry))
  discordServer.setGuildChannels(g, [
    {
      id: 'cat',
      type: 4,
      name: categoryName,
      parent_id: null,
      permission_overwrites: here(server.category),
    },
    ...Object.entries(server.own).map(([name, list]) => ({
      id: `c-${name}`,
      type: 0,
      name,
      parent_id: 'cat',
      permission_overwrites: here(list),
    })),
  ])
  return seeded
}

const open = (name: string) => ({ name, adminsOnly: false })
const entry = (allow: string[] = [], deny: string[] = []) => ({ allow, deny })

describe('what the server itself allows is recorded (SRV-18)', () => {
  it('records a channel closed by the @everyone role as closed, whoever else it names', async () => {
    const seeded = seedServer([open('tas'), open('staff')], {
      everyone: ['read_message_history'],
      category: [bot(), over('ra', VIEW_SEND), over('rs', VIEW_SEND)],
      own: {
        tas: [bot(), over('ta', VIEW_SEND)],
        staff: [bot(), over('ra', VIEW_SEND)],
      },
    })

    await sync(seeded)

    const closed = entry([], ['view_channel'])
    expect(recorded(seeded)[`${CATEGORY}/tas`]).toEqual({
      everyone: closed,
      otherRoles: 1,
    })
    expect(recorded(seeded)[`${CATEGORY}/staff`]).toEqual({
      everyone: closed,
      admins: entry(VIEW_SEND),
    })
    expect(recorded(seeded)[CATEGORY]).toEqual({
      everyone: closed,
      admins: entry(VIEW_SEND),
      students: entry(VIEW_SEND),
    })
  })

  it('records a server-wide read-only @everyone as a send deny', async () => {
    const seeded = seedServer([open('news')], {
      everyone: ['view_channel'],
      category: [bot()],
      own: { news: [bot(), over('ra', ['send_messages'])] },
    })

    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/news`]).toEqual({
      everyone: entry(['view_channel'], ['send_messages']),
      admins: entry(['send_messages']),
      students: entry([], ['send_messages']),
    })
  })

  it('gives students the view their own role gave them with no overwrite', async () => {
    const seeded = seedServer([open('chat')], {
      everyone: [],
      students: ['view_channel'],
      category: [bot()],
      own: { chat: [bot()] },
    })

    await sync(seeded)

    expect(recorded(seeded)[CATEGORY]).toEqual({
      everyone: entry([], ['view_channel']),
      students: entry(['view_channel'], ['send_messages']),
    })
  })

  it('does not take a channel with no overwrites for one synced with a category that has some', async () => {
    const seeded = seedServer([open('lobby')], {
      category: [bot(), over('G', [], ['view_channel'])],
      own: { lobby: [] },
    })

    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/lobby`]).toEqual({
      everyone: entry(VIEW_SEND),
    })
  })

  it('takes a channel for synced whether or not it carries the bot’s own overwrite', async () => {
    const seeded = seedServer([open('chat')], {
      category: [over('G', [], ['view_channel'])],
      // Not the grant the sync gives the category as it adopts it.
      own: {
        chat: [
          over('G', [], ['view_channel']),
          over(FAKE_BOT_USER_ID, ['view_channel'], [], 1),
        ],
      },
    })

    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/chat`]).toEqual({})
  })

  it('counts a permission this build has no name for as dropped', async () => {
    const unnamed = {
      id: 'G',
      type: 0,
      allow: (1n << 47n).toString(),
      deny: permissionBits(['view_channel']),
    }
    const seeded = seedServer([open('chat')], {
      category: [unnamed],
      own: { chat: [unnamed] },
    })

    await sync(seeded)

    expect(recorded(seeded)[CATEGORY]?.dropped).toBe(1)
  })

  it('leaves a place’s whole record alone while a role it names cannot be found', async () => {
    const readOnly = [
      over('G', [], ['view_channel']),
      over('rs', ['view_channel'], ['send_messages']),
    ]
    const seeded = seedServer([open('news'), open('chat')], {
      category: readOnly,
      own: { news: readOnly, chat: [over('G', [], ['view_channel'])] },
    })
    await sync(seeded)
    const before = recorded(seeded)
    // The students role is gone and cannot be made again; what is left of
    // the channels looks synced with the category.
    discordServer.setGuildRoles(
      seeded.guildId,
      rolesIn(seeded.guildId).filter((role) => role.id !== 'rs')
    )
    for (const channel of guildChannels(seeded.guildId)) {
      channel.permission_overwrites = (
        channel.permission_overwrites ?? []
      ).filter((item) => item.id !== 'rs')
    }
    discordServer.failNextRoleCreate(403, { code: 50013 })

    await sync(seeded)

    expect(before[`${CATEGORY}/news`]?.students).toBeUndefined()
    expect(recorded(seeded)[CATEGORY]).toEqual(before[CATEGORY])
    expect(before[CATEGORY]?.students).toEqual(
      entry(['view_channel'], ['send_messages'])
    )
  })

  it('keeps an admins-only channel’s record free of views for everyone, listed or returned', async () => {
    const seeded = seedServer([{ name: 'staff', adminsOnly: true }], {
      category: [over('G', [], ['view_channel'])],
      own: {
        staff: [over('G', ['view_channel'])],
        // Students cannot read it, so the sync returns it admins-only.
        extra: [over('G', ['view_channel']), over('rs', [], ['view_channel'])],
      },
    })

    const report = await sync(seeded)

    expect(
      recorded(seeded)[`${CATEGORY}/staff`]?.everyone?.allow ?? []
    ).not.toContain('view_channel')
    const [returned] = report.categories[0]!.channels
    expect(returned).toMatchObject({ name: 'extra', adminsOnly: true })
    expect(returned?.permissions?.everyone?.allow ?? []).not.toContain(
      'view_channel'
    )
    expect(returned?.permissions?.dropped).toBeGreaterThan(0)
  })

  it('returns a private channel without permissions', async () => {
    const seeded = seedServer(
      [open('chat')],
      {
        category: [over('G', [], ['view_channel'])],
        own: {
          chat: [over('G', [], ['view_channel'])],
          'team-1': [
            over('G', [], ['view_channel']),
            over('member-1', ['view_channel'], [], 1),
          ],
        },
      },
      'Web - TEAMS 1'
    )

    const report = await sync(seeded)

    const secret = report.privateChannels[0]!.channels
    expect(secret.map((channel) => channel.name)).toEqual(['team-1'])
    expect(secret[0]).not.toHaveProperty('permissions')
  })

  it('reports a created category with recorded open permissions as not denying everyone', async () => {
    const seeded = seedRecorded(
      { name: 'chat', adminsOnly: false },
      { everyone: entry(VIEW_SEND) }
    )

    const report = (await createDiscordScaffoldHandler(deps())(
      { courseId: seeded.courseId },
      context(seeded.organizationId)
    )) as { categories: { everyoneDenied: boolean }[] }

    expect(report.categories[0]?.everyoneDenied).toBe(false)
  })
})

const staffDenied = {
  everyone: entry(VIEW_SEND),
  students: entry(['view_channel'], ['send_messages']),
}

describe('a role the permissions name but Discord lacks (SRV-18)', () => {
  const unnamed = (seeded: Seeded, role: 'adminsRole' | 'studentsRole') =>
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...storedCourse(seeded), [role]: null },
      testDb.db
    )

  it('fails for good, before any category or channel, over a named role it cannot make', async () => {
    const seeded = seedRecorded({
      name: 'announcements',
      adminsOnly: false,
      permissions: staffDenied,
    })
    discordServer.setGuildRoles(seeded.guildId, [
      { id: 'ra', name: 'course-admins' },
    ])
    grantBot(seeded.guildId)
    discordServer.failNextRoleCreate(403, { code: 50013 })

    const { stored } = await runAsJob(seeded, 3)

    expect(stored.status).toBe('failed')
    expect(stored.attempts).toBe(1)
    expect(stored.lastError).toMatch(
      /No category or channel was created.*students role “course-students”.*Create it in Discord, or let the bot manage roles, then sync again/
    )
    expect(guildChannels(seeded.guildId)).toEqual([])
  })

  it('does not try again after a DENY the bot does not hold', async () => {
    const seeded = seedRecorded({
      name: 'chat',
      adminsOnly: false,
      permissions: { everyone: entry([], ['manage_roles']) },
    })

    const { stored } = await runAsJob(seeded, 3)

    expect(stored).toMatchObject({ status: 'failed', attempts: 1 })
  })

  it('holds everyone to the denies of a role the course does not name', async () => {
    const seeded = seedRecorded(
      {
        name: 'announcements',
        adminsOnly: false,
        permissions: {
          everyone: entry(VIEW_SEND),
          students: entry([], ['send_messages', 'add_reactions']),
        },
      },
      {
        everyone: entry([], ['view_channel']),
        admins: entry(VIEW_SEND),
        students: entry(['view_channel']),
      }
    )
    unnamed(seeded, 'studentsRole')

    const report = await sync(seeded)

    expect(report.unnamedRoleDenies).toBe(1)
    const made = guildChannels(seeded.guildId).find(
      (item) => item.name === 'announcements'
    )!
    const role = rolesIn(seeded.guildId).find(
      (item) => item.name === 'course-admins'
    )!.id
    expect(
      access(seeded.guildId, undefined, made.permission_overwrites)
    ).toEqual({ view: true, send: false })
    expect(access(seeded.guildId, role, made.permission_overwrites)).toEqual({
      view: true,
      send: true,
    })
    const botEntry = made.permission_overwrites!.find(
      (item) => item.id === FAKE_BOT_USER_ID
    )!
    expect(BigInt(botEntry.allow)).toBe(
      BigInt(bot().allow) | BigInt(permissionBits(['add_reactions']))
    )
  })

  it('does the same for an admins role the course does not name', async () => {
    const seeded = seedRecorded({
      name: 'chat',
      adminsOnly: false,
      permissions: {
        everyone: entry(VIEW_SEND),
        admins: entry([], ['send_messages']),
      },
    })
    unnamed(seeded, 'adminsRole')

    await sync(seeded)

    const made = guildChannels(seeded.guildId).find((e) => e.name === 'chat')!
    const role = rolesIn(seeded.guildId).find(
      (item) => item.name === 'course-students'
    )!.id
    expect(
      access(seeded.guildId, undefined, made.permission_overwrites).send
    ).toBe(false)
    expect(access(seeded.guildId, role, made.permission_overwrites).send).toBe(
      true
    )
  })

  it('does not take a channel for synced while a role its category records is missing', async () => {
    const seeded = seedServer([open('secret')], {
      category: [over('G', [], ['view_channel']), over('rs', ['view_channel'])],
      own: { secret: [over('G', [], ['view_channel'])] },
    })
    await sync(seeded)
    // Once Discord drops the deleted role's entry from the category, the
    // channel hidden from students looks synced with it.
    const before = recorded(seeded)
    discordServer.setGuildRoles(
      seeded.guildId,
      rolesIn(seeded.guildId).filter((role) => role.id !== 'rs')
    )
    for (const channel of guildChannels(seeded.guildId)) {
      channel.permission_overwrites = (
        channel.permission_overwrites ?? []
      ).filter((item) => item.id !== 'rs')
    }
    discordServer.failNextRoleCreate(403, { code: 50013 })

    const report = await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/secret`]).toEqual(
      before[`${CATEGORY}/secret`]
    )
    expect(report.partlyRead).toBeGreaterThan(0)
  })

  it('keeps a frozen row no more open than what was just seen', async () => {
    const shown = [over('G', ['view_channel']), over('rs', VIEW_SEND)]
    const seeded = seedServer([open('news')], {
      category: shown,
      own: { news: shown },
    })
    await sync(seeded)
    discordServer.setGuildRoles(
      seeded.guildId,
      rolesIn(seeded.guildId).filter((role) => role.id !== 'rs')
    )
    for (const channel of guildChannels(seeded.guildId)) {
      channel.permission_overwrites = [
        over(seeded.guildId, [], ['view_channel']),
      ]
    }
    discordServer.failNextRoleCreate(403, { code: 50013 })

    const report = await sync(seeded)

    expect(recorded(seeded)[CATEGORY]?.everyone?.deny).toContain('view_channel')
    expect(recorded(seeded)[CATEGORY]?.everyone?.allow).not.toContain(
      'view_channel'
    )
    expect(recorded(seeded)[CATEGORY]?.students).toEqual(entry(VIEW_SEND))
    // The category, and the channel now synced with it.
    expect(report.partlyRead).toBe(2)
    // Still synced, so it follows the category's tightened record.
    expect(recorded(seeded)[`${CATEGORY}/news`]).toEqual({})
  })
})

describe('a synced channel created in a category already there (SRV-18)', () => {
  const closed = {
    everyone: entry([], ['view_channel']),
    students: entry(VIEW_SEND),
  }
  function existing(overwrites: Overwrite[]) {
    const seeded = seedRecorded(
      { name: 'chat', adminsOnly: false, permissions: {} },
      closed
    )
    discordServer.setGuildRoles(seeded.guildId, [
      { id: 'ra', name: 'course-admins' },
      { id: 'rs', name: 'course-students' },
    ])
    grantBot(seeded.guildId)
    discordServer.setGuildChannels(seeded.guildId, [
      {
        id: 'cat',
        type: 4,
        name: CATEGORY,
        parent_id: null,
        permission_overwrites: overwrites.map((item) =>
          item.id === 'G' ? { ...item, id: seeded.guildId } : item
        ),
      },
    ])
    return seeded
  }

  it('is given the recorded permissions where the category is more open', async () => {
    const seeded = existing([bot()])

    const report = await sync(seeded)

    expect(report.closedInCategory).toBe(1)
    expect(
      overwritesOf(seeded.guildId, 'chat', {
        admins: 'course-admins',
        students: 'course-students',
      })
    ).toEqual(
      [
        `bot ${bot().allow}/0`,
        `everyone 0/${permissionBits(['view_channel'])}`,
        `students ${permissionBits(VIEW_SEND)}/0`,
      ].sort()
    )
  })

  it('does the same for a channel with no record, as a file leaves a synced one', async () => {
    const seeded = existing([bot()])
    const course = storedCourse(seeded)
    testDb.db.$client
      .prepare('update course_channels set permissions = null')
      .run()
    expect(course.categories[0]?.channels[0]?.permissions).toEqual({})

    expect((await sync(seeded)).closedInCategory).toBe(1)
  })

  it.each([
    ['the same', [over('G', [], ['view_channel']), over('rs', VIEW_SEND)]],
    ['more closed', [over('G', [], ['view_channel'])]],
  ])('inherits where the category is %s', async (_, overwrites) => {
    const seeded = existing([bot(), ...overwrites])

    const report = await sync(seeded)

    expect(report.closedInCategory).toBeUndefined()
    expect(sentOverwrites('chat')).toBeUndefined()
  })
})

describe('what a sync carries across attempts and reads (SRV-18)', () => {
  it('keeps the count of what was left out when the role move rewrites the job payload', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: CATEGORY,
        channels: [
          { name: 'old', adminsOnly: false },
          {
            name: 'new',
            adminsOnly: false,
            permissions: { admins: entry(['view_channel', 'manage_messages']) },
          },
        ],
      },
    ])
    const g = seeded.guildId
    discordServer.setGuildRoles(g, [
      { id: 'ra', name: 'course-admins' },
      { id: 'rs', name: 'course-students' },
    ])
    grantBot(g, VIEW_SEND)
    const before = [over(g, [], ['view_channel']), bot(), over('rs', VIEW_SEND)]
    discordServer.setGuildChannels(g, [
      {
        id: 'cat',
        type: 4,
        name: CATEGORY,
        parent_id: null,
        permission_overwrites: before,
      },
      {
        id: 'c-old',
        type: 0,
        name: 'old',
        parent_id: 'cat',
        permission_overwrites: before,
      },
    ])
    markUsed(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...storedCourse(seeded), studentsRole: 'class-sp27' },
      testDb.db
    )
    const job = jobs.enqueueJob(
      seeded.organizationId,
      {
        kind: DISCORD_SYNC_JOB_KIND,
        payload: { courseId: seeded.courseId },
        maxAttempts: 2,
      },
      testDb.db
    )
    // The read after the role move fails once: the third listing of channels.
    const real = client()
    let listings = 0
    const failing: DiscordRestClient = {
      ...real,
      listGuildChannels: (token, guildId) => {
        listings += 1
        if (listings === 3) throw new Error('unreachable')
        return real.listGuildChannels(token, guildId)
      },
    }
    const handlers = new HandlerRegistry()
    handlers.register(
      DISCORD_SYNC_JOB_KIND,
      createDiscordSyncHandler({ ...deps(), discordRestClient: failing })
    )
    const attempt = () =>
      runNextJob({
        db: testDb.db,
        logger: createFakeLogger(),
        handlers,
        owner: 'test-worker',
        leaseMs: 60_000,
        handlerTimeoutMs: 60_000,
        retryPolicy: { baseDelayMs: 1, backoffFactor: 1 },
      })
    await attempt()
    await new Promise((resolve) => setTimeout(resolve, 20))
    await attempt()

    const stored = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
    expect(stored).toMatchObject({ status: 'succeeded', attempts: 2 })
    expect(
      (JSON.parse(stored.result!) as DiscordSyncReport).leftOutAllows
    ).toEqual([{ permission: 'manage_messages', places: 1 }])
  })

  it('records what Administrator on a role lets it do', async () => {
    const seeded = seedServer([open('chat')], {
      everyone: [],
      students: ['administrator'],
      category: [bot()],
      own: { chat: [bot()] },
    })

    await sync(seeded)

    expect(recorded(seeded)[CATEGORY]?.students).toEqual(
      entry(['view_channel'])
    )
  })

  it('records the posting Administrator keeps past a deny on a hidden channel', async () => {
    const closed = [over('G', [], ['view_channel', 'send_messages'])]
    const seeded = seedServer([open('chat')], {
      students: ['administrator'],
      category: closed,
      own: { chat: closed },
    })

    await sync(seeded)

    expect(recorded(seeded)[CATEGORY]?.students).toEqual(entry(VIEW_SEND))
  })

  it('checks an admins-only channel’s forced deny before creating anything', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      {
        name: CATEGORY,
        channels: [
          {
            name: 'staff',
            adminsOnly: true,
            permissions: { admins: entry(['send_messages']) },
          },
        ],
      },
    ])
    discordServer.setGuildRoles(seeded.guildId, [
      { id: seeded.guildId, name: '@everyone', permissions: '0' },
    ] as unknown as { id: string; name: string }[])
    grantBot(seeded.guildId, ['send_messages'])

    const { stored } = await runAsJob(seeded)

    expect(stored.lastError).toMatch(/Nothing was created.*“View Channel”/)
    expect(guildChannels(seeded.guildId)).toEqual([])
  })

  it('counts nothing as dropped for the views an admins-only channel had by default', async () => {
    const seeded = seedServer([{ name: 'staff', adminsOnly: true }], {
      category: [over('G', [], ['view_channel'])],
      own: { staff: [bot()] },
    })

    await sync(seeded)

    expect(recorded(seeded)[`${CATEGORY}/staff`]).not.toHaveProperty('dropped')
  })
})

describe('with a change of role waiting (SRV-17, SRV-18)', () => {
  const rename = (seeded: Seeded, studentsRole: string) =>
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...storedCourse(seeded), studentsRole },
      testDb.db
    )

  it('keeps the record of an admins-only channel the role move leaves alone', async () => {
    const seeded = seedServer([{ name: 'staff', adminsOnly: true }], {
      category: [over('G', [], ['view_channel'])],
      own: {
        staff: [
          over('G', [], ['view_channel']),
          over('rs', ['view_channel'], ['send_messages']),
        ],
      },
    })
    await sync(seeded)
    const before = recorded(seeded)[`${CATEGORY}/staff`]
    rename(seeded, 'class-sp27')

    const report = await sync(seeded)

    expect(report.roleTransfer?.adminsOnlyChannels).toBe(1)
    expect(recorded(seeded)[`${CATEGORY}/staff`]).toEqual(before)
  })

  it('has marked a role as used before recorded permissions grant it', async () => {
    const seeded = seedRecorded(
      { name: 'chat', adminsOnly: false },
      { everyone: entry([], ['view_channel']), students: entry(VIEW_SEND) }
    )
    // The first create fails: nothing has been granted yet.
    discordServer.failNextChannelCreate(403, { code: 50013 })
    await expect(scaffold(seeded)).rejects.toThrow(/Could not create/)

    rename(seeded, 'class-sp27')

    // Only a used role's old name is remembered.
    expect(storedCourse(seeded).pendingStudentsRoles).toEqual([
      'course-students',
    ])
  })
})

/** Gives the course's role an earlier name it used, so a move is waiting. */
function waitingMove(seeded: Seeded, role: 'admins' | 'students', old: string) {
  const key = role === 'admins' ? 'adminsRole' : 'studentsRole'
  const current = storedCourse(seeded)[key]!
  const rename = (name: string) =>
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      { ...storedCourse(seeded), [key]: name },
      testDb.db
    )
  rename(old)
  courses.markRoleUsed(
    seeded.organizationId,
    seeded.courseId,
    role,
    { name: old, discordServerId: storedCourse(seeded).discordServerId },
    testDb.db
  )
  rename(current)
}

const usual = {
  everyone: entry([], ['view_channel']),
  admins: entry(VIEW_SEND),
  students: entry(VIEW_SEND),
}

/** A course whose category, recording `category`, is already in Discord. */
function inExisting(
  channels: courses.NewCourseChannel[],
  category: courses.NewCourseCategory['permissions'],
  overwrites: Overwrite[]
) {
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: CATEGORY, permissions: category, channels },
  ])
  const g = seeded.guildId
  discordServer.setGuildRoles(g, [
    { id: 'ra', name: 'course-admins' },
    { id: 'rs', name: 'course-students' },
    { id: 'old', name: 'old-role' },
  ])
  grantBot(g)
  discordServer.setGuildChannels(g, [
    {
      id: 'cat',
      type: 4,
      name: CATEGORY,
      parent_id: null,
      permission_overwrites: overwrites.map((item) =>
        item.id === 'G' ? { ...item, id: g } : item
      ),
    },
  ])
  return seeded
}

describe('a category already there while a role change waits (SRV-18)', () => {
  const readOnly = {
    students: entry(['view_channel'], ['send_messages']),
  }

  /** The old role may not post there; the new one, not yet moved, still may. */
  function waitingReadOnly() {
    const seeded = inExisting([open('chat')], readOnly, [
      bot(),
      over('old', ['view_channel'], ['send_messages']),
    ])
    waitingMove(seeded, 'students', 'old-role')
    return seeded
  }

  const studentsMayPost = (seeded: Seeded) => {
    const made = guildChannels(seeded.guildId).find((e) => e.name === 'chat')!
    return access(seeded.guildId, 'rs', made.permission_overwrites).send
  }

  it('does not rely on a move Discord then refuses', async () => {
    const seeded = waitingReadOnly()
    discordServer.failNextPermissionPut(403, { code: 50013 })

    const report = await sync(seeded)

    expect(report.closedInCategory).toBe(1)
    expect(studentsMayPost(seeded)).toBe(false)
  })

  it('does not rely on a move skipped for a category another course lists', async () => {
    const seeded = waitingReadOnly()
    const project = projects.createProject(
      seeded.organizationId,
      { name: 'Earlier' },
      testDb.db
    )
    const other = courses.createCourse(
      seeded.organizationId,
      {
        projectId: project.id,
        title: 'Last term',
        enabled: false,
        adminsRole: null,
        studentsRole: null,
        categories: [{ name: CATEGORY, channels: [] }],
      },
      testDb.db
    )
    expect(other.ok).toBe(true)

    const report = await sync(seeded)

    expect(report.roleTransfer?.skippedCategories).toEqual([CATEGORY])
    expect(report.closedInCategory).toBe(1)
    expect(studentsMayPost(seeded)).toBe(false)
  })

  it('lets the new role’s own entry stand over the old role’s', async () => {
    const seeded = inExisting(
      [open('chat')],
      { everyone: entry([], ['view_channel']) },
      [
        bot(),
        over('G', [], ['view_channel']),
        over('rs', [], ['view_channel']),
        over('old', VIEW_SEND),
      ]
    )
    waitingMove(seeded, 'students', 'old-role')

    expect((await sync(seeded)).closedInCategory).toBeUndefined()
  })

  it('counts the old role in the check made before anything is created', async () => {
    const seeded = inExisting(
      [open('chat')],
      { everyone: entry([], ['view_channel', 'add_reactions']) },
      [bot(), over('G', [], ['view_channel']), over('old', VIEW_SEND)]
    )
    waitingMove(seeded, 'students', 'old-role')
    grantBot(
      seeded.guildId,
      PERMISSION_NAMES.filter(
        (name) => name !== 'administrator' && name !== 'add_reactions'
      )
    )
    discordServer.setGuildRoles(seeded.guildId, [
      ...rolesIn(seeded.guildId),
      {
        id: seeded.guildId,
        name: '@everyone',
        permissions: permissionBits(VIEW_SEND),
      } as { id: string; name: string },
    ])

    await expect(sync(seeded)).rejects.toThrow(/Nothing was created/)
    expect(sentOverwrites('chat')).toBeUndefined()
    expect(
      guildChannels(seeded.guildId).map((channel) => channel.name)
    ).toEqual([CATEGORY])
  })
})

describe('a category’s view deny and a partial channel record (SRV-18)', () => {
  it('keeps students out where only the category’s @everyone allow would let them in', async () => {
    const seeded = seedRecorded(
      {
        name: 'news',
        adminsOnly: false,
        permissions: { students: entry([], ['send_messages']) },
      },
      {
        everyone: entry(['view_channel']),
        students: entry([], ['view_channel']),
      }
    )
    discordServer.setGuildRoles(seeded.guildId, [
      ...rolesIn(seeded.guildId),
      {
        id: seeded.guildId,
        name: '@everyone',
        permissions: permissionBits(['send_messages']),
      } as { id: string; name: string },
    ])

    await scaffold(seeded)

    const made = guildChannels(seeded.guildId).find((e) => e.name === 'news')!
    const students = rolesIn(seeded.guildId).find(
      (role) => role.name === 'course-students'
    )!.id
    expect(
      access(seeded.guildId, students, made.permission_overwrites).view
    ).toBe(false)
  })
})

describe('admins-only channels and a category already there (SRV-18)', () => {
  it.each(['recorded', 'never recorded'])(
    'are created exactly as before in an ordinary course, %s',
    async (kind) => {
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [
        { name: CATEGORY, channels: [open('chat')] },
      ])
      grantBot(seeded.guildId)
      await sync(seeded)
      const course = storedCourse(seeded)
      courses.updateCourse(
        seeded.organizationId,
        seeded.courseId,
        {
          ...course,
          categories: [
            {
              name: CATEGORY,
              channels: [
                open('chat'),
                { name: 'staff', adminsOnly: true },
                open('labs'),
              ],
            },
          ],
        },
        testDb.db
      )
      // With nothing recorded at all there is nothing for SRV-18 to apply.
      if (kind === 'never recorded') {
        testDb.db.$client
          .prepare('update course_categories set permissions = null')
          .run()
        testDb.db.$client
          .prepare('update course_channels set permissions = null')
          .run()
      }

      const report = await sync(seeded)

      expect(
        overwritesOf(seeded.guildId, 'staff', {
          admins: 'course-admins',
          students: 'course-students',
        })
      ).toEqual(
        [
          `bot ${bot().allow}/0`,
          `everyone 0/${permissionBits(['view_channel'])}`,
          `admins ${permissionBits(VIEW_SEND)}/0`,
        ].sort()
      )
      expect(sentOverwrites('labs')).toBeUndefined()
      expect(report).toEqual({
        courseId: seeded.courseId,
        guildId: seeded.guildId,
        created: { categories: 0, channels: 2 },
        categories: [],
        privateChannels: [],
        notListed: [],
      })
    }
  )

  it('never take the category’s record, however open the category is', async () => {
    const seeded = inExisting(
      [{ name: 'staff', adminsOnly: true }],
      { ...usual, admins: entry(['manage_messages']) },
      [bot()]
    )

    expect((await sync(seeded)).closedInCategory).toBeUndefined()
    expect(sentOverwrites('staff')).toHaveLength(3)
  })

  it('always let the admins role view one with a record', async () => {
    const seeded = seedRecorded({
      name: 'staff',
      adminsOnly: true,
      permissions: { admins: entry(['manage_messages'], ['view_channel']) },
    })

    await scaffold(seeded)

    const made = guildChannels(seeded.guildId).find((e) => e.name === 'staff')!
    const role = rolesIn(seeded.guildId).find(
      (item) => item.name === 'course-admins'
    )!.id
    expect(access(seeded.guildId, role, made.permission_overwrites).view).toBe(
      true
    )
    // Not left there to outlast a later edit of the allow.
    const theirs = made.permission_overwrites!.find((item) => item.id === role)!
    expect(theirs.deny).toBe(permissionBits([]))
  })
})

describe('denies moved to everyone (SRV-18)', () => {
  it('does not give posting back to a role that is itself denied it', () => {
    const readOnly = entry([], ['send_messages'])

    const { overwrites } = recordedOverwrites(
      { admins: readOnly, students: readOnly },
      { guildId: 'g', adminsRoleId: undefined, studentsRoleId: 's' }
    )

    expect(overwrites.find((item) => item.id === 's')).toEqual(
      over('s', [], ['send_messages'])
    )
  })
})

describe('the existing-category rule (SRV-18)', () => {
  it.each(['admins', 'students'] as const)(
    'counts a category open to the %s role’s old name as more open',
    async (role) => {
      const seeded = inExisting(
        [open('chat')],
        { everyone: entry([], ['view_channel']) },
        [bot(), over('G', [], ['view_channel']), over('old', VIEW_SEND)]
      )
      waitingMove(seeded, role, 'old-role')

      const report = await sync(seeded)

      expect(report.closedInCategory).toBe(1)
      const made = guildChannels(seeded.guildId).find((e) => e.name === 'chat')!
      const id = rolesIn(seeded.guildId).find(
        (item) => item.name === `course-${role}`
      )!.id
      expect(access(seeded.guildId, id, made.permission_overwrites).view).toBe(
        false
      )
    }
  )

  it('compares what the admins role may do', async () => {
    const seeded = inExisting(
      [open('chat')],
      {
        everyone: entry([], ['view_channel']),
        admins: entry(['view_channel'], ['send_messages']),
      },
      [bot(), over('G', [], ['view_channel']), over('ra', VIEW_SEND)]
    )

    expect((await sync(seeded)).closedInCategory).toBe(1)
  })

  it('is part of the check made before anything is created', async () => {
    const seeded = inExisting(
      [open('chat')],
      { everyone: entry([], ['view_channel', 'add_reactions']) },
      [bot()]
    )
    grantBot(
      seeded.guildId,
      PERMISSION_NAMES.filter(
        (name) => name !== 'administrator' && name !== 'add_reactions'
      )
    )
    discordServer.setGuildRoles(seeded.guildId, [
      ...rolesIn(seeded.guildId),
      {
        id: seeded.guildId,
        name: '@everyone',
        permissions: permissionBits(VIEW_SEND),
      } as { id: string; name: string },
    ])

    await expect(sync(seeded)).rejects.toThrow(/Nothing was created/)
  })

  it('gives the placeholder no recorded permissions', async () => {
    const seeded = inExisting([], usual, [bot()])

    await sync(seeded)

    expect(sentOverwrites('temp')).toBeUndefined()
  })
})

describe('admins after an unnamed role’s deny moves to everyone (SRV-18)', () => {
  it.each([
    ['open', entry(VIEW_SEND), undefined],
    ['closed', entry([], ['view_channel']), entry(['view_channel'])],
  ])(
    'can still post in a recreated %s channel, a generation on',
    async (_, everyone, admins) => {
      const seeded = seedRecorded({
        name: 'news',
        adminsOnly: false,
        permissions: {
          everyone,
          ...(admins ? { admins } : {}),
          students: entry(['view_channel'], ['send_messages']),
        },
      })
      courses.updateCourse(
        seeded.organizationId,
        seeded.courseId,
        { ...storedCourse(seeded), studentsRole: null },
        testDb.db
      )
      await sync(seeded)
      const target = await importElsewhere(seeded, 1)
      await sync(target)

      for (const { guildId } of [seeded, target]) {
        const made = guildChannels(guildId).find((e) => e.name === 'news')!
        const role = rolesIn(guildId).find(
          (item) => item.name === 'course-admins'
        )!.id
        expect(access(guildId, role, made.permission_overwrites).send).toBe(
          true
        )
      }
    }
  )
})

/** A small seeded generator, so a failure can be run again. */
function seededRandom(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Discord's rule for what a member with one role may do in a channel. */
function access(
  guildId: string,
  roleId: string | undefined,
  overwrites: Overwrite[] | undefined
) {
  const roles = rolesIn(guildId) as {
    id: string
    name: string
    permissions?: string
  }[]
  const bitsOf = (id: string | undefined) =>
    BigInt(
      roles.find((role) => role.id === id)?.permissions ??
        (id === guildId ? DEFAULT_EVERYONE_PERMISSIONS : '0')
    )
  let bits = bitsOf(guildId) | bitsOf(roleId)
  // Administrator passes every overwrite.
  if (bits & BigInt(permissionBits(['administrator']))) {
    return { view: true, send: true }
  }
  for (const target of new Set([guildId, roleId])) {
    const found = overwrites?.find((item) => item.id === target)
    if (found) bits = (bits & ~BigInt(found.deny)) | BigInt(found.allow)
  }
  const has = (name: string) => (bits & BigInt(permissionBits([name]))) !== 0n
  const view = has('view_channel')
  return { view, send: view && has('send_messages') }
}

type Access = ReturnType<typeof access>
type Subject = 'everyone' | 'admins' | 'students'
type Was = Record<string, Record<Subject, Access>>
const SUBJECTS = ['everyone', 'admins', 'students'] as const
const roleIn = (guildId: string, subject: Subject) =>
  subject === 'everyone'
    ? guildId
    : rolesIn(guildId).find((item) => item.name === `course-${subject}`)?.id

/** Syncs as the worker's retries would, until it succeeds. */
async function syncUntilDone(seeded: Seeded): Promise<number> {
  for (let attempt = 1; ; attempt++) {
    try {
      await sync(seeded)
      return attempt
    } catch (error) {
      if (attempt === 4) throw error
    }
  }
}

describe('a recreated place is never more open (SRV-18, random round trips)', () => {
  it('for any server, through two generations, however creation goes', async () => {
    const random = seededRandom(20261225)
    const chance = (p: number) => random() < p
    const some = (names: string[], p: number) => names.filter(() => chance(p))
    const NAMES = [
      ...VIEW_SEND,
      'read_message_history',
      'add_reactions',
      'manage_messages',
      'mention_everyone',
    ]
    const problems: string[] = []
    const seen = {
      compared: 0,
      exact: 0,
      existing: 0,
      retried: 0,
      refused: 0,
      unnamed: 0,
      hidden: 0,
      moved: 0,
    }

    for (let round = 0; round < 250 && problems.length === 0; round++) {
      // Missing from the source server, or not named by either course.
      const there = { admins: chance(0.85), students: chance(0.85) }
      const named = { admins: chance(0.85), students: chance(0.85) }
      const adminsOnly = chance(0.25)
      const seeded = seedOrganizationWithBoundCourse(testDb.db, [
        {
          name: CATEGORY,
          channels: [{ name: 'x', adminsOnly }, open('y')],
        },
      ])
      const g = seeded.guildId
      const base = () =>
        chance(0.05) ? ['administrator'] : some(VIEW_SEND, 0.2)
      discordServer.setGuildRoles(g, [
        {
          id: g,
          name: '@everyone',
          permissions: permissionBits(some(NAMES.slice(0, 4), 0.6)),
        },
        ...SUBJECTS.slice(1).flatMap((subject) =>
          there[subject as 'admins' | 'students']
            ? [
                {
                  id: `r-${subject}`,
                  name: `course-${subject}`,
                  permissions: permissionBits(base()),
                },
              ]
            : []
        ),
        { id: 'ta', name: 'TA' },
      ] as { id: string; name: string }[])
      grantBot(g)
      const list = () => [
        bot(),
        ...some(
          [
            g,
            'ta',
            ...(there.admins ? ['r-admins'] : []),
            ...(there.students ? ['r-students'] : []),
          ],
          0.5
        ).map((id) => {
          // Discord never has one permission both ways.
          const allow = some(NAMES, 0.25)
          return over(
            id,
            allow,
            some(NAMES, 0.25).filter((name) => !allow.includes(name))
          )
        }),
      ]
      const category = list()
      const pick = () => {
        const roll = random()
        return roll < 0.3 ? [...category] : roll < 0.4 ? [] : list()
      }
      const source: Record<string, Overwrite[]> = {
        [CATEGORY]: category,
        x: pick(),
        y: pick(),
      }
      discordServer.setGuildChannels(g, [
        {
          id: 'cat',
          type: 4,
          name: CATEGORY,
          parent_id: null,
          permission_overwrites: category,
        },
        ...(['x', 'y'] as const).map((name) => ({
          id: `${name}-${round}`,
          type: 0,
          name,
          parent_id: 'cat',
          permission_overwrites: source[name]!,
        })),
      ])
      // A role that is missing stays missing.
      for (const subject of ['admins', 'students'] as const) {
        if (!there[subject]) {
          discordServer.failNextRoleCreate(403, { code: 50013 })
        }
      }
      const was: Was = Object.fromEntries(
        Object.entries(source).map(([name, overwrites]) => [
          name,
          Object.fromEntries(
            SUBJECTS.map((subject) => [
              subject,
              // A role that is not there has nobody but everyone in it.
              access(
                g,
                subject !== 'everyone' && there[subject] ? `r-${subject}` : g,
                overwrites
              ),
            ])
          ),
        ])
      ) as Was
      // A role with Administrator passes its own overwrite's deny, which is
      // still recorded: more closed, so not equal there.
      const passedDeny = (name: string, subject: Subject) => {
        if (subject === 'everyone' || !there[subject]) return false
        const role = (
          rolesIn(g) as { id: string; permissions?: string }[]
        ).find((item) => item.id === `r-${subject}`)!
        const deny = source[name]!.find((item) => item.id === role.id)?.deny
        return (
          (BigInt(role.permissions ?? '0') &
            BigInt(permissionBits(['administrator']))) !==
            0n &&
          (BigInt(deny ?? '0') & BigInt(permissionBits(VIEW_SEND))) !== 0n
        )
      }
      // The source course may stop naming a role after it was read.
      await sync(seeded)
      // The bot loses sight of a channel: the next sync takes it for gone
      // and makes another from what is recorded.
      if (chance(0.3)) {
        seen.hidden += 1
        discordServer.hideFromBot(`${chance(0.5) ? 'x' : 'y'}-${round}`)
        for (const subject of ['admins', 'students'] as const) {
          if (!there[subject]) {
            discordServer.failNextRoleCreate(403, { code: 50013 })
          }
        }
        await sync(seeded)
      }
      const course = storedCourse(seeded)
      courses.updateCourse(
        seeded.organizationId,
        seeded.courseId,
        {
          ...course,
          adminsRole: named.admins ? 'course-admins' : null,
          studentsRole: named.students ? 'course-students' : null,
        },
        testDb.db
      )
      if (!named.admins || !named.students) seen.unnamed += 1

      let from: Seeded = seeded
      // A category that was there first is that server's own from then on.
      let adopted = false
      for (let generation = 1; generation <= 2; generation++) {
        if (problems.length > 0) break
        const target = await importElsewhere(from, round * 10 + generation)
        const guild = target.guildId
        const existing = generation === 1 && chance(0.3)
        if (existing) {
          adopted = true
          seen.existing += 1
          discordServer.setGuildChannels(guild, [
            {
              id: `cat-${guild}`,
              type: 4,
              name: CATEGORY,
              parent_id: null,
              permission_overwrites: chance(0.5)
                ? [bot()]
                : [bot(), over(guild, [], ['view_channel'])],
            },
          ])
        }
        // A change of role waiting there, the category open to the old one.
        const movable = (['admins', 'students'] as const).filter(
          (role) => named[role]
        )
        if (existing && movable.length > 0 && chance(0.6)) {
          const role = movable[Math.floor(random() * movable.length)]!
          seen.moved += 1
          const old = `old-${guild}`
          discordServer.setGuildRoles(guild, [
            ...(rolesIn(guild) as { id: string; name: string }[]),
            { id: old, name: 'old-role' },
          ])
          waitingMove(target, role, 'old-role')
          const [category] = guildChannels(guild)
          category!.permission_overwrites = [
            bot(),
            over(guild, [], ['view_channel']),
            over(old, VIEW_SEND),
          ]
        }
        // A destination role that cannot be made the first time.
        const refuse = chance(0.15)
        if (refuse) discordServer.failNextRoleCreate(403, { code: 50013 })
        if (chance(0.3)) {
          discordServer.failNextChannelCreate(
            chance(0.5) ? 403 : 500,
            { code: 50013 },
            Math.floor(random() * 3)
          )
        }
        try {
          const attempts = await syncUntilDone(target)
          if (attempts > 1) seen.retried += 1
        } catch (error) {
          problems.push(
            JSON.stringify({ round, generation, error: String(error) })
          )
          break
        }
        if (refuse) seen.refused += 1

        const places = adopted ? ['x', 'y'] : [CATEGORY, 'x', 'y']
        for (const name of places) {
          const made = guildChannels(guild).find((e) => e.name === name)!
          // Synced channels of the fake carry their category's copy.
          for (const subject of SUBJECTS) {
            const id = roleIn(guild, subject)
            if (!id) continue
            const now = access(guild, id, made.permission_overwrites)
            const before = was[name]![subject]
            seen.compared += 1
            const forced = name === 'x' && adminsOnly
            // Everyone stands for a role the course does not name.
            const limits =
              subject === 'everyone'
                ? [
                    before,
                    ...(['admins', 'students'] as const)
                      .filter((role) => !named[role])
                      .map((role) => was[name]![role]),
                  ]
                : [before]
            const wider = limits.some(
              (limit) => (now.view && !limit.view) || (now.send && !limit.send)
            )
            const exact =
              there.admins &&
              there.students &&
              named.admins &&
              named.students &&
              !adopted &&
              !forced &&
              !passedDeny(name, subject)
            if (exact) seen.exact += 1
            if (
              (subject !== 'admins' && wider) ||
              (exact && (now.view !== before.view || now.send !== before.send))
            ) {
              problems.push(
                JSON.stringify({
                  round,
                  generation,
                  name,
                  subject,
                  before,
                  now,
                  there,
                  named,
                  existing,
                  adminsOnly,
                  source,
                })
              )
            }
          }
        }
        from = target
      }
    }

    expect(problems.slice(0, 1)).toEqual([])
    // Each kind of trouble really happened.
    for (const [kind, count] of Object.entries(seen)) {
      expect(count, kind).toBeGreaterThan(20)
    }
  }, 120_000)
})
