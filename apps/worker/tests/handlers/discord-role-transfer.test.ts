/**
 * SRV-17: the sync moves a changed role's access on Discord, against a real
 * throwaway database and the loopback fake of Discord's guild endpoints. The
 * student names below are synthetic, and must appear nowhere in what a run
 * returns, stores or logs.
 */

import { randomUUID } from 'node:crypto'

import {
  courses,
  jobs,
  people,
  projects,
  rosterChannelAssignments,
} from '@bloombot/db'
import {
  createDiscordRestClient,
  DiscordRequestError,
  type DiscordPermissionOverwrite,
  type DiscordRestClient,
} from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createDiscordScaffoldHandler,
  type ScaffoldReport,
} from '../../src/handlers/discord-scaffold.js'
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

const OLD_ADMINS = 'role-old-admins'
const OLD_STUDENTS = 'role-old-students'
const OTHER = 'role-other'

type Seeded = ReturnType<typeof seedOrganizationWithBoundCourse>

const role = (id: string, allow = '1024', deny = '0') => ({
  id,
  type: 0,
  allow,
  deny,
})
const botEntry = {
  id: FAKE_BOT_USER_ID,
  type: 1,
  allow: '3088',
  deny: '0',
}
const category = (id: string, name: string, overwrites: unknown[] = []) => ({
  id,
  type: 4,
  name,
  parent_id: null,
  // Already naming the bot, so the scaffold writes nothing of its own.
  permission_overwrites: [botEntry, ...overwrites],
})
const channel = (
  id: string,
  name: string,
  parent: string | null,
  overwrites: unknown[] = []
) => ({
  id,
  type: 0,
  name,
  parent_id: parent,
  permission_overwrites: overwrites.length ? [botEntry, ...overwrites] : [],
})

function seed(
  categories: string[] = ['Week 1'],
  options?: { adminsRole?: string; studentsRole?: string }
): Seeded {
  const seeded = seedOrganizationWithBoundCourse(
    testDb.db,
    categories.map((name) => ({ name, channels: [] })),
    options
  )
  discordServer.setGuildRoles(seeded.guildId, [
    { id: seeded.guildId, name: '@everyone' },
    { id: OLD_ADMINS, name: 'course-admins' },
    { id: OLD_STUDENTS, name: 'course-students' },
    { id: OTHER, name: 'alumni' },
  ])
  // A course already set up on Discord, as these tests mean it.
  used(seeded)
  return seeded
}

/** Records both current names as used, as an earlier sync would have. */
function used(seeded: Seeded) {
  const course = courses.getCourse(
    seeded.organizationId,
    seeded.courseId,
    testDb.db
  )!
  for (const [role, name] of [
    ['admins', course.adminsRole],
    ['students', course.studentsRole],
  ] as const) {
    if (name === null) continue
    courses.markRoleUsed(
      seeded.organizationId,
      seeded.courseId,
      role,
      { name, discordServerId: course.discordServerId },
      testDb.db
    )
  }
}

const stored = (seeded: Seeded) =>
  courses.getCourse(seeded.organizationId, seeded.courseId, testDb.db)!

const pending = (seeded: Seeded) => {
  const course = stored(seeded)
  return [course.pendingAdminsRoles, course.pendingStudentsRoles]
}

/** Saves new role names, as the editor would. */
function rename(
  seeded: Seeded,
  names: { adminsRole?: string | null; studentsRole?: string | null }
) {
  const course = stored(seeded)
  const result = courses.updateCourse(
    seeded.organizationId,
    seeded.courseId,
    {
      projectId: course.projectId,
      title: course.title,
      enabled: course.enabled,
      adminsRole: course.adminsRole,
      studentsRole: course.studentsRole,
      discordServerId: course.discordServerId,
      categories: course.categories,
      ...names,
    },
    testDb.db
  )
  expect(result?.ok).toBe(true)
}

function addCourse(
  seeded: { organizationId: string },
  title: string,
  categoryNames: string[]
) {
  const project = projects.createProject(
    seeded.organizationId,
    { name: `${title} term` },
    testDb.db
  )
  const result = courses.createCourse(
    seeded.organizationId,
    {
      projectId: project.id,
      title,
      enabled: false,
      adminsRole: null,
      studentsRole: null,
      categories: categoryNames.map((name) => ({ name, channels: [] })),
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

function recordStudentChannel(
  seeded: { organizationId: string },
  courseId: string,
  discordChannelId: string
) {
  const person = people.createPerson(seeded.organizationId, {}, testDb.db)
  rosterChannelAssignments.recordChannelAssignment(
    seeded.organizationId,
    { courseId, personId: person.id, discordChannelId },
    testDb.db
  )
}

function client(): DiscordRestClient {
  return createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
}

type Hook = (method: 'put' | 'delete', channelId: string, nth: number) => void

/** A client that runs `hook` before each overwrite write; it may throw. */
function hooked(hook: Hook): DiscordRestClient {
  const real = client()
  let nth = 0
  return {
    ...real,
    async putChannelPermissionOverwrite(token, channelId, overwrite) {
      hook('put', channelId, ++nth)
      await real.putChannelPermissionOverwrite(token, channelId, overwrite)
    },
    async deleteChannelPermissionOverwrite(token, channelId, overwriteId) {
      hook('delete', channelId, ++nth)
      await real.deleteChannelPermissionOverwrite(token, channelId, overwriteId)
    },
  }
}

const handler = (
  discordRestClient = client(),
  rateLimitBudgetMs = 1_000,
  rateLimitMinWaitMs = 1
) =>
  createDiscordSyncHandler({
    discordRestClient,
    botToken: 'bot-token',
    rateLimitBudgetMs,
    rateLimitMinWaitMs,
  })

/** SRV-18 — a report without the permissions new rows carry, which `channel-permissions.test.ts` covers. */
const withoutPermissions = (json: string) =>
  JSON.parse(json, (key, value: unknown) =>
    key === 'permissions' ? undefined : value
  ) as DiscordSyncReport

async function sync(
  seeded: Seeded,
  discordRestClient?: DiscordRestClient,
  budgetMs?: number,
  minWaitMs?: number
): Promise<DiscordSyncReport> {
  return withoutPermissions(
    JSON.stringify(
      await handler(
        discordRestClient,
        budgetMs,
        minWaitMs
      )(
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

const scaffold = (seeded: Seeded) =>
  createDiscordScaffoldHandler({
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
  ) as Promise<ScaffoldReport>

/** Runs the sync as the worker does, one attempt per call of the returned runner. */
function asJob(seeded: Seeded, discordRestClient?: DiscordRestClient) {
  const job = jobs.enqueueJob(
    seeded.organizationId,
    {
      kind: DISCORD_SYNC_JOB_KIND,
      payload: { courseId: seeded.courseId },
      maxAttempts: 3,
    },
    testDb.db
  )
  const logger = createFakeLogger()
  const handlers = new HandlerRegistry()
  handlers.register(DISCORD_SYNC_JOB_KIND, handler(discordRestClient))
  return async () => {
    await runNextJob({
      db: testDb.db,
      logger,
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      retryPolicy: { baseDelayMs: 0, backoffFactor: 1 },
    })
    const row = jobs.getJob(seeded.organizationId, job.id, testDb.db)!
    return { row, everything: JSON.stringify(row) + JSON.stringify(logger) }
  }
}

type Entry = {
  id: string
  permission_overwrites?: DiscordPermissionOverwrite[]
}

/** A channel's overwrites as Discord now has them, the bot's left out. */
const overwritesOf = (seeded: Seeded, id: string) =>
  (discordServer.guildChannelsFor(seeded.guildId) as Entry[])
    .find((entry) => entry.id === id)!
    .permission_overwrites!.filter((entry) => entry.id !== FAKE_BOT_USER_ID)

const idsOf = (seeded: Seeded, id: string) =>
  overwritesOf(seeded, id)
    .map((entry) => entry.id)
    .sort()

/** The id the fake gave the role the scaffold created under `name`. */
const roleId = (seeded: Seeded, name: string) =>
  (
    discordServer.guildRolesFor(seeded.guildId) as {
      id: string
      name: string
    }[]
  ).find((entry) => entry.name === name)!.id

const overwriteWrites = () =>
  discordServer
    .writeRequests()
    .filter((request) => request.path.includes('/permissions/'))
    .map((request) => `${request.method} ${request.path}`)

/** Marks both of `simpleGuild`'s channels as students' own, so no sync may name them. */
const recordBoth = (seeded: Seeded) => {
  for (const id of ['c-1', 'c-2']) {
    recordStudentChannel(seeded, seeded.courseId, id)
  }
}

/** A category and two channels of it, all granting the old students role. */
function simpleGuild(seeded: Seeded, channelAllow = '1024') {
  discordServer.setGuildChannels(seeded.guildId, [
    category('cat', 'Week 1', [role(OLD_STUDENTS)]),
    channel('c-1', 'ada-lovelace', 'cat', [role(OLD_STUDENTS, channelAllow)]),
    channel('c-2', 'grace-hopper', 'cat', [role(OLD_STUDENTS, channelAllow)]),
  ])
}

/** Channels of their own, which a change to the category does not reach. */
const unsyncedGuild = (seeded: Seeded) => simpleGuild(seeded, '3072')

describe('discordServers.sync: a changed role (SRV-17)', () => {
  it('gives the new roles exactly the old bits, then removes only the old overwrites', async () => {
    const seeded = seed()
    const everyone = role(seeded.guildId, '0', '1024')
    const person = { id: 'u-1', type: 1, allow: '1024', deny: '2048' }
    const others = [everyone, person, role(OTHER, '64', '0')]
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [
        ...others,
        role(OLD_ADMINS, '3088', '0'),
        role(OLD_STUDENTS, '1024', '2048'),
      ]),
      channel('c-unlisted', 'general', 'cat', [
        ...others,
        role(OLD_STUDENTS, '0', '1024'),
      ]),
      channel('c-private', 'ada-lovelace', 'cat', [
        person,
        role(OLD_ADMINS, '8192', '0'),
      ]),
      category('cat-x', 'Elsewhere', [role(OLD_STUDENTS)]),
      channel('c-recorded', 'grace-hopper', 'cat-x', [role(OLD_ADMINS)]),
      channel('c-untouched', 'lounge', 'cat-x', [role(OLD_ADMINS)]),
    ])
    recordStudentChannel(seeded, seeded.courseId, 'c-recorded')
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })

    const report = await sync(seeded)

    const admins = roleId(seeded, 'tutors')
    const students = roleId(seeded, 'cohort')
    const byId = (list: { id: string }[]) =>
      [...list].sort((a, b) => a.id.localeCompare(b.id))
    expect(byId(overwritesOf(seeded, 'cat'))).toEqual(
      byId([
        ...others,
        role(admins, '3088', '0'),
        role(students, '1024', '2048'),
      ])
    )
    expect(byId(overwritesOf(seeded, 'c-unlisted'))).toEqual(
      byId([...others, role(students, '0', '1024')])
    )
    expect(byId(overwritesOf(seeded, 'c-private'))).toEqual(
      byId([person, role(admins, '8192', '0')])
    )
    expect(idsOf(seeded, 'c-recorded')).toEqual([admins])
    // Not the course's: an unlisted category and its other channels.
    expect(idsOf(seeded, 'cat-x')).toEqual([OLD_STUDENTS])
    expect(idsOf(seeded, 'c-untouched')).toEqual([OLD_ADMINS])
    // The old roles themselves are not deleted, and no member is touched.
    expect(
      discordServer
        .writeRequests()
        .filter((request) => /\/(roles|members)\//.test(request.path))
    ).toEqual([])
    expect(report.roleTransfer).toEqual({
      moved: { categories: 1, channels: 3 },
      refused: { categories: 0, channels: 0 },
      skippedCategories: [],
      skippedChannels: 0,
      oldRoleMissing: [],
      newRoleMissing: [],
      stopped: false,
      pending: false,
      checked: true,
      unreachableChannels: 0,
      adminsOnlyChannels: 0,
      adminsOnlyCategories: [],
    })
    expect(pending(seeded)).toEqual([null, null])
  })

  it('grants before it removes, and does the category after its channels', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })

    await sync(seeded)

    const students = roleId(seeded, 'cohort')
    expect(overwriteWrites()).toEqual(
      ['c-1', 'c-2', 'cat'].flatMap((id) => [
        `PUT /channels/${id}/permissions/${students}`,
        `DELETE /channels/${id}/permissions/${OLD_STUDENTS}`,
      ])
    )
  })

  it("leaves the new role's own overwrite as it is, and still removes the old one", async () => {
    const seeded = seed()
    discordServer.setGuildRoles(seeded.guildId, [
      { id: OLD_STUDENTS, name: 'course-students' },
      { id: 'role-cohort', name: 'Cohort' },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [
        role(OLD_STUDENTS, '3072', '0'),
        role('role-cohort', '0', '2048'),
      ]),
    ])
    rename(seeded, { studentsRole: 'cohort' })

    await sync(seeded)

    expect(overwritesOf(seeded, 'cat')).toEqual([
      role('role-cohort', '0', '2048'),
    ])
    expect(overwriteWrites()).toEqual([
      `DELETE /channels/cat/permissions/${OLD_STUDENTS}`,
    ])
  })

  it('reads the server again afterwards, so imported channels reflect the move', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', [
        role(seeded.guildId, '0', '1024'),
        role(OLD_STUDENTS),
      ]),
    ])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.categories).toEqual([
      { name: 'Week 1', channels: [{ name: 'reading', adminsOnly: false }] },
    ])
  })

  it('does nothing of the kind when no change is pending', async () => {
    const seeded = seed()
    simpleGuild(seeded)

    const report = await sync(seeded)

    expect(report).not.toHaveProperty('roleTransfer')
    expect(overwriteWrites()).toEqual([])
  })

  it('is not part of scaffolding alone', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })

    await scaffold(seeded)

    expect(overwriteWrites()).toEqual([])
    expect(pending(seeded)).toEqual([null, ['course-students']])
  })

  it("leaves a category another course also lists, but not this course's student channel in it", async () => {
    const seeded = seed(['Week 1', 'Shared Labs'])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_STUDENTS)]),
      category('cat-s', 'Shared Labs', [role(OLD_STUDENTS)]),
      channel('c-s', 'bench', 'cat-s', [role(OLD_STUDENTS)]),
      channel('c-mine', 'ada-lovelace', 'cat-s', [role(OLD_STUDENTS)]),
    ])
    recordStudentChannel(seeded, seeded.courseId, 'c-mine')
    addCourse(seeded, 'Last term', ['shared labs'])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    const students = roleId(seeded, 'cohort')
    expect(idsOf(seeded, 'cat-s')).toEqual([OLD_STUDENTS])
    expect(idsOf(seeded, 'c-s')).toEqual([OLD_STUDENTS])
    expect(idsOf(seeded, 'cat')).toEqual([students])
    expect(idsOf(seeded, 'c-mine')).toEqual([students])
    expect(report.roleTransfer).toMatchObject({
      skippedCategories: ['Shared Labs'],
      pending: false,
    })
  })

  it("is not held back by another organization's course, or a deleted one", async () => {
    const seeded = seed()
    simpleGuild(seeded)
    const other = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    const gone = addCourse(seeded, 'Gone', ['Week 1'])
    courses.softDeleteCourse(
      seeded.organizationId,
      gone.id,
      // The installer of this organization's server.
      (
        testDb.db.$client
          .prepare(
            'select installed_by_account_id as id from discord_server_bindings where organization_id = ?'
          )
          .get(seeded.organizationId) as { id: string }
      ).id,
      testDb.db
    )
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(other.organizationId).not.toBe(seeded.organizationId)
    expect(report.roleTransfer?.skippedCategories).toEqual([])
    expect(idsOf(seeded, 'cat')).toEqual([roleId(seeded, 'cohort')])
  })

  it("leaves another course's student channel in a listed category", async () => {
    const seeded = seed()
    unsyncedGuild(seeded)
    const other = addCourse(seeded, 'Other', ['Somewhere'])
    recordStudentChannel(seeded, other.id, 'c-2')
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(idsOf(seeded, 'c-2')).toEqual([OLD_STUDENTS])
    expect(idsOf(seeded, 'c-1')).toEqual([roleId(seeded, 'cohort')])
    expect(report.roleTransfer).toMatchObject({
      skippedChannels: 1,
      pending: false,
    })
  })

  it.each([
    [
      "the students' old role made the admins'",
      { adminsRole: 'Course-Students ', studentsRole: 'cohort' },
    ],
    [
      "the admins' old role made the students'",
      { adminsRole: 'tutors', studentsRole: ' course-admins' },
    ],
    [
      'the two swapped',
      { adminsRole: 'course-students', studentsRole: 'course-admins' },
    ],
  ])('refuses %s before writing anything', async (_case, names) => {
    const seeded = seed()
    simpleGuild(seeded)
    // In two saves, since one may not give both roles the same name.
    rename(seeded, { adminsRole: 'x-admins', studentsRole: 'x-students' })
    rename(seeded, names)

    await expect(sync(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringMatching(
        /role is now .* role had.*not an empty one/
      ) as unknown,
    })

    expect(discordServer.writeRequests()).toEqual([])
    expect(pending(seeded)).toEqual([['course-admins'], ['course-students']])
  })

  it('refuses two roles that had one name', async () => {
    const seeded = seed()
    testDb.db.$client
      .prepare(
        'update courses set pending_admins_roles = ?, pending_students_roles = ? where id = ?'
      )
      .run('["Staff"]', '["staff"]', seeded.courseId)

    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(discordServer.writeRequests()).toEqual([])
  })

  it('forgets the change when the old role is no longer in the server', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    discordServer.setGuildRoles(seeded.guildId, [
      // Renamed to the new name, keeping its access.
      { id: OLD_STUDENTS, name: 'cohort' },
    ])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(overwriteWrites()).toEqual([])
    expect(report.roleTransfer).toMatchObject({
      oldRoleMissing: ['students'],
      pending: false,
    })
    expect(pending(seeded)).toEqual([null, null])
  })

  it('never moves or removes @everyone', async () => {
    const seeded = seed(['Week 1'], { studentsRole: '@everyone' })
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(seeded.guildId, '0', '1024')]),
    ])
    rename(seeded, { studentsRole: 'cohort' })

    await sync(seeded)

    expect(overwritesOf(seeded, 'cat')).toEqual([
      role(seeded.guildId, '0', '1024'),
    ])
    expect(pending(seeded)).toEqual([null, null])
  })

  it.each([
    ['cannot be created', 'cohort'],
    ['is now none', null],
  ])(
    'removes nothing when the new role %s, and stays pending',
    async (_case, name) => {
      const seeded = seed()
      simpleGuild(seeded)
      if (name) {
        discordServer.failNextRoleCreate(403, { message: 'Missing' })
      }
      rename(seeded, { studentsRole: name })

      const report = await sync(seeded)

      expect(overwriteWrites()).toEqual([])
      expect(report.roleTransfer).toMatchObject({
        newRoleMissing: ['students'],
        pending: true,
      })
      expect(pending(seeded)).toEqual([null, ['course-students']])
    }
  )

  it('carries on where a failed attempt stopped, and reports what both moved', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    recordBoth(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    // The second channel is granted, then its removal fails once.
    let failed = false
    const attempt = asJob(
      seeded,
      hooked((method, id) => {
        if (method === 'delete' && id === 'c-2' && !failed) {
          failed = true
          throw new DiscordRequestError(500, {})
        }
      })
    )

    const first = await attempt()
    expect(first.row.status).toBe('pending')
    expect(idsOf(seeded, 'c-2')).toContain(OLD_STUDENTS)
    expect(idsOf(seeded, 'cat')).toEqual([OLD_STUDENTS])
    expect(pending(seeded)).toEqual([null, ['course-students']])
    expect(first.everything).not.toMatch(/ada-lovelace|grace-hopper/)
    const before = overwriteWrites().length

    const second = await attempt()

    expect(second.row.status).toBe('succeeded')
    const students = roleId(seeded, 'cohort')
    expect(overwriteWrites().slice(before)).toEqual([
      // c-1 is done, and c-2 already has the new role.
      `DELETE /channels/c-2/permissions/${OLD_STUDENTS}`,
      `PUT /channels/cat/permissions/${students}`,
      `DELETE /channels/cat/permissions/${OLD_STUDENTS}`,
    ])
    expect(
      (second.row.result && JSON.parse(second.row.result)) as unknown
    ).toMatchObject({
      roleTransfer: { moved: { categories: 1, channels: 2 }, pending: false },
    })
  })

  it.each(['put', 'delete'] as const)(
    'counts a channel Discord refuses the %s for, carries on, and stays pending',
    async (refused) => {
      const seeded = seed()
      unsyncedGuild(seeded)
      recordBoth(seeded)
      rename(seeded, { studentsRole: 'cohort' })
      const attempt = asJob(
        seeded,
        hooked((method, id) => {
          if (method === refused && id === 'c-1') {
            throw new DiscordRequestError(403, {})
          }
        })
      )

      const { row, everything } = await attempt()

      const students = roleId(seeded, 'cohort')
      expect(idsOf(seeded, 'c-1')).toContain(OLD_STUDENTS)
      expect(idsOf(seeded, 'c-2')).toEqual([students])
      expect(idsOf(seeded, 'cat')).toEqual([students])
      expect(row.status).toBe('succeeded')
      expect(JSON.parse(row.result!) as unknown).toMatchObject({
        roleTransfer: {
          moved: { categories: 1, channels: 1 },
          refused: { categories: 0, channels: 1 },
          pending: true,
        },
      })
      expect(pending(seeded)).toEqual([null, ['course-students']])
      expect(everything).not.toMatch(/ada-lovelace|grace-hopper/)
    }
  )

  it('waits out a rate limit', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    discordServer.failNextPermissionPut(429, { retry_after: 0.001 })

    const report = await sync(seeded)

    expect(report.roleTransfer).toMatchObject({
      moved: { categories: 1, channels: 2 },
      pending: false,
    })
  })

  it('leaves a longer rate limit to a later attempt', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    discordServer.failNextPermissionPut(429, { retry_after: 30 })

    await expect(sync(seeded)).rejects.toMatchObject({ permanent: false })
    expect(pending(seeded)).toEqual([null, ['course-students']])
  })

  it('stops when a role is saved again while it runs, leaving it for the next sync', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(
      seeded,
      hooked((method, _id, nth) => {
        if (nth === 2) rename(seeded, { studentsRole: 'freshers' })
      })
    )

    // The removal already under way finishes; nothing starts after it.
    expect(overwriteWrites()).toHaveLength(2)
    expect(report.roleTransfer).toMatchObject({ stopped: true, pending: true })
    // The move to `cohort` had begun, so it is now an old role too.
    expect(pending(seeded)).toEqual([null, ['course-students', 'cohort']])

    await sync(seeded)

    for (const id of ['cat', 'c-1', 'c-2']) {
      expect(idsOf(seeded, id)).toEqual([roleId(seeded, 'freshers')])
    }
    expect(pending(seeded)).toEqual([null, null])
  })

  it('removes nothing when the role is saved again between the grant and the removal', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })

    await sync(
      seeded,
      hooked((_method, _id, nth) => {
        if (nth === 1) rename(seeded, { studentsRole: 'freshers' })
      })
    )

    expect(overwriteWrites()).toEqual([
      `PUT /channels/c-1/permissions/${roleId(seeded, 'cohort')}`,
    ])
  })
})

describe('discordServers.sync: changed again before it finished (SRV-17)', () => {
  /** A sync to `cohort` that Discord lets reach only the channel `c-1`. */
  async function halfMoved(seeded: Seeded) {
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    await sync(
      seeded,
      hooked((_method, id) => {
        if (id !== 'c-1') throw new DiscordRequestError(403, {})
      })
    )
    const cohort = roleId(seeded, 'cohort')
    expect(idsOf(seeded, 'c-1')).toEqual([cohort])
    expect(idsOf(seeded, 'cat')).toEqual([OLD_STUDENTS])
    return cohort
  }

  const places = ['cat', 'c-1', 'c-2']

  it('moves both earlier roles to a third', async () => {
    const seeded = seed()
    await halfMoved(seeded)
    rename(seeded, { studentsRole: 'freshers' })

    const report = await sync(seeded)

    const freshers = roleId(seeded, 'freshers')
    for (const id of places) {
      expect(idsOf(seeded, id)).toEqual([freshers])
    }
    expect(report.roleTransfer).toMatchObject({ pending: false })
    expect(pending(seeded)).toEqual([null, null])
  })

  it('moves the half-given access back on changing back', async () => {
    const seeded = seed()
    await halfMoved(seeded)

    rename(seeded, { studentsRole: 'course-students' })
    expect(pending(seeded)).toEqual([null, ['cohort']])
    await sync(seeded)

    for (const id of places) {
      expect(idsOf(seeded, id)).toEqual([OLD_STUDENTS])
    }
    expect(pending(seeded)).toEqual([null, null])
  })

  it('leaves alone a role that no sync ever gave access to', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_STUDENTS), role(OTHER, '64', '0')]),
    ])
    // A mistake, naming a role that has access of its own, saved and then put
    // right before any sync.
    rename(seeded, { studentsRole: 'alumni' })
    rename(seeded, { studentsRole: 'cohort' })

    await sync(seeded)

    expect(
      overwritesOf(seeded, 'cat').sort((a, b) => a.allow.localeCompare(b.allow))
    ).toEqual([role(roleId(seeded, 'cohort')), role(OTHER, '64', '0')])
  })

  it('has recorded that the new role is used before it writes any access', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_STUDENTS)]),
    ])
    rename(seeded, { studentsRole: 'cohort' })
    const usedAtWrite: boolean[] = []

    await sync(
      seeded,
      hooked(() => {
        usedAtWrite.push(stored(seeded).studentsRoleUsed)
      })
    )

    expect(usedAtWrite).toEqual([true, true])
  })

  it('writes nothing when a save overtakes it before it records the role', async () => {
    const seeded = seed(['Week 1', 'Week 2'])
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    const real = client()

    await expect(
      sync(seeded, {
        ...real,
        // Asked for by the scaffold, after it has read the course.
        async getBotUserId(token) {
          rename(seeded, { studentsRole: 'freshers' })
          return real.getBotUserId(token)
        },
      })
    ).rejects.toThrow(/changed while this ran/)

    expect(
      discordServer
        .writeRequests()
        .filter((request) => !request.path.endsWith('/roles'))
    ).toEqual([])
    expect(stored(seeded).studentsRoleUsed).toBe(false)
  })

  it('takes the access from the earliest role that has any, and removes them all', async () => {
    const seeded = seed()
    discordServer.setGuildRoles(seeded.guildId, [
      { id: OLD_STUDENTS, name: 'course-students' },
      { id: 'role-b', name: 'cohort' },
      { id: 'role-c', name: 'freshers' },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [
        role('role-b', '64', '0'),
        role(OLD_STUDENTS, '3072', '2048'),
      ]),
      channel('c-1', 'reading', 'cat', [role('role-b', '64', '0')]),
    ])
    testDb.db.$client
      .prepare('update courses set pending_students_roles = ? where id = ?')
      .run('["course-students","cohort"]', seeded.courseId)
    testDb.db.$client
      .prepare('update courses set students_role = ? where id = ?')
      .run('freshers', seeded.courseId)

    await sync(seeded)

    expect(overwritesOf(seeded, 'cat')).toEqual([
      role('role-c', '3072', '2048'),
    ])
    expect(overwritesOf(seeded, 'c-1')).toEqual([role('role-c', '64', '0')])
    expect(overwriteWrites().filter((line) => line.includes('/cat/'))).toEqual([
      'PUT /channels/cat/permissions/role-c',
      `DELETE /channels/cat/permissions/${OLD_STUDENTS}`,
      'DELETE /channels/cat/permissions/role-b',
    ])
  })

  it('removes none of the old roles when the grant is refused', async () => {
    const seeded = seed()
    await halfMoved(seeded)
    rename(seeded, { studentsRole: 'freshers' })
    const before = overwriteWrites().length

    await sync(
      seeded,
      hooked((method) => {
        if (method === 'put') throw new DiscordRequestError(403, {})
      })
    )

    expect(overwriteWrites().slice(before)).toEqual([])
  })

  it.each([
    ["the students' role taking one the admins' had begun to have", 'tutors'],
    ["the students' role taking the admins' first name", 'course-admins'],
  ])('refuses %s', async (_case, taken) => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_ADMINS)]),
      channel('c-1', 'reading', 'cat', [role(OLD_ADMINS)]),
    ])
    rename(seeded, { adminsRole: 'tutors' })
    await sync(
      seeded,
      hooked((_method, id) => {
        if (id === 'cat') throw new DiscordRequestError(403, {})
      })
    )
    rename(seeded, { adminsRole: 'mentors' })
    rename(seeded, { studentsRole: taken })
    const before = discordServer.writeRequests().length

    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(discordServer.writeRequests()).toHaveLength(before)
  })

  it('refuses two roles that remember one name', async () => {
    const seeded = seed()
    testDb.db.$client
      .prepare(
        'update courses set pending_admins_roles = ?, pending_students_roles = ? where id = ?'
      )
      .run('["a","shared"]', '["b","Shared"]', seeded.courseId)

    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(discordServer.writeRequests()).toEqual([])
  })
})

describe('discordServers.sync: a role name two Discord roles have (SRV-17)', () => {
  const decoys = (seeded: Seeded, name: string) =>
    discordServer.setGuildRoles(seeded.guildId, [
      { id: seeded.guildId, name: '@everyone' },
      // Listed first, and holding no access.
      { id: 'role-decoy', name },
      { id: OLD_ADMINS, name: 'course-admins' },
      { id: OLD_STUDENTS, name: 'course-students' },
      { id: 'role-cohort', name: 'cohort' },
    ])

  it.each([
    ['an old name', ' Course-Students'],
    ['the new name', 'Cohort'],
  ])('refuses %s before creating anything', async (_case, name) => {
    const seeded = seed()
    simpleGuild(seeded)
    decoys(seeded, name)
    // The admins' change is unambiguous, and still nothing is written.
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })

    await expect(sync(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringMatching(
        new RegExp(
          `named “${name.trim()}”.*Keep the one the course’s channels use, rename or delete the other`,
          'i'
        )
      ) as unknown,
    })

    expect(discordServer.writeRequests()).toEqual([])
    expect(pending(seeded)).toEqual([['course-admins'], ['course-students']])
  })

  it('refuses one that appears after the first look', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    const real = client()
    let looks = 0

    await expect(
      sync(seeded, {
        ...real,
        async listGuildRoles(token, guildId) {
          const roles = await real.listGuildRoles(token, guildId)
          if (++looks === 1) decoys(seeded, 'Course-Students')
          return roles
        },
      })
    ).rejects.toMatchObject({ permanent: true })

    expect(overwriteWrites()).toEqual([])
    expect(pending(seeded)).toEqual([null, ['course-students']])
  })

  it('syncs as before when no change is pending', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    decoys(seeded, 'Course-Students')

    const report = await sync(seeded)

    expect(report).not.toHaveProperty('roleTransfer')
  })
})

describe('discordServers.sync: what an old role can still read (SRV-17)', () => {
  const readableBy = (seeded: Seeded, id: string) => [
    role(seeded.guildId, '0', '1024'),
    role(id),
  ]

  const imported = (adminsOnly: boolean) => [
    { name: 'Week 1', channels: [{ name: 'reading', adminsOnly }] },
  ]

  it('is not admins-only in a skipped category, on the sync that forgets the change', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', readableBy(seeded, OLD_STUDENTS)),
    ])
    addCourse(seeded, 'Last term', ['Week 1'])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(pending(seeded)).toEqual([null, null])
    expect(report.categories).toEqual(imported(false))
  })

  it.each([
    ['refused', 'cohort'],
    ['cleared', null],
  ])('is not admins-only when the move is %s', async (_case, name) => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', readableBy(seeded, OLD_STUDENTS)),
    ])
    rename(seeded, { studentsRole: name })

    const report = await sync(
      seeded,
      hooked(() => {
        throw new DiscordRequestError(403, {})
      })
    )

    expect(report.categories).toEqual(imported(false))
  })

  it('is admins-only when the old students role is only denied there', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', [
        role(seeded.guildId, '0', '1024'),
        role(OLD_STUDENTS, '0', '1024'),
      ]),
    ])
    rename(seeded, { studentsRole: null })

    const report = await sync(seeded)

    expect(report.categories).toEqual(imported(true))
  })

  it("does not count the admins' old role", async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', readableBy(seeded, OLD_ADMINS)),
    ])
    rename(seeded, { adminsRole: null })

    const report = await sync(seeded)

    expect(report.categories).toEqual(imported(true))
  })
})

describe('discordServers.sync: guards while moving (SRV-17)', () => {
  /** A guild and a students role waiting to move to `cohort`. */
  function waiting() {
    const seeded = seed()
    simpleGuild(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    return seeded
  }

  it('reports no missing role for an old role that was @everyone', async () => {
    const seeded = seed(['Week 1'], { studentsRole: '@everyone' })
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.roleTransfer).toMatchObject({
      oldRoleMissing: [],
      pending: false,
    })
  })

  const swapped = () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_ADMINS, '3088')]),
      channel('c-1', 'reading', 'cat', [role(OLD_STUDENTS, '1024')]),
    ])
    rename(seeded, {
      adminsRole: 'course-students',
      studentsRole: 'course-admins',
    })
    return seeded
  }

  it('can be followed out of a swap, as the refusal says', async () => {
    const seeded = swapped()
    await expect(sync(seeded)).rejects.toMatchObject({
      message: expect.stringMatching(
        /admins role is now .* students role is now .*Give each of those roles a name neither role has had/
      ) as unknown,
    })

    rename(seeded, {
      adminsRole: 'temporary-a',
      studentsRole: 'temporary-s',
    })
    await sync(seeded)
    rename(seeded, {
      adminsRole: 'course-students',
      studentsRole: 'course-admins',
    })
    await sync(seeded)

    expect(overwritesOf(seeded, 'cat')).toEqual([role(OLD_STUDENTS, '3088')])
    expect(overwritesOf(seeded, 'c-1')).toEqual([role(OLD_ADMINS, '1024')])
    expect(pending(seeded)).toEqual([null, null])
  })

  it('refuses a scaffold alone too, so that one name is never both', async () => {
    const seeded = swapped()

    await expect(scaffold(seeded)).rejects.toMatchObject({ permanent: true })

    expect(discordServer.writeRequests()).toEqual([])
    expect([
      stored(seeded).adminsRoleUsed,
      stored(seeded).studentsRoleUsed,
    ]).toEqual([false, false])
  })

  it('fails the job on a rejected token', async () => {
    const seeded = waiting()

    await expect(
      sync(
        seeded,
        hooked(() => {
          throw new DiscordRequestError(401, {})
        })
      )
    ).rejects.toMatchObject({ permanent: true })
    expect(pending(seeded)).toEqual([null, ['course-students']])
  })

  it('forgets a change only once nothing after it can fail', async () => {
    const seeded = waiting()
    const real = client()
    let reads = 0

    await expect(
      sync(seeded, {
        ...real,
        // The third read is the one after the move.
        async listGuildChannels(token, guildId) {
          if (++reads === 3) throw new DiscordRequestError(500, {})
          return real.listGuildChannels(token, guildId)
        },
      })
    ).rejects.toThrow()

    expect(overwriteWrites()).not.toEqual([])
    expect(pending(seeded)).toEqual([null, ['course-students']])
  })

  it('passes over a channel deleted while it runs', async () => {
    const seeded = waiting()

    const report = await sync(
      seeded,
      hooked((_method, id) => {
        if (id === 'c-1') {
          throw new DiscordRequestError(404, { code: 10003 })
        }
      })
    )

    expect(report.roleTransfer).toMatchObject({
      moved: { categories: 1, channels: 1 },
      refused: { categories: 0, channels: 0 },
      pending: false,
    })
  })

  it('stops when the server is disconnected while it runs', async () => {
    const seeded = waiting()

    const report = await sync(
      seeded,
      hooked((_method, _id, nth) => {
        if (nth !== 2) return
        testDb.db.$client
          .prepare('delete from discord_server_bindings where server_id = ?')
          .run(seeded.guildId)
      })
    )

    expect(overwriteWrites()).toHaveLength(2)
    expect(report.roleTransfer).toMatchObject({ stopped: true, pending: true })
  })

  it('says it stopped when a role is saved during its last write', async () => {
    const seeded = waiting()

    const report = await sync(
      seeded,
      hooked((_method, _id, nth) => {
        if (nth === 6) rename(seeded, { studentsRole: 'freshers' })
      })
    )

    expect(overwriteWrites()).toHaveLength(6)
    expect(report.roleTransfer).toMatchObject({ stopped: true, pending: true })
  })

  it('refuses a swap saved after the first look', async () => {
    const seeded = waiting()
    const real = client()
    let looks = 0

    await expect(
      sync(seeded, {
        ...real,
        async listGuildRoles(token, guildId) {
          if (++looks === 1) rename(seeded, { adminsRole: 'course-students' })
          return real.listGuildRoles(token, guildId)
        },
      })
    ).rejects.toMatchObject({ permanent: true })

    expect(overwriteWrites()).toEqual([])
  })

  it('stops waiting out rate limits once they add up to its budget', async () => {
    const seeded = waiting()
    for (let i = 0; i < 3; i++) {
      discordServer.failNextPermissionPut(429, { retry_after: 0.004 })
    }

    await expect(sync(seeded, undefined, 10)).rejects.toMatchObject({
      permanent: false,
    })
  })

  it('counts a wait of nothing as the least it will wait', async () => {
    const seeded = waiting()
    discordServer.failNextPermissionPut(429, { retry_after: 0 })

    await expect(sync(seeded, undefined, 40, 50)).rejects.toMatchObject({
      permanent: false,
    })
  })
})

describe('discordServers.sync: which names are remembered (SRV-17)', () => {
  /** A course no job has run for, in a server whose channels staff set up. */
  function neverRun(options: { adminsRole?: string | null } = {}) {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [
      { name: 'Week 1', channels: [] },
    ])
    discordServer.setGuildRoles(seeded.guildId, [
      { id: OLD_ADMINS, name: 'course-admins' },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_ADMINS)]),
    ])
    rename(seeded, {
      adminsRole: null,
      studentsRole: null,
      ...options,
    })
    return seeded
  }

  it('leaves alone a role saved by mistake and corrected before any job', async () => {
    const seeded = neverRun()
    rename(seeded, { studentsRole: 'course-admins' })
    rename(seeded, { studentsRole: 'cohort' })

    await sync(seeded)

    expect(idsOf(seeded, 'cat')).toEqual([OLD_ADMINS])
  })

  it('likewise for a new course saved with a wrong role', async () => {
    const seeded = seedOrganizationWithBoundCourse(
      testDb.db,
      [{ name: 'Week 1', channels: [] }],
      { studentsRole: 'alumni' }
    )

    rename(seeded, { studentsRole: 'cohort' })

    expect(pending(seeded)).toEqual([null, null])
  })

  it('is not stuck after changing both back from a refused save', async () => {
    const seeded = neverRun({ adminsRole: 'course-admins' })
    await scaffold(seeded)
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'course-admins' })
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })

    rename(seeded, { adminsRole: 'course-admins', studentsRole: null })

    await sync(seeded)
    expect(pending(seeded)).toEqual([null, null])
    expect(idsOf(seeded, 'cat')).toEqual([OLD_ADMINS])
  })

  it.each([
    ['a scaffold', scaffold],
    ['a sync', sync],
  ])(
    'remembers a role %s only matched, writing no access for it',
    async (_case, run) => {
      const seeded = neverRun({ adminsRole: 'course-admins' })

      await run(seeded)
      expect(overwriteWrites()).toEqual([])
      rename(seeded, { adminsRole: 'tutors' })

      expect(pending(seeded)).toEqual([['course-admins'], null])
    }
  )

  it('does not report a channel an old students role reads as admins-only, scaffolding alone', async () => {
    const seeded = seed()
    // Lists the channel, so the scaffold reports on it.
    const course = stored(seeded)
    rename(seeded, { studentsRole: 'cohort' })
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      {
        projectId: course.projectId,
        title: course.title,
        enabled: course.enabled,
        adminsRole: course.adminsRole,
        studentsRole: 'cohort',
        categories: [
          {
            name: 'Week 1',
            channels: [{ name: 'reading', adminsOnly: false }],
          },
        ],
      },
      testDb.db
    )
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-1', 'reading', 'cat', [
        role(seeded.guildId, '0', '1024'),
        role(OLD_STUDENTS),
      ]),
    ])

    const report = await scaffold(seeded)

    expect(report.categories[0]!.channels[0]!.adminsOnly).toBe(false)
  })
})

// Discord leaves a channel the bot cannot view out of the listing, so there is
// no refusal to count.
describe('discordServers.sync: channels the bot cannot see (SRV-17)', () => {
  it('leaves them as they are, and says it could look only at the others', async () => {
    const seeded = seed()
    unsyncedGuild(seeded)
    discordServer.hideFromBot('c-2')
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(idsOf(seeded, 'c-2')).toEqual([OLD_STUDENTS])
    expect(report.roleTransfer).toMatchObject({
      checked: true,
      unreachableChannels: 0,
      refused: { categories: 0, channels: 0 },
      pending: false,
    })
  })

  it("counts the course's recorded student channels missing from the listing, without naming them or staying pending", async () => {
    const seeded = seed()
    simpleGuild(seeded)
    recordBoth(seeded)
    // And one deleted since it was recorded, which looks the same.
    recordStudentChannel(seeded, seeded.courseId, 'c-deleted')
    const other = addCourse(seeded, 'Other', ['Somewhere'])
    recordStudentChannel(seeded, other.id, 'c-theirs')
    discordServer.hideFromBot('c-2')
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.roleTransfer).toMatchObject({
      unreachableChannels: 2,
      pending: false,
    })
    expect(JSON.stringify(report)).not.toMatch(
      /grace-hopper|c-2|c-deleted|c-theirs/
    )
    expect(pending(seeded)).toEqual([null, null])
  })

  it('says it looked when nothing visible held the old role', async () => {
    const seeded = seed()
    simpleGuild(seeded)
    discordServer.hideFromBot('cat', 'c-1', 'c-2')
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.roleTransfer).toMatchObject({
      checked: true,
      moved: { categories: 0, channels: 0 },
    })
  })

  it('does not say it looked when there was no old role to move', async () => {
    const seeded = seed()
    discordServer.setGuildRoles(seeded.guildId, [])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.roleTransfer).toMatchObject({
      checked: false,
      unreachableChannels: 0,
    })
  })
})

// A students role named by mistake that a job ran with may be a staff role, so
// its move never shows the new students a channel listed as admins-only.
describe('discordServers.sync: admins-only channels and the students role (SRV-17)', () => {
  /** Lists `staff-room` as admins-only and `reading` as not, in `Week 1`. */
  function listChannels(seeded: Seeded) {
    const course = stored(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      {
        projectId: course.projectId,
        title: course.title,
        enabled: course.enabled,
        adminsRole: course.adminsRole,
        studentsRole: course.studentsRole,
        categories: [
          {
            name: 'Week 1',
            channels: [
              { name: 'Staff Room', adminsOnly: true },
              { name: 'reading', adminsOnly: false },
            ],
          },
        ],
      },
      testDb.db
    )
  }

  const closed = (seeded: Seeded) => role(seeded.guildId, '0', '1024')

  function guild(
    seeded: Seeded,
    staffRoom: unknown[],
    categoryOverwrites: unknown[] = [role(OLD_STUDENTS)]
  ) {
    listChannels(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'week 1', categoryOverwrites),
      channel('c-staff', 'staff-room', 'cat', staffRoom),
      channel('c-read', 'reading', 'cat', [role(OLD_STUDENTS)]),
    ])
    rename(seeded, { studentsRole: 'cohort' })
  }

  const writesTo = (id: string) =>
    overwriteWrites().filter((line) => line.includes(`/channels/${id}/`))

  it('leaves a mistaken staff role there, and the new students out', async () => {
    const seeded = seed(['Week 1'], {
      adminsRole: 'tutors',
      studentsRole: 'course-admins',
    })
    listChannels(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-staff', 'staff-room', 'cat', [
        closed(seeded),
        role(OLD_ADMINS),
      ]),
    ])
    // The mistake, run with, then corrected.
    await sync(seeded)
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(writesTo('c-staff')).toEqual([])
    expect(report.roleTransfer).toMatchObject({
      adminsOnlyChannels: 1,
      adminsOnlyCategories: [],
      pending: false,
    })
    expect(pending(seeded)).toEqual([null, null])
    expect(JSON.stringify(report.roleTransfer)).not.toMatch(/staff/i)
  })

  it('neither grants nor deletes where any old role can view', async () => {
    const seeded = seed()
    guild(seeded, [closed(seeded), role(OLD_STUDENTS)])

    const report = await sync(seeded)

    expect(writesTo('c-staff')).toEqual([])
    expect(report.roleTransfer).toMatchObject({ adminsOnlyChannels: 1 })
    // Its own overwrites differ from the category's, which moves as usual.
    expect(idsOf(seeded, 'cat')).toEqual([roleId(seeded, 'cohort')])
    expect(idsOf(seeded, 'c-read')).toEqual([roleId(seeded, 'cohort')])
  })

  it('leaves it when a later old role can view, though the first is denied', async () => {
    const seeded = seed()
    guild(seeded, [role(OLD_STUDENTS, '0', '1024'), role(OTHER)])
    testDb.db.$client
      .prepare('update courses set pending_students_roles = ? where id = ?')
      .run('["course-students","alumni"]', seeded.courseId)

    const report = await sync(seeded)

    expect(writesTo('c-staff')).toEqual([])
    expect(report.roleTransfer).toMatchObject({ adminsOnlyChannels: 1 })
  })

  it('moves an overwrite that only denies', async () => {
    const seeded = seed()
    guild(seeded, [role(OLD_STUDENTS, '0', '1024')])

    const report = await sync(seeded)

    expect(overwritesOf(seeded, 'c-staff')).toEqual([
      role(roleId(seeded, 'cohort'), '0', '1024'),
    ])
    expect(report.roleTransfer).toMatchObject({ adminsOnlyChannels: 0 })
  })

  it("moves the admins' role there as usual", async () => {
    const seeded = seed()
    listChannels(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      channel('c-staff', 'staff-room', 'cat', [role(OLD_ADMINS)]),
    ])
    rename(seeded, { adminsRole: 'tutors' })

    const report = await sync(seeded)

    expect(idsOf(seeded, 'c-staff')).toEqual([roleId(seeded, 'tutors')])
    expect(report.roleTransfer).toMatchObject({ adminsOnlyChannels: 0 })
  })

  it.each([
    ['has no overwrites of its own', () => []],
    ["has the category's own overwrites", () => [role(OLD_STUDENTS)]],
  ])(
    'leaves a category whose admins-only channel %s',
    async (_case, staffRoom) => {
      const seeded = seed()
      guild(seeded, staffRoom())

      const report = await sync(seeded)

      expect(writesTo('cat')).toEqual([])
      expect(writesTo('c-staff')).toEqual([])
      // Other channels of it still move.
      expect(idsOf(seeded, 'c-read')).toEqual([roleId(seeded, 'cohort')])
      expect(report.roleTransfer).toMatchObject({
        adminsOnlyCategories: ['Week 1'],
        pending: false,
      })
    }
  )

  it("still moves the admins' role on a category it leaves for students", async () => {
    const seeded = seed()
    listChannels(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_STUDENTS), role(OLD_ADMINS, '3088')]),
      channel('c-staff', 'staff-room', 'cat'),
    ])
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })

    await sync(seeded)

    expect(idsOf(seeded, 'cat')).toEqual(
      [OLD_STUDENTS, roleId(seeded, 'tutors')].sort()
    )
  })
})

// Discord changes a category's synced children with it, so a channel that only
// becomes equal to its category during the move is reached too.
describe('discordServers.sync: a category that could reach an admins-only channel (SRV-17)', () => {
  const both = [role(OLD_ADMINS, '3088'), role(OLD_STUDENTS)]

  function synced(staffRoom: unknown[] = both) {
    const seeded = seed()
    listStaffRoom(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', both),
      channel('c-staff', 'staff-room', 'cat', staffRoom),
    ])
    return seeded
  }

  function listStaffRoom(
    seeded: Seeded,
    more: courses.NewCourseCategory[] = []
  ) {
    const course = stored(seeded)
    courses.updateCourse(
      seeded.organizationId,
      seeded.courseId,
      {
        projectId: course.projectId,
        title: course.title,
        enabled: course.enabled,
        adminsRole: course.adminsRole,
        studentsRole: course.studentsRole,
        categories: [
          {
            name: 'Week 1',
            channels: [{ name: 'staff-room', adminsOnly: true }],
          },
          ...more,
        ],
      },
      testDb.db
    )
  }

  const studentsOnStaffRoom = (seeded: Seeded) =>
    idsOf(seeded, 'c-staff').filter(
      (id) => id === roleId(seeded, 'cohort') || id === 'role-next'
    )

  /** Fails every write to the category with `status`, once or each time. */
  const failingCategory = (status: number, times = Infinity) => {
    let left = times
    return hooked((_method, id) => {
      if (id === 'cat' && left-- > 0) throw new DiscordRequestError(status, {})
    })
  }

  it('is left when the retry finds the two differing only by the admins roles', async () => {
    const seeded = synced()
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })
    const attempt = asJob(seeded, failingCategory(500, 1))

    expect((await attempt()).row.status).toBe('pending')
    expect((await attempt()).row.status).toBe('succeeded')

    expect(studentsOnStaffRoom(seeded)).toEqual([])
    expect(idsOf(seeded, 'cat')).toContain(OLD_STUDENTS)
  })

  it('is left by a later change after the category was refused', async () => {
    const seeded = synced()
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })
    await sync(seeded, failingCategory(403))
    rename(seeded, { studentsRole: 'freshers' })

    await sync(seeded)

    expect(idsOf(seeded, 'c-staff')).not.toContain(roleId(seeded, 'freshers'))
    expect(idsOf(seeded, 'c-staff')).toContain(OLD_STUDENTS)
  })

  it("is left when only the bot's entry also differs", async () => {
    const seeded = seed()
    listStaffRoom(seeded)
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OLD_STUDENTS)]),
      {
        ...channel('c-staff', 'staff-room', 'cat'),
        permission_overwrites: [role(OLD_STUDENTS)],
      },
    ])
    rename(seeded, { studentsRole: 'cohort' })
    let reads = 0
    const real = client()

    // The scaffold's repair is left out, so the difference is still there.
    const report = await sync(seeded, {
      ...real,
      async grantBotChannelAccess() {},
      async listGuildChannels(token, guildId) {
        reads += 1
        return real.listGuildChannels(token, guildId)
      },
    })

    expect(reads).toBeGreaterThan(1)
    expect(report.roleTransfer?.adminsOnlyCategories).toEqual(['Week 1'])
  })

  it('moves a category whose admins-only channel has no old students access', async () => {
    const seeded = synced([role(OLD_ADMINS, '3088')])
    rename(seeded, { adminsRole: 'tutors', studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(report.roleTransfer?.adminsOnlyCategories).toEqual([])
    expect(studentsOnStaffRoom(seeded)).toEqual([])
    expect(idsOf(seeded, 'cat')).toContain(roleId(seeded, 'cohort'))
  })

  it('takes a channel as admins-only only in the category that lists it so', async () => {
    const seeded = seed()
    listStaffRoom(seeded, [
      {
        name: 'Week 2',
        channels: [{ name: 'staff-room', adminsOnly: false }],
      },
    ])
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat-2', 'Week 2'),
      channel('c-open', 'staff-room', 'cat-2', [role(OLD_STUDENTS)]),
    ])
    rename(seeded, { studentsRole: 'cohort' })

    const report = await sync(seeded)

    expect(idsOf(seeded, 'c-open')).toEqual([roleId(seeded, 'cohort')])
    expect(report.roleTransfer?.adminsOnlyChannels).toBe(0)
  })
})

describe('discordServers.scaffold: undeclared channels while a change waits (SRV-17)', () => {
  it('counts a channel an old students role reads as not admins-only', async () => {
    const seeded = seed()
    rename(seeded, { studentsRole: 'cohort' })
    const closed = role(seeded.guildId, '0', '1024')
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1'),
      // Beside a channel naming a person, an admins-only one would be withheld.
      channel('c-person', 'someone', 'cat', [
        closed,
        { id: 'u-1', type: 1, allow: '1024', deny: '0' },
      ]),
      channel('c-news', 'news', 'cat', [closed, role(OLD_STUDENTS)]),
    ])

    const report = await scaffold(seeded)

    expect(report.undeclaredChannels).toEqual(['news'])
  })
})

describe('discordServers.sync: a taken name whose old role was cleared (SRV-17)', () => {
  it('says what has to happen before the name can be used, and another name works', async () => {
    const seeded = seed()
    rename(seeded, { adminsRole: null })
    rename(seeded, { studentsRole: 'course-admins' })

    await expect(sync(seeded)).rejects.toMatchObject({
      message: expect.stringMatching(
        /admins role is cleared.*only after the admins role has a new name and a sync has run, or after Discord is turned off/
      ) as unknown,
    })
    await expect(sync(seeded)).rejects.toMatchObject({
      message: expect.not.stringContaining('Once nothing') as unknown,
    })

    rename(seeded, { studentsRole: 'cohort' })
    await sync(seeded)
  })
})

// The tests above rest on the fake doing what Discord does.
describe('the fake server: a change to a category (SRV-17)', () => {
  it('reaches the children synced with it, and no other', async () => {
    const seeded = seed()
    discordServer.setGuildChannels(seeded.guildId, [
      category('cat', 'Week 1', [role(OTHER)]),
      {
        ...category('c-synced', 'x', [role(OTHER)]),
        type: 0,
        parent_id: 'cat',
      },
      channel('c-own', 'y', 'cat', [role(OTHER, '64')]),
    ])

    await client().putChannelPermissionOverwrite('bot-token', 'cat', {
      id: OLD_ADMINS,
      type: 0,
      allow: '1024',
      deny: '0',
    })
    await client().deleteChannelPermissionOverwrite('bot-token', 'cat', OTHER)

    expect(idsOf(seeded, 'c-synced')).toEqual([OLD_ADMINS])
    expect(idsOf(seeded, 'c-own')).toEqual([OTHER])
  })
})
