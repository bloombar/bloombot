/**
 * The `discordServers.delete` job handler (SRV-13, SRV-15): deletes one
 * category, one channel, or a deleted course's student channels, that a person
 * explicitly asked to have deleted. `@bloombot/actions`'
 * `discordServers.deleteCategory`/`.deleteChannel`/`.deleteCourse`
 * (`actions/discord-deletions.ts`) have already removed the declaration (or
 * the course) and checked nothing else declares it; this handler works from
 * what they snapshotted into the payload.
 *
 * This is the only caller of `DiscordRestClient#deleteGuildChannel`. It
 * creates one thing: when a channel deletion asks for it (SRV-20), the `temp`
 * channel that keeps an emptied category visible (SRV-4). Rules:
 *
 *  - Names are matched as `discord-scaffold.ts` matches them. More than one
 *    match means the target is uncertain: nothing is deleted.
 *  - No match means it is already gone, which counts as success.
 *  - For a category or channel, nothing outside the matched category is ever
 *    deleted.
 *  - Another live course's student channel (roster import records whose each
 *    is) stops the whole job before it deletes anything.
 *  - Student channels are found by record alone, wherever they are. A category
 *    that held one is deleted only if that leaves it empty, no live course
 *    declares it and it is not one the course listed (that has its own job).
 *  - A job queued by deleting a course stops once the course is restored.
 *  - A category's channels go first and the category last, so a retry after a
 *    partial failure can still find what is left.
 *  - Immediately before every deletion, on every attempt: the server is still
 *    this organization's, and no course has declared the target again since.
 *  - A rate limit is waited out as Discord asks, within a bounded budget.
 *  - `temp` is created only in a category that, looked at again, holds no
 *    channel, so a retry does not make a second one.
 *  - A category or single-channel job notes in its payload the ids it is about
 *    to delete. A retry deletes those, under the same name, or nothing: never
 *    a namesake made since. A job asking for `temp` also notes that the
 *    deletion is over, and after that only adds `temp`.
 *  - SRV-21: a category or channel deleted, or not found, is no longer
 *    remembered as removed. A failed job leaves it remembered.
 *
 * Error messages reach the panel (and `jobs.get`) and may follow an attempt
 * that already deleted something, so none says nothing was deleted. Neither
 * they nor the report nor the log names an undeclared channel — a student
 * category's channels are named after students.
 */

import {
  courseDiscordRemovals,
  courses,
  discordDeclarations,
  discordServers,
  jobs,
  normalizeCategoryName,
  rosterChannelAssignments,
} from '@bloombot/db'
import type { JobContext, JobHandler } from '@bloombot/jobs'
import {
  describeDiscordError,
  DiscordRequestError,
  normalizeChannelName,
  type DiscordChannel,
  type DiscordRestClient,
} from '@bloombot/discord-rest'

import { PLACEHOLDER_CHANNEL_NAME } from './discord-scaffold.js'

/** Discord's own channel-type enum (API v10) for a category. */
const CHANNEL_TYPE_GUILD_CATEGORY = 4

/** In the error when `temp` failed and there was no channel to delete; `apps/web` matches it by hand. */
const NOTHING_LEFT = 'nothing is left to delete under that name'

/** Matched by hand with `@bloombot/actions`' own literal (`discord-deletions.ts`). */
export const DISCORD_DELETE_JOB_KIND = 'discordServers.delete'

/** The most one attempt spends waiting out rate limits — far inside the handler timeout. */
const DEFAULT_RATE_LIMIT_BUDGET_MS = 30_000
/** The least one wait takes and costs, so a `retry_after` of 0 cannot loop without pause or end. */
const DEFAULT_RATE_LIMIT_MIN_WAIT_MS = 1_000

export interface DiscordDeleteHandlerDependencies {
  discordRestClient: DiscordRestClient
  botToken: string
  /** `JobContext` carries no deadline, so the process wiring bounds the waiting here. */
  rateLimitBudgetMs?: number
  /** Test-only override. */
  rateLimitMinWaitMs?: number
}

/** What a succeeded job hands back. */
export interface DiscordDeleteReport {
  courseId: string
  guildId: string
  target: 'category' | 'channel' | 'student-channels'
  /** `true` when there was nothing to find — already deleted, or renamed in Discord. */
  notFound: boolean
  /** How many channels this attempt deleted, categories not counted. A count only: their names can be students'. */
  deletedChannelCount: number
  /** For `student-channels`: categories this attempt deleted once they were empty. */
  deletedCategoryCount?: number
  /**
   * SRV-20, when a `temp` channel was asked for. Absent if there was nowhere
   * or no reason to add it: the category is gone from Discord or the course,
   * the course is deleted, or the server disconnected.
   */
  placeholder?: 'added' | 'not-needed' | 'refused'
}

type DeletePayload = {
  courseId: string
  guildId: string
  /** Present when deleting the course queued this job. */
  courseDeletedAt?: number
} & (
  | {
      target: 'category'
      categoryName: string
      /** The one category that may be deleted, noted by an earlier attempt. */
      categoryId?: string
    }
  | {
      target: 'channel'
      categoryName: string
      channelName: string
      /** SRV-20, as are `deletion` and `placeholderTried`. */
      addPlaceholder?: true
      /** Noted by an earlier attempt: the category, and the one channel in it that may be deleted. */
      categoryId?: string
      channelId?: string
      /** The deletion is over; only `temp` is left to do. */
      deletion?: 'deleted' | 'notFound'
      /** An earlier attempt got as far as creating it. */
      placeholderTried?: true
    }
  | {
      target: 'student-channels'
      courseDeletedAt: number
      listedCategoryNames: string[]
      /** Ids of the categories an earlier attempt saw holding the channels. */
      categoryIds?: string[]
    }
)

/** A refusal no retry can change. */
function refusal(message: string): Error {
  return Object.assign(new Error(`discordServers.delete: ${message}`), {
    permanent: true,
  })
}

function parsePayload(raw: unknown): DeletePayload {
  const payload = (raw ?? {}) as Record<string, unknown>
  const isText = (value: unknown): value is string =>
    typeof value === 'string' && value.length > 0
  const isTextList = (value: unknown): value is string[] =>
    Array.isArray(value) && value.every(isText)
  const {
    target,
    courseId,
    guildId,
    categoryName,
    channelName,
    courseDeletedAt,
    listedCategoryNames,
    categoryIds,
    addPlaceholder,
    placeholderTried,
    categoryId,
    channelId,
    deletion,
  } = payload
  // A stamp that cannot be read must not be mistaken for none.
  const stampOk =
    courseDeletedAt === undefined || typeof courseDeletedAt === 'number'
  if (isText(courseId) && isText(guildId) && stampOk) {
    const base = {
      courseId,
      guildId,
      ...(typeof courseDeletedAt === 'number' ? { courseDeletedAt } : {}),
    }
    if (target === 'category' && isText(categoryName)) {
      return {
        ...base,
        target,
        categoryName,
        ...(isText(categoryId) ? { categoryId } : {}),
      }
    }
    if (target === 'channel' && isText(categoryName) && isText(channelName)) {
      return {
        ...base,
        target,
        categoryName,
        channelName,
        ...(addPlaceholder === true ? { addPlaceholder } : {}),
        ...(placeholderTried === true ? { placeholderTried } : {}),
        ...(isText(categoryId) ? { categoryId } : {}),
        ...(isText(channelId) ? { channelId } : {}),
        ...(isText(categoryId) &&
        (deletion === 'deleted' || deletion === 'notFound')
          ? { deletion }
          : {}),
      }
    }
    if (
      target === 'student-channels' &&
      typeof courseDeletedAt === 'number' &&
      isTextList(listedCategoryNames)
    ) {
      return {
        ...base,
        target,
        courseDeletedAt,
        listedCategoryNames,
        ...(isTextList(categoryIds) ? { categoryIds } : {}),
      }
    }
  }
  throw refusal(
    'payload must name a target, courseId, guildId and what to delete'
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
    const { guildId, courseId } = payload
    const what =
      payload.target === 'student-channels'
        ? 'the student channels'
        : payload.target === 'channel'
          ? `the channel "${payload.channelName}" in "${payload.categoryName}"`
          : `the category "${payload.categoryName}"`

    // Checked now, not only when the job was queued: a server disconnected
    // since (or one that was never this organization's) is not touched.
    const requireConnected = () => {
      if (
        !discordServers.getActiveDiscordServerBinding(
          context.organizationId,
          guildId,
          context.db
        )
      ) {
        throw refusal(
          'stopped: the Discord server is no longer connected to this organization'
        )
      }
    }
    // A course deletion's job belongs to that one deletion: restored since (and
    // perhaps deleted again, without Discord) means it is no longer wanted.
    const requireStillDeleted = () => {
      if (
        payload.courseDeletedAt !== undefined &&
        courses.getCourseDeletedAt(
          context.organizationId,
          courseId,
          context.db
        ) !== payload.courseDeletedAt
      ) {
        throw refusal(
          `stopped deleting ${what}: the course has been restored since this was asked`
        )
      }
    }
    const declaredBy = (categoryName: string, channelName?: string) =>
      discordDeclarations.findDiscordDeclaration(
        context.organizationId,
        {
          guildId,
          categoryName,
          ...(channelName === undefined ? {} : { channelName }),
        },
        normalizeChannelName,
        context.db
      )
    // Says nothing about which channel: it is named after a student.
    const requireNoOtherCoursesChannels = (channelIds: string[]) => {
      const title = rosterChannelAssignments.findOtherCourseOwningChannel(
        context.organizationId,
        channelIds,
        courseId,
        context.db
      )
      if (title === undefined) return
      throw refusal(
        payload.target === 'channel'
          ? `stopped: what was asked to be deleted in the category "${payload.categoryName}" is a student channel of course "${title}"`
          : `stopped deleting ${what}: it holds a student channel of course "${title}"`
      )
    }

    const list = () =>
      deps.discordRestClient.listGuildChannels(deps.botToken, guildId)
    let waitBudgetMs = deps.rateLimitBudgetMs ?? DEFAULT_RATE_LIMIT_BUDGET_MS
    const minWaitMs = deps.rateLimitMinWaitMs ?? DEFAULT_RATE_LIMIT_MIN_WAIT_MS
    const report: DiscordDeleteReport = {
      courseId,
      guildId,
      target: payload.target,
      notFound: false,
      deletedChannelCount: 0,
    }

    /**
     * Makes one Discord call, waiting out rate limits. `before` runs as late
     * as it can, and again after any wait; what it throws passes through,
     * while a failure of `call` is described by `failed`.
     */
    const waitingOutRateLimits = async <T>(
      call: () => Promise<T>,
      failed: (error: unknown) => Error,
      before?: () => void
    ): Promise<T> => {
      for (;;) {
        before?.()
        try {
          return await call()
        } catch (error) {
          const waitMs =
            error instanceof DiscordRequestError && error.status === 429
              ? error.retryAfterMs === undefined
                ? undefined
                : Math.max(error.retryAfterMs, minWaitMs)
              : undefined
          if (waitMs !== undefined && waitMs <= waitBudgetMs) {
            waitBudgetMs -= waitMs
            await new Promise((resolve) => setTimeout(resolve, waitMs))
            continue
          }
          throw failed(error)
        }
      }
    }

    /**
     * Deletes one channel or category. `stillWanted` throws to stop the job.
     * One already gone counts as deleted (the client treats `404` so).
     */
    const deleteOne = (id: string, stillWanted: () => void): Promise<void> =>
      waitingOutRateLimits(
        () => deps.discordRestClient.deleteGuildChannel(deps.botToken, id),
        (error) => {
          const soFar =
            payload.target === 'channel'
              ? ''
              : ` (${report.deletedChannelCount} channels deleted by this attempt${context.attempts > 1 ? '; earlier attempts may have deleted others' : ''})`
          return deletionFailure(
            `discordServers.delete: could not finish deleting ${what}${soFar}`,
            error
          )
        },
        stillWanted
      )

    // What this job has noted for a later attempt (SRV-13, SRV-20).
    let noted = payload
    const note = (fields: object) => {
      noted = { ...noted, ...fields }
      jobs.updateRunningJobPayload(
        context.organizationId,
        context.jobId,
        noted,
        context.db
      )
    }

    /**
     * SRV-20: creates `temp` if the deletion left `categoryId` empty, and
     * says what happened. Every try looks at the server again.
     */
    const leavePlaceholder = async (
      categoryId: string,
      categoryName: string
    ): Promise<DiscordDeleteReport['placeholder']> => {
      const stillWanted = () =>
        discordServers.getActiveDiscordServerBinding(
          context.organizationId,
          guildId,
          context.db
        ) !== undefined &&
        // A deleted course reads as none.
        courses
          .getCourse(context.organizationId, courseId, context.db)
          ?.categories.some(
            (listed) =>
              normalizeCategoryName(listed.name) ===
              normalizeCategoryName(categoryName)
          ) === true

      const attempt = async () => {
        // A server or course gone since the deletion is left alone.
        if (!stillWanted()) return undefined
        const now = await list()
        if (!now.some((channel) => channel.id === categoryId)) return undefined
        const inside = now.filter(
          (channel) =>
            channel.type !== CHANNEL_TYPE_GUILD_CATEGORY &&
            channel.parentId === categoryId
        )
        const tried =
          payload.target === 'channel' && payload.placeholderTried === true
        if (inside.length > 0) {
          // An earlier attempt's creation whose answer never arrived.
          return tried &&
            inside.every(
              (channel) =>
                normalizeChannelName(channel.name) === PLACEHOLDER_CHANNEL_NAME
            )
            ? 'added'
            : 'not-needed'
        }
        // Nothing is awaited between this check and the request.
        if (!stillWanted()) return undefined
        note({ placeholderTried: true })
        await deps.discordRestClient.createGuildChannel(
          deps.botToken,
          guildId,
          { name: PLACEHOLDER_CHANNEL_NAME, parentId: categoryId }
        )
        return 'added'
      }

      try {
        return await waitingOutRateLimits(attempt, (error) => error as Error)
      } catch (error) {
        const failure = deletionFailure(
          // `DiscordDeletionStatus` (`apps/web`) looks for these first words.
          // It also looks for `NOTHING_LEFT`, where no channel was found.
          `discordServers.delete: could not add a “${PLACEHOLDER_CHANNEL_NAME}” channel to "${categoryName}" (${report.notFound ? NOTHING_LEFT : 'the channel to delete is no longer there'})`,
          error
        )
        // The deletion stands: a job that cannot try again succeeds, and says
        // the channel was not added.
        const lastTry =
          (error instanceof DiscordRequestError && error.permanent) ||
          context.attempts >= (context.maxAttempts ?? Infinity)
        if (!lastTry) throw failure
        context.logger.warn(
          { jobId: context.jobId, reason: failure.message },
          'apps/worker: gave up on the placeholder channel'
        )
        return 'refused'
      }
    }

    // SRV-21 — it is gone from Discord, so it is not asked about again.
    const forgetRemoval = () => {
      if (payload.target === 'student-channels') return
      courseDiscordRemovals.forgetRemovals(
        context.organizationId,
        courseId,
        guildId,
        [
          {
            categoryName: payload.categoryName,
            ...(payload.target === 'channel'
              ? { channelName: payload.channelName }
              : {}),
          },
        ],
        context.db
      )
    }

    const finished = () => {
      forgetRemoval()
      context.logger.info(
        {
          jobId: context.jobId,
          target: payload.target,
          deletedChannelCount: report.deletedChannelCount,
        },
        'apps/worker: deleted from Discord'
      )
      return report
    }

    /** The end of a channel deletion that asked for `temp`. */
    const finishWithPlaceholder = async (categoryId: string, name: string) => {
      const placeholder = await leavePlaceholder(categoryId, name)
      if (placeholder) report.placeholder = placeholder
      return finished()
    }

    // SRV-20 — the deletion is over: nothing is looked for or deleted again.
    if (
      payload.target === 'channel' &&
      payload.deletion &&
      payload.categoryId
    ) {
      report.notFound = payload.deletion === 'notFound'
      report.deletedChannelCount = report.notFound ? 0 : 1
      return finishWithPlaceholder(payload.categoryId, payload.categoryName)
    }

    requireConnected()
    requireStillDeleted()
    const channels = await list()

    if (payload.target === 'student-channels') {
      const recorded = new Set(
        rosterChannelAssignments.listCourseAssignedChannelIds(
          context.organizationId,
          courseId,
          context.db
        )
      )
      const targets = channels.filter(
        (channel) =>
          channel.type !== CHANNEL_TYPE_GUILD_CATEGORY &&
          recorded.has(channel.id)
      )
      // Written down before anything goes: once the channels are deleted,
      // a later attempt cannot see which categories held them.
      const categoryIds = [
        ...new Set([
          ...(payload.categoryIds ?? []),
          ...targets.flatMap((channel) => channel.parentId ?? []),
        ]),
      ]
      jobs.updateRunningJobPayload(
        context.organizationId,
        context.jobId,
        { ...payload, categoryIds },
        context.db
      )

      for (const target of targets) {
        await deleteOne(target.id, () => {
          requireConnected()
          requireStillDeleted()
          requireNoOtherCoursesChannels([target.id])
        })
        report.deletedChannelCount += 1
      }

      const listed = new Set(
        payload.listedCategoryNames.map(normalizeCategoryName)
      )
      let deletedCategoryCount = 0
      for (const categoryId of categoryIds) {
        const now = await list()
        const category = now.find(
          (channel) =>
            channel.id === categoryId &&
            channel.type === CHANNEL_TYPE_GUILD_CATEGORY
        )
        if (
          !category ||
          now.some((channel) => channel.parentId === categoryId) ||
          listed.has(normalizeCategoryName(category.name)) ||
          declaredBy(category.name)
        ) {
          continue
        }
        await deleteOne(category.id, () => {
          requireConnected()
          requireStillDeleted()
          const found = declaredBy(category.name)
          if (found) {
            throw refusal(
              `stopped deleting the category "${category.name}": course "${found.courseTitle}" declares it`
            )
          }
        })
        deletedCategoryCount += 1
      }
      report.deletedCategoryCount = deletedCategoryCount
      report.notFound = targets.length === 0 && deletedCategoryCount === 0
      return finished()
    }

    const { categoryName } = payload
    const named = (channel: DiscordChannel) =>
      normalizeCategoryName(channel.name) ===
      normalizeCategoryName(categoryName)
    // What an earlier attempt set out to delete is looked for by id. A whole
    // category must also still have its name: renamed, it is left.
    const categories = channels.filter(
      (channel) =>
        channel.type === CHANNEL_TYPE_GUILD_CATEGORY &&
        (payload.categoryId === undefined
          ? named(channel)
          : channel.id === payload.categoryId &&
            (payload.target === 'channel' || named(channel)))
    )
    if (categories.length > 1) {
      throw refusal(
        `stopped: the server has ${categories.length} categories named "${categoryName}", so which one is meant is uncertain`
      )
    }
    const category = categories[0]
    if (!category) {
      forgetRemoval()
      return { ...report, notFound: true }
    }

    const children = channels.filter(
      (channel) =>
        channel.type !== CHANNEL_TYPE_GUILD_CATEGORY &&
        channel.parentId === category.id
    )

    let targets: DiscordChannel[]
    if (payload.target === 'channel') {
      const wanted = normalizeChannelName(payload.channelName)
      targets = children.filter(
        (channel) =>
          normalizeChannelName(channel.name) === wanted &&
          // Never a namesake made since.
          (payload.channelId === undefined || channel.id === payload.channelId)
      )
      if (targets.length > 1) {
        throw refusal(
          `stopped: the category "${categoryName}" has ${targets.length} channels named "${payload.channelName}", so which one is meant is uncertain`
        )
      }
      // Not the end: `temp` may still be wanted (SRV-20).
      if (targets.length === 0) report.notFound = true
    } else {
      targets = [...children, category]
    }

    const wantsPlaceholder =
      payload.target === 'channel' && payload.addPlaceholder === true
    // Noted before anything is deleted, so a retry cannot take a namesake.
    if (payload.target === 'category') {
      note({ categoryId: category.id })
    } else if (targets[0]) {
      note({ categoryId: category.id, channelId: targets[0].id })
    }

    for (const [index, target] of targets.entries()) {
      await deleteOne(target.id, () => {
        requireConnected()
        requireStillDeleted()
        // A course may have declared the name again since the job was queued:
        // the name asked for, or what Discord calls the target now (a retry
        // finds it by id, so it may have been renamed).
        const single = payload.target === 'channel'
        const found =
          declaredBy(categoryName, single ? payload.channelName : undefined) ??
          declaredBy(category.name, single ? target.name : undefined)
        if (found) {
          throw refusal(
            `stopped deleting ${what}: course "${found.courseTitle}" declares it again`
          )
        }
        // Everything still to go, so one found late in the list stops the
        // first deletion rather than the last.
        requireNoOtherCoursesChannels(
          targets.slice(index).map((entry) => entry.id)
        )
      })
      if (target !== category) report.deletedChannelCount += 1
    }

    if (!wantsPlaceholder) return finished()
    // Noted before anything else can fail.
    note({
      categoryId: category.id,
      deletion: report.notFound ? 'notFound' : 'deleted',
    })
    return finishWithPlaceholder(category.id, categoryName)
  }
}
