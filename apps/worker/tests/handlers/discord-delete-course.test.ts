/**
 * SRV-15: deleting a course from Discord too, from the action to the guild —
 * `discordServers.deleteCourse` queues the jobs, and the
 * `discordServers.delete` handler, run through `@bloombot/jobs`, carries them
 * out against the fake guild.
 */

import { deleteDiscordCourseAction, dispatch } from '@bloombot/actions'
import { accounts, courses, jobs } from '@bloombot/db'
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
  ;({ organizationId, guildId, courseId } = seedOrganizationWithBoundCourse(
    testDb.db,
    [
      { name: 'Week 1', channels: [{ name: 'general', adminsOnly: false }] },
      { name: 'Students', channels: [] },
    ]
  ))
  discordServer.setGuildChannels(guildId, [
    category('cat-1', 'Week 1'),
    channel('c-general', 'general', 'cat-1'),
    category('cat-2', 'Students'),
    channel('c-ada', 'ada-lovelace', 'cat-2'),
    category('cat-other', 'Other'),
    channel('c-loose', 'general', null),
  ])
})

afterEach(async () => {
  testDb.cleanup()
  await discordServer.stop()
})

/** Deletes the course as its owner, confirming what is stored. */
function deleteCourse() {
  const owner = accounts.createAccount(
    organizationId,
    { email: 'owner-2@example.edu', displayName: 'Owner', role: 'owner' },
    testDb.db
  )
  return dispatch(
    deleteDiscordCourseAction,
    { courseId, serverId: guildId, categoryNames: ['Week 1', 'Students'] },
    { organizationId, db: testDb.db, accountId: owner.id }
  )
}

/** Runs the worker until no job is pending. */
async function runJobs() {
  const handlers = new HandlerRegistry()
  handlers.register(
    DISCORD_DELETE_JOB_KIND,
    createDiscordDeleteHandler({
      discordRestClient: createDiscordRestClient({
        clientId: 'unused',
        clientSecret: 'unused',
        apiBase: discordServer.baseUrl,
        oauthBase: discordServer.baseUrl,
      }),
      botToken: 'bot-token',
    })
  )
  for (let attempt = 0; attempt < 2; attempt++) {
    await runNextJob({
      db: testDb.db,
      logger: createFakeLogger(),
      handlers,
      owner: 'test-worker',
      leaseMs: 60_000,
      handlerTimeoutMs: 60_000,
      retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
    })
  }
  return jobs.listJobsForOrganization(organizationId, 50, testDb.db)
}

const remaining = () =>
  (discordServer.guildChannelsFor(guildId) as { id: string }[]).map(
    (entry) => entry.id
  )

describe('deleting a course from Discord (SRV-15)', () => {
  it('deletes every listed category with everything inside, and nothing else', async () => {
    await deleteCourse()
    const finished = await runJobs()

    expect(remaining()).toEqual(['cat-other', 'c-loose'])
    expect(finished.map((job) => job.status)).toEqual([
      'succeeded',
      'succeeded',
    ])
    // Student channels are named after students: counts only.
    expect(JSON.stringify(finished)).not.toContain('lovelace')
  })

  it('stops if the course is restored before the jobs run', async () => {
    await deleteCourse()
    courses.restoreCourse(organizationId, courseId, testDb.db)
    const before = remaining()

    const finished = await runJobs()

    expect(remaining()).toEqual(before)
    expect(finished.map((job) => job.status)).toEqual(['failed', 'failed'])
    expect(finished[0]!.lastError).toContain('declares it again')
  })
})
