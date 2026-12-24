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
 *
 * Error messages reach the panel (and `jobs.get`), so they name only the
 * declared category or channel, never an undeclared child — a student
 * category's channels are named after students.
 */

import { discordServers, normalizeCategoryName } from '@bloombot/db'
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

export interface DiscordDeleteHandlerDependencies {
  discordRestClient: DiscordRestClient
  botToken: string
}

/** What a succeeded job hands back. */
export interface DiscordDeleteReport {
  courseId: string
  guildId: string
  target: 'category' | 'channel'
  /** `true` when there was nothing left to delete. */
  alreadyGone: boolean
  /** The names deleted by this attempt, in the order they were deleted. */
  deleted: string[]
}

type DeletePayload = {
  courseId: string
  guildId: string
  categoryName: string
} & ({ target: 'category' } | { target: 'channel'; channelName: string })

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
  throw new Error(
    'discordServers.delete: payload must name a target, courseId, guildId and categoryName (and channelName for a channel)'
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

    // Checked now, not only when the job was queued: a server disconnected
    // since (or one that was never this organization's) is not touched.
    if (
      !discordServers.getActiveDiscordServerBinding(
        context.organizationId,
        guildId,
        context.db
      )
    ) {
      throw new Error(
        'discordServers.delete: the Discord server is no longer connected to this organization, so nothing was deleted'
      )
    }

    const channels = await deps.discordRestClient.listGuildChannels(
      deps.botToken,
      guildId
    )
    const report: DiscordDeleteReport = {
      courseId: payload.courseId,
      guildId,
      target: payload.target,
      alreadyGone: false,
      deleted: [],
    }

    const categories = channels.filter(
      (channel) =>
        channel.type === CHANNEL_TYPE_GUILD_CATEGORY &&
        normalizeCategoryName(channel.name) ===
          normalizeCategoryName(categoryName)
    )
    if (categories.length > 1) {
      throw new Error(
        `discordServers.delete: the server has ${categories.length} categories named "${categoryName}", so nothing was deleted`
      )
    }
    const category = categories[0]
    if (!category) return { ...report, alreadyGone: true }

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
        throw new Error(
          `discordServers.delete: the category "${categoryName}" has ${targets.length} channels named "${payload.channelName}", so nothing was deleted`
        )
      }
      if (targets.length === 0) return { ...report, alreadyGone: true }
    } else {
      targets = [...children, category]
    }

    for (const target of targets) {
      try {
        await deps.discordRestClient.deleteGuildChannel(
          deps.botToken,
          target.id
        )
      } catch (error) {
        throw deletionFailure(
          payload.target === 'channel'
            ? `discordServers.delete: could not delete the channel "${payload.channelName}" in "${categoryName}"`
            : `discordServers.delete: could not finish deleting the category "${categoryName}" (${report.deleted.length} of ${targets.length} deleted)`,
          error
        )
      }
      report.deleted.push(target.name)
    }

    context.logger.info(
      {
        jobId: context.jobId,
        target: payload.target,
        deleted: report.deleted.length,
      },
      'apps/worker: deleted from Discord'
    )
    return report
  }
}
