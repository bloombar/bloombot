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
 * `unseen` are the subjects with no role to look for. A row with a stored entry
 * for one keeps it, taking on only the denies just seen; so does a channel that
 * looks synced while its category's row has such an entry, since what hid it
 * may be what cannot be seen.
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
): number | false {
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
    // A subject that could not be looked for may be the reason a place now
    // looks more open than it is.
    const kept = (stored: StoredPermissions | null) =>
      unseen.some((subject) => stored?.[subject])
    let partly = 0
    /** What is stored, closed wherever what was just seen is. */
    const tightened = (
      stored: StoredPermissions,
      seen: StoredPermissions
    ): StoredPermissions => {
      const next = { ...stored }
      for (const subject of ['everyone', 'admins', 'students'] as const) {
        const deny = seen[subject]?.deny ?? []
        if (deny.length === 0) continue
        const old = next[subject] ?? { allow: [], deny: [] }
        next[subject] = {
          allow: old.allow.filter((name) => !deny.includes(name)),
          deny: [...new Set([...old.deny, ...deny])],
        }
      }
      // The admins role was looked for, so its entry is as just seen: what it
      // is allowed stays, or a later copy would leave it unable to post.
      if (seen.admins && !unseen.includes('admins')) next.admins = seen.admins
      return next
    }
    const byName = new Map(
      observed.map((entry) => [normalizeCategoryName(entry.name), entry])
    )
    for (const category of current.categories) {
      const entry = byName.get(normalizeCategoryName(category.name))
      if (!entry) continue
      if (entry.observed) {
        const frozen = kept(category.permissions)
        if (frozen) partly += 1
        tx.update(courseCategories)
          .set({
            permissions: frozen
              ? tightened(category.permissions!, entry.observed.permissions)
              : entry.observed.permissions,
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
        const { inherits } = seen.observed
        const frozen =
          kept(channel.permissions) || (inherits && kept(category.permissions))
        if (frozen) {
          partly += 1
          // Recorded as synced, or never recorded: it follows its category.
          const own = channel.permissions
          if (!own?.everyone && !own?.admins && !own?.students) continue
        }
        tx.update(courseChannels)
          .set({
            permissions: frozen
              ? tightened(
                  channel.permissions!,
                  inherits
                    ? (entry.observed?.permissions ?? {})
                    : seen.observed.permissions
                )
              : seen.observed.permissions,
          })
          .where(
            and(
              eq(courseChannels.id, channel.id),
              eq(courseChannels.organizationId, organizationId)
            )
          )
          .run()
      }
    }
    return partly
  })
}
