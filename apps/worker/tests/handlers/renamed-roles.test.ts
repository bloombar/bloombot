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
    expect(roleIds(seeded)).toMatchObject({ admins, students })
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

describe('a role that was the other one’s (SRV-19)', () => {
  type Overwrite = { id: string; allow: string }
  type Channel = { name: string; permission_overwrites?: Overwrite[] }
  const viewersOf = (seeded: SeededCourse, name: string) =>
    (discordServer.guildChannelsFor(seeded.guildId) as Channel[])
      .find((entry) => entry.name === name)!
      .permission_overwrites!.filter(
        (entry) => (BigInt(entry.allow) & 1024n) !== 0n
      )
      .map((entry) => entry.id)

  const addStaffChannel = (seeded: SeededCourse, name: string) =>
    save(seeded, {
      categories: [
        {
          name: 'Week 1',
          channels: [
            ...course(seeded).categories[0]!.channels,
            { name, adminsOnly: true },
          ],
        },
      ],
    })

  const JOBS = {
    sync,
    scaffold,
    'roster import': async (seeded: SeededCourse) =>
      createRosterImportHandler(deps())(
        {
          courseId: seeded.courseId,
          csvText: 'First,Last,Email,Discord,GitHub\n',
        },
        context(seeded)
      ),
  }

  /** What each case does in Discord to the two roles, before anything is saved. */
  const IN_DISCORD = {
    exchanged: (seeded: SeededCourse, admins: string, students: string) => {
      rename(seeded, admins, STUDENTS)
      rename(seeded, students, ADMINS)
    },
    'one renamed away': (
      seeded: SeededCourse,
      admins: string,
      students: string
    ) => {
      rename(seeded, admins, 'x')
      rename(seeded, students, ADMINS)
    },
  }

  for (const [what, change] of Object.entries(IN_DISCORD)) {
    for (const studentsRole of ['cohort', null]) {
      for (const [job, run] of Object.entries(JOBS)) {
        it(`never becomes admins: names ${what}, students saved as ${studentsRole}, ${job}`, async () => {
          const { seeded, admins, students } = await synced()
          change(seeded, admins, students)
          save(seeded, { studentsRole })
          addStaffChannel(seeded, 'secret')
          const before = writes()

          await expect(run(seeded)).rejects.toMatchObject({ permanent: true })

          expect(writes()).toBe(before)
          expect(roleIds(seeded).usedAdmins).not.toContain(students)
        })
      }
    }
  }

  it('never becomes students, the other way round', async () => {
    const { seeded, admins, students } = await synced()
    rename(seeded, students, 'x')
    rename(seeded, admins, STUDENTS)
    save(seeded, { adminsRole: 'tutors' })
    const before = writes()
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
    expect(writes()).toBe(before)
    expect(roleIds(seeded).usedStudents).not.toContain(admins)
  })

  it('stays refused through several changes in a row', async () => {
    const { seeded, students } = await synced()
    save(seeded, { studentsRole: 'cohort' })
    await scaffold(seeded)
    save(seeded, { studentsRole: 'year-two' })
    rename(seeded, students, 'tutors')
    save(seeded, { adminsRole: 'tutors' })
    await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
  })

  for (const only of ['admins', 'students'] as const) {
    it(`is found with only the ${only} id stored`, async () => {
      const { seeded, admins, students } = await synced()
      testDb.db.$client
        .prepare(
          `update courses set ${only === 'admins' ? 'students' : 'admins'}_role_id = null, ${only === 'admins' ? 'students' : 'admins'}_used_role_ids = null`
        )
        .run()
      rename(seeded, admins, STUDENTS)
      rename(seeded, students, ADMINS)
      const before = writes()
      await expect(sync(seeded)).rejects.toMatchObject({ permanent: true })
      expect(writes()).toBe(before)
      expect(course(seeded)).toMatchObject({
        adminsRole: ADMINS,
        studentsRole: STUDENTS,
      })
    })
  }

  /** Renames every role a refusal names, as it says to. */
  const follow = (
    seeded: SeededCourse,
    message: string,
    name: (suggested: string | undefined) => string
  ) => {
    const named = [
      ...message.matchAll(
        /the role named “([^”]+)”, which this course used for \w+ \(to (?:“([^”]+)”|a new name), for instance\)/g
      ),
    ]
    expect(named.length).toBeGreaterThan(0)
    const ids = named.map(([, now, suggested]) => ({
      id: roles(seeded).find((role) => role.name === now)!.id,
      to: name(suggested),
    }))
    for (const { id, to } of ids) rename(seeded, id, to)
  }

  let fresh = 0
  const WAYS = {
    'the suggested names': (suggested: string | undefined) =>
      suggested ?? `other-${++fresh}`,
    'new names': () => `other-${++fresh}`,
  }
  for (const [what, change] of Object.entries(IN_DISCORD)) {
    for (const studentsRole of [STUDENTS, 'cohort', null]) {
      for (const [way, name] of Object.entries(WAYS)) {
        // Unchanged and only renamed away is the same refusal as exchanged.
        it(`can be put right with ${way}: names ${what}, students ${studentsRole}`, async () => {
          const { seeded, admins, students } = await synced()
          change(seeded, admins, students)
          if (studentsRole !== STUDENTS) save(seeded, { studentsRole })
          addStaffChannel(seeded, 'secret')
          const refused = (await sync(seeded).catch(
            (error: unknown) => error
          )) as Error
          follow(seeded, refused.message, name)

          await sync(seeded)

          const now = roleIds(seeded)
          expect(now.admins).toBe(admins)
          expect(viewersOf(seeded, 'secret')).toContain(admins)
          expect(viewersOf(seeded, 'secret')).not.toContain(students)
          expect(viewersOf(seeded, 'staff')).not.toContain(students)
          expect(now.usedAdmins).not.toContain(students)
          expect(now.usedStudents).not.toContain(admins)
        })
      }
    }
  }

  // A change applied while the old role was out of sight never reached it.
  const OUT_OF_SIGHT = [
    { role: 'students', saved: { studentsRole: 'cohort' } },
    { role: 'admins', saved: { adminsRole: 'tutors' } },
  ] as const
  for (const { role, saved } of OUT_OF_SIGHT) {
    for (const job of ['sync', 'scaffold'] as const) {
      it(`remembers a ${role} role renamed before the change was applied, ${job}`, async () => {
        const { seeded, admins, students } = await synced()
        const [old, other, taken] =
          role === 'students'
            ? [students, admins, ADMINS]
            : [admins, students, STUDENTS]
        save(seeded, saved)
        rename(seeded, old, 'out-of-sight')
        await JOBS[job](seeded)
        await sync(seeded)

        rename(seeded, other, 'x')
        rename(seeded, old, taken)
        addStaffChannel(seeded, 'secret')
        const before = writes()

        await expect(JOBS[job](seeded)).rejects.toMatchObject({
          permanent: true,
        })
        expect(writes()).toBe(before)
      })
    }
  }

  it('remembers an old role left with access outside the course', async () => {
    const { seeded, students } = await synced()
    const channels = discordServer.guildChannelsFor(seeded.guildId)
    discordServer.setGuildChannels(seeded.guildId, [
      ...channels,
      {
        id: 'by-hand',
        name: 'by-hand',
        type: 0,
        permission_overwrites: [
          { id: students, type: 0, allow: '1024', deny: '0' },
        ],
      },
    ])
    save(seeded, { studentsRole: 'cohort' })
    await sync(seeded)
    expect(roleIds(seeded).usedStudents).toContain(students)
  })

  it('forgets an old role a change took all access from, and one deleted', async () => {
    const { seeded, students } = await synced()
    save(seeded, { studentsRole: 'cohort' })
    await sync(seeded)
    const cohort = roleIds(seeded).students!
    expect(roleIds(seeded).usedStudents).toEqual([cohort])
    // So it can be given the other role's name.
    rename(seeded, roleIds(seeded).admins!, 'x')
    rename(seeded, students, ADMINS)
    await sync(seeded)
    expect(roleIds(seeded).admins).toBe(students)

    save(seeded, { studentsRole: 'year-two' })
    dropRole(seeded, cohort)
    await sync(seeded)
    expect(roleIds(seeded).usedStudents).not.toContain(cohort)
  })

  it('lets a change be undone', async () => {
    const { seeded, students } = await synced()
    save(seeded, { studentsRole: 'cohort' })
    await sync(seeded)
    save(seeded, { studentsRole: STUDENTS })
    await sync(seeded)
    expect(roleIds(seeded).usedStudents).toEqual([students])
    expect(course(seeded).pendingStudentsRoles).toBeNull()
  })

  it('does not hinder a new term’s course on the same server', async () => {
    const { seeded } = await synced()
    const project = projects.createProject(
      seeded.organizationId,
      { name: 'Spring 2027' },
      testDb.db
    )
    const made = courses.createCourse(
      seeded.organizationId,
      {
        projectId: project.id,
        title: 'Next term',
        enabled: true,
        adminsRole: 'spring-admins',
        studentsRole: 'spring-students',
        categories: [{ name: 'Week 1 spring', channels: [] }],
      },
      testDb.db
    )
    if (!made.ok) throw new Error(made.conflict.message)
    const next = { ...seeded, courseId: made.course.id }
    await sync(next)
    expect(roleIds(next).usedStudents).toEqual([roleIds(next).students])
  })

  it('says how to use a cleared role’s Discord role as the other one', async () => {
    const { seeded, admins } = await synced()
    rename(seeded, admins, 'crew')
    save(seeded, { adminsRole: null })
    save(seeded, { studentsRole: 'crew' })
    const count = roles(seeded).length
    await expect(sync(seeded)).rejects.toThrow(
      'If you mean “crew” to be the students role, turn Discord off for the course and save, then turn it on again and save'
    )

    const { discordServerId } = course(seeded)
    save(seeded, { discordEnabled: false })
    save(seeded, { discordEnabled: true, discordServerId })
    await sync(seeded)

    expect(roleIds(seeded).students).toBe(admins)
    expect(roles(seeded)).toHaveLength(count)
  })

  it('leaves existing channels for the person to grant that role by hand', async () => {
    const { seeded, students } = await synced()
    rename(seeded, students, 'crew')
    save(seeded, { studentsRole: null })
    save(seeded, { adminsRole: 'crew' })
    await expect(sync(seeded)).rejects.toThrow(
      '“crew” keeps the access it has in Discord now, and existing channels are not changed, so give it access to them by hand in Discord where it lacks it.'
    )

    const { discordServerId } = course(seeded)
    save(seeded, { discordEnabled: false })
    save(seeded, { discordEnabled: true, discordServerId })
    await sync(seeded)

    expect(roleIds(seeded).admins).toBe(students)
    expect(viewersOf(seeded, 'staff')).not.toContain(students)
  })

  it('does not offer that when only the other name was saved', async () => {
    const { seeded, admins, students } = await synced()
    IN_DISCORD.exchanged(seeded, admins, students)
    save(seeded, { studentsRole: 'cohort' })
    const refused = (await sync(seeded).catch(
      (error: unknown) => error
    )) as Error
    expect(refused.message).toContain('which this course used for students')
    expect(refused.message).not.toContain('turn Discord off')
  })

  it('does not offer that for names exchanged in Discord', async () => {
    const { seeded, admins, students } = await synced()
    IN_DISCORD.exchanged(seeded, admins, students)
    const refused = (await sync(seeded).catch(
      (error: unknown) => error
    )) as Error
    expect(refused.message).not.toContain('turn Discord off')
  })
})
