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
 *
 * A record of who owns a channel can be gone while the channel is not (a
 * deleted course or person), so a student category is judged by its name and
 * by its other channels too. What is left out of a category the course lists
 * is reported as a number per category. In one the course lists (SRV-16):
 * - a student category (named `… STUDENTS NN`, or holding a channel with a
 *   record and not named for teams) offers nothing;
 * - a `… TEAMS NN` category offers every channel without a record, marked
 *   private when it names a person, or is admins-only beside one that does;
 * - in any other, a channel naming two or more people is offered as private;
 *   one naming a single person, and the admins-only ones beside a channel that
 *   names anyone (the shape roster import gives a student whose handle did not
 *   resolve), are left out.
 * An unlisted student category, or one holding any person's channel, is left
 * out whole.
 */

import {
  courses,
  discordDeclarations,
  discordServers,
  normalizeCategoryName,
  rosterChannelAssignments,
} from '@bloombot/db'
import {
  normalizeChannelName,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
} from '@bloombot/discord-rest'
import type { JobContext, JobHandler } from '@bloombot/jobs'

import { DISCORD_DELETE_JOB_KIND } from './discord-delete.js'
import {
  channelIsAdminsOnly,
  parsePayload,
  runDiscordScaffold,
  type DiscordScaffoldHandlerDependencies,
  type ScaffoldReport,
} from './discord-scaffold.js'
import {
  studentCategoryNumber,
  teamCategoryNumber,
} from './student-categories.js'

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
  /** SRV-16 — present, and true, for a channel to be listed as private. */
  private?: true
}

/** SRV-16 — how many channels of one listed category were left out. Never their names. */
export interface NotListed {
  /** The course's own spelling. */
  category: string
  count: number
  /** `student`: known or presumed to be students' own. `private`: restricted to a person. */
  kind: 'student' | 'private'
}

/** A category to add, or new channels for one the course already lists (under the course's own spelling). */
export interface ImportableCategory {
  name: string
  channels: ImportableChannel[]
}

export interface DiscordSyncReport {
  courseId: string
  /** The server read, so the panel can tell it is still the course's. */
  guildId: string
  /** What this run created on Discord — counts only. */
  created: { categories: number; channels: number }
  /** What Discord has that the course does not list. Nothing here is stored. */
  categories: ImportableCategory[]
  /** Channels of listed categories that were left out, counted per category. */
  notListed: NotListed[]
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

/** The people (`type: 1` overwrites) named, other than the bot. */
function peopleNamed(
  overwrites: DiscordPermissionOverwrite[],
  botUserId: string
): number {
  return new Set(
    overwrites
      .filter((entry) => entry.type === 1 && entry.id !== botUserId)
      .map((entry) => entry.id)
  ).size
}

export function createDiscordSyncHandler(
  deps: DiscordScaffoldHandlerDependencies
): JobHandler {
  return async (
    rawPayload: unknown,
    context: JobContext
  ): Promise<DiscordSyncReport> => {
    const { organizationId, db } = context
    const payload = parsePayload(rawPayload)

    // Fails for good rather than retrying: the one worker runs one job at a
    // time, so waiting here would stop the deletion itself, and a retry could
    // meet it again. The person syncs again once it has finished.
    const refuseDuringDeletion = (guildId: string | undefined) => {
      if (
        discordDeclarations.hasUnfinishedDiscordDeletion(
          organizationId,
          DISCORD_DELETE_JOB_KIND,
          { courseId: payload.courseId, guildId },
          db
        )
      ) {
        throw Object.assign(
          new Error(
            'discordServers.sync: a deletion from Discord is still in progress. Sync again once it has finished.'
          ),
          { permanent: true }
        )
      }
    }
    // Before anything is created: the course's own deletions, and those aimed
    // at its server.
    const before = courses.getCourse(organizationId, payload.courseId, db)
    const resolution =
      before &&
      discordServers.resolveCourseDiscordServer(
        organizationId,
        before.discordServerId,
        db
      )
    refuseDuringDeletion(
      resolution?.ok ? resolution.binding?.serverId : undefined
    )

    const { report, course, guildId, botUserId, studentsRoleId } =
      await runDiscordScaffold(deps, payload, context)

    // Read again, so what this run just created is judged as it now is.
    const guild = await deps.discordRestClient.listGuildChannels(
      deps.botToken,
      guildId
    )
    const assigned = new Set(
      rosterChannelAssignments.listAssignedDiscordChannelIds(organizationId, db)
    )
    // Again, before reporting: one may have been asked for meanwhile.
    refuseDuringDeletion(guildId)

    const categories: ImportableCategory[] = []
    const notListed: NotListed[] = []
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
      const peopleIn = (channel: DiscordChannel): number => {
        const own = channel.permissionOverwrites ?? []
        return peopleNamed(own.length > 0 ? own : categoryOverwrites, botUserId)
      }

      const children = guild.filter((entry) => entry.parentId === category.id)
      // Roster import's own categories, and any with a channel on record: a
      // channel there with no record left may still be named after a student.
      // A category named for teams is not one just for holding a record.
      const studentNamed = studentCategoryNumber(category.name) !== undefined
      const teamNamed = teamCategoryNumber(category.name) !== undefined
      const recorded = children.some((entry) => assigned.has(entry.id))
      const holdsNamed = children.some((entry) => peopleIn(entry) > 0)
      if (
        !listed &&
        (studentNamed ||
          recorded ||
          holdsNamed ||
          peopleNamed(categoryOverwrites, botUserId) > 0 ||
          // Only voice, forum and the like: nothing a course could list.
          (children.length > 0 &&
            !children.some((entry) =>
              IMPORTABLE_CHANNEL_TYPES.has(entry.type)
            )))
      ) {
        continue
      }
      const studentCategory = studentNamed || (recorded && !teamNamed)
      const seenChannels = new Set<string>([
        PLACEHOLDER_CHANNEL_NAME,
        ...(listed?.channels.map((entry) => normalizeChannelName(entry.name)) ??
          []),
      ])
      const channels: ImportableChannel[] = []
      let leftOut = 0
      for (const channel of children) {
        if (!IMPORTABLE_CHANNEL_TYPES.has(channel.type)) continue
        const name = normalizeChannelName(channel.name)
        if (seenChannels.has(name)) continue
        const adminsOnly = channelIsAdminsOnly(
          channel.permissionOverwrites ?? [],
          categoryOverwrites,
          studentsRoleId,
          guildId
        )
        // SRV-16. An unlisted category reaching here names nobody, so none of
        // this applies to it.
        let isPrivate = false
        if (listed) {
          const people = peopleIn(channel)
          if (studentCategory) {
            leftOut += 1
            continue
          }
          if (teamNamed) {
            // On record as one student's own.
            if (assigned.has(channel.id)) {
              leftOut += 1
              continue
            }
            isPrivate = people > 0 || (adminsOnly && holdsNamed)
          } else if (people >= 2) {
            isPrivate = true
          } else if (holdsNamed && (people === 1 || adminsOnly)) {
            // May be a student's own; beside a person's channel, an
            // admins-only one may be a student's who was never resolved.
            leftOut += 1
            continue
          }
        }
        seenChannels.add(name)
        channels.push({
          name: channel.name,
          adminsOnly,
          ...(isPrivate ? { private: true as const } : {}),
        })
      }

      if (listed && leftOut > 0) {
        notListed.push({
          category: listed.name,
          count: leftOut,
          kind: studentCategory || teamNamed ? 'student' : 'private',
        })
      }
      if (listed && channels.length === 0) continue
      categories.push({ name: listed?.name ?? category.name, channels })
    }

    return {
      courseId: course.id,
      guildId,
      created: countCreated(report),
      categories,
      notListed,
    }
  }
}
