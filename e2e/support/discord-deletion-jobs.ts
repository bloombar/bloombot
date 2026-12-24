/**
 * The Discord deletion jobs (SRV-13, SRV-15) in the e2e database: reading
 * them, and running them as `apps/worker` would — no worker process runs in
 * this harness.
 */

import {
  accounts,
  closeDatabase,
  jobs,
  memberships,
  openDatabase,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'

import {
  createDiscordDeleteHandler,
  DISCORD_DELETE_JOB_KIND,
} from '../../apps/worker/src/handlers/discord-delete.js'
import { E2E_DATABASE_PATH } from './env.js'
import type { FakeDiscordGuildServer } from './fake-discord-guild-server.js'
import { createFakeLogger } from './fake-logger.js'

/** This organization's deletion jobs, newest state. */
export function deletionJobs(email: string) {
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    const account = accounts.getAccountByEmail(email, db)!
    const [membership] = memberships.listMembershipsForAccount(account.id, db)
    return jobs
      .listJobsForOrganization(membership!.organizationId, 50, db)
      .filter((job) => job.kind === DISCORD_DELETE_JOB_KIND)
  } finally {
    closeDatabase(db)
  }
}

/** Claims jobs until no deletion job of `email`'s organization is pending. */
export async function runDeletionJobs(
  email: string,
  discordServer: FakeDiscordGuildServer
): Promise<void> {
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
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (deletionJobs(email).every((job) => job.status !== 'pending')) return
      await runNextJob({
        db,
        logger: createFakeLogger(),
        handlers,
        owner: 'e2e-worker',
        leaseMs: 60_000,
        handlerTimeoutMs: 60_000,
        retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
      })
    }
    throw new Error('runDeletionJobs: a deletion job stayed pending')
  } finally {
    closeDatabase(db)
  }
}
