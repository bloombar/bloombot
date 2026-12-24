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
 * Deliberately not exposed over MCP (`apps/mcp/src/tool-surface.ts`).
 */

import {
  courses,
  discordDeclarations,
  discordServers,
  jobs,
  writeTransaction,
  type Executor,
} from '@bloombot/db'
import { normalizeChannelName } from '@bloombot/discord-rest'
import { z } from 'zod'

import { ActionConflictError, ActionRefusedError } from '../errors.js'
import type { Action } from '../types.js'

type ResolvedCategory = NonNullable<
  ReturnType<typeof courses.getCourseCategory>
>
type ResolvedChannel = NonNullable<ReturnType<typeof courses.getCourseChannel>>
type Course = ResolvedCategory['course']

// Matched by hand with `apps/worker`'s `DISCORD_DELETE_JOB_KIND` — an app
// does not import from another app, the same convention the scaffold job's
// own kind follows (`discord-servers.ts`).
export const DISCORD_DELETE_JOB_KIND = 'discordServers.delete'
// JOB-2's bound on attempts, the same allowance a scaffold job gets.
const DELETE_MAX_ATTEMPTS = 5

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
  const resolution = discordServers.resolveCourseDiscordServer(
    organizationId,
    course.discordServerId,
    db
  )
  if (!resolution.ok || !resolution.binding) {
    const reason = !resolution.ok
      ? resolution.reason === 'ambiguous'
        ? 'the organization has more than one Discord server and the course does not say which one it uses'
        : 'the course’s Discord server is no longer connected'
      : 'no Discord server is connected'
    throw new ActionConflictError({
      message: `Nothing was deleted: ${reason}.`,
    })
  }
  return resolution.binding.serverId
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

/** Refuses while any course still declares `target` (`findDiscordDeclaration`). */
function requireUndeclared(
  organizationId: string,
  target: discordDeclarations.DeclarationTarget,
  db: Executor
): void {
  const found = discordDeclarations.findDiscordDeclaration(
    organizationId,
    target,
    normalizeChannelName,
    db
  )
  if (!found) return
  const what =
    target.channelName === undefined
      ? `a category named "${target.categoryName}"`
      : `a channel named "${target.channelName}" in the category "${target.categoryName}"`
  const where = found.uncertainServer
    ? 'may use this Discord server (it does not say which of them it uses)'
    : 'uses this Discord server'
  throw new ActionConflictError({
    message: `Nothing was deleted: course "${found.courseTitle}" ${where} and still declares ${what}.`,
  })
}

/** Queue the Discord half. The payload is a snapshot: the rows are about to be gone. */
function enqueueDeletion(
  organizationId: string,
  payload:
    | {
        target: 'category'
        courseId: string
        guildId: string
        categoryName: string
      }
    | {
        target: 'channel'
        courseId: string
        guildId: string
        categoryName: string
        channelName: string
      },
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

      courses.removeCourseCategory(organizationId, category.id, tx)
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

      courses.removeCourseChannel(organizationId, channel.id, tx)
      return enqueueDeletion(
        organizationId,
        {
          target: 'channel',
          courseId: course.id,
          guildId,
          categoryName: category.name,
          channelName: channel.name,
        },
        tx
      )
    }),
}
