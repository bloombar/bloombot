/**
 * SRV-17: when a course's admins or students role has been changed, the sync
 * gives the new role the access the old one has on the course's categories and
 * channels, then removes the old role's access there. There may be several old
 * ones: a change not yet applied, or only partly, is remembered through later
 * changes (`repos/courses.ts#pendingRole`).
 *
 *  - The scaffold, which runs first, has recorded the new role as used
 *    (`role-changes.ts`), so a later change moves what this one gave it.
 *  - Only those roles' own overwrites on those channels are touched: never
 *    `@everyone`, a member, the bot or another role, and no role is deleted,
 *    renamed or given to anyone.
 *  - The new role is granted first and the old overwrite removed only once
 *    that succeeded, so neither role is ever left without the access.
 *  - A finished channel no longer holds the old role, so a retry carries on
 *    where it stopped.
 *  - A category another course also lists is left alone, as is another
 *    course's student channel.
 *  - The new students role is never let into a channel listed as admins-only:
 *    an old students role may be a staff role, named there by mistake.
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
  overwriteAllowsView,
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
  /**
   * Whether the server's channels were searched for an old role. Only those the
   * bot can see are listed, so any others were neither changed nor counted.
   */
  checked: boolean
  /** Recorded student channels not listed: deleted, or hidden from the bot. */
  unreachableChannels: number
  /**
   * Listed admins-only channels left unchanged for the students role, because
   * an old students role can view there and may be a staff role.
   */
  adminsOnlyChannels: number
  /** Categories left unchanged for the students role for the same reason. */
  adminsOnlyCategories: string[]
}

interface RoleChange {
  role: CourseRole
  /** The earlier names, earliest remembered first. */
  pending: string[]
  current: string | null
}

type Course = ScaffoldRun['course']

function pendingChanges(course: Course): RoleChange[] {
  const changes: RoleChange[] = []
  if (course.pendingAdminsRoles?.length) {
    changes.push({
      role: 'admins',
      pending: course.pendingAdminsRoles,
      current: course.adminsRole,
    })
  }
  if (course.pendingStudentsRoles?.length) {
    changes.push({
      role: 'students',
      pending: course.pendingStudentsRoles,
      current: course.studentsRole,
    })
  }
  return changes
}

/** Whether a changed role waits for a sync. */
export function hasPendingRole(course: Course): boolean {
  return pendingChanges(course).length > 0
}

/**
 * Refuses, for good, a changed role whose old or new name more than one of the
 * server's roles has: the first one listed may not be the one holding the
 * access, and moving the wrong one would report success and forget the change.
 * Nothing is refused when no change is pending.
 */
export function refuseAmbiguousRoles(
  course: Course,
  roles: { id: string; name: string }[]
): void {
  const names = pendingChanges(course).flatMap(({ pending, current }) =>
    current === null ? pending : [...pending, current]
  )
  const ambiguous = names.find(
    (name) => roles.filter((role) => isSameRoleName(role.name, name)).length > 1
  )
  if (ambiguous !== undefined) {
    throw Object.assign(
      new Error(
        `discordServers.sync: more than one role in the Discord server is named “${ambiguous.trim()}”, so it is not clear whose access to move. Keep the one the course’s channels use, rename or delete the other, then sync again.`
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
  // A Discord role may have changed since the caller's check.
  refuseAmbiguousRoles(course, roles)

  const report: RoleTransferReport = {
    moved: { categories: 0, channels: 0 },
    refused: { categories: 0, channels: 0 },
    skippedCategories: [],
    skippedChannels: 0,
    oldRoleMissing: [],
    newRoleMissing: [],
    stopped: false,
    pending: true,
    checked: false,
    unreachableChannels: 0,
    adminsOnlyChannels: 0,
    adminsOnlyCategories: [],
  }
  /** Changes with nothing left to do once every write below has succeeded. */
  const settled: RoleChange[] = []
  /** `from` is earliest first: where several have access, the first is copied. */
  const moves: { role: CourseRole; from: string[]; to: string }[] = []
  for (const change of changes) {
    const to = change.role === 'admins' ? run.adminsRoleId : run.studentsRoleId
    const found = change.pending.flatMap(
      (name) => resolveRoleId(roles, name) ?? []
    )
    // `@everyone` shares the guild's id and is never moved or removed.
    const from = found.filter((id) => id !== guildId && id !== to)
    if (found.length === 0) {
      report.oldRoleMissing.push(change.role)
    } else if (from.length > 0) {
      if (to === undefined) {
        report.newRoleMissing.push(change.role)
        continue
      }
      moves.push({ role: change.role, from, to })
    }
    settled.push(change)
  }

  /** SRV-19 — old roles that may still hold access after the move. */
  const leftWithAccess = new Set<string>()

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
      JSON.stringify(now.pendingAdminsRoles) !==
        JSON.stringify(course.pendingAdminsRoles) ||
      JSON.stringify(now.pendingStudentsRoles) !==
        JSON.stringify(course.pendingStudentsRoles) ||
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

  /**
   * Where moving the students role could open an admins-only channel: that
   * channel itself, or a category one takes its access from. Filled once the
   * server is read.
   */
  const keptFromStudents = new Set<string>()

  /** Every changed role's access on one category or channel. */
  const transferOne = async (target: DiscordChannel): Promise<void> => {
    const isCategory = target.type === CHANNEL_TYPE_GUILD_CATEGORY
    const overwrites = target.permissionOverwrites ?? []
    let changed = false
    let refused = false
    for (const { role, from, to } of moves) {
      const held = from.flatMap(
        (id) =>
          overwrites.find((entry) => entry.type === 0 && entry.id === id) ?? []
      )
      const [first] = held
      if (!first) continue
      // Neither granted nor removed, and not held pending: it would never end.
      if (
        role === 'students' &&
        keptFromStudents.has(target.id) &&
        held.some(overwriteAllowsView)
      ) {
        for (const old of held) leftWithAccess.add(old.id)
        if (isCategory) {
          // The course's own spelling, as for a skipped category.
          const listed = course.categories.find(
            (entry) =>
              normalizeCategoryName(entry.name) ===
              normalizeCategoryName(target.name)
          )
          report.adminsOnlyCategories.push(listed?.name ?? target.name)
        } else {
          report.adminsOnlyChannels += 1
        }
        continue
      }
      requireUnchanged()
      // The new role's own overwrite, if it has one, is left as it is.
      if (!overwrites.some((entry) => entry.id === to)) {
        const granted = await write(() =>
          deps.discordRestClient.putChannelPermissionOverwrite(
            deps.botToken,
            target.id,
            { id: to, type: 0, allow: first.allow, deny: first.deny }
          )
        )
        if (granted === 'gone') return
        if (granted === 'refused') {
          refused = true
          continue
        }
      }
      for (const old of held) {
        const removed = await write(() =>
          deps.discordRestClient.deleteChannelPermissionOverwrite(
            deps.botToken,
            target.id,
            old.id
          )
        )
        if (removed === 'refused') refused = true
        else changed = true
      }
    }
    if (refused) report.refused[isCategory ? 'categories' : 'channels'] += 1
    if (changed) {
      moved[isCategory ? 'categories' : 'channels'].add(target.id)
      countMoved()
      jobs.updateRunningJobPayload(
        organizationId,
        context.jobId,
        {
          // What else the job keeps there (SRV-18's tally) stays.
          ...(JSON.parse(
            jobs.getJob(organizationId, context.jobId, db)?.payload ?? '{}'
          ) as object),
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
        moves.some(({ from }) => entry.type === 0 && from.includes(entry.id))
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
    report.checked = true
    // Not held pending: a deleted channel would then never let it finish.
    const listedIds = new Set(guild.map((channel) => channel.id))
    report.unreachableChannels = [...recorded].filter(
      (id) => !listedIds.has(id)
    ).length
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

    /** Whether the course lists `channel` as admins-only in `category`. */
    const listedAdminsOnly = (
      category: DiscordChannel,
      channel: DiscordChannel
    ) =>
      course.categories.some(
        (listed) =>
          normalizeCategoryName(listed.name) ===
            normalizeCategoryName(category.name) &&
          listed.channels.some(
            (entry) =>
              entry.adminsOnly &&
              normalizeChannelName(entry.name) ===
                normalizeChannelName(channel.name)
          )
      )
    // Discord changes a category's synced children with it, and a channel that
    // differs now may be equal by the time the category is written, after this
    // job or an earlier one has moved the admins role on one of the two. So
    // the admins roles are left out of the comparison, as is the bot's entry,
    // which the scaffold repairs. The students roles are not: the move never
    // gives a kept channel one it lacks, and every channel beside an ordinary
    // category differs from it by exactly that.
    const settling = new Set([
      run.botUserId,
      run.adminsRoleId,
      ...(course.pendingAdminsRoles ?? []).map((name) =>
        resolveRoleId(roles, name)
      ),
    ])
    const access = (channel: DiscordChannel) =>
      (channel.permissionOverwrites ?? [])
        .filter((o) => !settling.has(o.id))
        .map((o) => `${o.id}:${o.type}:${o.allow}:${o.deny}`)
        .sort()
        .join()
    for (const category of guild) {
      if (category.type !== CHANNEL_TYPE_GUILD_CATEGORY) continue
      for (const channel of guild) {
        if (channel.parentId !== category.id) continue
        if (!listedAdminsOnly(category, channel)) continue
        keptFromStudents.add(channel.id)
        // With no overwrites of its own, or synced with its category or liable
        // to become so, a change to the category reaches it.
        if (
          !channel.permissionOverwrites?.length ||
          access(channel) === access(category)
        ) {
          keptFromStudents.add(category.id)
        }
      }
    }

    // SRV-19 — what is not searched: skipped categories, another course's
    // student channels, and anything the course does not list.
    const searched = new Set([...channels, ...categories].map(({ id }) => id))
    for (const channel of guild) {
      if (searched.has(channel.id)) continue
      for (const entry of channel.permissionOverwrites ?? []) {
        if (entry.type === 0) leftWithAccess.add(entry.id)
      }
    }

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
        const movedFrom = new Set(
          moves.find(({ role }) => role === change.role)?.from
        )
        courses.clearPendingRole(
          organizationId,
          course.id,
          change.role,
          change,
          // SRV-19 — a role still there is forgotten only if this change took
          // all its access; one renamed out of sight was never reached.
          (id) =>
            !roles.some((role) => role.id === id) ||
            (movedFrom.has(id) &&
              !leftWithAccess.has(id) &&
              report.unreachableChannels === 0),
          db
        )
      }
    }
    const now = courses.getCourse(organizationId, course.id, db)
    report.pending = Boolean(
      now?.pendingAdminsRoles ?? now?.pendingStudentsRoles
    )
  }

  return { report, finish }
}
