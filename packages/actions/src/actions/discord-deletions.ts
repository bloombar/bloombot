/**
 * SRV-13: delete one category or channel from a course *and* from its Discord
 * server, when a person explicitly asks. `courseChannels.remove*`
 * (`course-channels.ts`) still edits the declaration only, and SRV-8 still
 * stops scaffolding from ever inferring a deletion.
 *
 * Each action removes the declaration and queues the Discord half in one
 * transaction, so neither is ever requested without the other. The job's
 * payload carries the names and the guild, because the rows are gone by the
 * time `apps/worker`'s `handlers/discord-delete.ts` runs.
 *
 * The caller sends what the person confirmed — the names and the server — and
 * each must still match what is stored: rows keep their ids through a rename.
 *
 * Anything uncertain is refused here, before anything changes: that mismatch,
 * a course with no Discord, no single active server, or a name some course in
 * that server still declares. The worker asks the last question again before
 * it deletes.
 *
 * SRV-15: `discordServers.deleteCourse` does the same for a whole course —
 * it soft-deletes it, queues one category deletion per listed category and,
 * if roster import made or took over student channels for it, one job for
 * those. Each of its jobs carries the deletion's timestamp, and stops once
 * that is gone.
 *
 * SRV-21: what was removed from a course earlier (`courseDiscordRemovals`)
 * can be read, deleted from Discord or forgotten, with the same checks and the
 * same queueing.
 *
 * Deliberately not exposed over MCP (`apps/mcp/src/tool-surface.ts`).
 */

import {
  courseDiscordRemovals,
  courses,
  discordDeclarations,
  discordServers,
  isSameRemovalTarget,
  jobs,
  normalizeCategoryName,
  rosterChannelAssignments,
  writeTransaction,
  type Executor,
} from '@bloombot/db'
import { normalizeChannelName } from '@bloombot/discord-rest'
import { z } from 'zod'

import { ActionConflictError, ActionRefusedError } from '../errors.js'
import type { Action } from '../types.js'
import { requireCourseDeleter } from './course-owner.js'

type ResolvedCategory = NonNullable<
  ReturnType<typeof courses.getCourseCategory>
>
type ResolvedChannel = NonNullable<ReturnType<typeof courses.getCourseChannel>>
type Course = ResolvedCategory['course']
type ResolvedCourse = NonNullable<ReturnType<typeof courses.getCourse>>

// Matched by hand with `apps/worker`'s `DISCORD_DELETE_JOB_KIND` — an app
// does not import from another app, the same convention the scaffold job's
// own kind follows (`discord-servers.ts`).
export const DISCORD_DELETE_JOB_KIND = 'discordServers.delete'
// JOB-2's bound on attempts, the same allowance a scaffold job gets.
const DELETE_MAX_ATTEMPTS = 5

/** The one connected server `course` uses right now, or why there is none to delete from. */
function resolveGuild(
  organizationId: string,
  course: Course,
  db: Executor
):
  | { ok: true; serverId: string; serverName: string | null }
  | { ok: false; reason: string } {
  const resolution = discordServers.resolveCourseDiscordServer(
    organizationId,
    course.discordServerId,
    db
  )
  if (!resolution.ok) {
    return {
      ok: false,
      reason:
        resolution.reason === 'ambiguous'
          ? 'the organization has more than one Discord server and the course does not say which one it uses'
          : 'the course’s Discord server is no longer connected',
    }
  }
  if (!resolution.binding) {
    return { ok: false, reason: 'no Discord server is connected' }
  }
  const { serverId, serverName } = resolution.binding
  return { ok: true, serverId, serverName }
}

/** The guild `course` uses right now, or a refusal saying why there is none to delete from. */
function requireGuildId(
  organizationId: string,
  course: Course,
  db: Executor
): string {
  if (!course.discordEnabled) {
    throw new ActionConflictError({
      message: `Course "${course.title}" uses no Discord, so there is nothing to delete there. Nothing was changed.`,
    })
  }
  const guild = resolveGuild(organizationId, course, db)
  if (!guild.ok) {
    throw new ActionConflictError({
      message: `Nothing was deleted: ${guild.reason}.`,
    })
  }
  return guild.serverId
}

/**
 * Refuses unless every value the person confirmed is still the stored one.
 * Compared exactly: any difference means they were shown something else.
 */
function requireConfirmed(pairs: [confirmed: string, stored: string][]): void {
  if (pairs.every(([confirmed, stored]) => confirmed === stored)) return
  throw new ActionConflictError({
    message:
      'Nothing was deleted: this course has changed since the page was loaded. Reload the page, check what is listed, and try again.',
  })
}

/** Which course still declares `target` (`findDiscordDeclaration`), in words, if any does. */
function describeDeclaration(
  organizationId: string,
  target: discordDeclarations.DeclarationTarget,
  db: Executor
): string | undefined {
  const found = discordDeclarations.findDiscordDeclaration(
    organizationId,
    target,
    normalizeChannelName,
    db
  )
  if (!found) return undefined
  const what =
    target.channelName === undefined
      ? `a category named "${target.categoryName}"`
      : `a channel named "${target.channelName}" in the category "${target.categoryName}"`
  const where = found.uncertainServer
    ? 'may use this Discord server (it does not say which of them it uses)'
    : 'uses this Discord server'
  return `course "${found.courseTitle}" ${where} and still declares ${what}`
}

/** Refuses while any course still declares `target`. */
function requireUndeclared(
  organizationId: string,
  target: discordDeclarations.DeclarationTarget,
  db: Executor
): void {
  const declared = describeDeclaration(organizationId, target, db)
  if (declared) {
    throw new ActionConflictError({
      message: `Nothing was deleted: ${declared}.`,
    })
  }
}

/** Refuses a second deletion of what is already queued to go (SRV-13). */
function requireNotQueued(
  organizationId: string,
  target: Parameters<typeof discordDeclarations.hasUnfinishedDeletionOf>[2],
  db: Executor
): void {
  if (
    discordDeclarations.hasUnfinishedDeletionOf(
      organizationId,
      DISCORD_DELETE_JOB_KIND,
      target,
      db
    )
  ) {
    throw new ActionConflictError({
      message:
        'Nothing was changed: a deletion from Discord is still in progress for this. Try again once it has finished.',
    })
  }
}

/** Whether a deletion asked for by this course, or aimed at its server, is unfinished. */
function deletionInProgress(
  organizationId: string,
  courseId: string,
  guildId: string | undefined,
  db: Executor
): boolean {
  return discordDeclarations.hasUnfinishedDiscordDeletion(
    organizationId,
    DISCORD_DELETE_JOB_KIND,
    { courseId, guildId },
    db
  )
}

/**
 * SRV-21: refuses while any such deletion is unfinished. What it is about to
 * delete is still remembered: asking again could delete a newcomer of the same
 * name, and keeping it would not stop the deletion.
 */
function requireNoDeletionInProgress(
  organizationId: string,
  courseId: string,
  guildId: string,
  db: Executor
): void {
  if (deletionInProgress(organizationId, courseId, guildId, db)) {
    throw new ActionConflictError({
      message:
        'Nothing was changed: a deletion from Discord is still in progress. Sync again once it has finished.',
    })
  }
}

/** Queue the Discord half. The payload is a snapshot: the rows are about to be gone. */
function enqueueDeletion(
  organizationId: string,
  payload: {
    courseId: string
    guildId: string
    /** Set by a course deletion (SRV-15): the job stops once it no longer holds. */
    courseDeletedAt?: number
  } & (
    | { target: 'category'; categoryName: string }
    | {
        target: 'channel'
        categoryName: string
        channelName: string
        addPlaceholder?: true
      }
    /** `listedCategoryNames` have jobs of their own, so this one leaves them. */
    | { target: 'student-channels'; listedCategoryNames: string[] }
  ),
  db: Executor
): { jobId: string } {
  const job = jobs.enqueueJob(
    organizationId,
    {
      kind: DISCORD_DELETE_JOB_KIND,
      payload,
      maxAttempts: DELETE_MAX_ATTEMPTS,
    },
    db
  )
  return { jobId: job.id }
}

const deleteCategoryInputSchema = z.strictObject({
  categoryId: z.string().min(1),
  /** The name the person was shown and confirmed. */
  categoryName: z.string().min(1),
  /** The Discord server the person was shown and confirmed. */
  serverId: z.string().min(1),
})
type DeleteCategoryInput = z.infer<typeof deleteCategoryInputSchema>

export const deleteDiscordCategoryAction: Action<
  'discordServers.deleteCategory',
  DeleteCategoryInput,
  ResolvedCategory,
  { jobId: string }
> = {
  name: 'discordServers.deleteCategory',
  description:
    "Remove one of a course's categories and delete it from the course's Discord server, with every channel inside it. Messages are lost permanently. The Discord deletion runs as a background job.",
  inputSchema: deleteCategoryInputSchema,
  policy: {
    descriptor: { resource: 'course', access: 'write' },
    resolve: (input, context) =>
      courses.getCourseCategory(
        context.organizationId,
        input.categoryId,
        context.db
      ),
  },
  execute: ({ organizationId, input, db }) =>
    writeTransaction(db, (tx) => {
      // Re-read under the write lock, so the names snapshotted and checked
      // are the ones being removed.
      const resolved = courses.getCourseCategory(
        organizationId,
        input.categoryId,
        tx
      )
      if (!resolved) throw new ActionRefusedError()
      const { category, course } = resolved
      const guildId = requireGuildId(organizationId, course, tx)
      requireConfirmed([
        [input.categoryName, category.name],
        [input.serverId, guildId],
      ])
      requireUndeclared(
        organizationId,
        {
          guildId,
          categoryName: category.name,
          excludeCategoryId: category.id,
        },
        tx
      )
      requireNotQueued(
        organizationId,
        { guildId, categoryName: category.name },
        tx
      )

      // SRV-21 — deleted from Discord here, so nothing to remember.
      courses.removeCourseCategory(organizationId, category.id, tx, {
        remember: false,
      })
      return enqueueDeletion(
        organizationId,
        {
          target: 'category',
          courseId: course.id,
          guildId,
          categoryName: category.name,
        },
        tx
      )
    }),
}

const deleteChannelInputSchema = z.strictObject({
  channelId: z.string().min(1),
  /** The channel's and its category's names, as the person confirmed them. */
  channelName: z.string().min(1),
  categoryName: z.string().min(1),
  serverId: z.string().min(1),
  /** SRV-20 — leave a `temp` channel if this empties the category. */
  addPlaceholder: z.boolean().optional(),
})
type DeleteChannelInput = z.infer<typeof deleteChannelInputSchema>

export const deleteDiscordChannelAction: Action<
  'discordServers.deleteChannel',
  DeleteChannelInput,
  ResolvedChannel,
  { jobId: string }
> = {
  name: 'discordServers.deleteChannel',
  description:
    "Remove one of a course's channels and delete it from the course's Discord server. Its messages are lost permanently. The Discord deletion runs as a background job.",
  inputSchema: deleteChannelInputSchema,
  policy: {
    descriptor: { resource: 'course', access: 'write' },
    resolve: (input, context) =>
      courses.getCourseChannel(
        context.organizationId,
        input.channelId,
        context.db
      ),
  },
  execute: ({ organizationId, input, db }) =>
    writeTransaction(db, (tx) => {
      const resolved = courses.getCourseChannel(
        organizationId,
        input.channelId,
        tx
      )
      if (!resolved) throw new ActionRefusedError()
      const { channel, category, course } = resolved
      const guildId = requireGuildId(organizationId, course, tx)

      requireConfirmed([
        [input.channelName, channel.name],
        [input.categoryName, category.name],
        [input.serverId, guildId],
      ])
      requireUndeclared(
        organizationId,
        {
          guildId,
          categoryName: category.name,
          channelName: channel.name,
          excludeChannelId: channel.id,
        },
        tx
      )
      requireNotQueued(
        organizationId,
        { guildId, categoryName: category.name, channelName: channel.name },
        tx
      )

      courses.removeCourseChannel(organizationId, channel.id, tx, {
        remember: false,
      })
      return enqueueDeletion(
        organizationId,
        {
          target: 'channel',
          courseId: course.id,
          guildId,
          categoryName: category.name,
          channelName: channel.name,
          ...(input.addPlaceholder ? { addPlaceholder: true as const } : {}),
        },
        tx
      )
    }),
}

/** A course's category names, keeping one of any two Discord would match as the same. */
function distinctCategoryNames(course: ResolvedCourse): string[] {
  const byMatch = new Map<string, string>()
  for (const { name } of course.categories) {
    const key = normalizeCategoryName(name)
    if (!byMatch.has(key)) byMatch.set(key, name)
  }
  return [...byMatch.values()]
}

/**
 * SRV-15/WEB-85: what `courses.previewDelete` tells the screen about deleting
 * the course from Discord too. A `reason` is a clause that follows "because".
 */
export type CourseDiscordDeletionOffer =
  | { uses: false }
  | {
      uses: true
      available: true
      serverId: string
      serverName: string | null
      categoryNames: string[]
      /** Student channels roster import has on record for the course. */
      studentChannelCount: number
    }
  | { uses: true; available: false; reason: string }

/** Asks what `discordServers.deleteCourse` will ask, without changing anything. */
export function courseDiscordDeletionOffer(
  organizationId: string,
  course: ResolvedCourse,
  db: Executor
): CourseDiscordDeletionOffer {
  if (!course.discordEnabled) return { uses: false }
  const unavailable = (reason: string) =>
    ({ uses: true, available: false, reason }) as const
  const studentChannelCount =
    rosterChannelAssignments.listCourseAssignedChannelIds(
      organizationId,
      course.id,
      db
    ).length
  if (course.categories.length === 0 && studentChannelCount === 0) {
    return unavailable(
      'the course lists no categories and has no student channels on record'
    )
  }
  const guild = resolveGuild(organizationId, course, db)
  if (!guild.ok) return unavailable(guild.reason)
  for (const categoryName of distinctCategoryNames(course)) {
    const declared = describeDeclaration(
      organizationId,
      {
        guildId: guild.serverId,
        categoryName,
        excludeCourseId: course.id,
      },
      db
    )
    if (declared) return unavailable(declared)
  }
  return {
    uses: true,
    available: true,
    serverId: guild.serverId,
    serverName: guild.serverName,
    categoryNames: course.categories.map((category) => category.name),
    studentChannelCount,
  }
}

const deleteCourseInputSchema = z.strictObject({
  courseId: z.string().min(1),
  /** The Discord server the person was shown and confirmed. */
  serverId: z.string().min(1),
  /** Every category name the person was shown, one per listed category. */
  categoryNames: z.array(z.string().min(1)),
})
type DeleteCourseInput = z.infer<typeof deleteCourseInputSchema>

export interface DeleteDiscordCourseResult {
  deletions: { jobId: string; categoryName: string }[]
  /** The job for roster import's student channels, if it recorded any. */
  studentChannels: { jobId: string } | null
}

export const deleteDiscordCourseAction: Action<
  'discordServers.deleteCourse',
  DeleteCourseInput,
  ResolvedCourse,
  DeleteDiscordCourseResult
> = {
  name: 'discordServers.deleteCourse',
  description:
    "Delete a course and delete from the course's Discord server its categories, with every channel inside them, and the student channels roster import made or took over for it. The course can be restored for a while; the Discord messages are lost permanently. The Discord deletions run as background jobs. Only an existing owner of the organization may call this.",
  inputSchema: deleteCourseInputSchema,
  policy: {
    descriptor: { resource: 'course', access: 'write' },
    resolve: (input, context) =>
      courses.getCourse(context.organizationId, input.courseId, context.db),
  },
  // One transaction: the course is deleted and every category queued, or
  // nothing changes at all.
  execute: ({ organizationId, input, accountId, db }) =>
    writeTransaction(db, (tx) => {
      const deleterId = requireCourseDeleter(organizationId, accountId, tx)
      // Re-read under the write lock, so what is checked is what is deleted.
      const course = courses.getCourse(organizationId, input.courseId, tx)
      if (!course) throw new ActionRefusedError()
      const guildId = requireGuildId(organizationId, course, tx)

      // Compared as sorted lists: the same names, each as many times.
      const stored = course.categories.map((category) => category.name).sort()
      const confirmed = [...input.categoryNames].sort()
      requireConfirmed([
        [input.serverId, guildId],
        [String(confirmed.length), String(stored.length)],
        ...confirmed.map((name, index): [string, string] => [
          name,
          stored[index] ?? '',
        ]),
      ])

      const names = distinctCategoryNames(course)
      for (const categoryName of names) {
        requireUndeclared(
          organizationId,
          { guildId, categoryName, excludeCourseId: course.id },
          tx
        )
      }

      const hasStudentChannels =
        rosterChannelAssignments.listCourseAssignedChannelIds(
          organizationId,
          course.id,
          tx
        ).length > 0
      if (names.length === 0 && !hasStudentChannels) {
        throw new ActionConflictError({
          message: `Nothing was deleted: course "${course.title}" lists no categories and has no student channels on record.`,
        })
      }

      const courseDeletedAt = courses.softDeleteCourse(
        organizationId,
        course.id,
        deleterId,
        tx
      )?.deletedAt
      if (typeof courseDeletedAt !== 'number') throw new ActionRefusedError()
      const job = { courseId: course.id, guildId, courseDeletedAt }
      return {
        deletions: names.map((categoryName) => ({
          categoryName,
          ...enqueueDeletion(
            organizationId,
            { ...job, target: 'category', categoryName },
            tx
          ),
        })),
        studentChannels: hasStudentChannels
          ? enqueueDeletion(
              organizationId,
              {
                ...job,
                target: 'student-channels',
                listedCategoryNames: names,
              },
              tx
            )
          : null,
      }
    }),
}

/** SRV-21 — one remembered removal: a category, or a channel in it. */
export interface DiscordRemoval {
  categoryName: string
  channelName?: string
}

/** What is remembered, sorted by whether it can be deleted. */
type RemovalRows = Omit<DiscordRemovalList, 'deletionInProgress'>

export interface DiscordRemovalList {
  /** `null` when there is no one server to delete from; both lists are then empty. */
  serverId: string | null
  serverName: string | null
  /** Can be deleted now. A category covers the channels remembered in it. */
  removals: DiscordRemoval[]
  /** Cannot be deleted now, and why. */
  blocked: (DiscordRemoval & { reason: string })[]
  /** Neither can be asked for until the unfinished deletion has ended. */
  deletionInProgress: boolean
}

function toRemoval(row: courseDiscordRemovals.CourseDiscordRemoval) {
  return {
    categoryName: row.categoryName,
    ...(row.channelName === null ? {} : { channelName: row.channelName }),
  }
}

/** What is remembered for `course`, sorted by whether SRV-13 would delete it now. */
function readRemovals(
  organizationId: string,
  course: Course,
  db: Executor
): RemovalRows {
  const none = { serverId: null, serverName: null, removals: [], blocked: [] }
  if (!course.discordEnabled) return none
  const guild = resolveGuild(organizationId, course, db)
  if (!guild.ok) return none

  const rows = courseDiscordRemovals
    .listRemovals(organizationId, course.id, db)
    .filter((row) => row.serverId === guild.serverId)
    .map((row) => {
      const item: DiscordRemoval = toRemoval(row)
      return {
        item,
        declared: describeDeclaration(
          organizationId,
          { guildId: guild.serverId, ...item },
          db
        ),
      }
    })
  // A category that can go takes its channels with it.
  const goingCategories = rows.filter(
    ({ item, declared }) =>
      item.channelName === undefined && declared === undefined
  )
  const shown = rows.filter(
    ({ item }) =>
      item.channelName === undefined ||
      !goingCategories.some((category) =>
        isSameRemovalTarget(category.item, {
          categoryName: item.categoryName,
        })
      )
  )
  return {
    serverId: guild.serverId,
    serverName: guild.serverName,
    removals: shown.flatMap(({ item, declared }) =>
      declared === undefined ? [item] : []
    ),
    blocked: shown.flatMap(({ item, declared }) =>
      declared === undefined ? [] : [{ ...item, reason: declared }]
    ),
  }
}

const listRemovalsInputSchema = z.strictObject({
  courseId: z.string().min(1),
})
type ListRemovalsInput = z.infer<typeof listRemovalsInputSchema>

export const listDiscordRemovalsAction: Action<
  'discordServers.listRemovals',
  ListRemovalsInput,
  ResolvedCourse,
  DiscordRemovalList
> = {
  name: 'discordServers.listRemovals',
  description:
    'List the categories and channels removed from a course that may still be in its Discord server.',
  inputSchema: listRemovalsInputSchema,
  policy: {
    descriptor: { resource: 'course', access: 'write' },
    resolve: (input, context) =>
      courses.getCourse(context.organizationId, input.courseId, context.db),
  },
  execute: ({ organizationId, entity, db }) => {
    const found = readRemovals(organizationId, entity, db)
    return {
      ...found,
      deletionInProgress: deletionInProgress(
        organizationId,
        entity.id,
        found.serverId ?? undefined,
        db
      ),
    }
  },
}

const removalsInputSchema = z.strictObject({
  courseId: z.string().min(1),
  /** The Discord server the person was shown and confirmed. */
  serverId: z.string().min(1),
  /** Every item the person was shown, by name. */
  items: z
    .array(
      z.strictObject({
        categoryName: z.string().min(1),
        channelName: z.string().min(1).optional(),
      })
    )
    .min(1),
})
type RemovalsInput = z.infer<typeof removalsInputSchema>

const removalPolicy = {
  descriptor: { resource: 'course', access: 'write' },
  resolve: (
    input: RemovalsInput,
    context: { organizationId: string; db: Executor }
  ) => courses.getCourse(context.organizationId, input.courseId, context.db),
} as const

/**
 * The confirmed items, each once, if the server is still the one shown and
 * every item is still in `from` under the same name. Refused otherwise.
 */
function requireStillListed(
  input: RemovalsInput,
  serverId: string,
  from: DiscordRemoval[]
): DiscordRemoval[] {
  const key = (item: {
    categoryName: string
    channelName?: string | undefined
  }) => JSON.stringify([item.categoryName, item.channelName ?? null])
  const stored = new Map(from.map((item) => [key(item), item]))
  const confirmed = [...new Set(input.items.map(key))]
  requireConfirmed([
    [input.serverId, serverId],
    ...confirmed.map((item): [string, string] => [
      item,
      stored.has(item) ? item : '',
    ]),
  ])
  return confirmed.map((item) => stored.get(item)!)
}

export const deleteRemovedFromDiscordAction: Action<
  'discordServers.deleteRemoved',
  RemovalsInput,
  ResolvedCourse,
  { deletions: (DiscordRemoval & { jobId: string })[] }
> = {
  name: 'discordServers.deleteRemoved',
  description:
    "Delete from the course's Discord server categories and channels removed from the course earlier. Messages are lost permanently. Each deletion runs as a background job.",
  inputSchema: removalsInputSchema,
  policy: removalPolicy,
  // One transaction: every item is queued, or none is.
  execute: ({ organizationId, input, db }) =>
    writeTransaction(db, (tx) => {
      const course = courses.getCourse(organizationId, input.courseId, tx)
      if (!course) throw new ActionRefusedError()
      const guildId = requireGuildId(organizationId, course, tx)
      requireNoDeletionInProgress(organizationId, course.id, guildId, tx)
      const items = requireStillListed(
        input,
        guildId,
        readRemovals(organizationId, course, tx).removals
      )
      return {
        deletions: items.map((item) => ({
          ...item,
          ...enqueueDeletion(
            organizationId,
            {
              courseId: course.id,
              guildId,
              ...(item.channelName === undefined
                ? { target: 'category', categoryName: item.categoryName }
                : {
                    target: 'channel',
                    categoryName: item.categoryName,
                    channelName: item.channelName,
                  }),
            },
            tx
          ),
        })),
      }
    }),
}

export const forgetDiscordRemovalsAction: Action<
  'discordServers.forgetRemoved',
  RemovalsInput,
  ResolvedCourse,
  { forgotten: number }
> = {
  name: 'discordServers.forgetRemoved',
  description:
    'Keep in Discord categories and channels removed from a course earlier: stop remembering them.',
  inputSchema: removalsInputSchema,
  policy: removalPolicy,
  execute: ({ organizationId, input, db }) =>
    writeTransaction(db, (tx) => {
      const course = courses.getCourse(organizationId, input.courseId, tx)
      if (!course) throw new ActionRefusedError()
      const guildId = requireGuildId(organizationId, course, tx)
      requireNoDeletionInProgress(organizationId, course.id, guildId, tx)
      const { removals, blocked } = readRemovals(organizationId, course, tx)
      // The extra `reason` on a blocked one plays no part in matching.
      const items = requireStillListed(input, guildId, [
        ...removals,
        ...blocked,
      ])
      courseDiscordRemovals.forgetRemovals(
        organizationId,
        course.id,
        guildId,
        items,
        tx
      )
      return { forgotten: items.length }
    }),
}
