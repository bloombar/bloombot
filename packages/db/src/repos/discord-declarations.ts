/**
 * SRV-13: whether some course still needs a Discord category or channel that
 * is about to be deleted. One implementation for both places that ask:
 * `@bloombot/actions`' delete actions, before they change anything, and
 * `apps/worker`'s deletion handler, immediately before every deletion (the
 * name may have been declared again since the job was queued).
 *
 * The channel-name normalizer is passed in: it is Discord's own slugging rule
 * (`@bloombot/discord-rest`'s `normalizeChannelName`), and this package does
 * not depend on that one.
 */

import { normalizeCategoryName } from '../category-name.js'
import type { Executor } from '../client.js'
import { isSameRemovalTarget, type RemovalTarget } from '../removal-target.js'
import { getCourse, listCourses } from './courses.js'
import { listUnfinishedJobsOfKind } from './jobs.js'
import { resolveCourseDiscordServer } from './discord-servers.js'

/** SRV-4: a category declared with no channels (or only private ones, SRV-16) still has one, `temp`, in Discord. */
const PLACEHOLDER_CHANNEL_NAME = 'temp'

export interface DeclarationTarget {
  guildId: string
  categoryName: string
  /** Present to ask about one channel; absent to ask about the category. */
  channelName?: string
  /** The category row being deleted, which must not count against itself. */
  excludeCategoryId?: string
  /** Likewise the channel row being deleted. */
  excludeChannelId?: string
  /** SRV-15: the course being deleted, whose categories all go with it. */
  excludeCourseId?: string
}

export interface Declaration {
  courseTitle: string
  /** `true` when the course uses Discord but its server cannot be told — it might be this one, so it counts. */
  uncertainServer: boolean
}

/**
 * The first course — enabled or not, including the one being edited — that
 * declares `target` in the server `target.guildId`, or `undefined`.
 * Soft-deleted courses and courses with Discord turned off do not count.
 */
export function findDiscordDeclaration(
  organizationId: string,
  target: DeclarationTarget,
  normalizeChannel: (name: string) => string,
  db: Executor
): Declaration | undefined {
  const wantedCategory = normalizeCategoryName(target.categoryName)
  const wantedChannel =
    target.channelName === undefined
      ? undefined
      : normalizeChannel(target.channelName)

  for (const row of listCourses(organizationId, db)) {
    if (!row.discordEnabled || row.id === target.excludeCourseId) continue
    const resolution = resolveCourseDiscordServer(
      organizationId,
      row.discordServerId,
      db
    )
    const uncertainServer = !resolution.ok && resolution.reason === 'ambiguous'
    const usesGuild =
      resolution.ok && resolution.binding?.serverId === target.guildId
    if (!uncertainServer && !usesGuild) continue

    const categories = getCourse(organizationId, row.id, db)?.categories ?? []
    const declares = categories.some((category) => {
      if (
        category.id === target.excludeCategoryId ||
        normalizeCategoryName(category.name) !== wantedCategory
      ) {
        return false
      }
      if (wantedChannel === undefined) return true
      // Judged as the category will be once the excluded row has gone: left
      // with no channels, it declares the placeholder.
      const channels = category.channels.filter(
        (channel) => channel.id !== target.excludeChannelId
      )
      // SRV-16 — private channels are never created, so a category listing
      // only those may hold the placeholder too.
      const names = channels.map((channel) => channel.name)
      if (channels.every((channel) => channel.private)) {
        names.push(PLACEHOLDER_CHANNEL_NAME)
      }
      return names.some((name) => normalizeChannel(name) === wantedChannel)
    })
    if (declares) return { courseTitle: row.title, uncertainServer }
  }
  return undefined
}

/**
 * SRV-14: whether a Discord deletion (SRV-13) asked for by this course, or
 * aimed at the server it uses, has yet to finish. Until it has, the server
 * still shows what is about to go, so a sync must not read it. The job kind is
 * passed in by the caller, which owns that literal.
 */
export function hasUnfinishedDiscordDeletion(
  organizationId: string,
  deletionJobKind: string,
  target: { courseId: string; guildId: string | undefined },
  db: Executor
): boolean {
  return listUnfinishedJobsOfKind(organizationId, deletionJobKind, db).some(
    (job) => {
      const payload = JSON.parse(job.payload ?? '{}') as {
        courseId?: string
        guildId?: string
      }
      return (
        payload.courseId === target.courseId ||
        (target.guildId !== undefined && payload.guildId === target.guildId)
      )
    }
  )
}

/**
 * SRV-13: whether an unfinished deletion already covers `target` in this
 * server: the same channel or category, or a channel's whole category. A second
 * one could delete whatever takes the name after the first. The job kind is
 * passed in by the caller.
 */
export function hasUnfinishedDeletionOf(
  organizationId: string,
  deletionJobKind: string,
  target: RemovalTarget & { guildId: string },
  db: Executor
): boolean {
  return listUnfinishedJobsOfKind(organizationId, deletionJobKind, db).some(
    (job) => {
      const payload = JSON.parse(job.payload ?? '{}') as {
        guildId?: string
        target?: string
        categoryName?: string
        channelName?: string
      }
      const { categoryName, channelName } = payload
      if (payload.guildId !== target.guildId || categoryName === undefined) {
        return false
      }
      if (payload.target === 'category') {
        return isSameRemovalTarget(
          { categoryName },
          { categoryName: target.categoryName }
        )
      }
      return (
        payload.target === 'channel' &&
        isSameRemovalTarget({ categoryName, channelName }, target)
      )
    }
  )
}
