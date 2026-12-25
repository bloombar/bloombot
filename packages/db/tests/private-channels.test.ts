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

const TEAMS = [
  { name: 'TEAMS 01', channels: [secret('Team A'), open('lounge')] },
]

/** A channel as a client may send it: `private` stated, or left out. */
const row = (name: string, flag?: boolean) => ({
  ...open(name),
  ...(flag === undefined ? {} : { private: flag }),
})

/** The course's channels as `category/name`, starred when private. */
const stored = (courseId: string) =>
  courses
    .getCourse(organizationId, courseId, testDb.db)!
    .categories.flatMap((category) =>
      category.channels.map(
        (channel) =>
          `${category.name}/${channel.name}${channel.private ? '*' : ''}`
      )
    )

const update = (courseId: string, categories: courses.NewCourseCategory[]) =>
  courses.updateCourse(
    organizationId,
    courseId,
    { ...input(categories), title: 'Renamed' },
    testDb.db
  )!

type Before = courses.NewCourseCategory[]
/** `[category, [channel, ...]]`, the flag filled in per case. */
type After = [string, [string, boolean?][]][]

const after = (shape: After, flag?: boolean): courses.NewCourseCategory[] =>
  shape.map(([name, channels]) => ({
    name,
    channels: channels.map(([channel, own]) => row(channel, own ?? flag)),
  }))

const cat = (
  name: string,
  ...channels: courses.NewCourseCategory['channels']
) => ({ name, channels })

/**
 * Each change to a course holding private channels. `refused` names the
 * incoming row the refusal points at when nothing is stated.
 */
const CHANGES: {
  change: string
  before: Before
  after: After
  refused: [string, string]
}[] = [
  {
    change: 'moved to another category',
    before: [cat('T1', secret('a'), open('x')), cat('T2')],
    after: [
      ['T1', [['x']]],
      ['T2', [['a']]],
    ],
    refused: ['T2', 'a'],
  },
  {
    change: 'categories renumbered',
    before: [cat('T1', secret('a')), cat('T2', secret('b'), secret('c'))],
    after: [
      ['T2', [['a']]],
      ['T3', [['b'], ['c']]],
    ],
    refused: ['T2', 'a'],
  },
  {
    change: 'categories renumbered, every channel of one name',
    before: [cat('T1', secret('chat')), cat('T2', open('chat'))],
    after: [
      ['T2', [['chat']]],
      ['T3', [['chat']]],
    ],
    refused: ['T3', 'chat'],
  },
  {
    change: 'categories swapping names',
    before: [cat('T1', secret('a')), cat('T2', open('b'))],
    after: [
      ['T2', [['a']]],
      ['T1', [['b']]],
    ],
    refused: ['T2', 'a'],
  },
  {
    change: 'renamed',
    before: [cat('T1', secret('a'), open('x'))],
    after: [['T1', [['z'], ['x']]]],
    refused: ['T1', 'z'],
  },
  {
    change: 'renamed and reordered',
    before: [cat('T1', secret('a'), open('x'))],
    after: [['T1', [['x'], ['z']]]],
    refused: ['T1', 'z'],
  },
  {
    change: 'a new namesake of a private channel, in another category',
    before: [cat('T1', secret('a')), cat('T2')],
    after: [
      ['T1', [['a']]],
      ['T2', [['a']]],
    ],
    refused: ['T2', 'a'],
  },
  {
    change: 'a private channel removed and another added',
    before: [cat('T1', secret('a'), open('x'))],
    after: [['T1', [['x'], ['new']]]],
    refused: ['T1', 'new'],
  },
  {
    change: 'the category renamed',
    before: [cat('T1', secret('a'))],
    after: [['Groups', [['a']]]],
    refused: ['Groups', 'a'],
  },
]

const TEAMS_T1 = [cat('T1', secret('Team A'), open('lounge'))]

describe('private course channels (SRV-16)', () => {
  describe.each(CHANGES)('$change', ({ before, after: shape, refused }) => {
    it('is refused, writing nothing, when the flag is omitted', () => {
      const id = seed(before)
      const was = stored(id)
      const [category, channel] = refused

      const result = update(id, after(shape))

      expect(result).toMatchObject({
        ok: false,
        conflict: { field: 'channel', name: channel },
      })
      if (result.ok) return
      expect(result.conflict.message).toContain(
        `Channel "${channel}" in category "${category}"`
      )
      expect(result.conflict.message).toContain('"private": true or false')
      expect(stored(id)).toEqual(was)
      expect(courses.getCourse(organizationId, id, testDb.db)!.title).toBe(
        'Web'
      )
    })

    it.each([true, false])('is taken at its word when it says %s', (flag) => {
      const id = seed(before)
      const secrets = new Set(stored(id).filter((entry) => entry.endsWith('*')))

      expect(update(id, after(shape, flag)).ok).toBe(true)

      expect(stored(id)).toEqual(
        shape.flatMap(([category, channels]) =>
          channels.map(([channel]) => {
            // A row where a private one already is stays private; any other
            // is what it says.
            const kept = secrets.has(`${category}/${channel}*`)
            return `${category}/${channel}${kept || flag ? '*' : ''}`
          })
        )
      )
    })
  })

  it.each([
    [
      'an old panel saving what it loaded',
      [cat('T1', row('Team A'), row('lounge')), cat('Week 1', row('notes'))],
    ],
    [
      'a renamed ordinary channel',
      [cat('T1', row('Team A'), row('hall')), cat('Week 1', row('notes'))],
    ],
    [
      'a new channel',
      [
        cat('T1', row('Team A'), row('lounge'), row('office')),
        cat('Week 1', row('notes')),
      ],
    ],
    [
      'a new category',
      [
        cat('T1', row('Team A'), row('lounge')),
        cat('Week 1', row('notes')),
        cat('Week 2', row('reading')),
      ],
    ],
    [
      'a namesake of an ordinary channel',
      [
        cat('T1', row('Team A'), row('lounge'), row('notes')),
        cat('Week 1', row('notes')),
      ],
    ],
    ['an ordinary channel removed', [cat('T1', row('Team A')), cat('Week 1')]],
    ['a private channel removed', [cat('T1', row('lounge')), cat('Week 1')]],
  ])('accepts %s with the flag omitted', (_case, categories) => {
    const id = seed([...TEAMS_T1, cat('Week 1', open('notes'))])

    expect(update(id, categories).ok).toBe(true)

    expect(stored(id).filter((entry) => entry.endsWith('*'))).toEqual(
      categories[0]!.channels.some((c) => c.name === 'Team A')
        ? ['T1/Team A*']
        : []
    )
  })

  it('keeps a private channel private whatever the save says, however the name is spelled', () => {
    const id = seed(TEAMS)
    expect(
      update(id, [cat('teams01', row('team-a', false), row('lounge'))]).ok
    ).toBe(true)
    expect(stored(id)).toEqual(['teams01/team-a*', 'teams01/lounge'])
  })

  it('makes a stored ordinary channel private only when the save says so', () => {
    const id = seed([
      cat('T1', secret('chat')),
      cat('Week 1', open('chat'), open('notes')),
    ])
    // Nothing missing, nothing new: the omitted rows stay as they were, though
    // one shares its name with a private channel.
    update(id, [
      cat('T1', row('chat')),
      cat('Week 1', row('chat'), row('notes', true)),
    ])
    expect(stored(id)).toEqual(['T1/chat*', 'Week 1/chat', 'Week 1/notes*'])
    // And a removal of the private namesake moves nothing.
    update(id, [cat('Week 1', row('chat'), row('notes'))])
    expect(stored(id)).toEqual(['Week 1/chat', 'Week 1/notes*'])
  })

  it('gives every row of one name in a category the flag, on create and on save', () => {
    const id = seed([cat('T1', open('Team A'), secret('team-a'))])
    expect(stored(id)).toEqual(['T1/Team A*', 'T1/team-a*'])
    update(id, [cat('T1', row('team-b', true), row('Team B', false))])
    expect(stored(id)).toEqual(['T1/team-b*', 'T1/Team B*'])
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
    expect(stored(id)).toEqual(['TEAMS 01/Team A*', 'TEAMS 01/lounge'])
  })

  const categoryOf = (courseId: string, index = 0) =>
    courses.getCourse(organizationId, courseId, testDb.db)!.categories[index]!

  it('keeps it through updateCourseChannel, and gives the flag to namesakes made by a rename', () => {
    const id = seed([cat('T1', secret('team-a'), open('x'), open('y'))])
    const rename = (index: number, name: string) =>
      courses.updateCourseChannel(
        organizationId,
        categoryOf(id).channels[index]!.id,
        { name },
        testDb.db
      )

    expect(rename(0, 'team-z')).toMatchObject({ private: true })
    expect(rename(1, 'Team Z')).toMatchObject({ private: true })
    // The private row takes an ordinary row's name: both are private now.
    rename(0, 'Y')
    expect(stored(id)).toEqual(['T1/Y*', 'T1/Team Z*', 'T1/y*'])
  })

  const add = (courseId: string, index: number, channel: object) =>
    courses.addCourseChannel(
      organizationId,
      categoryOf(courseId, index).id,
      channel as courses.NewCourseChannel,
      testDb.db
    )

  it('refuses a channel added without the flag under a name private elsewhere in the course', () => {
    const id = seed([cat('T1', secret('team-a')), cat('T2')])

    expect(add(id, 1, row('Team A'))).toMatchObject({
      ok: false,
      conflict: { field: 'channel', name: 'Team A' },
    })
    expect(stored(id)).toEqual(['T1/team-a*'])

    expect(add(id, 1, row('Team A', false))).toMatchObject({
      channel: { private: false },
    })
    expect(add(id, 1, row('other'))).toMatchObject({
      channel: { private: false },
    })
  })

  it('gives a channel added to the category of its private namesake the flag, both ways', () => {
    const id = seed([cat('T1', secret('team-a'), open('x'))])
    expect(add(id, 0, row('Team A', false))).toMatchObject({
      channel: { private: true },
    })
    expect(add(id, 0, row('team-A'))).toMatchObject({
      channel: { private: true },
    })
    expect(add(id, 0, row('X', true))).toMatchObject({
      channel: { private: true },
    })
    expect(stored(id)).toEqual([
      'T1/team-a*',
      'T1/x*',
      'T1/Team A*',
      'T1/team-A*',
      'T1/X*',
    ])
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
