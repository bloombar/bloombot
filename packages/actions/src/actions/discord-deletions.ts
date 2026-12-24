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
 * Anything uncertain is refused here, before anything changes: a course with
 * no Discord, no single active server, or a name another course in that
 * server still declares.
 *
 * Deliberately not exposed over MCP (`apps/mcp/src/tool-surface.ts`).
 */

import {
  courses,
  discordServers,
  jobs,
  normalizeCategoryName,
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
const DISCORD_DELETE_JOB_KIND = 'discordServers.delete'
// JOB-2's bound on attempts, the same allowance a scaffold job gets.
const DELETE_MAX_ATTEMPTS = 5

/** SRV-4: a category declared with no channels still has one, `temp`, in Discord. */
const PLACEHOLDER_CHANNEL_NAME = 'temp'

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
 * Every category entry named `categoryName` declared by any course that uses
 * `guildId`, enabled or not — the entries that may still need what is about
 * to be deleted.
 */
function declarationsInGuild(
  organizationId: string,
  guildId: string,
  categoryName: string,
  db: Executor
) {
  const wanted = normalizeCategoryName(categoryName)
  return courses.listCourses(organizationId, db).flatMap((row) => {
    if (!row.discordEnabled) return []
    const resolution = discordServers.resolveCourseDiscordServer(
      organizationId,
      row.discordServerId,
      db
    )
    if (!resolution.ok || resolution.binding?.serverId !== guildId) return []
    const course = courses.getCourse(organizationId, row.id, db)
    return (course?.categories ?? [])
      .filter((category) => normalizeCategoryName(category.name) === wanted)
      .map((category) => ({ courseTitle: row.title, category }))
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

      const other = declarationsInGuild(
        organizationId,
        guildId,
        category.name,
        tx
      ).find((declaration) => declaration.category.id !== category.id)
      if (other) {
        throw new ActionConflictError({
          message: `Nothing was deleted: course "${other.courseTitle}" uses the same Discord server and still declares a category named "${category.name}".`,
        })
      }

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

      const wanted = normalizeChannelName(channel.name)
      const other = declarationsInGuild(
        organizationId,
        guildId,
        category.name,
        tx
      ).find((declaration) => {
        const declared =
          declaration.category.channels.length > 0
            ? declaration.category.channels
            : [{ id: undefined, name: PLACEHOLDER_CHANNEL_NAME }]
        return declared.some(
          (entry) =>
            entry.id !== channel.id &&
            normalizeChannelName(entry.name) === wanted
        )
      })
      if (other) {
        throw new ActionConflictError({
          message: `Nothing was deleted: course "${other.courseTitle}" still declares a channel named "${channel.name}" in the category "${category.name}".`,
        })
      }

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
