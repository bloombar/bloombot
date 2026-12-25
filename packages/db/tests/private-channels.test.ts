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

  it('keeps it through a rename that also reorders the rows', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [
        { name: 'TEAMS 01', channels: [open('lounge'), open('team-z')] },
      ])
    ).toEqual(['lounge', 'team-z*'])
  })

  it('keeps it when the channel moves to another category', () => {
    const id = seed([...TEAMS, { name: 'TEAMS 02', channels: [] }])
    expect(
      save(id, [
        { name: 'TEAMS 01', channels: [open('lounge')] },
        { name: 'TEAMS 02', channels: [open('Team A')] },
      ])
    ).toEqual(['lounge', 'Team A*'])
  })

  it('keeps it when the categories are renumbered', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [secret('team-a')] },
      { name: 'TEAMS 02', channels: [secret('team-b'), secret('team-c')] },
    ])
    expect(
      save(id, [
        { name: 'TEAMS 02', channels: [open('team-a')] },
        { name: 'TEAMS 03', channels: [open('team-b'), open('team-c')] },
      ])
    ).toEqual(['team-a*', 'team-b*', 'team-c*'])
  })

  it('keeps it when the categories are renumbered and a channel renamed at once', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [secret('team-a')] },
      { name: 'TEAMS 02', channels: [secret('team-b')] },
    ])
    expect(
      save(id, [
        { name: 'TEAMS 02', channels: [open('team-z')] },
        { name: 'TEAMS 03', channels: [open('team-b')] },
      ])
    ).toEqual(['team-z*', 'team-b*'])
  })

  it('keeps it when renumbering puts a private channel where an ordinary one of its name was', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [secret('chat')] },
      { name: 'TEAMS 02', channels: [open('chat')] },
    ])
    expect(
      save(id, [
        { name: 'TEAMS 02', channels: [open('chat')] },
        { name: 'TEAMS 03', channels: [open('chat')] },
      ])
    ).toEqual(['chat*', 'chat*'])
  })

  it('keeps it when the category and its channel are both renamed', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [{ name: 'Groups', channels: [open('lounge'), open('team-z')] }])
    ).toEqual(['lounge', 'team-z*'])
  })

  it('keeps it when the category is renamed', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [{ name: 'Groups', channels: [open('lounge'), open('Team A')] }])
    ).toEqual(['lounge', 'Team A*'])
  })

  it('leaves a stored ordinary channel ordinary, though its name is private elsewhere', () => {
    const categories = [
      { name: 'TEAMS 01', channels: [secret('chat')] },
      { name: 'Week 1', channels: [open('chat')] },
    ]
    const id = seed(categories)
    expect(
      save(id, [
        { name: 'TEAMS 01', channels: [open('chat')] },
        { name: 'Week 1', channels: [open('chat')] },
      ])
    ).toEqual(['chat*', 'chat'])
  })

  it('keeps an ordinary channel that says so when a private namesake is removed', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [secret('chat')] },
      { name: 'Week 1', channels: [open('chat')] },
    ])
    expect(
      save(id, [
        { name: 'Week 1', channels: [{ ...open('chat'), private: false }] },
      ])
    ).toEqual(['chat'])
  })

  it('does not mark a new row that says it is not private', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [
        {
          name: 'TEAMS 01',
          channels: [
            { ...open('office'), private: false },
            { ...open('lounge'), private: false },
          ],
        },
      ])
    ).toEqual(['office', 'lounge'])
  })

  it('takes a new name beside a lost private one as a possible rename, when nothing says', () => {
    const id = seed(TEAMS)
    expect(
      save(id, [{ name: 'TEAMS 01', channels: [open('office')] }])
    ).toEqual(['office*'])
  })

  it('gives every row of one name in a category the flag, on create and on save', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [open('Team A'), secret('team-a')] },
    ])
    const stored = courses.getCourse(organizationId, id, testDb.db)!
    expect(stored.categories[0]!.channels.map((c) => c.private)).toEqual([
      true,
      true,
    ])
    expect(
      save(id, [
        {
          name: 'TEAMS 01',
          channels: [
            { ...open('team-b'), private: true },
            { ...open('Team B'), private: false },
          ],
        },
      ])
    ).toEqual(['team-b*', 'Team B*'])
  })

  it('keeps it through a course soft delete and restore', () => {
    const id = seed(TEAMS)
    const account = accounts.createAccount(
      organizationId,
      { email: 'o@example.edu', displayName: 'Owner', role: 'owner' },
      testDb.db
    )
    courses.softDeleteCourse(organizationId, id, account.id, testDb.db)
    courses.restoreCourse(organizationId, id, testDb.db)
    expect(
      courses.getCourse(organizationId, id, testDb.db)!.categories[0]!
        .channels[0]
    ).toMatchObject({ private: true })
  })

  it('gives the flag to a row renamed onto a private name, and to a namesake of a renamed private row', () => {
    const id = seed([
      { name: 'TEAMS 01', channels: [secret('team-a'), open('x'), open('y')] },
    ])
    const rows = () =>
      courses.getCourse(organizationId, id, testDb.db)!.categories[0]!.channels
    const rename = (index: number, name: string) =>
      courses.updateCourseChannel(
        organizationId,
        rows()[index]!.id,
        { name },
        testDb.db
      )

    expect(rename(1, 'Team A')).toMatchObject({ private: true })

    // The private row takes an ordinary row's name: both are private now.
    rename(0, 'Y')
    expect(rows().map((row) => row.private)).toEqual([true, true, true])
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
