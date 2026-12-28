/**
 * The `discordServers.sync` job handler (SRV-14): make a saved course's
 * categories and channels and its Discord server agree.
 *
 * To Discord it is the scaffold (`runDiscordScaffold`) and then, when a role
 * was changed since the last sync, the move of that role's channel access
 * (`discord-role-transfer.ts`, SRV-17 — the one thing a sync takes away).
 * From Discord it adds nothing to the course itself: it returns what the
 * server has and the course lacks, and the panel adds that to the form for the
 * person to review and save — a listed category is one the bot answers in as
 * this course. What it does store (SRV-18) is the permissions of the
 * categories and channels already listed (`channel-permissions.ts`).
 *
 * Privacy: a student's private channel is often named after the student, so
 * such a channel is never named in the result, not even as "skipped". Nothing
 * of the scaffold's own report is passed on except counts.
 *
 * A record of who owns a channel can be gone while the channel is not (a
 * deleted course or person), so a student category is judged by its name and
 * by its other channels too (`channel-privacy.ts`). What is left out of a category the course lists
 * is reported as a number per category. In one the course lists (SRV-16):
 * - a student category (named `… STUDENTS NN`, or holding a channel with a
 *   record and not named for teams) offers nothing;
 * - a `… TEAMS NN` category offers every channel without a record, marked
 *   private when it names a person, or is admins-only beside one that does;
 * - in any other, a channel naming a person is left out, along with the
 *   admins-only ones beside it (the shape roster import gives a student whose
 *   handle did not resolve).
 * An unlisted student category, or one holding any person's channel, is left
 * out whole.
 */

import {
  courses,
  discordDeclarations,
  discordServers,
  normalizeCategoryName,
  rosterChannelAssignments,
  type schema,
} from '@bloombot/db'
import { normalizeChannelName } from '@bloombot/discord-rest'
import type { JobContext, JobHandler } from '@bloombot/jobs'

import { permissionReading } from './channel-permissions.js'
import { namesAPerson, readCategory } from './channel-privacy.js'
import { reconcileRenamedRoles, type RoleNameReport } from './role-changes.js'
import { DISCORD_DELETE_JOB_KIND } from './discord-delete.js'
import {
  hasPendingRole,
  refuseAmbiguousRoles,
  transferRoleAccess,
  type RoleTransferReport,
} from './discord-role-transfer.js'
import {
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
  /** SRV-18 — stored when the person saves the row. */
  permissions?: schema.StoredPermissions
}

/** SRV-16 — how many channels of one listed category were left out. Never their names. */
export interface NotListed {
  /** The course's own spelling. */
  category: string
  count: number
}

/** A category to add, or new channels for one the course already lists (under the course's own spelling). */
export interface ImportableCategory {
  name: string
  channels: ImportableChannel[]
  /** SRV-18 — only for a category the course does not list yet. */
  permissions?: schema.StoredPermissions
}

export interface DiscordSyncReport extends RoleNameReport {
  courseId: string
  /** The server read, so the panel can tell it is still the course's. */
  guildId: string
  /** What this run created on Discord — counts only. */
  created: { categories: number; channels: number }
  /** What Discord has that the course does not list. Nothing here is stored. */
  categories: ImportableCategory[]
  /**
   * SRV-16 — channels to list as private, by listed category. Kept apart from
   * `categories` so that a panel from before this, which would save whatever it
   * read there as ordinary channels, sees none of them.
   */
  privateChannels: ImportableCategory[]
  /** Channels of listed categories that were left out, counted per category. */
  notListed: NotListed[]
  /** SRV-18 — as the scaffold's: recorded ALLOWs the bot could not set. */
  leftOutAllows?: ScaffoldReport['leftOutAllows']
  unnamedRoleDenies?: number
  closedInCategory?: number
  /** Role names the course has that this run could not resolve or create. */
  unresolvedRoles?: string[]
  /** SRV-18 — places whose permissions could not be read in full. */
  partlyRead?: number
  /** SRV-17 — what was done about a changed role. Absent when none was pending. */
  roleTransfer?: RoleTransferReport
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

export function createDiscordSyncHandler(
  deps: DiscordScaffoldHandlerDependencies & {
    /** SRV-17 — bounds the rate-limit waiting while moving a role's access. */
    rateLimitBudgetMs?: number
    /** Test-only override. */
    rateLimitMinWaitMs?: number
  }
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
    const serverId = resolution?.ok ? resolution.binding?.serverId : undefined
    refuseDuringDeletion(serverId)
    // SRV-17 — still before anything is created.
    let roleNames: RoleNameReport = {}
    if (before && serverId && hasPendingRole(before)) {
      const ids = courses.getRoleIds(organizationId, before.id, db)
      const roles = await deps.discordRestClient.listGuildRoles(
        deps.botToken,
        serverId
      )
      // SRV-19 — first, so that the check is of the names now in force.
      const reconciled = reconcileRenamedRoles(
        before,
        ids,
        roles,
        context,
        DISCORD_SYNC_JOB_KIND
      )
      roleNames = reconciled.report
      refuseAmbiguousRoles(reconciled.course, roles)
    }

    const run = await runDiscordScaffold(deps, payload, context, roleNames)
    const { report, course, guildId, botUserId, studentsRoleId } = run

    // SRV-17 — before the server is read again, so that what is imported
    // reflects the access as it now is.
    const transfer = await transferRoleAccess(deps, run, rawPayload, context)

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

    // SRV-18 — what is seen of permissions, to store and to return.
    const permissions = permissionReading(run)

    const categories: ImportableCategory[] = []
    const notListed: NotListed[] = []
    const privateChannels: ImportableCategory[] = []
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

      const children = guild.filter((entry) => entry.parentId === category.id)
      if (listed) permissions.listed(listed, category, children)
      const reading = readCategory({
        category,
        children,
        assigned,
        studentsRoleId,
        formerStudentsRoleIds: run.formerStudentsRoleIds,
        guildId,
        botUserId,
      })
      if (
        !listed &&
        // Roster import's own categories, and any with a channel on record or
        // naming a person.
        (reading.studentNamed ||
          reading.recorded ||
          reading.holdsNamed ||
          namesAPerson(category.permissionOverwrites ?? [], botUserId) ||
          // Only voice, forum and the like: nothing a course could list.
          (children.length > 0 &&
            !children.some((entry) =>
              IMPORTABLE_CHANNEL_TYPES.has(entry.type)
            )))
      ) {
        continue
      }
      const seenChannels = new Set<string>([
        PLACEHOLDER_CHANNEL_NAME,
        ...(listed?.channels.map((entry) => normalizeChannelName(entry.name)) ??
          []),
      ])
      const channels: ImportableChannel[] = []
      const secret: ImportableChannel[] = []
      let leftOut = 0
      for (const channel of children) {
        if (!IMPORTABLE_CHANNEL_TYPES.has(channel.type)) continue
        const name = normalizeChannelName(channel.name)
        if (seenChannels.has(name)) continue
        // An unlisted category reaching here names nobody, so all is ordinary.
        const privacy = reading.classify(channel)
        if (privacy === 'withheld') {
          leftOut += 1
          continue
        }
        seenChannels.add(name)
        const adminsOnly = reading.adminsOnly(channel)
        const seen =
          privacy === 'private'
            ? undefined
            : permissions.observe(channel, category, adminsOnly)
        ;(privacy === 'private' ? secret : channels).push({
          name: channel.name,
          adminsOnly,
          ...(seen ? { permissions: seen.permissions } : {}),
        })
      }

      if (listed && leftOut > 0) {
        notListed.push({ category: listed.name, count: leftOut })
      }
      if (listed && secret.length > 0) {
        privateChannels.push({ name: listed.name, channels: secret })
      }
      if (listed && channels.length === 0) continue
      const own = listed ? undefined : permissions.observe(category)
      categories.push({
        name: listed?.name ?? category.name,
        channels,
        ...(own ? { permissions: own.permissions } : {}),
      })
    }

    // SRV-18 — after the role transfer, from the server as read again.
    const partlyRead = permissions.store(organizationId, db)

    // Last, so that a retry of anything above still knows there was a change.
    transfer?.finish()

    return {
      courseId: course.id,
      guildId,
      created: countCreated(report),
      ...(report.renamedRoles ? { renamedRoles: report.renamedRoles } : {}),
      ...(report.keptRoleNames ? { keptRoleNames: report.keptRoleNames } : {}),
      ...(report.leftOutAllows ? { leftOutAllows: report.leftOutAllows } : {}),
      ...(report.unnamedRoleDenies
        ? { unnamedRoleDenies: report.unnamedRoleDenies }
        : {}),
      ...(report.closedInCategory
        ? { closedInCategory: report.closedInCategory }
        : {}),
      ...(report.unresolvedRoles.length > 0
        ? { unresolvedRoles: report.unresolvedRoles.map((entry) => entry.role) }
        : {}),
      ...(partlyRead > 0 ? { partlyRead } : {}),
      categories,
      privateChannels,
      notListed,
      ...(transfer ? { roleTransfer: transfer.report } : {}),
    }
  }
}
