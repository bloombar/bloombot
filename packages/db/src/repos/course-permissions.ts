/**
 * SRV-18: what a sync writes of the permissions it observed. Apart from
 * `courses.ts`, which re-exports it as part of its own surface.
 */

import { and, eq } from 'drizzle-orm'

import { normalizeCategoryName } from '../category-name.js'
import { normalizeChannelName } from '../channel-name.js'
import type { Database } from '../client.js'
import { writeTransaction } from '../client.js'
import {
  courseCategories,
  courseChannels,
  type StoredPermissions,
} from '../schema.js'
import { getCourse, type Course } from './courses.js'

/** SRV-18 — what one sync saw at one category or channel. */
export interface ObservedPermissions {
  /** Channel synced with its category: it has nothing of its own. */
  inherits: boolean
  permissions: StoredPermissions
}

export interface ObservedCategory {
  name: string
  /** Absent when the stored value is to be left as it is. */
  observed?: ObservedPermissions | undefined
  channels: { name: string; observed: ObservedPermissions }[]
}

/**
 * SRV-18 — store what a sync observed, on the rows now stored under those
 * names; nothing else about them changes, and rows not named keep their value.
 * `unseen` are the subjects with no role to look for, whose stored entry stays.
 *
 * Writes nothing, returning `false`, if the course's roles or server are no
 * longer the ones the observation was read with.
 */
export function recordCoursePermissions(
  organizationId: string,
  courseId: string,
  readWith: Pick<
    Course,
    'adminsRole' | 'studentsRole' | 'discordEnabled' | 'discordServerId'
  >,
  observed: ObservedCategory[],
  unseen: ('admins' | 'students')[],
  db: Database
): boolean {
  return writeTransaction(db, (tx) => {
    const current = getCourse(organizationId, courseId, tx)
    if (
      !current ||
      current.adminsRole !== readWith.adminsRole ||
      current.studentsRole !== readWith.studentsRole ||
      current.discordEnabled !== readWith.discordEnabled ||
      current.discordServerId !== readWith.discordServerId
    ) {
      return false
    }
    const merged = (
      stored: StoredPermissions | null,
      seen: ObservedPermissions
    ): StoredPermissions => {
      const next = { ...seen.permissions }
      if (!seen.inherits) {
        for (const subject of unseen) {
          const kept = stored?.[subject]
          if (kept) next[subject] = kept
        }
      }
      return next
    }
    const byName = new Map(
      observed.map((entry) => [normalizeCategoryName(entry.name), entry])
    )
    for (const category of current.categories) {
      const entry = byName.get(normalizeCategoryName(category.name))
      if (!entry) continue
      if (entry.observed) {
        tx.update(courseCategories)
          .set({
            permissions: merged(category.permissions, entry.observed),
          })
          .where(
            and(
              eq(courseCategories.id, category.id),
              eq(courseCategories.organizationId, organizationId)
            )
          )
          .run()
      }
      for (const channel of category.channels) {
        if (channel.private) continue
        const seen = entry.channels.find(
          (other) =>
            normalizeChannelName(other.name) ===
            normalizeChannelName(channel.name)
        )
        if (!seen) continue
        tx.update(courseChannels)
          .set({ permissions: merged(channel.permissions, seen.observed) })
          .where(
            and(
              eq(courseChannels.id, channel.id),
              eq(courseChannels.organizationId, organizationId)
            )
          )
          .run()
      }
    }
    return true
  })
}
