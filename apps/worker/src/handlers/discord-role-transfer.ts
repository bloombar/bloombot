/**
 * SRV-17: when a course's admins or students role has been changed, the sync
 * gives the new role the access the old one has on the course's categories and
 * channels, then removes the old role's access there.
 *
 *  - Only the two roles' own overwrites on those channels are touched: never
 *    `@everyone`, a member, the bot or another role, and no role is deleted,
 *    renamed or given to anyone.
 *  - The new role is granted first and the old overwrite removed only once
 *    that succeeded, so neither role is ever left without the access.
 *  - A finished channel no longer holds the old role, so a retry carries on
 *    where it stopped.
 *  - A category another course also lists is left alone, as is another
 *    course's student channel.
 *
 * The report and any error carry counts and the course's own category names,
 * never a channel's name: it may be a student's.
 */

import {
  courses,
  discordDeclarations,
  discordServers,
  isSameRoleName,
  jobs,
  normalizeCategoryName,
  rosterChannelAssignments,
} from '@bloombot/db'
import {
  describeDiscordError,
  DiscordRequestError,
  normalizeChannelName,
  type DiscordChannel,
} from '@bloombot/discord-rest'
import type { JobContext } from '@bloombot/jobs'

import {
  resolveRoleId,
  type DiscordScaffoldHandlerDependencies,
  type ScaffoldRun,
} from './discord-scaffold.js'

const CHANNEL_TYPE_GUILD_CATEGORY = 4
/** Discord's error code for a channel that is no longer there. */
const UNKNOWN_CHANNEL_CODE = 10003

/** The most one attempt spends waiting out rate limits — well inside the handler timeout. */
const DEFAULT_RATE_LIMIT_BUDGET_MS = 60_000
/** As `discord-delete.ts`: a `retry_after` of 0 must not loop without pause or end. */
const DEFAULT_RATE_LIMIT_MIN_WAIT_MS = 1_000

export type CourseRole = 'admins' | 'students'

export interface RoleTransferDependencies extends DiscordScaffoldHandlerDependencies {
  rateLimitBudgetMs?: number
  rateLimitMinWaitMs?: number
}

export interface PlaceCounts {
  categories: number
  channels: number
}

export interface RoleTransferReport {
  /** Where the new role now has the old one's access, earlier attempts of this job included. */
  moved: PlaceCounts
  /** Where Discord refused the change. */
  refused: PlaceCounts
  /** Listed categories left alone because another course lists them too. */
  skippedCategories: string[]
  /** Channels left alone because they are another course's student channels. */
  skippedChannels: number
  /** Roles whose old name matches no role in the server: nothing to move. */
  oldRoleMissing: CourseRole[]
  /** Roles with no new role to move to, so nothing was removed. */
  newRoleMissing: CourseRole[]
  /** A role or the server was changed while this ran, so it stopped. */
  stopped: boolean
  /** A role change is still waiting for a sync. */
  pending: boolean
}

interface RoleChange {
  role: CourseRole
  pending: string
  current: string | null
}

type Course = ScaffoldRun['course']

function pendingChanges(course: Course): RoleChange[] {
  const changes: RoleChange[] = []
  if (course.pendingAdminsRole !== null) {
    changes.push({
      role: 'admins',
      pending: course.pendingAdminsRole,
      current: course.adminsRole,
    })
  }
  if (course.pendingStudentsRole !== null) {
    changes.push({
      role: 'students',
      pending: course.pendingStudentsRole,
      current: course.studentsRole,
    })
  }
  return changes
}

/**
 * Refuses, for good, a change in which one role's old name is the course's
 * other role (swapped names, or the students' old role made the admins'):
 * moving it would take from one group what it should have, or hand it to the
 * other. Two roles that shared their old name are refused too.
 */
export function refuseSwappedRoles(course: Course): void {
  const { pendingAdminsRole, pendingStudentsRole } = course
  const same = (a: string | null, b: string | null) =>
    a !== null && b !== null && isSameRoleName(a, b)
  if (
    same(pendingAdminsRole, course.studentsRole) ||
    same(pendingStudentsRole, course.adminsRole) ||
    same(pendingAdminsRole, pendingStudentsRole)
  ) {
    throw Object.assign(
      new Error(
        'discordServers.sync: the old name of one role is now used by the other, so their access cannot be moved safely. Change the roles back and save, then change one role at a time and sync in between.'
      ),
      { permanent: true }
    )
  }
}

/** The ids an earlier attempt of this job already moved, kept in its payload. */
function movedEarlier(rawPayload: unknown): {
  categories: Set<string>
  channels: Set<string>
} {
  const moved = (rawPayload as { moved?: Record<string, unknown> } | null)
    ?.moved
  const ids = (value: unknown) =>
    new Set(
      Array.isArray(value)
        ? value.filter((id): id is string => typeof id === 'string')
        : []
    )
  return {
    categories: ids(moved?.['categories']),
    channels: ids(moved?.['channels']),
  }
}

/** Thrown inside the loop when a save has overtaken the job. */
class Overtaken extends Error {}

/**
 * Moves the access of every changed role. `undefined` when no change is
 * pending. `finish` forgets the changes that are fully applied; the caller
 * calls it once nothing that follows can still fail.
 */
export async function transferRoleAccess(
  deps: RoleTransferDependencies,
  run: ScaffoldRun,
  rawPayload: unknown,
  context: JobContext
): Promise<{ report: RoleTransferReport; finish: () => void } | undefined> {
  const { course, guildId, roles } = run
  const { organizationId, db } = context
  const changes = pendingChanges(course)
  if (changes.length === 0) return undefined
  // A save may have landed between the caller's check and the scaffold's read.
  refuseSwappedRoles(course)

  const report: RoleTransferReport = {
    moved: { categories: 0, channels: 0 },
    refused: { categories: 0, channels: 0 },
    skippedCategories: [],
    skippedChannels: 0,
    oldRoleMissing: [],
    newRoleMissing: [],
    stopped: false,
    pending: true,
  }
  /** Changes with nothing left to do once every write below has succeeded. */
  const settled: RoleChange[] = []
  const moves: { from: string; to: string }[] = []
  for (const change of changes) {
    const from = resolveRoleId(roles, change.pending)
    const to = change.role === 'admins' ? run.adminsRoleId : run.studentsRoleId
    // `@everyone` shares the guild's id and is never moved or removed.
    if (from === undefined || from === guildId) {
      report.oldRoleMissing.push(change.role)
    } else if (to === undefined) {
      report.newRoleMissing.push(change.role)
      continue
    } else if (from !== to) {
      moves.push({ from, to })
    }
    settled.push(change)
  }

  const moved = movedEarlier(rawPayload)
  const countMoved = () => {
    report.moved = {
      categories: moved.categories.size,
      channels: moved.channels.size,
    }
  }
  countMoved()

  // The course and server this job read; a save since then stops it.
  const requireUnchanged = () => {
    const now = courses.getCourse(organizationId, course.id, db)
    if (
      !now ||
      !now.discordEnabled ||
      now.discordServerId !== course.discordServerId ||
      now.adminsRole !== course.adminsRole ||
      now.studentsRole !== course.studentsRole ||
      now.pendingAdminsRole !== course.pendingAdminsRole ||
      now.pendingStudentsRole !== course.pendingStudentsRole ||
      !discordServers.getActiveDiscordServerBinding(organizationId, guildId, db)
    ) {
      throw new Overtaken()
    }
  }

  let waitBudgetMs = deps.rateLimitBudgetMs ?? DEFAULT_RATE_LIMIT_BUDGET_MS
  const minWaitMs = deps.rateLimitMinWaitMs ?? DEFAULT_RATE_LIMIT_MIN_WAIT_MS
  /**
   * One write, waiting out rate limits. A refusal no retry can change is
   * returned, so the other channels still get theirs; anything else is left
   * to the job's ordinary retry.
   */
  const write = async (
    call: () => Promise<void>
  ): Promise<'done' | 'gone' | 'refused'> => {
    for (;;) {
      requireUnchanged()
      try {
        await call()
        return 'done'
      } catch (error) {
        if (!(error instanceof DiscordRequestError)) throw error
        if (error.status === 429 && error.retryAfterMs !== undefined) {
          const waitMs = Math.max(error.retryAfterMs, minWaitMs)
          if (waitMs <= waitBudgetMs) {
            waitBudgetMs -= waitMs
            await new Promise((resolve) => setTimeout(resolve, waitMs))
            continue
          }
        }
        const code = (error.body as { code?: unknown } | null)?.code
        if (code === UNKNOWN_CHANNEL_CODE) return 'gone'
        // A rejected token fails every channel alike; the job should say so.
        if (error.permanent && error.status !== 401) return 'refused'
        throw Object.assign(
          new Error(
            `discordServers.sync: could not finish moving access to the new role. ${describeDiscordError(error)}`,
            { cause: error }
          ),
          { permanent: error.permanent }
        )
      }
    }
  }

  /** Every changed role's access on one category or channel. */
  const transferOne = async (target: DiscordChannel): Promise<void> => {
    const isCategory = target.type === CHANNEL_TYPE_GUILD_CATEGORY
    const overwrites = target.permissionOverwrites ?? []
    let changed = false
    let refused = false
    for (const { from, to } of moves) {
      const old = overwrites.find(
        (entry) => entry.type === 0 && entry.id === from
      )
      if (!old) continue
      // The new role's own overwrite, if it has one, is left as it is.
      if (!overwrites.some((entry) => entry.id === to)) {
        const granted = await write(() =>
          deps.discordRestClient.putChannelPermissionOverwrite(
            deps.botToken,
            target.id,
            { id: to, type: 0, allow: old.allow, deny: old.deny }
          )
        )
        if (granted === 'gone') return
        if (granted === 'refused') {
          refused = true
          continue
        }
      }
      const removed = await write(() =>
        deps.discordRestClient.deleteChannelPermissionOverwrite(
          deps.botToken,
          target.id,
          from
        )
      )
      if (removed === 'refused') refused = true
      else changed = true
    }
    if (refused) report.refused[isCategory ? 'categories' : 'channels'] += 1
    if (changed) {
      moved[isCategory ? 'categories' : 'channels'].add(target.id)
      countMoved()
      jobs.updateRunningJobPayload(
        organizationId,
        context.jobId,
        {
          courseId: course.id,
          moved: {
            categories: [...moved.categories],
            channels: [...moved.channels],
          },
        },
        db
      )
    }
  }

  if (moves.length > 0) {
    const guild = await deps.discordRestClient.listGuildChannels(
      deps.botToken,
      guildId
    )
    const holdsOldRole = (channel: DiscordChannel) =>
      (channel.permissionOverwrites ?? []).some((entry) =>
        moves.some(({ from }) => entry.type === 0 && entry.id === from)
      )

    // A listed name covers every category of that name, as routing does.
    const eligible = new Set<string>()
    for (const listed of course.categories) {
      const shared = discordDeclarations.findDiscordDeclaration(
        organizationId,
        {
          guildId,
          categoryName: listed.name,
          excludeCourseId: course.id,
        },
        normalizeChannelName,
        db
      )
      if (shared) {
        report.skippedCategories.push(listed.name)
        continue
      }
      eligible.add(normalizeCategoryName(listed.name))
    }
    const categories = guild.filter(
      (channel) =>
        channel.type === CHANNEL_TYPE_GUILD_CATEGORY &&
        eligible.has(normalizeCategoryName(channel.name))
    )
    const categoryIds = new Set(categories.map((category) => category.id))
    const recorded = new Set(
      rosterChannelAssignments.listCourseAssignedChannelIds(
        organizationId,
        course.id,
        db
      )
    )
    const channels = guild.filter((channel) => {
      if (channel.type === CHANNEL_TYPE_GUILD_CATEGORY) return false
      if (recorded.has(channel.id)) return true
      if (!channel.parentId || !categoryIds.has(channel.parentId)) return false
      if (
        rosterChannelAssignments.findOtherCourseOwningChannel(
          organizationId,
          [channel.id],
          course.id,
          db
        ) === undefined
      ) {
        return true
      }
      if (holdsOldRole(channel)) report.skippedChannels += 1
      return false
    })

    try {
      // Categories last: Discord carries a category's change into the channels
      // still synced with it, which would hide what each one had.
      for (const target of [...channels, ...categories]) {
        await transferOne(target)
      }
      requireUnchanged()
    } catch (error) {
      if (!(error instanceof Overtaken)) throw error
      report.stopped = true
    }
  }

  context.logger.info(
    {
      jobId: context.jobId,
      moved: report.moved,
      refused: report.refused,
      stopped: report.stopped,
    },
    'apps/worker: moved access to a changed role'
  )

  const finish = () => {
    const complete =
      !report.stopped &&
      report.refused.categories + report.refused.channels === 0
    if (complete) {
      for (const change of settled) {
        courses.clearPendingRole(
          organizationId,
          course.id,
          change.role,
          change,
          db
        )
      }
    }
    const now = courses.getCourse(organizationId, course.id, db)
    report.pending = Boolean(
      now &&
      (now.pendingAdminsRole !== null || now.pendingStudentsRole !== null)
    )
  }

  return { report, finish }
}
