/**
 * The `discordServers.delete` job handler (SRV-13): deletes one category, or
 * one channel, that a person explicitly asked to have deleted.
 * `@bloombot/actions`' `discordServers.deleteCategory`/`.deleteChannel`
 * (`actions/discord-deletions.ts`) have already removed the declaration and
 * checked nothing else declares it; this handler works from the names they
 * snapshotted into the payload.
 *
 * This is the only caller of `DiscordRestClient#deleteGuildChannel`. Rules:
 *
 *  - Names are matched as `discord-scaffold.ts` matches them. More than one
 *    match means the target is uncertain: nothing is deleted.
 *  - No match means it is already gone, which counts as success.
 *  - Nothing outside the matched category is ever deleted.
 *  - A category's channels go first and the category last, so a retry after a
 *    partial failure can still find what is left.
 *  - Immediately before every deletion, on every attempt: the server is still
 *    this organization's, and no course has declared the target again since.
 *  - A rate limit is waited out as Discord asks, within a bounded budget.
 *
 * Error messages reach the panel (and `jobs.get`) and may follow an attempt
 * that already deleted something, so none says nothing was deleted. Neither
 * they nor the report nor the log names an undeclared channel — a student
 * category's channels are named after students.
 */

import {
  discordDeclarations,
  discordServers,
  normalizeCategoryName,
} from '@bloombot/db'
import type { JobContext, JobHandler } from '@bloombot/jobs'
import {
  describeDiscordError,
  DiscordRequestError,
  normalizeChannelName,
  type DiscordChannel,
  type DiscordRestClient,
} from '@bloombot/discord-rest'

/** Discord's own channel-type enum (API v10) for a category. */
const CHANNEL_TYPE_GUILD_CATEGORY = 4

/** Matched by hand with `@bloombot/actions`' own literal (`discord-deletions.ts`). */
export const DISCORD_DELETE_JOB_KIND = 'discordServers.delete'

/** The most one attempt spends waiting out rate limits — far inside the handler timeout. */
const DEFAULT_RATE_LIMIT_BUDGET_MS = 30_000
/** The least one wait takes and costs, so a `retry_after` of 0 cannot loop without pause or end. */
const DEFAULT_RATE_LIMIT_MIN_WAIT_MS = 1_000

export interface DiscordDeleteHandlerDependencies {
  discordRestClient: DiscordRestClient
  botToken: string
  /** `JobContext` carries no deadline, so the process wiring bounds the waiting here. */
  rateLimitBudgetMs?: number
  /** Test-only override. */
  rateLimitMinWaitMs?: number
}

/** What a succeeded job hands back. */
export interface DiscordDeleteReport {
  courseId: string
  guildId: string
  target: 'category' | 'channel'
  /** `true` when nothing by that name was found — already deleted, or renamed in Discord. */
  notFound: boolean
  /** How many channels this attempt deleted, the category itself not counted. A count only: their names can be students'. */
  deletedChannelCount: number
}

type DeletePayload = {
  courseId: string
  guildId: string
  categoryName: string
} & ({ target: 'category' } | { target: 'channel'; channelName: string })

/** A refusal no retry can change. */
function refusal(message: string): Error {
  return Object.assign(new Error(`discordServers.delete: ${message}`), {
    permanent: true,
  })
}

function parsePayload(raw: unknown): DeletePayload {
  const payload = (raw ?? {}) as Record<string, unknown>
  const isText = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0
  const { target, courseId, guildId, categoryName, channelName } = payload
  if (isText(courseId) && isText(guildId) && isText(categoryName)) {
    if (target === 'category') {
      return { target, courseId, guildId, categoryName }
    }
    if (target === 'channel' && isText(channelName)) {
      return { target, courseId, guildId, categoryName, channelName }
    }
  }
  throw refusal(
    'payload must name a target, courseId, guildId and categoryName (and channelName for a channel)'
  )
}

/**
 * A readable failure that keeps Discord's own `permanent` flag, so
 * `@bloombot/jobs` does not retry a `403` four more times.
 */
function deletionFailure(summary: string, cause: unknown): Error {
  return Object.assign(
    new Error(`${summary}: ${describeDiscordError(cause)}`, { cause }),
    { permanent: cause instanceof DiscordRequestError && cause.permanent }
  )
}

export function createDiscordDeleteHandler(
  deps: DiscordDeleteHandlerDependencies
): JobHandler {
  return async (
    rawPayload: unknown,
    context: JobContext
  ): Promise<DiscordDeleteReport> => {
    const payload = parsePayload(rawPayload)
    const { guildId, categoryName } = payload
    const what =
      payload.target === 'channel'
        ? `the channel "${payload.channelName}" in "${categoryName}"`
        : `the category "${categoryName}"`

    // Checked now, not only when the job was queued: a server disconnected
    // since (or one that was never this organization's) is not touched.
    const requireConnected = () => {
      if (
        !discordServers.getActiveDiscordServerBinding(
          context.organizationId,
          guildId,
          context.db
        )
      ) {
        throw refusal(
          'stopped: the Discord server is no longer connected to this organization'
        )
      }
    }
    // A course may have declared the name again since the job was queued.
    const requireStillUnwanted = () => {
      requireConnected()
      const found = discordDeclarations.findDiscordDeclaration(
        context.organizationId,
        {
          guildId,
          categoryName,
          ...(payload.target === 'channel'
            ? { channelName: payload.channelName }
            : {}),
        },
        normalizeChannelName,
        context.db
      )
      if (found) {
        throw refusal(
          `stopped deleting ${what}: course "${found.courseTitle}" declares it again`
        )
      }
    }

    requireConnected()
    const channels = await deps.discordRestClient.listGuildChannels(
      deps.botToken,
      guildId
    )
    const report: DiscordDeleteReport = {
      courseId: payload.courseId,
      guildId,
      target: payload.target,
      notFound: false,
      deletedChannelCount: 0,
    }

    const categories = channels.filter(
      (channel) =>
        channel.type === CHANNEL_TYPE_GUILD_CATEGORY &&
        normalizeCategoryName(channel.name) ===
          normalizeCategoryName(categoryName)
    )
    if (categories.length > 1) {
      throw refusal(
        `stopped: the server has ${categories.length} categories named "${categoryName}", so which one is meant is uncertain`
      )
    }
    const category = categories[0]
    if (!category) return { ...report, notFound: true }

    const children = channels.filter(
      (channel) =>
        channel.type !== CHANNEL_TYPE_GUILD_CATEGORY &&
        channel.parentId === category.id
    )

    let targets: DiscordChannel[]
    if (payload.target === 'channel') {
      const wanted = normalizeChannelName(payload.channelName)
      targets = children.filter(
        (channel) => normalizeChannelName(channel.name) === wanted
      )
      if (targets.length > 1) {
        throw refusal(
          `stopped: the category "${categoryName}" has ${targets.length} channels named "${payload.channelName}", so which one is meant is uncertain`
        )
      }
      if (targets.length === 0) return { ...report, notFound: true }
    } else {
      targets = [...children, category]
    }

    let waitBudgetMs = deps.rateLimitBudgetMs ?? DEFAULT_RATE_LIMIT_BUDGET_MS
    const minWaitMs = deps.rateLimitMinWaitMs ?? DEFAULT_RATE_LIMIT_MIN_WAIT_MS
    for (const target of targets) {
      for (;;) {
        // As late as it can be, and again after any wait.
        requireStillUnwanted()
        try {
          await deps.discordRestClient.deleteGuildChannel(
            deps.botToken,
            target.id
          )
          break
        } catch (error) {
          const waitMs =
            error instanceof DiscordRequestError && error.status === 429
              ? error.retryAfterMs === undefined
                ? undefined
                : Math.max(error.retryAfterMs, minWaitMs)
              : undefined
          if (waitMs !== undefined && waitMs <= waitBudgetMs) {
            waitBudgetMs -= waitMs
            await new Promise((resolve) => setTimeout(resolve, waitMs))
            continue
          }
          const soFar =
            payload.target === 'category'
              ? ` (${report.deletedChannelCount} channels deleted by this attempt${context.attempts > 1 ? '; earlier attempts may have deleted others' : ''})`
              : ''
          throw deletionFailure(
            `discordServers.delete: could not finish deleting ${what}${soFar}`,
            error
          )
        }
      }
      if (target !== category) report.deletedChannelCount += 1
    }

    context.logger.info(
      {
        jobId: context.jobId,
        target: payload.target,
        deletedChannelCount: report.deletedChannelCount,
      },
      'apps/worker: deleted from Discord'
    )
    return report
  }
}
