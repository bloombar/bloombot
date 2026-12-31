/**
 * SRV-21 — names a category, or a channel in one, and says when two names mean
 * the same thing in Discord, as SRV-13 compares them: a category ignoring case
 * and whitespace, a channel as Discord slugs it.
 */

import { normalizeCategoryName } from './category-name.js'
import { normalizeChannelName } from './channel-name.js'

/** A category, or a channel in it. */
export interface RemovalTarget {
  categoryName: string
  channelName?: string | null | undefined
}

/** Whether two targets are the same thing in Discord. */
export function isSameRemovalTarget(
  a: RemovalTarget,
  b: RemovalTarget
): boolean {
  if (
    normalizeCategoryName(a.categoryName) !==
    normalizeCategoryName(b.categoryName)
  ) {
    return false
  }
  if (a.channelName == null || b.channelName == null) {
    return a.channelName == null && b.channelName == null
  }
  return (
    normalizeChannelName(a.channelName) === normalizeChannelName(b.channelName)
  )
}
