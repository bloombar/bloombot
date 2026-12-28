/**
 * WEB-89: whether saving the course editor's form should ask about syncing
 * with Discord too. Pure: it compares the saved course with the form, by the
 * names a sync would compare (SRV-14), and says what the question must mention.
 */

import { normalizeCategoryName, normalizeChannelName } from '@bloombot/schemas'

/** `stored` is the row as last saved; `discordName` as a sync brought it. */
interface Channel {
  stored?: { name: string }
  discordName?: string
  /** The category a sync found it in. */
  discordCategory?: string
  name: string
  private?: boolean
}

interface Category {
  stored?: { name: string }
  discordName?: string
  name: string
  channels: Channel[]
}

interface Course {
  discordEnabled: boolean
  adminsRole: string
  studentsRole: string
  categories: Category[]
}

export interface SyncFacts {
  /** The server the saved course uses, as far as it can be told. */
  serverBefore: string | undefined
  /** The one connected server a sync would use after this save, if any. */
  serverAfter: string | undefined
  /** A sync or a Discord deletion is unfinished. */
  syncBlocked: boolean
  /** SRV-17 — roles with a saved change no sync has applied. */
  waitingRoles: readonly ('admins' | 'students')[]
}

export interface SyncQuestion {
  /** A renamed category or channel would be created beside the old one. */
  renamed: boolean
  /** Existing channels would move to a new role. */
  roleMoved: boolean
}

/** How `@bloombot/db`'s `normalizeRoleName` compares two role names. */
const roleName = (name: string) => name.trim().toLowerCase()

const channelKey = (category: string, channel: string) =>
  `${normalizeCategoryName(category)}\n${normalizeChannelName(channel)}`

/**
 * What the form lists that neither the saved course nor a sync has shown to
 * exist. Removals, private channels and admins-only choices are not looked at.
 */
function newNames(saved: Category[], form: Category[]) {
  const categories = new Set<string>()
  const channels = new Set<string>()
  for (const category of saved) {
    categories.add(normalizeCategoryName(category.name))
    for (const channel of category.channels) {
      channels.add(channelKey(category.name, channel.name))
    }
  }
  // Rows a sync brought are unsaved, but already on Discord.
  for (const category of form) {
    if (category.discordName !== undefined) {
      categories.add(normalizeCategoryName(category.discordName))
    }
    for (const channel of category.channels) {
      if (
        channel.discordName !== undefined &&
        channel.discordCategory !== undefined
      ) {
        categories.add(normalizeCategoryName(channel.discordCategory))
        channels.add(channelKey(channel.discordCategory, channel.discordName))
      }
    }
  }

  let added = false
  let renamed = false
  for (const category of form) {
    // A blank name is refused by the server; there is nothing to create.
    if (category.name.trim() === '') continue
    if (!categories.has(normalizeCategoryName(category.name))) {
      added = true
      const was = category.stored?.name ?? category.discordName
      if (was !== undefined) renamed = true
    }
    for (const channel of category.channels) {
      if (channel.private || channel.name.trim() === '') continue
      if (channels.has(channelKey(category.name, channel.name))) continue
      added = true
      const was = channel.stored?.name ?? channel.discordName
      if (
        was !== undefined &&
        normalizeChannelName(was) !== normalizeChannelName(channel.name)
      ) {
        renamed = true
      }
    }
  }
  return { added, renamed }
}

/** What to ask on saving `form` over `saved`; `undefined` to just save. */
export function syncQuestion(
  saved: Course,
  form: Course,
  facts: SyncFacts
): SyncQuestion | undefined {
  const { serverBefore, serverAfter, syncBlocked, waitingRoles } = facts
  if (!form.discordEnabled || serverAfter === undefined || syncBlocked) {
    return undefined
  }

  const sameServer = saved.discordEnabled && serverBefore === serverAfter
  const changedRoles = (['admins', 'students'] as const).filter((role) => {
    const field = `${role}Role` as const
    const next = roleName(form[field])
    // A cleared role is nothing a sync can apply.
    return next !== '' && next !== roleName(saved[field])
  })

  // A new server has nothing of this course yet, so no old name or old role.
  if (!sameServer) {
    const listsSomething = form.categories.some(
      (category) => category.name.trim() !== ''
    )
    return listsSomething || changedRoles.length > 0
      ? { renamed: false, roleMoved: false }
      : undefined
  }

  const { added, renamed } = newNames(saved.categories, form.categories)
  if (!added && changedRoles.length === 0) return undefined
  return {
    renamed,
    // A role that had no name has no channels to move, unless one is waiting.
    roleMoved: changedRoles.some(
      (role) =>
        roleName(saved[`${role}Role`]) !== '' || waitingRoles.includes(role)
    ),
  }
}
