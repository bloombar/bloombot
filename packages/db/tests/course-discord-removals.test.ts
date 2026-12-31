/**
 * SRV-21 — what a course write remembers and forgets about rows removed from
 * a course, and that the memory goes with its course and its tenant.
 */

import { randomUUID } from 'node:crypto'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  accounts,
  courseDiscordRemovals,
  courses,
  deletions,
  discordServers,
  organizations,
  projects,
  type RemovalTarget,
} from '@bloombot/db'

import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase

beforeEach(() => {
  testDb = createTestDatabase()
})
afterEach(() => {
  testDb.cleanup()
})

const CATEGORIES: courses.NewCourseCategory[] = [
  {
    name: 'Week 1',
    channels: [
      { name: 'general', adminsOnly: false },
      { name: 'Office Hours', adminsOnly: false },
      { name: 'team', adminsOnly: false, private: true },
    ],
  },
  { name: 'Week 2', channels: [{ name: 'labs', adminsOnly: false }] },
]

/** An organization with one bound server and one course on it. */
function seed(overrides: Partial<courses.NewCourse> = {}) {
  const organizationId = randomUUID()
  organizations.createOrganization(
    organizationId,
    { name: 'Org', isPersonal: false },
    testDb.db
  )
  const project = projects.createProject(
    organizationId,
    { name: 'Fall 2026' },
    testDb.db
  )
  const installer = accounts.createAccount(
    organizationId,
    { email: `${randomUUID()}@example.edu`, displayName: 'I', role: 'owner' },
    testDb.db
  )
  const bind = (serverId: string) =>
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId, installedByAccountId: installer.id },
      testDb.db
    )
  const serverId = randomUUID()
  bind(serverId)
  const input: courses.NewCourse = {
    projectId: project.id,
    title: 'Web Design',
    enabled: true,
    adminsRole: 'admins',
    studentsRole: 'students',
    categories: CATEGORIES,
    ...overrides,
  }
  const created = courses.createCourse(organizationId, input, testDb.db)
  if (!created.ok) throw new Error(created.conflict.message)
  const course = created.course

  const save = (
    categories: courses.NewCourseCategory[],
    removed: RemovalTarget[] = [],
    changes: Partial<courses.NewCourse> = {}
  ) => {
    const result = courses.updateCourse(
      organizationId,
      course.id,
      { ...input, ...changes, categories },
      testDb.db,
      removed
    )
    if (!result?.ok) throw new Error('save refused')
    return result.course
  }
  const remembered = () =>
    courseDiscordRemovals
      .listRemovals(organizationId, course.id, testDb.db)
      .map((row) => [row.categoryName, row.channelName])
      .sort()
  const stored = () =>
    courses.getCourse(organizationId, course.id, testDb.db)!.categories
  return {
    organizationId,
    course,
    serverId,
    installerId: installer.id,
    bind,
    input,
    save,
    remembered,
    stored,
  }
}

const WITHOUT_OFFICE: courses.NewCourseCategory[] = [
  {
    name: 'Week 1',
    channels: CATEGORIES[0]!.channels.filter((c) => c.name !== 'Office Hours'),
  },
  CATEGORIES[1]!,
]
const OFFICE = { categoryName: 'Week 1', channelName: 'Office Hours' }

describe('what a save remembers (SRV-21)', () => {
  it('records a stated channel and category, private ones included, under the stored names and server', () => {
    const { save, remembered, serverId, organizationId, course } = seed()

    save(
      [{ name: 'Week 1', channels: [{ name: 'general', adminsOnly: false }] }],
      [
        { categoryName: 'week1', channelName: 'office-hours' },
        { categoryName: 'Week 1', channelName: 'team' },
        { categoryName: 'Week 2' },
        // Recorded too; the category covers it when it is deleted or kept.
        { categoryName: 'Week 2', channelName: 'labs' },
      ]
    )

    expect(remembered()).toEqual([
      ['Week 1', 'Office Hours'],
      ['Week 1', 'team'],
      ['Week 2', null],
      ['Week 2', 'labs'],
    ])
    expect(
      new Set(
        courseDiscordRemovals
          .listRemovals(organizationId, course.id, testDb.db)
          .map((row) => row.serverId)
      )
    ).toEqual(new Set([serverId]))
  })

  it('records nothing that was not said to be removed, so a rename is not a removal', () => {
    const { save, remembered } = seed()
    save([
      {
        name: 'Week one',
        channels: [{ name: 'general', adminsOnly: false, private: false }],
      },
    ])
    expect(remembered()).toEqual([])
  })

  it('counts only what was stored and is no longer listed', () => {
    const { save, remembered } = seed()
    save(CATEGORIES, [
      OFFICE,
      { categoryName: 'Week 2' },
      { categoryName: 'Never', channelName: 'was' },
    ])
    expect(remembered()).toEqual([])
    save(WITHOUT_OFFICE, [{ categoryName: 'Week 1', channelName: 'nothing' }])
    expect(remembered()).toEqual([])
  })

  it('forgets a name listed again, by a save or by one row added or renamed', () => {
    const { save, remembered, stored, organizationId, course } = seed()
    save(WITHOUT_OFFICE, [OFFICE])
    save(CATEGORIES)
    expect(remembered()).toEqual([])

    save(WITHOUT_OFFICE, [OFFICE])
    courses.addCourseChannel(
      organizationId,
      stored()[0]!.id,
      { name: 'office-hours', adminsOnly: false },
      testDb.db
    )
    expect(remembered()).toEqual([])

    save(WITHOUT_OFFICE, [OFFICE])
    courses.updateCourseChannel(
      organizationId,
      stored()[0]!.channels[0]!.id,
      { name: 'Office Hours' },
      testDb.db
    )
    expect(remembered()).toEqual([])

    save([CATEGORIES[0]!], [{ categoryName: 'Week 2' }])
    courses.addCourseCategory(organizationId, course.id, 'week2', testDb.db)
    expect(remembered()).toEqual([])

    save([CATEGORIES[0]!], [{ categoryName: 'week2' }])
    courses.renameCourseCategory(
      organizationId,
      stored()[0]!.id,
      'Week 2',
      testDb.db
    )
    expect(remembered()).toEqual([])
  })

  it('records a row removed by its id, unless the caller deletes it from Discord itself', () => {
    const { organizationId, remembered, stored } = seed()
    const [first, second] = stored()

    courses.removeCourseChannel(
      organizationId,
      first!.channels[0]!.id,
      testDb.db
    )
    courses.removeCourseCategory(organizationId, second!.id, testDb.db)
    expect(remembered()).toEqual([
      ['Week 1', 'general'],
      ['Week 2', null],
    ])

    courses.removeCourseChannel(
      organizationId,
      first!.channels[1]!.id,
      testDb.db,
      { remember: false }
    )
    courses.removeCourseCategory(organizationId, first!.id, testDb.db, {
      remember: false,
    })
    expect(remembered()).toEqual([
      ['Week 1', 'general'],
      ['Week 2', null],
    ])
  })

  it('forgets everything when Discord is turned off or the server changes, by a save or a settings change', () => {
    const { save, remembered, bind, organizationId, course, stored } = seed()
    const settings = (
      changes: Partial<courses.CourseSettingsUpdate>
    ): courses.SaveCourseResult | undefined => {
      const now = courses.getCourse(organizationId, course.id, testDb.db)!
      return courses.updateCourseSettings(
        organizationId,
        course.id,
        { ...now, ...changes },
        testDb.db
      )
    }
    const remove = () => {
      courses.removeCourseChannel(
        organizationId,
        stored()[0]!.channels[0]!.id,
        testDb.db
      )
      expect(remembered()).not.toEqual([])
    }

    remove()
    // Disabling the course says nothing about Discord.
    courses.disableCourse(organizationId, course.id, testDb.db)
    courses.enableCourse(organizationId, course.id, testDb.db)
    expect(remembered()).not.toEqual([])
    settings({ discordEnabled: false })
    expect(remembered()).toEqual([])

    // Turning it on records nothing, whatever is stated.
    save(WITHOUT_OFFICE, [OFFICE])
    expect(remembered()).toEqual([])
    save(CATEGORIES, [], { discordEnabled: false })
    save(CATEGORIES)

    const second = randomUUID()
    bind(second)
    remove()
    expect(settings({ discordServerId: second })?.ok).toBe(true)
    expect(remembered()).toEqual([])

    remove()
    const third = randomUUID()
    bind(third)
    // The removal said by the same save belongs to the server left behind.
    save(WITHOUT_OFFICE, [OFFICE], { discordServerId: third })
    expect(remembered()).toEqual([])
  })

  it('keeps them when a save merely names the server the course already used', () => {
    const { save, remembered, serverId } = seed()
    save(WITHOUT_OFFICE, [OFFICE])
    save(WITHOUT_OFFICE, [], { discordServerId: serverId })
    expect(remembered()).toEqual([['Week 1', 'Office Hours']])
  })

  it('forgets a category together with the channels remembered in it, and only in that server', () => {
    const { save, remembered, serverId, organizationId, course } = seed()
    save(WITHOUT_OFFICE, [OFFICE])
    save([CATEGORIES[1]!], [{ categoryName: 'Week 1' }])
    const forget = (server: string) =>
      courseDiscordRemovals.forgetRemovals(
        organizationId,
        course.id,
        server,
        [{ categoryName: 'week 1' }],
        testDb.db
      )
    forget('another-server')
    expect(remembered()).toHaveLength(2)
    forget(serverId)
    expect(remembered()).toEqual([])
  })

  it("never reads or forgets another organization's removals (TEN-2)", () => {
    const mine = seed()
    mine.save(WITHOUT_OFFICE, [OFFICE])
    const other = seed()

    expect(
      courseDiscordRemovals.listRemovals(
        other.organizationId,
        mine.course.id,
        testDb.db
      )
    ).toEqual([])
    courseDiscordRemovals.forgetCourseRemovals(
      other.organizationId,
      mine.course.id,
      testDb.db
    )
    courseDiscordRemovals.forgetRemovals(
      other.organizationId,
      mine.course.id,
      mine.serverId,
      [OFFICE],
      testDb.db
    )
    expect(mine.remembered()).toHaveLength(1)
  })

  it('goes with its course and with its tenant', () => {
    const count = () =>
      (
        testDb.db.$client
          .prepare('select count(*) as n from course_discord_removals')
          .get() as { n: number }
      ).n
    const first = seed()
    first.save(WITHOUT_OFFICE, [OFFICE])
    deletions.deleteCourse(
      first.organizationId,
      first.course.id,
      { deletedByAccountId: first.installerId },
      testDb.db
    )
    expect(count()).toBe(0)

    const second = seed()
    second.save(WITHOUT_OFFICE, [OFFICE])
    organizations.deleteOrganizationData(second.organizationId, testDb.db)
    expect(count()).toBe(0)
  })
})
