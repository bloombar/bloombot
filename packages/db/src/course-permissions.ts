/**
 * SRV-18: what a whole-list save keeps of recorded permissions. No database
 * access, so it sits beside the repositories rather than among them;
 * `repos/courses.ts` calls it.
 */

import { normalizeCategoryName } from './category-name.js'
import { normalizeChannelName } from './channel-name.js'
import type {
  CourseCategoryWithChannels,
  NewCourseCategory,
} from './repos/courses.js'
import type { StoredPermissions } from './schema.js'

/** One channel name in one category, as `courses.ts`'s own `channelKey` has it. */
function channelKey(categoryName: string, channelName: string): string {
  return `${normalizeCategoryName(categoryName)}\n${normalizeChannelName(channelName)}`
}

/**
 * SRV-18 — what a whole-list save makes each row's recorded permissions. As
 * with the private flag, the row stored under the same category name and
 * channel name is the only one known to be the same: it keeps what is stored,
 * whatever the save says, unless its admins-only flag changed, which clears it.
 * Only a row new to the course takes what the save carries. Nothing moves from
 * one name to another.
 */
export function resolvePermissions(
  stored: CourseCategoryWithChannels[],
  incoming: NewCourseCategory[]
): NewCourseCategory[] {
  const categoriesByKey = new Map<string, StoredPermissions | null>()
  const channelsByKey = new Map<
    string,
    { adminsOnly: boolean; permissions: StoredPermissions | null }
  >()
  for (const category of stored) {
    const key = normalizeCategoryName(category.name)
    categoriesByKey.set(
      key,
      categoriesByKey.get(key) ?? category.permissions ?? null
    )
    for (const channel of category.channels) {
      const channelId = channelKey(category.name, channel.name)
      if (channelsByKey.get(channelId)?.permissions) continue
      channelsByKey.set(channelId, channel)
    }
  }
  return incoming.map((category) => {
    const key = normalizeCategoryName(category.name)
    return {
      ...category,
      permissions: categoriesByKey.has(key)
        ? categoriesByKey.get(key)
        : category.permissions,
      channels: category.channels.map((channel) => {
        const same = channelsByKey.get(channelKey(category.name, channel.name))
        if (!same) return channel
        return {
          ...channel,
          permissions:
            same.adminsOnly === channel.adminsOnly ? same.permissions : null,
        }
      }),
    }
  })
}
