/**
 * SRV-21: what was removed from a course and may still be in Discord. A row
 * is a whole category (`channelName` null) or one channel, by name, in the
 * server the course used then.
 *
 * Names are compared as SRV-13 compares them: a category ignoring case and
 * whitespace, a channel as Discord slugs it. `repos/courses.ts` records and
 * forgets rows in the same transaction as the write that removes or lists a
 * name; this file does not read courses.
 */

import { and, eq, inArray } from 'drizzle-orm'

import type { Executor } from '../client.js'
import { isSameRemovalTarget, type RemovalTarget } from '../removal-target.js'
import { courseDiscordRemovals } from '../schema.js'

export type CourseDiscordRemoval = typeof courseDiscordRemovals.$inferSelect

/** A course's remembered removals, oldest first. */
export function listRemovals(
  organizationId: string,
  courseId: string,
  db: Executor
): CourseDiscordRemoval[] {
  return db
    .select()
    .from(courseDiscordRemovals)
    .where(
      and(
        eq(courseDiscordRemovals.organizationId, organizationId),
        eq(courseDiscordRemovals.courseId, courseId)
      )
    )
    .orderBy(courseDiscordRemovals.removedAt)
    .all()
}

function deleteRows(organizationId: string, ids: string[], db: Executor): void {
  if (ids.length === 0) return
  db.delete(courseDiscordRemovals)
    .where(
      and(
        eq(courseDiscordRemovals.organizationId, organizationId),
        inArray(courseDiscordRemovals.id, ids)
      )
    )
    .run()
}

/** Records one removal, replacing an earlier record of the same thing. */
export function rememberRemoval(
  organizationId: string,
  courseId: string,
  serverId: string,
  target: RemovalTarget,
  db: Executor
): void {
  deleteRows(
    organizationId,
    listRemovals(organizationId, courseId, db)
      .filter((row) => isSameRemovalTarget(row, target))
      .map((row) => row.id),
    db
  )
  db.insert(courseDiscordRemovals)
    .values({
      id: crypto.randomUUID(),
      organizationId,
      courseId,
      serverId,
      categoryName: target.categoryName,
      channelName: target.channelName ?? null,
      removedAt: Date.now(),
    })
    .run()
}

/**
 * Forgets `targets` in one server. A category takes the channels remembered in
 * it with it: deleting it, or keeping it, covers them.
 */
export function forgetRemovals(
  organizationId: string,
  courseId: string,
  serverId: string,
  targets: RemovalTarget[],
  db: Executor
): void {
  deleteRows(
    organizationId,
    listRemovals(organizationId, courseId, db)
      .filter(
        (row) =>
          row.serverId === serverId &&
          targets.some((target) =>
            isSameRemovalTarget(
              target.channelName == null
                ? { categoryName: row.categoryName }
                : row,
              target
            )
          )
      )
      .map((row) => row.id),
    db
  )
}

/** Forgets every removal naming something `categories` lists. */
export function forgetListedRemovals(
  organizationId: string,
  courseId: string,
  categories: { name: string; channels: { name: string }[] }[],
  db: Executor
): void {
  const listed: RemovalTarget[] = categories.flatMap((category) => [
    { categoryName: category.name },
    ...category.channels.map((channel) => ({
      categoryName: category.name,
      channelName: channel.name,
    })),
  ])
  deleteRows(
    organizationId,
    listRemovals(organizationId, courseId, db)
      .filter((row) =>
        listed.some((target) => isSameRemovalTarget(row, target))
      )
      .map((row) => row.id),
    db
  )
}

/** Forgets everything remembered for a course: its server changed, or Discord is off. */
export function forgetCourseRemovals(
  organizationId: string,
  courseId: string,
  db: Executor
): void {
  db.delete(courseDiscordRemovals)
    .where(
      and(
        eq(courseDiscordRemovals.organizationId, organizationId),
        eq(courseDiscordRemovals.courseId, courseId)
      )
    )
    .run()
}
