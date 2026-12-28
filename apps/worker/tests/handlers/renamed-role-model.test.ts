/**
 * SRV-19: random renames and exchanges in Discord, saves that change or clear
 * either role, new channels and all three jobs, with one rule checked after
 * every job: a Discord role that has been one group's is never given what is
 * the other's. Seeded, so a failure names a sequence that can be run again.
 * Synthetic data only.
 *
 * The oracle knows the groups by Discord role id, read from what jobs write in
 * Discord and never from the ids the course stores. It forgets who was what
 * only when Discord is turned off and on, or when, a role change applied, the
 * role has no access left anywhere in the server.
 */

import { randomUUID } from 'node:crypto'

import { courses } from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createDiscordScaffoldHandler } from '../../src/handlers/discord-scaffold.js'
import { createDiscordSyncHandler } from '../../src/handlers/discord-sync.js'
import { createRosterImportHandler } from '../../src/handlers/roster-import.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import { FakeDiscordGuildServer } from '../helpers/fake-discord-guild-server.js'
import { seedOrganizationWithBoundCourse } from '../helpers/seed.js'
import { createTestDatabase, type TestDatabase } from '../helpers/test-db.js'

const SEEDS = 150
const STEPS = 14
/** Few names, so that renames and saves often collide. */
const NAMES = ['course-admins', 'course-students', 'x', 'y']
const STUDENT_CATEGORY = 'Web STUDENTS 01'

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
    below: (n: number) => Math.floor(next() * n),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
  }
}

interface Channel {
  id: string
  type: number
  name: string
  parent_id: string | null
  permission_overwrites?: { id: string; type: number; allow: string }[]
}

async function runSequence(seed: number): Promise<{ refusals: number }> {
  const rng = random(seed)
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: STUDENT_CATEGORY, channels: [] },
  ])
  const { organizationId, courseId, guildId } = seeded
  const read = () => courses.getCourse(organizationId, courseId, testDb.db)!
  const log: string[] = []
  const roles = () =>
    (
      discordServer.guildRolesFor(guildId) as { id: string; name: string }[]
    ).filter((role) => role.id !== guildId)
  const setRoles = (list: { id: string; name: string }[]) =>
    discordServer.setGuildRoles(guildId, list)
  const channels = () => discordServer.guildChannelsFor(guildId) as Channel[]
  discordServer.setGuildMembers(guildId, [])

  const save = (changes: Partial<courses.NewCourse>) => {
    const course = read()
    const result = courses.updateCourse(
      organizationId,
      courseId,
      {
        projectId: course.projectId,
        title: course.title,
        enabled: course.enabled,
        adminsRole: course.adminsRole,
        studentsRole: course.studentsRole,
        discordEnabled: course.discordEnabled,
        discordServerId: course.discordServerId,
        categories: course.categories,
        ...changes,
      },
      testDb.db
    )
    return result?.ok === true
  }

  /** The roles with their own view access on a category or channel. */
  const viewers = (channel: Channel) =>
    (channel.permission_overwrites ?? [])
      .filter(
        (entry) =>
          entry.type === 0 &&
          entry.id !== guildId &&
          (BigInt(entry.allow) & 1024n) !== 0n
      )
      .map((entry) => entry.id)
  /** The places only the admins role is given: `staff…` and students' own. */
  const staffAccess = () => {
    const list = channels()
    const studentCategory = list.find(
      (entry) => entry.name === STUDENT_CATEGORY
    )
    return new Map(
      list
        .filter(
          (entry) =>
            entry.type !== 4 &&
            (entry.name.startsWith('staff') ||
              entry.parent_id === studentCategory?.id)
        )
        .map((entry) => [entry.id, viewers(entry)])
    )
  }

  const been = { admins: new Set<string>(), students: new Set<string>() }
  let fresh = 0
  let refusals = 0

  async function run(kind: 'sync' | 'scaffold' | 'import') {
    fresh += 1
    const name = `n${seed}-${fresh}`
    // A new category, so that the job shows which roles it takes as which.
    if (kind !== 'import') {
      save({
        categories: [
          ...read().categories,
          {
            name: `C ${name}`,
            channels: [{ name: `staff-${name}`, adminsOnly: true }],
          },
        ],
      })
    }
    const staffBefore = staffAccess()
    const waiting = {
      admins: read().pendingAdminsRoles !== null,
      students: read().pendingStudentsRoles !== null,
    }
    const deps = {
      discordRestClient: createDiscordRestClient({
        clientId: 'unused',
        clientSecret: 'unused',
        apiBase: discordServer.baseUrl,
        oauthBase: discordServer.baseUrl,
      }),
      botToken: 'bot-token',
    }
    const handler = {
      sync: createDiscordSyncHandler,
      scaffold: createDiscordScaffoldHandler,
      import: createRosterImportHandler,
    }[kind](deps)
    let report: { roleTransfer?: unknown } | undefined
    try {
      report = (await handler(
        {
          courseId,
          csvText: `First,Last,Email,Discord,GitHub\nA,B,${name}@example.edu,${name},a`,
        },
        {
          organizationId,
          jobId: randomUUID(),
          attempts: 1,
          db: testDb.db,
          logger: createFakeLogger(),
        }
      )) as { roleTransfer?: unknown }
      log.push(kind)
    } catch (error) {
      // Nothing else writes meanwhile, so there is nothing to retry.
      if (!(error as { permanent?: boolean }).permanent) {
        throw new Error(`seed ${seed}: ${log.join(', ')}, ${kind}`, {
          cause: error,
        })
      }
      refusals += 1
      log.push(`${kind} refused`)
    }

    const where = `seed ${seed}: ${log.join(', ')}`
    const staffAfter = staffAccess()
    for (const [place, ids] of staffAfter) {
      for (const id of ids) {
        if (staffBefore.get(place)?.includes(id)) continue
        expect(
          been.students.has(id),
          `${where}: students’ ${id} came to view staff channel ${place}`
        ).toBe(false)
      }
    }
    if (!report) return

    // Who the job took as whom, as Discord now shows it.
    const list = channels()
    const staff = list.find((entry) => entry.name === `staff-${name}`)
    const made = list.find((entry) => entry.name === `C ${name}`)
    const newStudentChannels = [...staffAfter]
      .filter(([place]) => !staffBefore.has(place))
      .flatMap(([, ids]) => ids)
    const admins = staff ? viewers(staff) : newStudentChannels
    const students = made
      ? viewers(made).filter((id) => !admins.includes(id))
      : []
    for (const id of admins) {
      expect(been.students.has(id), `${where}: ${id} became admins`).toBe(false)
    }
    for (const id of students) {
      expect(been.admins.has(id), `${where}: ${id} became students`).toBe(false)
    }
    // A change applied: a role left with nothing is no longer that group's.
    for (const [group, ids] of [
      ['admins', admins],
      ['students', students],
    ] as const) {
      const course = read()
      const [now, pending] =
        group === 'admins'
          ? [course.adminsRole, course.pendingAdminsRoles]
          : [course.studentsRole, course.pendingStudentsRoles]
      if (report.roleTransfer && waiting[group] && !pending && now !== null) {
        const holding = new Set(
          channels().flatMap((entry) =>
            (entry.permission_overwrites ?? []).map((overwrite) => overwrite.id)
          )
        )
        for (const id of been[group]) {
          if (!holding.has(id)) been[group].delete(id)
        }
      }
      for (const id of ids) been[group].add(id)
    }
  }

  await run('scaffold')

  for (let step = 0; step < STEPS; step++) {
    const choice = rng.below(28)
    const list = roles()
    if (choice < 4) {
      const role = rng.pick(list)
      const to = rng.pick(NAMES)
      setRoles(
        list.map((entry) =>
          entry.id === role.id ? { ...entry, name: to } : entry
        )
      )
      log.push(`rename ${role.name} ${to}`)
    } else if (choice < 6) {
      const [one, two] = [rng.pick(list), rng.pick(list)]
      setRoles(
        list.map((entry) =>
          entry.id === one.id
            ? { ...entry, name: two.name }
            : entry.id === two.id
              ? { ...entry, name: one.name }
              : entry
        )
      )
      log.push(`exchange ${one.name} ${two.name}`)
    } else if (choice < 11) {
      const role = rng.pick(['adminsRole', 'studentsRole'] as const)
      const to = rng.below(6) === 0 ? null : rng.pick(NAMES)
      if (save({ [role]: to })) log.push(`save ${role} ${to}`)
    } else if (choice === 11) {
      // Discord off and on again: which role was which is forgotten.
      save({ discordEnabled: false })
      save({ discordEnabled: true, discordServerId: guildId })
      been.admins.clear()
      been.students.clear()
      log.push('off and on')
    } else if (choice < 16) {
      // A change of role whose old one is renamed before the job sees it.
      const role = rng.pick(['adminsRole', 'studentsRole'] as const)
      const before = read()[role]
      const to = rng.pick(NAMES)
      if (before !== null && save({ [role]: to })) {
        const away = rng.pick([...NAMES, `old-${step}`])
        setRoles(
          roles().map((entry) =>
            entry.name === before ? { ...entry, name: away } : entry
          )
        )
        log.push(`save ${role} ${to}, rename ${before} ${away}`)
        await run(rng.pick(['sync', 'scaffold']))
      }
    } else if (choice < 20) {
      // Another role takes over a saved name, whose holder is renamed away.
      const name = read()[rng.pick(['adminsRole', 'studentsRole'] as const)]
      const taker = rng.pick(list)
      if (name !== null && taker.name !== name) {
        setRoles(
          list.map((entry) =>
            entry.id === taker.id
              ? { ...entry, name }
              : entry.name === name
                ? { ...entry, name: `old-${step}` }
                : entry
          )
        )
        log.push(`${taker.name} takes over ${name}`)
      }
    } else {
      await run(rng.pick(['sync', 'sync', 'scaffold', 'import']))
    }
  }
  await run('sync')
  return { refusals }
}

describe('a role renamed in Discord: random sequences (SRV-19)', () => {
  it('never gives one group what is the other’s', async () => {
    let refusals = 0
    for (let seed = 1; seed <= SEEDS; seed++) {
      refusals += (await runSequence(seed)).refusals
    }
    // The sequences do reach the refusals.
    expect(refusals).toBeGreaterThan(20)
  }, 60_000)
})
