/**
 * SRV-16: a course channel marked private stays private through every write,
 * whether or not the write says so.
 */

import { randomUUID } from 'node:crypto'

import {
  accounts,
  courses,
  discordDeclarations,
  discordServers,
  normalizeChannelName,
  organizations,
  projects,
} from '@bloombot/db'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase
let organizationId: string
let projectId: string

beforeEach(() => {
  testDb = createTestDatabase()
  organizationId = randomUUID()
  organizations.createOrganization(
    organizationId,
    { name: 'Org', isPersonal: false },
    testDb.db
  )
  projectId = projects.createProject(
    organizationId,
    { name: 'Fall' },
    testDb.db
  ).id
})

afterEach(() => {
  testDb.cleanup()
})

const input = (categories: courses.NewCourseCategory[]) => ({
  projectId,
  title: 'Web',
  enabled: false,
  adminsRole: null,
  studentsRole: null,
  categories,
})

const open = (name: string) => ({ name, adminsOnly: false })
const secret = (name: string) => ({ name, adminsOnly: false, private: true })

function seed(categories: courses.NewCourseCategory[]): string {
  const result = courses.createCourse(
    organizationId,
    input(categories),
    testDb.db
  )
  if (!result.ok) throw new Error('setup failed')
  return result.course.id
}

/** Saves `categories` over the course and returns each channel as `name` or `name*` when private. */
function save(
  courseId: string,
  categories: courses.NewCourseCategory[]
): string[] {
  const result = courses.updateCourse(
    organizationId,
    courseId,
    input(categories),
    testDb.db
  )
  if (!result?.ok) throw new Error('save failed')
  return courses
    .getCourse(organizationId, courseId, testDb.db)!
    .categories.flatMap((category) => category.channels)
    .map((channel) => `${channel.name}${channel.private ? '*' : ''}`)
}

const TEAMS = [
  { name: 'TEAMS 01', channels: [secret('Team A'), open('lounge')] },
]

describe('private course channels (SRV-16)', () => {
  it('keeps the flag when a save omits it, however the name is spelled', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [
        { name: 'teams01', channels: [open('team-a'), open('lounge')] },
      ])
    ).toEqual(['team-a*', 'lounge'])
  })

  it('keeps it even when the save says false', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [
        {
          name: 'TEAMS 01',
          channels: [{ ...open('Team A'), private: false }],
        },
      ])
    ).toEqual(['Team A*'])
  })

  it('keeps it through a rename in place by a client that says nothing', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [
        { name: 'TEAMS 01', channels: [open('team-b'), open('lounge')] },
      ])
    ).toEqual(['team-b*', 'lounge'])
  })

  it('keeps it when the category is renamed', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [{ name: 'Groups', channels: [open('lounge'), open('Team A')] }])
    ).toEqual(['lounge', 'Team A*'])
  })

  it('does not mark a row that says it is new, or one in another category', () => {
    const id = seed([...TEAMS, { name: 'Week 1', channels: [] }])
    expect(
      save(id, [
        {
          name: 'TEAMS 01',
          channels: [
            { ...open('office'), private: false },
            { ...open('lounge'), private: false },
          ],
        },
        { name: 'Week 1', channels: [open('Team A')] },
      ])
    ).toEqual(['office', 'lounge', 'Team A'])
  })

  it('does not treat a removal and an unrelated addition elsewhere in a changed list as a rename', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [{ name: 'TEAMS 01', channels: [open('office')] }])
    ).toEqual(['office'])
  })

  it('keeps it through updateCourseChannel, and gives a second row of the name the flag', () => {
    const id = seed(TEAMS)
    const category = courses.getCourse(organizationId, id, testDb.db)!
      .categories[0]!
    const channel = category.channels[0]!
    expect(
      courses.updateCourseChannel(
        organizationId,
        channel.id,
        { name: 'team-z', adminsOnly: true },
        testDb.db
      )
    ).toMatchObject({ name: 'team-z', private: true })
    expect(
      courses.addCourseChannel(
        organizationId,
        category.id,
        open('Team Z'),
        testDb.db
      )
    ).toMatchObject({ private: true })
    expect(
      courses.addCourseChannel(
        organizationId,
        category.id,
        open('other'),
        testDb.db
      )
    ).toMatchObject({ private: false })
  })

  it('counts temp as declared by a category listing only private channels', () => {
    const serverId = randomUUID()
    const account = accounts.createAccount(
      organizationId,
      {
        email: `${serverId}@example.edu`,
        displayName: 'Admin',
        role: 'owner',
      },
      testDb.db
    )
    discordServers.claimDiscordServerBinding(
      organizationId,
      { serverId, installedByAccountId: account.id },
      testDb.db
    )
    seed([{ name: 'TEAMS 02', channels: [secret('Team A')] }])
    expect(
      discordDeclarations.findDiscordDeclaration(
        organizationId,
        { guildId: serverId, categoryName: 'TEAMS 02', channelName: 'temp' },
        normalizeChannelName,
        testDb.db
      )
    ).toBeDefined()
  })
})
