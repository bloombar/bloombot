/**
 * SRV-13: the `discordServers.delete` handler, against a real throwaway
 * database and the loopback fake of Discord's guild endpoints. Deleting is
 * irreversible, so most of these assert what is *left* in the guild.
 */

import { randomUUID } from 'node:crypto'

import {
  accounts,
  courseDiscordRemovals,
  courses,
  discordServers,
  jobs,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import {
  createDiscordDeleteHandler,
  DISCORD_DELETE_JOB_KIND,
} from '../../src/handlers/discord-delete.js'
import { createFakeLogger } from '../helpers/fake-logger.js'
import { FakeDiscordGuildServer } from '../helpers/fake-discord-guild-server.js'
import { seedOrganizationWithBoundCourse } from '../helpers/seed.js'
import { createTestDatabase, type TestDatabase } from '../helpers/test-db.js'

let testDb: TestDatabase
let discordServer: FakeDiscordGuildServer
let organizationId: string
let guildId: string
let courseId: string

const category = (id: string, name: string) => ({
  id,
  type: 4,
  name,
  parent_id: null,
})
const channel = (id: string, name: string, parent: string | null) => ({
  id,
  type: 0,
  name,
  parent_id: parent,
})

beforeEach(async () => {
  testDb = createTestDatabase()
  discordServer = await FakeDiscordGuildServer.start()
  const seeded = seedOrganizationWithBoundCourse(testDb.db, [])
  ;({ organizationId, guildId, courseId } = seeded)
  discordServer.setGuildChannels(guildId, [
    category('cat-1', 'Week 1'),
    channel('c-general', 'general', 'cat-1'),
    channel('c-office', 'office-hours', 'cat-1'),
    channel('c-undeclared', 'ada-lovelace', 'cat-1'),
    category('cat-2', 'Week 2'),
    channel('c-general-2', 'general', 'cat-2'),
    channel('c-loose', 'general', null),
  ])
})

afterEach(async () => {
  testDb.cleanup()
  await discordServer.stop()
})

function handler(
  options: {
    rateLimitBudgetMs?: number
    rateLimitMinWaitMs?: number
    afterDelete?: (channelId: string) => void
    afterCreate?: () => void
  } = {}
) {
  const client = createDiscordRestClient({
    clientId: 'unused',
    clientSecret: 'unused',
    apiBase: discordServer.baseUrl,
    oauthBase: discordServer.baseUrl,
  })
  return createDiscordDeleteHandler({
    rateLimitMinWaitMs: options.rateLimitMinWaitMs ?? 10,
    ...(options.rateLimitBudgetMs !== undefined
      ? { rateLimitBudgetMs: options.rateLimitBudgetMs }
      : {}),
    discordRestClient: {
      ...client,
      // Lets a test change the database between two deletions.
      async deleteGuildChannel(token, channelId) {
        await client.deleteGuildChannel(token, channelId)
        options.afterDelete?.(channelId)
      },
      async createGuildChannel(token, guild, input) {
        const created = await client.createGuildChannel(token, guild, input)
        options.afterCreate?.()
        return created
      },
    },
    botToken: 'bot-token',
  })
}

function run(payload: Record<string, unknown>, asOrganization?: string) {
  return handler()(
    { courseId, guildId, ...payload },
    {
      organizationId: asOrganization ?? organizationId,
      jobId: randomUUID(),
      attempts: 1,
      db: testDb.db,
      logger: createFakeLogger(),
    }
  )
}

const remainingIds = () =>
  (discordServer.guildChannelsFor(guildId) as { id: string }[]).map(
    (entry) => entry.id
  )
const deletedPaths = () =>
  discordServer.requests
    .filter((request) => request.method === 'DELETE')
    .map((request) => request.path)

const ALL = [
  'cat-1',
  'c-general',
  'c-office',
  'c-undeclared',
  'cat-2',
  'c-general-2',
  'c-loose',
]

describe('discordServers.delete handler (SRV-13)', () => {
  it('deletes every channel in the category, declared or not, then the category, and nothing else', async () => {
    const report = await run({ target: 'category', categoryName: ' week1 ' })

    expect(deletedPaths()).toEqual([
      '/channels/c-general',
      '/channels/c-office',
      '/channels/c-undeclared',
      '/channels/cat-1',
    ])
    expect(remainingIds()).toEqual(['cat-2', 'c-general-2', 'c-loose'])
    expect(report).toEqual({
      courseId,
      guildId,
      target: 'category',
      notFound: false,
      deletedChannelCount: 3,
    })
    // A count only: channel names can be students' names.
    expect(JSON.stringify(report)).not.toContain('ada-lovelace')
  })

  it('deletes one channel inside its own category, leaving the same name elsewhere', async () => {
    const report = await run({
      target: 'channel',
      categoryName: 'Week 1',
      channelName: 'General',
    })

    expect(deletedPaths()).toEqual(['/channels/c-general'])
    expect(remainingIds()).toEqual(ALL.filter((id) => id !== 'c-general'))
    expect(report).toMatchObject({ deletedChannelCount: 1 })
  })

  it('matches a declared channel name the way Discord slugs it', async () => {
    await run({
      target: 'channel',
      categoryName: 'Week 1',
      channelName: 'Office Hours',
    })

    expect(deletedPaths()).toEqual(['/channels/c-office'])
  })

  it('deletes nothing when two categories match', async () => {
    discordServer.setGuildChannels(guildId, [
      category('cat-1', 'Week 1'),
      category('cat-9', 'WEEK1'),
      channel('c-general', 'general', 'cat-1'),
    ])

    await expect(
      run({ target: 'category', categoryName: 'Week 1' })
    ).rejects.toMatchObject({
      message: expect.stringContaining('2 categories named "Week 1"') as string,
      permanent: true,
    })
    expect(deletedPaths()).toEqual([])
  })

  it('deletes nothing when two channels in the category match', async () => {
    discordServer.setGuildChannels(guildId, [
      category('cat-1', 'Week 1'),
      channel('a', 'general', 'cat-1'),
      channel('b', 'general', 'cat-1'),
    ])

    await expect(
      run({
        target: 'channel',
        categoryName: 'Week 1',
        channelName: 'general',
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining('2 channels named "general"') as string,
      permanent: true,
    })
    expect(deletedPaths()).toEqual([])
  })

  it.each([
    [{ target: 'category', categoryName: 'Week 9' }],
    [{ target: 'channel', categoryName: 'Week 9', channelName: 'general' }],
    [{ target: 'channel', categoryName: 'Week 1', channelName: 'gone' }],
  ])('succeeds when nothing by that name is found: %o', async (payload) => {
    await expect(run(payload)).resolves.toMatchObject({
      notFound: true,
      deletedChannelCount: 0,
    })
    expect(remainingIds()).toEqual(ALL)
  })

  it('refuses when the server has been disconnected', async () => {
    discordServers.removeDiscordServerBinding(
      organizationId,
      guildId,
      testDb.db
    )

    await expect(
      run({ target: 'category', categoryName: 'Week 1' })
    ).rejects.toMatchObject({
      message: expect.stringContaining('no longer connected') as string,
      permanent: true,
    })
    expect(discordServer.requests).toEqual([])
  })

  it("never touches another organization's server", async () => {
    const other = seedOrganizationWithBoundCourse(testDb.db, [])

    await expect(
      run({ target: 'category', categoryName: 'Week 1' }, other.organizationId)
    ).rejects.toThrow(/no longer connected/)
    expect(discordServer.requests).toEqual([])
  })

  it('rejects a malformed payload', async () => {
    await expect(
      run({ target: 'channel', categoryName: 'Week 1' })
    ).rejects.toMatchObject({
      message: expect.stringContaining('payload') as string,
      permanent: true,
    })
    expect(discordServer.requests).toEqual([])
  })
})

describe('discordServers.delete through the queue', () => {
  const runQueued = (options: Parameters<typeof handler>[0] = {}) => {
    const handlers = new HandlerRegistry()
    handlers.register(DISCORD_DELETE_JOB_KIND, handler(options))
    return runNextJob({
      db: testDb.db,
      logger: createFakeLogger(),
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      // No delay, so the retry is claimable at once.
      retryPolicy: { baseDelayMs: 0, backoffFactor: 1 },
    })
  }
  const enqueue = (payload: Record<string, unknown> = {}) =>
    jobs.enqueueJob(
      organizationId,
      {
        kind: DISCORD_DELETE_JOB_KIND,
        payload: {
          target: 'category',
          courseId,
          guildId,
          categoryName: 'Week 1',
          ...payload,
        },
        maxAttempts: 5,
      },
      testDb.db
    )
  const stored = (id: string) => jobs.getJob(organizationId, id, testDb.db)

  /** Declares `name` in a course using this guild, as a person might while a job waits. */
  const redeclare = (name: string, channels: string[] = []) => {
    const added = courses.addCourseCategory(
      organizationId,
      courseId,
      name,
      testDb.db
    )
    if (!added?.ok) throw new Error('setup: could not declare the category')
    for (const channelName of channels) {
      courses.addCourseChannel(
        organizationId,
        added.category.id,
        { name: channelName, adminsOnly: false },
        testDb.db
      )
    }
  }

  it('deletes nothing, for good, when the category was declared again before it ran', async () => {
    const job = enqueue()
    redeclare('week1')

    await runQueued()

    expect(deletedPaths()).toEqual([])
    expect(stored(job.id)).toMatchObject({ status: 'failed', attempts: 1 })
    expect(stored(job.id)?.lastError).toMatch(/declares it again/)
  })

  it('checks again on a retry, and stops with what is left', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(500, { message: 'boom' }, 1)
    await runQueued()
    redeclare('Week 1')

    await runQueued()

    expect(deletedPaths()).toHaveLength(2) // one deletion, one failure
    expect(remainingIds()).toContain('cat-1')
    expect(stored(job.id)).toMatchObject({ status: 'failed', attempts: 2 })
    expect(stored(job.id)?.lastError).not.toMatch(/nothing was deleted/i)
  })

  it('checks between one deletion and the next', async () => {
    const job = enqueue()
    let declared = false

    await runQueued({
      afterDelete: () => {
        if (!declared) redeclare('Week 1')
        declared = true
      },
    })

    expect(deletedPaths()).toEqual(['/channels/c-general'])
    expect(stored(job.id)?.status).toBe('failed')
  })

  it('will not delete `temp` once the category is declared bare', async () => {
    discordServer.setGuildChannels(guildId, [
      category('cat-1', 'Week 1'),
      channel('c-temp', 'temp', 'cat-1'),
    ])
    const job = enqueue({ target: 'channel', channelName: 'temp' })
    redeclare('Week 1')

    await runQueued()

    expect(deletedPaths()).toEqual([])
    expect(stored(job.id)?.status).toBe('failed')
  })

  it('waits out a rate limit as long as Discord asks, then carries on', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(429, { retry_after: 0.05 }, 1)
    const started = Date.now()

    await runQueued()

    expect(Date.now() - started).toBeGreaterThanOrEqual(45)
    expect(stored(job.id)).toMatchObject({ status: 'succeeded', attempts: 1 })
    expect(remainingIds()).toEqual(['cat-2', 'c-general-2', 'c-loose'])
  })

  it('leaves it to a later attempt once the waits would pass its budget', async () => {
    const job = enqueue()
    // Each wait fits the budget; the two together do not.
    discordServer.failChannelDelete(429, { retry_after: 0.06 })
    discordServer.failChannelDelete(429, { retry_after: 0.06 })

    await runQueued({ rateLimitBudgetMs: 100 })

    expect(stored(job.id)).toMatchObject({ status: 'pending', attempts: 1 })
    expect(deletedPaths()).toHaveLength(2)
  })

  it('does not hammer Discord when it asks for no wait at all', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(429, { retry_after: 0 })
    for (let i = 0; i < 20; i += 1) {
      discordServer.failChannelDelete(429, { retry_after: 0 })
    }

    await runQueued({ rateLimitBudgetMs: 60, rateLimitMinWaitMs: 20 })

    // Three waits of 20 ms spend the budget; the fourth refusal ends it.
    expect(stored(job.id)).toMatchObject({ status: 'pending', attempts: 1 })
    expect(deletedPaths()).toHaveLength(4)
  })

  it('finishes on retry after failing part way through', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(500, { message: 'boom' }, 2)

    await runQueued()
    expect(stored(job.id)?.status).toBe('pending')
    // The category is still there for the retry to find.
    expect(remainingIds()).toContain('cat-1')

    await runQueued()
    expect(stored(job.id)?.status).toBe('succeeded')
    expect(remainingIds()).toEqual(['cat-2', 'c-general-2', 'c-loose'])
  })

  it('fails at once on a missing permission, readably and without naming an undeclared channel', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(403, { message: 'Missing Permissions' }, 2)

    await runQueued()

    const failed = stored(job.id)
    expect(failed?.status).toBe('failed')
    expect(failed?.attempts).toBe(1)
    expect(failed?.lastError).toMatch(
      /category "Week 1" \(2 channels deleted by this attempt\)/
    )
    expect(failed?.lastError).toMatch(/Manage Channels/)
    expect(failed?.lastError).not.toContain('ada-lovelace')
  })
})

describe('discordServers.delete: the `temp` channel left behind (SRV-20)', () => {
  const payload = {
    target: 'channel',
    categoryName: 'Labs',
    channelName: 'solo',
    addPlaceholder: true,
  }
  let labsId: string

  beforeEach(() => {
    const added = courses.addCourseCategory(
      organizationId,
      courseId,
      'Labs',
      testDb.db
    )
    if (!added?.ok) throw new Error('setup: could not declare the category')
    labsId = added.category.id
    discordServer.setGuildChannels(guildId, [
      category('cat-l', 'Labs'),
      channel('c-solo', 'solo', 'cat-l'),
    ])
  })

  const inLabs = () =>
    (
      discordServer.guildChannelsFor(guildId) as {
        name: string
        parent_id: string | null
      }[]
    )
      .filter((entry) => entry.parent_id === 'cat-l')
      .map((entry) => entry.name)
  const creations = () =>
    discordServer.requests.filter((request) => request.method === 'POST')

  const runQueued = async (options: Parameters<typeof handler>[0] = {}) => {
    const handlers = new HandlerRegistry()
    handlers.register(DISCORD_DELETE_JOB_KIND, handler(options))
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
  const enqueue = (maxAttempts = 5) =>
    jobs.enqueueJob(
      organizationId,
      {
        kind: DISCORD_DELETE_JOB_KIND,
        payload: { ...payload, courseId, guildId },
        maxAttempts,
      },
      testDb.db
    )
  const stored = (id: string) => jobs.getJob(organizationId, id, testDb.db)
  const result = (id: string) =>
    JSON.parse(stored(id)?.result ?? 'null') as Record<string, unknown>

  it('adds `temp` to the emptied category, with no permissions of its own', async () => {
    await expect(run(payload)).resolves.toMatchObject({
      deletedChannelCount: 1,
      placeholder: 'added',
    })

    expect(inLabs()).toEqual(['temp'])
    expect(creations().map((request) => request.body)).toEqual([
      { name: 'temp', type: 0, parent_id: 'cat-l' },
    ])
  })

  it.each([undefined, false])(
    'adds nothing when the flag is %s',
    async (addPlaceholder) => {
      const report = await run({ ...payload, addPlaceholder })

      expect(report).not.toHaveProperty('placeholder')
      expect(inLabs()).toEqual([])
      expect(creations()).toEqual([])
    }
  )

  it('is not needed while the category holds another channel, listed or not', async () => {
    discordServer.setGuildChannels(guildId, [
      category('cat-l', 'Labs'),
      channel('c-solo', 'solo', 'cat-l'),
      channel('c-hand', 'handmade', 'cat-l'),
    ])

    await expect(run(payload)).resolves.toMatchObject({
      placeholder: 'not-needed',
    })
    expect(creations()).toEqual([])
  })

  it('adds it when the channel to delete was not found', async () => {
    discordServer.setGuildChannels(guildId, [category('cat-l', 'Labs')])

    await expect(run(payload)).resolves.toMatchObject({
      notFound: true,
      placeholder: 'added',
    })
    expect(inLabs()).toEqual(['temp'])
  })

  it('adds nothing, and says none of the three, without the category in Discord', async () => {
    discordServer.setGuildChannels(guildId, [])

    const report = await run(payload)

    expect(report).toMatchObject({ notFound: true })
    expect(report).not.toHaveProperty('placeholder')
    expect(creations()).toEqual([])
  })

  it('adds it on a retry, the channel having been deleted earlier', async () => {
    const job = enqueue()
    discordServer.failNextChannelCreate(500, { message: 'boom' })

    await runQueued()
    expect(stored(job.id)?.status).toBe('pending')
    expect(stored(job.id)?.lastError).toMatch(
      /could not add a “temp” channel to "Labs"/
    )
    await runQueued()

    expect(result(job.id)).toMatchObject({
      notFound: false,
      deletedChannelCount: 1,
      placeholder: 'added',
    })
    expect(inLabs()).toEqual(['temp'])
  })

  it('creates one only when an answer is lost, and still reports it added', async () => {
    const job = enqueue()
    let lose = true

    await runQueued({
      afterCreate: () => {
        if (!lose) return
        lose = false
        throw new Error('socket hang up')
      },
    })
    await runQueued()

    expect(inLabs()).toEqual(['temp'])
    expect(creations()).toHaveLength(1)
    expect(result(job.id)).toMatchObject({ placeholder: 'added' })
  })

  it('succeeds and says so when Discord refuses it for good', async () => {
    const job = enqueue()
    discordServer.failNextChannelCreate(403, { message: 'Missing Permissions' })

    await runQueued()

    expect(stored(job.id)).toMatchObject({ status: 'succeeded', attempts: 1 })
    expect(result(job.id)).toMatchObject({
      deletedChannelCount: 1,
      placeholder: 'refused',
    })
  })

  it('waits out a rate limit, looking at the server again', async () => {
    const job = enqueue()
    discordServer.failNextChannelCreate(429, { retry_after: 0.05 })

    await runQueued()

    expect(stored(job.id)).toMatchObject({ status: 'succeeded', attempts: 1 })
    expect(result(job.id)).toMatchObject({ placeholder: 'added' })
    expect(inLabs()).toEqual(['temp'])
  })

  it('leaves a rate limit past its budget to a later attempt', async () => {
    const job = enqueue()
    discordServer.failNextChannelCreate(429, { retry_after: 0.2 })

    await runQueued({ rateLimitBudgetMs: 100 })

    expect(stored(job.id)).toMatchObject({ status: 'pending', attempts: 1 })
    expect(inLabs()).toEqual([])
  })

  it.each([
    [
      'the course was deleted',
      () => {
        const { id } = accounts.createAccount(
          organizationId,
          { email: 'deleter@example.edu', displayName: 'D', role: 'owner' },
          testDb.db
        )
        courses.softDeleteCourse(organizationId, courseId, id, testDb.db)
      },
    ],
    [
      'the category is no longer listed',
      () => {
        courses.removeCourseCategory(organizationId, labsId, testDb.db)
      },
    ],
    [
      'the server was disconnected',
      () => {
        discordServers.removeDiscordServerBinding(
          organizationId,
          guildId,
          testDb.db
        )
      },
    ],
  ])('adds nothing when %s after the deletion', async (_, change) => {
    const job = enqueue()

    await runQueued({ afterDelete: change })

    expect(stored(job.id)?.status).toBe('succeeded')
    expect(result(job.id)).not.toHaveProperty('placeholder')
    expect(creations()).toEqual([])
  })

  /** As a person might in Discord between two attempts. */
  const addByHand = (...added: unknown[]) =>
    discordServer.setGuildChannels(guildId, [
      ...discordServer.guildChannelsFor(guildId),
      ...added,
    ])
  /** Attempt 1 deletes `solo`, then fails to create `temp`. */
  const failOnceAfterDeleting = async (maxAttempts?: number) => {
    const job = enqueue(maxAttempts)
    discordServer.failNextChannelCreate(500, { message: 'boom' })
    await runQueued()
    expect(stored(job.id)?.status).toBe('pending')
    return job
  }

  it('deletes nothing on a retry made only to add `temp`', async () => {
    const job = await failOnceAfterDeleting()
    addByHand(channel('c-new', 'solo', 'cat-l'))

    await runQueued()

    expect(deletedPaths()).toEqual(['/channels/c-solo'])
    expect(inLabs()).toEqual(['solo'])
    expect(result(job.id)).toMatchObject({
      notFound: false,
      deletedChannelCount: 1,
      placeholder: 'not-needed',
    })
  })

  it('still says on the retry that there was nothing to delete', async () => {
    discordServer.setGuildChannels(guildId, [category('cat-l', 'Labs')])
    const job = await failOnceAfterDeleting()
    expect(stored(job.id)?.lastError).toContain(
      '(nothing is left to delete under that name)'
    )
    expect(stored(job.id)?.lastError).not.toContain('no longer there')

    await runQueued()

    expect(result(job.id)).toMatchObject({
      notFound: true,
      deletedChannelCount: 0,
      placeholder: 'added',
    })
  })

  it.each([
    ['is renamed', [category('cat-l', 'Workshops')]],
    ['has a namesake', [category('cat-l', 'Labs'), category('cat-l2', 'Labs')]],
  ])(
    'adds it to the same category on a retry when that %s',
    async (_, categories) => {
      await failOnceAfterDeleting()
      discordServer.setGuildChannels(guildId, categories)

      await runQueued()

      expect(inLabs()).toEqual(['temp'])
    }
  )

  it.each([
    [
      'the server was disconnected',
      () => {
        discordServers.removeDiscordServerBinding(
          organizationId,
          guildId,
          testDb.db
        )
      },
    ],
    [
      'the category is no longer listed',
      () => {
        courses.removeCourseCategory(organizationId, labsId, testDb.db)
      },
    ],
    [
      'the course was deleted',
      () => {
        const { id } = accounts.createAccount(
          organizationId,
          { email: 'deleter@example.edu', displayName: 'D', role: 'owner' },
          testDb.db
        )
        courses.softDeleteCourse(organizationId, courseId, id, testDb.db)
      },
    ],
  ])(
    'succeeds, creating nothing, when %s before the retry',
    async (_, change) => {
      const job = await failOnceAfterDeleting()
      change()
      const before = discordServer.requests.length

      await runQueued()

      expect(stored(job.id)?.status).toBe('succeeded')
      expect(result(job.id)).toMatchObject({ deletedChannelCount: 1 })
      expect(result(job.id)).not.toHaveProperty('placeholder')
      expect(discordServer.requests).toHaveLength(before)
    }
  )

  it('retries a failed deletion on that same channel only', async () => {
    const job = enqueue()
    discordServer.failChannelDelete(500, { message: 'boom' })
    await runQueued()
    addByHand(channel('c-new', 'solo', 'cat-l'))

    await runQueued()

    expect(deletedPaths()).toEqual(['/channels/c-solo', '/channels/c-solo'])
    expect(inLabs()).toEqual(['solo'])
    expect(result(job.id)).toMatchObject({ placeholder: 'not-needed' })
  })

  it('leaves a new namesake when the answer to the deletion was lost', async () => {
    const job = enqueue()
    await runQueued({
      afterDelete: () => {
        throw new Error('socket hang up')
      },
    })
    addByHand(channel('c-new', 'solo', 'cat-l'))

    await runQueued()

    expect(deletedPaths()).toEqual(['/channels/c-solo'])
    expect(inLabs()).toEqual(['solo'])
    expect(result(job.id)).toMatchObject({ notFound: true })
  })

  it('succeeds, saying it was not added, once attempts run out', async () => {
    const job = await failOnceAfterDeleting(2)
    discordServer.failNextChannelCreate(500, { message: 'boom' })

    await runQueued()

    expect(stored(job.id)).toMatchObject({ status: 'succeeded', attempts: 2 })
    expect(result(job.id)).toMatchObject({
      deletedChannelCount: 1,
      placeholder: 'refused',
    })
  })
})

describe('what was remembered as removed (SRV-21)', () => {
  const GENERAL = { categoryName: 'Week 1', channelName: 'general' }
  const remember = (target: {
    categoryName: string
    channelName?: string
  }): void => {
    courseDiscordRemovals.rememberRemoval(
      organizationId,
      courseId,
      guildId,
      target,
      testDb.db
    )
  }
  const remembered = () =>
    courseDiscordRemovals
      .listRemovals(organizationId, courseId, testDb.db)
      .map((row) => row.channelName ?? row.categoryName)

  it('is forgotten once the channel is deleted, or not found', async () => {
    remember(GENERAL)
    remember({ categoryName: 'Week 1', channelName: 'never there' })
    remember({ categoryName: 'Gone', channelName: 'general' })
    remember({ categoryName: 'Week 2' })

    await run({ target: 'channel', ...GENERAL })
    await run({
      target: 'channel',
      categoryName: 'Week 1',
      channelName: 'never there',
    })
    await run({
      target: 'channel',
      categoryName: 'Gone',
      channelName: 'general',
    })

    expect(remembered()).toEqual(['Week 2'])
  })

  it('is forgotten with the channels in it once a category is deleted', async () => {
    remember(GENERAL)
    remember({ categoryName: 'Week 1' })

    await run({ target: 'category', categoryName: 'Week 1' })

    expect(remembered()).toEqual([])
  })

  it('stays when the deletion fails', async () => {
    discordServer.setGuildChannels(guildId, [
      category('cat-1', 'Week 1'),
      category('cat-9', 'week1'),
    ])
    remember({ categoryName: 'Week 1' })

    await expect(
      run({ target: 'category', categoryName: 'Week 1' })
    ).rejects.toThrow()

    expect(remembered()).toEqual(['Week 1'])
  })

  it('is not deleted once a course lists the name again, whatever was asked', async () => {
    remember(GENERAL)
    const result = courses.addCourseCategory(
      organizationId,
      courseId,
      'Week 1',
      testDb.db
    )
    if (!result?.ok) throw new Error('not added')
    courses.addCourseChannel(
      organizationId,
      result.category.id,
      { name: 'general', adminsOnly: false },
      testDb.db
    )
    expect(remembered()).toEqual([])

    await expect(run({ target: 'channel', ...GENERAL })).rejects.toThrow(
      /declares it again/
    )
    expect(deletedPaths()).toEqual([])
  })
})

describe('a retry deletes only what the first attempt found (SRV-13)', () => {
  const enqueue = (payload: Record<string, unknown>) =>
    jobs.enqueueJob(
      organizationId,
      {
        kind: DISCORD_DELETE_JOB_KIND,
        payload: { ...payload, courseId, guildId },
        maxAttempts: 5,
      },
      testDb.db
    )
  const attempt = async (afterDelete?: (channelId: string) => void) => {
    const handlers = new HandlerRegistry()
    handlers.register(
      DISCORD_DELETE_JOB_KIND,
      handler(afterDelete ? { afterDelete } : {})
    )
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
  const stored = (id: string) => jobs.getJob(organizationId, id, testDb.db)!
  /** Everything the guild holds, as it stands, plus or instead what is given. */
  const setGuild = (...added: unknown[]) =>
    discordServer.setGuildChannels(guildId, [
      ...discordServer.guildChannelsFor(guildId),
      ...added,
    ])
  const lost = () => {
    throw new Error('socket hang up')
  }
  const CHANNEL = {
    target: 'channel',
    categoryName: 'Week 1',
    channelName: 'general',
  }
  const CATEGORY = { target: 'category', categoryName: 'Week 1' }

  it('leaves a new channel given the deleted one’s name', async () => {
    const job = enqueue(CHANNEL)
    await attempt(lost)
    expect(stored(job.id).status).toBe('pending')
    setGuild(channel('c-new', 'general', 'cat-1'))

    await attempt()

    expect(deletedPaths()).toEqual(['/channels/c-general'])
    expect(remainingIds()).toContain('c-new')
    expect(stored(job.id).status).toBe('succeeded')
    expect(JSON.parse(stored(job.id).result!)).toMatchObject({
      notFound: true,
    })
  })

  it('leaves a new category given the deleted one’s name', async () => {
    const job = enqueue(CATEGORY)
    await attempt((id) => {
      if (id === 'cat-1') lost()
    })
    setGuild(
      category('cat-new', 'Week 1'),
      channel('c-new', 'general', 'cat-new')
    )
    const before = deletedPaths()

    await attempt()

    expect(deletedPaths()).toEqual(before)
    expect(remainingIds()).toEqual(expect.arrayContaining(['cat-new', 'c-new']))
    expect(stored(job.id).status).toBe('succeeded')
  })

  it('finishes the recorded category, whatever namesake has appeared', async () => {
    const job = enqueue(CATEGORY)
    await attempt(lost)
    expect(stored(job.id).status).toBe('pending')
    setGuild(
      category('cat-new', 'Week 1'),
      channel('c-new', 'general', 'cat-new')
    )

    await attempt()

    expect(remainingIds()).toEqual([
      'cat-2',
      'c-general-2',
      'c-loose',
      'cat-new',
      'c-new',
    ])
    expect(stored(job.id).status).toBe('succeeded')
  })

  it('leaves the recorded category once it has been renamed', async () => {
    enqueue(CATEGORY)
    await attempt(lost)
    discordServer.setGuildChannels(guildId, [
      category('cat-1', 'Archive'),
      channel('c-office', 'office-hours', 'cat-1'),
    ])

    await attempt()

    expect(remainingIds()).toEqual(['cat-1', 'c-office'])
  })

  /** Another course, on the same server, listing `categories`. */
  const listElsewhere = (name: string, channelName: string) => {
    const project = courses.getCourse(organizationId, courseId, testDb.db)!
    const result = courses.createCourse(
      organizationId,
      {
        projectId: project.projectId,
        title: 'Other course',
        enabled: false,
        adminsRole: null,
        studentsRole: null,
        categories: [
          { name, channels: [{ name: channelName, adminsOnly: false }] },
        ],
      },
      testDb.db
    )
    if (!result.ok) throw new Error(result.conflict.message)
  }
  /** Attempt 1 fails to delete; then the guild is changed. */
  const failThen = async (
    payload: Record<string, unknown>,
    ...guild: unknown[]
  ) => {
    const job = enqueue(payload)
    discordServer.failChannelDelete(500, { message: 'boom' })
    await attempt()
    expect(stored(job.id).status).toBe('pending')
    discordServer.setGuildChannels(guildId, guild)
    return job
  }

  it('deletes nothing once a course lists the channel under its category’s new name', async () => {
    const job = await failThen(
      CHANNEL,
      category('cat-1', 'Workshops'),
      channel('c-general', 'general', 'cat-1')
    )
    listElsewhere('Workshops', 'general')

    await attempt()

    expect(remainingIds()).toEqual(['cat-1', 'c-general'])
    expect(stored(job.id).status).toBe('failed')
    expect(stored(job.id).lastError).toContain('declares it again')
  })

  it.each([
    [
      'the channel was renamed',
      CHANNEL,
      [category('cat-1', 'Week 1'), channel('c-general', 'lobby', 'cat-1')],
      ['Week 1', 'lobby'],
    ],
    [
      'the channel was moved',
      CHANNEL,
      [
        category('cat-1', 'Week 1'),
        category('cat-9', 'Elsewhere'),
        channel('c-general', 'general', 'cat-9'),
      ],
      ['Elsewhere', 'general'],
    ],
    [
      'the category was renamed',
      CATEGORY,
      [
        category('cat-1', 'Workshops'),
        channel('c-general', 'general', 'cat-1'),
      ],
      ['Workshops', 'general'],
    ],
  ] as const)(
    'deletes nothing when %s and then listed',
    async (_, payload, guild, [name, channelName]) => {
      await failThen(payload, ...guild)
      listElsewhere(name, channelName)
      const before = remainingIds()

      await attempt()

      expect(remainingIds()).toEqual(before)
    }
  )

  it.each([CHANNEL, CATEGORY])(
    'still runs a job queued with no ids: $target',
    async (payload) => {
      const job = enqueue(payload)
      await attempt()
      expect(stored(job.id).status).toBe('succeeded')
      expect(deletedPaths()).toContain('/channels/c-general')
    }
  )
})
