/**
 * SRV-14/WEB-84: adds what a Discord sync found to the course editor's
 * category list. Pure, so it can run against whatever the form holds when the
 * job finishes, which the person may have edited since asking. It only adds:
 * no row is changed, removed or listed twice.
 */

import { normalizeCategoryName, normalizeChannelName } from '@bloombot/schemas'

import type { DiscordSyncResult, RecordedPermissions } from '../api/types.js'

interface MergeChannel {
  key: string
  name: string
  adminsOnly: boolean
  /** SRV-16 — carried through to the row added. */
  private?: boolean
  /** SRV-18 — likewise, with the admins-only choice they were seen with. */
  permissions?: RecordedPermissions | undefined
  permissionsAdminsOnly?: boolean | undefined
  /** WEB-89 — on a row added here: the name, and category, Discord has it under. */
  discordName?: string
  discordCategory?: string
}

interface MergeCategory<Channel extends MergeChannel> {
  key: string
  name: string
  channels: Channel[]
  permissions?: RecordedPermissions | undefined
  /** WEB-89 — likewise. */
  discordName?: string
}

/** SRV-16 — the sync's two lists as one, the private channels marked so. */
export function foundInDiscord({
  categories,
  privateChannels,
}: DiscordSyncResult): {
  name: string
  channels: {
    name: string
    adminsOnly: boolean
    private?: true
    permissions?: RecordedPermissions
  }[]
  permissions?: RecordedPermissions
}[] {
  return [
    ...categories,
    // `?? []` for a worker not yet restarted on this version.
    ...(privateChannels ?? []).map((category) => ({
      name: category.name,
      channels: category.channels.map((channel) => ({
        ...channel,
        private: true as const,
      })),
    })),
  ]
}

export function mergeDiscordStructure<
  Channel extends MergeChannel,
  Category extends MergeCategory<Channel>,
>(
  current: Category[],
  /** The list as it was when the sync was asked for. */
  asked: Category[],
  found: ReturnType<typeof foundInDiscord>,
  newKey: () => string
): {
  categories: (Category | MergeCategory<Channel | MergeChannel>)[]
  addedCategories: number
  addedChannels: number
  /** True when something found was left out: its category is gone from the list. */
  skipped: boolean
} {
  const categories: MergeCategory<Channel | MergeChannel>[] = [...current]
  let addedCategories = 0
  let addedChannels = 0
  let skipped = false

  for (const incoming of found) {
    const wanted = normalizeCategoryName(incoming.name)
    const byName = (entry: { name: string }) =>
      normalizeCategoryName(entry.name) === wanted
    const before = asked.find(byName)
    // By row first, so a rename made meanwhile is followed; by name after a
    // save, which gives every row a new key.
    let index = before
      ? categories.findIndex((entry) => entry.key === before.key)
      : -1
    if (index === -1) index = categories.findIndex(byName)

    if (index === -1) {
      // Listed when asked and gone now: the person removed or renamed it.
      if (before) {
        skipped = true
        continue
      }
      categories.push({
        key: newKey(),
        name: incoming.name,
        discordName: incoming.name,
        channels: [],
        ...(incoming.permissions ? { permissions: incoming.permissions } : {}),
      })
      index = categories.length - 1
      addedCategories += 1
    }

    const target = categories[index]!
    const names = new Set(
      target.channels.map((channel) => normalizeChannelName(channel.name))
    )
    const additions = incoming.channels
      .filter((channel) => !names.has(normalizeChannelName(channel.name)))
      .map((channel) => ({
        key: newKey(),
        ...channel,
        discordName: channel.name,
        discordCategory: incoming.name,
        ...(channel.permissions
          ? { permissionsAdminsOnly: channel.adminsOnly }
          : {}),
      }))
    if (additions.length === 0) continue
    addedChannels += additions.length
    categories[index] = {
      ...target,
      channels: [...target.channels, ...additions],
    }
  }

  return { categories, addedCategories, addedChannels, skipped }
}

/**
 * WEB-89 — the list without what a sync added to it, so that it can be told
 * whether anything else is unsaved.
 */
export function withoutSyncedRows<
  Channel extends MergeChannel & { stored?: unknown },
  Category extends MergeCategory<Channel> & { stored?: unknown },
>(categories: Category[]): Category[] {
  const added = (row: { discordName?: string; stored?: unknown }) =>
    row.discordName !== undefined && row.stored === undefined
  return categories
    .filter((category) => !added(category))
    .map((category) => ({
      ...category,
      channels: category.channels.filter((channel) => !added(channel)),
    }))
}
