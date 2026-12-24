/**
 * SRV-13: the `discordServers.delete` handler, against a real throwaway
 * database and the loopback fake of Discord's guild endpoints. Deleting is
 * irreversible, so most of these assert what is *left* in the guild.
 */

import { randomUUID } from 'node:crypto'

import { discordServers, jobs } from '@bloombot/db'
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

function handler() {
  return createDiscordDeleteHandler({
    discordRestClient: createDiscordRestClient({
      clientId: 'unused',
      clientSecret: 'unused',
      apiBase: discordServer.baseUrl,
      oauthBase: discordServer.baseUrl,
    }),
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
      alreadyGone: false,
      deleted: ['general', 'office-hours', 'ada-lovelace', 'Week 1'],
    })
  })

  it('deletes one channel inside its own category, leaving the same name elsewhere', async () => {
    const report = await run({
      target: 'channel',
      categoryName: 'Week 1',
      channelName: 'General',
    })

    expect(deletedPaths()).toEqual(['/channels/c-general'])
    expect(remainingIds()).toEqual(ALL.filter((id) => id !== 'c-general'))
    expect(report).toMatchObject({ deleted: ['general'] })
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
    ).rejects.toThrow(/2 categories named "Week 1", so nothing was deleted/)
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
    ).rejects.toThrow(/2 channels named "general", so nothing was deleted/)
    expect(deletedPaths()).toEqual([])
  })

  it.each([
    [{ target: 'category', categoryName: 'Week 9' }],
    [{ target: 'channel', categoryName: 'Week 9', channelName: 'general' }],
    [{ target: 'channel', categoryName: 'Week 1', channelName: 'gone' }],
  ])('succeeds when it is already gone: %o', async (payload) => {
    await expect(run(payload)).resolves.toMatchObject({
      alreadyGone: true,
      deleted: [],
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
    ).rejects.toThrow(/no longer connected/)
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
    ).rejects.toThrow(/payload/)
    expect(discordServer.requests).toEqual([])
  })
})

describe('discordServers.delete through the queue', () => {
  const runQueued = () => {
    const handlers = new HandlerRegistry()
    handlers.register(DISCORD_DELETE_JOB_KIND, handler())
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
  const enqueue = () =>
    jobs.enqueueJob(
      organizationId,
      {
        kind: DISCORD_DELETE_JOB_KIND,
        payload: {
          target: 'category',
          courseId,
          guildId,
          categoryName: 'Week 1',
        },
        maxAttempts: 5,
      },
      testDb.db
    )
  const stored = (id: string) => jobs.getJob(organizationId, id, testDb.db)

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
    expect(failed?.lastError).toMatch(/category "Week 1" \(2 of 4 deleted\)/)
    expect(failed?.lastError).toMatch(/Manage Channels/)
    expect(failed?.lastError).not.toContain('ada-lovelace')
  })
})
