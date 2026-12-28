/**
 * SRV-19: a sync, a scaffold and roster import take the new name of a role
 * renamed in Discord instead of creating the old one again. Against a real
 * throwaway database and the loopback fake of Discord. Synthetic data only.
 */

import { randomUUID } from 'node:crypto'

import { courses, jobs, projects } from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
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
import {
  createRosterImportHandler,
  type RosterImportReport,
} from '../../src/handlers/roster-import.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import { FakeDiscordGuildServer } from '../helpers/fake-discord-guild-server.js'
import {
  seedOrganizationWithBoundCourse,
  type SeededCourse,
} from '../helpers/seed.js'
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

const ADMINS = 'course-admins'
const STUDENTS = 'course-students'

const client = () =>
  createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
const deps = () => ({ discordRestClient: client(), botToken: 'bot-token' })
const context = (seeded: SeededCourse) => ({
  organizationId: seeded.organizationId,
  jobId: randomUUID(),
  attempts: 1,
  db: testDb.db,
  logger: createFakeLogger(),
})

const sync = async (seeded: SeededCourse) =>
  (await createDiscordSyncHandler(deps())(
    { courseId: seeded.courseId },
    context(seeded)
  )) as DiscordSyncReport
const scaffold = async (seeded: SeededCourse) =>
  (await createDiscordScaffoldHandler(deps())(
    { courseId: seeded.courseId },
    context(seeded)
  )) as ScaffoldReport

const course = (seeded: SeededCourse) =>
  courses.getCourse(seeded.organizationId, seeded.courseId, testDb.db)!
const roleIds = (seeded: SeededCourse) =>
  courses.getRoleIds(seeded.organizationId, seeded.courseId, testDb.db)!

type Role = { id: string; name: string }
const roles = (seeded: SeededCourse) =>
  discordServer.guildRolesFor(seeded.guildId) as Role[]
const roleNames = (seeded: SeededCourse) =>
  roles(seeded)
    .map((role) => role.name)
    .filter((name) => name !== '@everyone')
/** What someone does in Discord: the same role, another name. */
const rename = (seeded: SeededCourse, id: string, name: string) =>
  discordServer.setGuildRoles(
    seeded.guildId,
    roles(seeded).map((role) => (role.id === id ? { ...role, name } : role))
  )
const addRole = (seeded: SeededCourse, id: string, name: string) =>
  discordServer.setGuildRoles(seeded.guildId, [...roles(seeded), { id, name }])
const dropRole = (seeded: SeededCourse, id: string) =>
  discordServer.setGuildRoles(
    seeded.guildId,
    roles(seeded).filter((role) => role.id !== id)
  )
const writes = () => discordServer.writeRequests().length

/** A course a sync has run for, so that both role ids are stored. */
async function synced() {
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [
    { name: 'Week 1', channels: [{ name: 'staff', adminsOnly: true }] },
  ])
  await scaffold(seeded)
  const { admins, students } = roleIds(seeded)
  return { seeded, admins: admins!, students: students! }
}

function save(seeded: SeededCourse, overrides: Partial<courses.NewCourse>) {
  const stored = course(seeded)
  const result = courses.updateCourse(
    seeded.organizationId,
    seeded.courseId,
    {
      projectId: stored.projectId,
      title: stored.title,
      enabled: stored.enabled,
      adminsRole: stored.adminsRole,
      studentsRole: stored.studentsRole,
      categories: stored.categories,
      ...overrides,
    },
    testDb.db
  )
  if (!result?.ok) throw new Error(JSON.stringify(result))
}

describe('a role renamed in Discord (SRV-19)', () => {
  it('records the ids of the roles a job made', async () => {
    const { seeded, admins, students } = await synced()
    expect(roles(seeded)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: admins, name: ADMINS }),
        expect.objectContaining({ id: students, name: STUDENTS }),
      ])
    )
  })

  for (const role of ['admins', 'students'] as const) {
    it(`has its new name taken by a sync, for the ${role} role`, async () => {
      const made = await synced()
      const { seeded } = made
      const from = role === 'admins' ? ADMINS : STUDENTS
      rename(seeded, made[role], 'crew')
      const before = writes()

      const report = await sync(seeded)

      expect(report.renamedRoles).toEqual([{ role, from, to: 'crew' }])
      expect(report.keptRoleNames).toBeUndefined()
      expect(report.roleTransfer).toBeUndefined()
      expect(writes()).toBe(before)
      expect(course(seeded)[`${role}Role`]).toBe('crew')
      expect(course(seeded).pendingAdminsRoles).toBeNull()
      expect(course(seeded).pendingStudentsRoles).toBeNull()
      expect(roleIds(seeded)[role]).toBe(made[role])
      expect((await sync(seeded)).renamedRoles).toBeUndefined()
    })
  }

  it('is taken by a scaffold alone, which grants it on what it creates', async () => {
    const { seeded, students } = await synced()
    rename(seeded, students, 'cohort')
    save(seeded, {
      categories: [...course(seeded).categories, { name: 'Two', channels: [] }],
    })

    const report = await scaffold(seeded)

    expect(report.renamedRoles).toEqual([
      { role: 'students', from: STUDENTS, to: 'cohort' },
    ])
    expect(report.rolesCreated).toEqual([])
    expect(roleNames(seeded)).not.toContain(STUDENTS)
    const made = (
      discordServer.guildChannelsFor(seeded.guildId) as {
        name: string
        permission_overwrites: { id: string }[]
      }[]
    ).find((entry) => entry.name === 'Two')!
    expect(made.permission_overwrites.map((entry) => entry.id)).toContain(
      students
    )
  })

  it('takes both new names together', async () => {
    const { seeded, admins, students } = await synced()
    rename(seeded, admins, 'crew')
    rename(seeded, students, 'cohort')
    const before = writes()

    const report = await sync(seeded)

    expect(report.renamedRoles).toHaveLength(2)
    expect(course(seeded)).toMatchObject({
      adminsRole: 'crew',
      studentsRole: 'cohort',
    })
    expect(writes()).toBe(before)
  })

  it('stops when the admins’ role takes the name of a renamed students one', async () => {
    const { seeded, admins, students } = await synced()
    rename(seeded, students, 'cohort')
    rename(seeded, admins, STUDENTS)
    const before = writes()
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(writes()).toBe(before)
    expect(course(seeded).studentsRole).toBe(STUDENTS)
  })

  it('stops when the two names are exchanged, rather than swap access', async () => {
    const { seeded, admins, students } = await synced()
    rename(seeded, admins, STUDENTS)
    rename(seeded, students, ADMINS)
    const before = writes()

    await expect(sync(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringContaining('one group the other’s access'),
    })

    expect(writes()).toBe(before)
    expect(course(seeded)).toMatchObject({
      adminsRole: ADMINS,
      studentsRole: STUDENTS,
    })
    expect(roleIds(seeded)).toEqual({ admins, students })
  })

  it('stops when the students’ role takes the name of a renamed admins one', async () => {
    const { seeded, admins, students } = await synced()
    rename(seeded, admins, 'crew')
    rename(seeded, students, ADMINS)
    const before = writes()
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(writes()).toBe(before)
    expect(course(seeded).adminsRole).toBe(ADMINS)
  })

  it('is found or made by name once deleted, and its new id recorded', async () => {
    const { seeded, students } = await synced()
    dropRole(seeded, students)

    const report = await sync(seeded)

    expect(report.renamedRoles).toBeUndefined()
    expect(roleNames(seeded)).toContain(STUDENTS)
    expect(roleIds(seeded).students).not.toBe(students)
    expect(course(seeded).studentsRole).toBe(STUDENTS)
  })

  it('is not recognized without a stored id', async () => {
    const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
    discordServer.setGuildRoles(seeded.guildId, [{ id: 'r1', name: 'crew' }])
    const report = await scaffold(seeded)
    expect(report.renamedRoles).toBeUndefined()
    expect(report.rolesCreated).toEqual([ADMINS, STUDENTS])
  })

  it('says nothing of a change of case', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, ADMINS.toUpperCase())
    const before = writes()
    const report = await sync(seeded)
    expect(report.renamedRoles).toBeUndefined()
    expect(writes()).toBe(before)
    expect(course(seeded).adminsRole).toBe(ADMINS)
  })

  it('keeps the saved name when another role has it, and says so', async () => {
    const { seeded, students } = await synced()
    rename(seeded, students, 'last-term')
    addRole(seeded, 'r-new', STUDENTS)

    const report = await sync(seeded)

    expect(report.keptRoleNames).toEqual([
      { role: 'students', name: STUDENTS, nowCalled: 'last-term' },
    ])
    expect(report.renamedRoles).toBeUndefined()
    expect(course(seeded).studentsRole).toBe(STUDENTS)
    expect(roleIds(seeded).students).toBe('r-new')
    expect((await sync(seeded)).keptRoleNames).toBeUndefined()
  })

  it('fails when another role in the server has the new name too', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, 'crew')
    addRole(seeded, 'r-other', 'Crew')
    const before = writes()

    await expect(sync(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringContaining('more than one role'),
    })
    expect(writes()).toBe(before)
    expect(course(seeded).adminsRole).toBe(ADMINS)
  })

  it('fails when another course has the new name, naming both', async () => {
    const { seeded, admins } = await synced()
    const project = projects.createProject(
      seeded.organizationId,
      { name: 'Other term' },
      testDb.db
    )
    courses.createCourse(
      seeded.organizationId,
      {
        projectId: project.id,
        title: 'Databases',
        enabled: true,
        adminsRole: 'crew',
        studentsRole: null,
        categories: [],
      },
      testDb.db
    )
    rename(seeded, admins, 'crew')
    const before = writes()

    await expect(scaffold(seeded)).rejects.toMatchObject({
      permanent: true,
      message: expect.stringMatching(/“crew”.*Databases/),
    })
    expect(writes()).toBe(before)
    expect(course(seeded).adminsRole).toBe(ADMINS)
  })

  it('fails when the new name is the course’s other role', async () => {
    const { seeded, admins, students } = await synced()
    dropRole(seeded, students)
    rename(seeded, admins, STUDENTS)
    const before = writes()
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(writes()).toBe(before)
  })

  it('is taken while a role change waits, which the same sync then applies', async () => {
    const { seeded } = await synced()
    save(seeded, { adminsRole: 'tutors' })
    await scaffold(seeded)
    rename(seeded, roleIds(seeded).admins!, 'mentors')

    const report = await sync(seeded)

    expect(report.renamedRoles).toEqual([
      { role: 'admins', from: 'tutors', to: 'mentors' },
    ])
    expect(report.roleTransfer).toMatchObject({ pending: false })
    expect(report.roleTransfer!.moved.categories).toBe(1)
    expect(roleNames(seeded)).not.toContain('tutors')
  })

  it('writes nothing over a save made while the job read the server', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, 'crew')
    const real = client()
    const handler = createDiscordScaffoldHandler({
      botToken: 'bot-token',
      discordRestClient: {
        ...real,
        listGuildRoles: async (token, guildId) => {
          const listed = await real.listGuildRoles(token, guildId)
          // Lands after the job read the course.
          save(seeded, { adminsRole: 'tutors' })
          return listed
        },
      },
    })
    const before = writes()

    const failure = await handler(
      { courseId: seeded.courseId },
      context(seeded)
    ).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(failure).not.toHaveProperty('permanent')
    expect(writes()).toBe(before)
    expect(course(seeded).adminsRole).toBe('tutors')
  })

  it('is still reported by the retry after the name was taken', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, 'crew')
    save(seeded, {
      categories: [
        {
          name: 'Week 1',
          channels: [
            { name: 'staff', adminsOnly: true },
            { name: 'more', adminsOnly: false },
          ],
        },
      ],
    })
    discordServer.failNextChannelCreate(500, { message: 'try later' })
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
    handlers.register(DISCORD_SYNC_JOB_KIND, createDiscordSyncHandler(deps()))
    const run = () =>
      runNextJob({
        db: testDb.db,
        logger: createFakeLogger(),
        handlers,
        owner: 'test-worker',
        leaseMs: 60_000,
        handlerTimeoutMs: 60_000,
        retryPolicy: { baseDelayMs: 0, backoffFactor: 1 },
      })
    const stored = () => jobs.getJob(seeded.organizationId, job.id, testDb.db)!

    await run()
    expect(stored().status).toBe('pending')
    expect(course(seeded).adminsRole).toBe('crew')
    await run()

    expect(stored().status).toBe('succeeded')
    expect(JSON.parse(stored().result!)).toMatchObject({
      renamedRoles: [{ role: 'admins', from: ADMINS, to: 'crew' }],
    })
  })

  it('is taken by roster import before it makes the admins role', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, 'crew')

    const report = (await createRosterImportHandler(deps())(
      {
        courseId: seeded.courseId,
        csvText: 'First,Last,Email,Discord,GitHub\n',
      },
      context(seeded)
    )) as RosterImportReport

    expect(report.renamedRoles).toEqual([
      { role: 'admins', from: ADMINS, to: 'crew' },
    ])
    expect(report.rolesCreated).toEqual([])
    expect(roleNames(seeded)).not.toContain(ADMINS)
    expect(course(seeded).adminsRole).toBe('crew')
    expect(roleIds(seeded).admins).toBe(admins)
  })
})
