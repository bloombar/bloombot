/**
 * SRV-17: random saves, scaffolds, roster imports, syncs and failed syncs,
 * against a server set up by hand in varying ways, with the rules
 * about who keeps and loses access checked after every step. Seeded, so a
 * failure names a sequence that can be run again. Synthetic data only.
 */

import { randomUUID } from 'node:crypto'

import { courses } from '@bloombot/db'
import {
  createDiscordRestClient,
  DiscordRequestError,
  overwriteAllowsView,
  type DiscordPermissionOverwrite,
  type DiscordRestClient,
} from '@bloombot/discord-rest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createDiscordScaffoldHandler } from '../../src/handlers/discord-scaffold.js'
import { createDiscordSyncHandler } from '../../src/handlers/discord-sync.js'
import { createRosterImportHandler } from '../../src/handlers/roster-import.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import { FakeDiscordGuildServer } from '../helpers/fake-discord-guild-server.js'
import { seedOrganizationWithBoundCourse } from '../helpers/seed.js'
import { createTestDatabase, type TestDatabase } from '../helpers/test-db.js'

const SEEDS = 60
const STEPS = 14

/** Names each role is meant to take; a save sometimes takes the other's. */
const ADMINS = ['a1', 'a2', 'a3']
const STUDENTS = ['s1', 's2', 's3']
/** Staff channels: one the course lists as admins-only, one it does not list. */
const LISTED_STAFF = 'staff-room'
/** The listed category: named so that roster import fills it too. */
const CATEGORY = 'Web STUDENTS 01'
const STAFF_CHANNELS = [LISTED_STAFF, 'old-staff']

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

/** A small seeded generator (mulberry32). */
function random(seed: number) {
  let state = seed
  const next = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return {
    chance: (p: number) => next() < p,
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  }
}

function client(): DiscordRestClient {
  return createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
}

/** A client that fails the overwrite writes `fails` picks, with `status`. */
function failing(
  fails: (nth: number, channelId: string) => boolean,
  status: number
): DiscordRestClient {
  const real = client()
  let count = 0
  const check = (channelId: string) => {
    if (fails(++count, channelId)) throw new DiscordRequestError(status, {})
  }
  return {
    ...real,
    async putChannelPermissionOverwrite(token, channelId, overwrite) {
      check(channelId)
      await real.putChannelPermissionOverwrite(token, channelId, overwrite)
    },
    async deleteChannelPermissionOverwrite(token, channelId, overwriteId) {
      check(channelId)
      await real.deleteChannelPermissionOverwrite(token, channelId, overwriteId)
    },
  }
}

async function runSequence(seed: number): Promise<{ refusals: number }> {
  const rng = random(seed)
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: CATEGORY, channels: [{ name: LISTED_STAFF, adminsOnly: true }] },
  ])
  const { organizationId, courseId, guildId } = seeded
  const read = () => courses.getCourse(organizationId, courseId, testDb.db)!
  const log: string[] = []
  const context = () => ({
    organizationId,
    jobId: randomUUID(),
    attempts: 1,
    db: testDb.db,
    logger: createFakeLogger(),
  })

  /** Saves as the editor would; a save it refuses changes nothing. */
  const save = (adminsRole: string | null, studentsRole: string | null) => {
    const course = read()
    const result = courses.updateCourse(
      organizationId,
      courseId,
      {
        projectId: course.projectId,
        title: course.title,
        enabled: course.enabled,
        adminsRole,
        studentsRole,
        discordServerId: course.discordServerId,
        categories: course.categories,
      },
      testDb.db
    )
    if (result?.ok) log.push(`save ${adminsRole}/${studentsRole}`)
  }

  // Set up by hand before the platform: two course roles and a bystander.
  discordServer.setGuildRoles(
    guildId,
    ['a1', 's1', 'bystander'].map((name) => ({ id: `id-${name}`, name }))
  )
  discordServer.setGuildMembers(guildId, [
    { user: { id: 'u-ada', username: 'adahandle' } },
  ])
  const grant = (name: string, allow: string) => ({
    id: `id-${name}`,
    type: 0,
    allow,
    deny: '0',
  })
  // Ids carry the seed: the fake finds a channel by id across every guild.
  const categoryId = `cat-${seed}`
  const channel = (name: string, names: string[], allow = '1024') => ({
    id: `${name}-${seed}`,
    name,
    type: 0,
    parent_id: categoryId,
    permission_overwrites: names.map((entry) => grant(entry, allow)),
  })
  const onCategory = rng.chance(0.8)
    ? ['a1', 's1', 'bystander']
    : ['a1', 'bystander']
  discordServer.setGuildChannels(guildId, [
    {
      id: categoryId,
      name: CATEGORY,
      type: 4,
      parent_id: null,
      permission_overwrites: onCategory.map((name) => grant(name, '1024')),
    },
    // Bits of its own, so that Discord never carries the category's changes in.
    channel('old-staff', ['a1', 'bystander'], '3072'),
    // Listed as admins-only: of its own, synced with the category, differing
    // only by the admins role, or with no overwrites at all.
    channel(
      LISTED_STAFF,
      rng.pick([
        ['a1', 'bystander'],
        onCategory,
        onCategory.filter((name) => name !== 'a1'),
        [],
      ])
    ),
    channel('lounge', ['s1', 'bystander']),
  ])

  /** The names of the roles with their own access, per channel. */
  const access = () => {
    const roles = discordServer.guildRolesFor(guildId) as {
      id: string
      name: string
    }[]
    return new Map(
      (
        discordServer.guildChannelsFor(guildId) as {
          name: string
          type: number
          permission_overwrites?: { id: string; type: number }[]
        }[]
      ).map((entry) => [
        entry.name,
        new Set(
          (entry.permission_overwrites ?? []).flatMap(
            (overwrite) =>
              roles.find((role) => role.id === overwrite.id)?.name ?? []
          )
        ),
      ])
    )
  }
  const atStart = access()

  /** The roles that can view the listed staff channel, inherited or its own. */
  const viewersOfListedStaff = () => {
    const list = discordServer.guildChannelsFor(guildId) as {
      id: string
      name: string
      permission_overwrites?: DiscordPermissionOverwrite[]
    }[]
    const own = list.find((entry) => entry.name === LISTED_STAFF)!
    const overwrites = own.permission_overwrites?.length
      ? own.permission_overwrites
      : list.find((entry) => entry.id === categoryId)!.permission_overwrites!
    const roles = discordServer.guildRolesFor(guildId) as {
      id: string
      name: string
    }[]
    return overwrites
      .filter(overwriteAllowsView)
      .flatMap(
        (entry) => roles.find((role) => role.id === entry.id)?.name ?? []
      )
  }
  const viewedAtStart = new Set(viewersOfListedStaff())

  /** Names each role had when a job got as far as using it. */
  const usedAs = { admins: new Set<string>(), students: new Set<string>() }
  /** Roles a sync reported leaving on the category, for an admins-only channel. */
  const leftOnCategory = new Set<string>()
  /**
   * A job ran with a staff role as the students role, which gives it away:
   * except on the channel listed as admins-only.
   */
  let staffGivenToStudents = false

  save(
    rng.chance(0.5) ? 'a1' : null,
    // A new course may be saved with a wrong role.
    rng.chance(0.5) ? rng.pick(['s1', 's2', 'a1', 'bystander', null]) : null
  )

  /** Runs one job. Returns the message it refused a taken name with. */
  async function run(
    kind: 'sync' | 'scaffold' | 'import',
    discordRestClient = client()
  ): Promise<{ failed: boolean; refusal?: string }> {
    const { adminsRole, studentsRole } = read()
    const now = access()
    const holdsStaff =
      studentsRole !== null &&
      STAFF_CHANNELS.some((name) => now.get(name)?.has(studentsRole))
    const deps = { discordRestClient, botToken: 'bot-token' }
    const handler = {
      sync: createDiscordSyncHandler,
      scaffold: createDiscordScaffoldHandler,
      import: createRosterImportHandler,
    }[kind](deps)
    let failed = false
    try {
      const report = (await handler(
        {
          courseId,
          csvText:
            'First,Last,Email,Discord,GitHub\nAda,Lovelace,ada@example.edu,adahandle,ada',
        },
        context()
      )) as { roleTransfer?: { adminsOnlyCategories: string[] } }
      if (report.roleTransfer?.adminsOnlyCategories.length) {
        for (const name of access().get(CATEGORY)!) leftOnCategory.add(name)
      }
    } catch (error) {
      const { message } = error as Error
      if (
        message.includes('role is now') ||
        message.includes('one group the other’s access')
      ) {
        log.push(`${kind} refused`)
        return { failed: true, refusal: message }
      }
      if (!(error instanceof Error) || !message.includes('500')) throw error
      failed = true
    }
    log.push(`${kind}${failed ? ' failed' : ''}`)
    if (adminsRole !== null) usedAs.admins.add(adminsRole)
    // Roster import grants the admins role only.
    if (kind !== 'import') {
      if (studentsRole !== null) usedAs.students.add(studentsRole)
      staffGivenToStudents ||= holdsStaff
    }
    return { failed }
  }

  function check() {
    const now = access()
    const where = `seed ${seed}: ${log.join(', ')}`
    const used = new Set([...usedAs.admins, ...usedAs.students])
    // No role the course never used loses access.
    for (const [channelName, names] of atStart) {
      for (const name of names) {
        if (used.has(name)) continue
        expect(
          now.get(channelName)?.has(name),
          `${where}: ${name} lost ${channelName}`
        ).toBe(true)
      }
    }
    // No students role ever comes to view the listed admins-only channel.
    for (const name of viewersOfListedStaff()) {
      expect(
        viewedAtStart.has(name) || usedAs.admins.has(name),
        `${where}: ${name} came to view ${LISTED_STAFF}`
      ).toBe(true)
    }
    // Students never gain staff access.
    for (const name of usedAs.students) {
      if (usedAs.admins.has(name)) continue
      // Named for staff before any job: it had this access already.
      if (atStart.get(LISTED_STAFF)!.has(name)) continue
      for (const channelName of staffGivenToStudents
        ? [LISTED_STAFF]
        : STAFF_CHANNELS) {
        expect(
          now.get(channelName)?.has(name) ?? false,
          `${where}: students role ${name} reads ${channelName}`
        ).toBe(false)
      }
    }
  }

  /** Once nothing waits for a role, none of its used names keeps access. */
  function checkFinished() {
    const course = read()
    const current = [course.adminsRole, course.studentsRole]
    const waiting = [
      ...(course.pendingAdminsRoles ?? []),
      ...(course.pendingStudentsRoles ?? []),
    ]
    for (const role of ['admins', 'students'] as const) {
      const pending =
        role === 'admins'
          ? course.pendingAdminsRoles
          : course.pendingStudentsRoles
      if (pending) continue
      for (const name of usedAs[role]) {
        if (current.includes(name) || waiting.includes(name)) continue
        for (const [channelName, names] of access()) {
          // An old students role is left where it may be a staff role.
          if (role === 'students' && channelName === LISTED_STAFF) continue
          if (channelName === CATEGORY && leftOnCategory.has(name)) continue
          expect(
            names.has(name),
            `seed ${seed}: ${log.join(', ')}: old ${role} role ${name} keeps ${channelName}`
          ).toBe(false)
        }
      }
    }
  }

  let refusals = 0
  let temporary = 0
  /** Does what a refusal says, after which a sync must go through. */
  async function followAdvice(message: string) {
    refusals += 1
    const course = read()
    // SRV-19: a role used for one, now wanted as the other, is let go of the
    // same way.
    const wanted = (role: 'admins' | 'students') =>
      message.includes(`the ${role} role is now`) ||
      message.includes(
        `used for ${role === 'admins' ? 'students' : 'admins'} (`
      )
    save(
      wanted('admins') ? `t${++temporary}` : course.adminsRole,
      wanted('students') ? `t${++temporary}` : course.studentsRole
    )
    const after = await run('sync')
    expect(after.refusal, `seed ${seed}: ${log.join(', ')}`).toBeUndefined()
    check()
    checkFinished()
  }

  for (let step = 0; step < STEPS; step++) {
    const choice = rng.below(10)
    if (choice < 5) {
      const course = read()
      const name = (own: string[], other: string[]) =>
        rng.chance(0.1)
          ? null
          : rng.pick(rng.chance(0.2) ? [...other, 'bystander'] : own)
      const which = rng.below(3)
      save(
        which !== 1 ? name(ADMINS, STUDENTS) : course.adminsRole,
        which !== 0 ? name(STUDENTS, ADMINS) : course.studentsRole
      )
      check()
      continue
    }
    const kind = choice < 6 ? 'scaffold' : choice < 7 ? 'import' : 'sync'
    // Some syncs fail part way: refused for good, or to be retried.
    const broken = kind === 'sync' && rng.chance(0.5)
    const nth = 1 + rng.below(6)
    const status = rng.pick([403, 500])
    const result = await run(
      kind,
      !broken
        ? client()
        : rng.chance(0.5)
          ? failing((count) => count === nth, status)
          : failing((_count, id) => id === `cat-${seed}`, status)
    )
    check()
    if (result.refusal) await followAdvice(result.refusal)
    else if (kind === 'sync' && !result.failed) checkFinished()
  }

  // However it went, a sync with nothing failing can be reached.
  const last = await run('sync')
  if (last.refusal) await followAdvice(last.refusal)
  else {
    check()
    checkFinished()
  }
  return { refusals }
}

describe('discordServers.sync: random sequences (SRV-17)', () => {
  it('keeps the access rules through saves, jobs, failures and retries', async () => {
    let refusals = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      refusals += (await runSequence(seed)).refusals
    }
    // The sequences do reach the refusals whose way out is being checked.
    expect(refusals).toBeGreaterThan(5)
  }, 60_000)
})
