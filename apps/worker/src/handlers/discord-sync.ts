/**
 * The `discordServers.sync` job handler (SRV-14): make a saved course's
 * categories and channels and its Discord server agree, by adding only.
 *
 * To Discord it is exactly the scaffold (`runDiscordScaffold`). From Discord it
 * writes nothing: it returns what the server has and the course lacks, and the
 * panel adds that to the form for the person to review and save — a listed
 * category is one the bot answers in as this course.
 *
 * Privacy: a student's private channel is often named after the student, so
 * such a channel is never named in the result, not even as "skipped". Nothing
 * of the scaffold's own report is passed on except counts, because its
 * `undeclaredChannels` names guild channels.
 */

import {
  discordDeclarations,
  normalizeCategoryName,
  rosterChannelAssignments,
} from '@bloombot/db'
import {
  normalizeChannelName,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
} from '@bloombot/discord-rest'
import type { JobContext, JobHandler } from '@bloombot/jobs'

import {
  channelIsAdminsOnly,
  parsePayload,
  runDiscordScaffold,
  type DiscordScaffoldHandlerDependencies,
  type ScaffoldReport,
} from './discord-scaffold.js'

/** Matches `@bloombot/actions`' own literal (`actions/discord-servers.ts`). */
export const DISCORD_SYNC_JOB_KIND = 'discordServers.sync'

/** Discord's channel types (API v10): the category, and the two a course channel can be. */
const CHANNEL_TYPE_GUILD_CATEGORY = 4
const IMPORTABLE_CHANNEL_TYPES = new Set([0, 5]) // text, announcement

/**
 * SRV-4's placeholder. Never imported: it stays in Discord after a bare
 * category gains real channels, and importing the leftover would list it.
 */
const PLACEHOLDER_CHANNEL_NAME = 'temp'

export interface ImportableChannel {
  name: string
  adminsOnly: boolean
}

/** A category to add, or new channels for one the course already lists (under the course's own spelling). */
export interface ImportableCategory {
  name: string
  channels: ImportableChannel[]
}

export interface DiscordSyncReport {
  courseId: string
  /** What this run created on Discord — counts only. */
  created: { categories: number; channels: number }
  /** What Discord has that the course does not list. Nothing here is stored. */
  categories: ImportableCategory[]
}

function countCreated(report: ScaffoldReport): DiscordSyncReport['created'] {
  return {
    categories: report.categories.filter((entry) => entry.status === 'created')
      .length,
    channels: report.categories
      .flatMap((entry) => entry.channels)
      .filter((entry) => entry.status === 'created').length,
  }
}

/** An overwrite naming one person (`type: 1`) who is not the bot. */
function namesAPerson(
  overwrites: DiscordPermissionOverwrite[],
  botUserId: string
): boolean {
  return overwrites.some((entry) => entry.type === 1 && entry.id !== botUserId)
}

export function createDiscordSyncHandler(
  deps: DiscordScaffoldHandlerDependencies
): JobHandler {
  return async (
    rawPayload: unknown,
    context: JobContext
  ): Promise<DiscordSyncReport> => {
    const { organizationId, db } = context
    const { report, course, guildId, botUserId, studentsRoleId } =
      await runDiscordScaffold(deps, parsePayload(rawPayload), context)

    // Read again, so what this run just created is judged as it now is.
    const guild = await deps.discordRestClient.listGuildChannels(
      deps.botToken,
      guildId
    )
    const assigned = new Set(
      rosterChannelAssignments.listAssignedDiscordChannelIds(organizationId, db)
    )

    const categories: ImportableCategory[] = []
    // Only the first category of a name, as the scaffold matches: a channel
    // imported from a second one would be created again in the first.
    const seenCategories = new Set<string>()
    for (const category of guild) {
      if (category.type !== CHANNEL_TYPE_GUILD_CATEGORY) continue
      const key = normalizeCategoryName(category.name)
      if (seenCategories.has(key)) continue
      seenCategories.add(key)

      const listed = course.categories.find(
        (entry) => normalizeCategoryName(entry.name) === key
      )
      // A category another course declares in this server belongs to it.
      if (
        !listed &&
        discordDeclarations.findDiscordDeclaration(
          organizationId,
          { guildId, categoryName: category.name },
          normalizeChannelName,
          db
        )
      ) {
        continue
      }

      const categoryOverwrites = category.permissionOverwrites ?? []
      // A channel with no overwrites of its own has its category's.
      const isPersonal = (channel: DiscordChannel): boolean => {
        const own = channel.permissionOverwrites ?? []
        return (
          assigned.has(channel.id) ||
          namesAPerson(own.length > 0 ? own : categoryOverwrites, botUserId)
        )
      }

      const children = guild.filter((entry) => entry.parentId === category.id)
      const seenChannels = new Set<string>([
        PLACEHOLDER_CHANNEL_NAME,
        ...(listed?.channels.map((entry) => normalizeChannelName(entry.name)) ??
          []),
      ])
      const channels: ImportableChannel[] = []
      for (const channel of children) {
        if (!IMPORTABLE_CHANNEL_TYPES.has(channel.type)) continue
        if (isPersonal(channel)) continue
        const name = normalizeChannelName(channel.name)
        if (seenChannels.has(name)) continue
        seenChannels.add(name)
        channels.push({
          name: channel.name,
          adminsOnly: channelIsAdminsOnly(
            channel.permissionOverwrites ?? [],
            categoryOverwrites,
            studentsRoleId,
            guildId
          ),
        })
      }

      if (channels.length === 0) {
        if (listed) continue
        // A new category holding only people's channels is theirs too.
        if (
          namesAPerson(categoryOverwrites, botUserId) ||
          children.some(isPersonal)
        ) {
          continue
        }
      }
      categories.push({ name: listed?.name ?? category.name, channels })
    }

    return { courseId: course.id, created: countCreated(report), categories }
  }
}
