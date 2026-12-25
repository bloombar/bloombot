/**
 * SRV-16: which channels of a category may be private to a person. One
 * classification for the two reports that could otherwise name one: the
 * Discord sync's (SRV-14) and the scaffold's list of undeclared channels
 * (SRV-8).
 */

import {
  overwriteAllowsView,
  overwriteDeniesView,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
} from '@bloombot/discord-rest'

import {
  studentCategoryNumber,
  teamCategoryNumber,
} from './student-categories.js'

/** An overwrite naming one person (`type: 1`) who is not the bot. */
export function namesAPerson(
  overwrites: DiscordPermissionOverwrite[],
  botUserId: string
): boolean {
  return overwrites.some((entry) => entry.type === 1 && entry.id !== botUserId)
}

/**
 * Whether `@everyone` is actually denied view access on `overwrites` right
 * now, read directly rather than assumed (finding 4 of the SRV-6..8
 * rework). `overwrites` comes straight from Discord's own response
 * (`DiscordChannel.permissionOverwrites`) — `[]` when Discord did not carry
 * usable overwrites at all, which this correctly treats as "not denied"
 * (Discord's own default is that `@everyone` *can* see a channel unless
 * something says otherwise).
 */
export function everyoneIsDenied(
  overwrites: DiscordPermissionOverwrite[],
  guildId: string
): boolean {
  const everyoneOverwrite = overwrites.find((entry) => entry.id === guildId)
  return (
    everyoneOverwrite !== undefined && overwriteDeniesView(everyoneOverwrite)
  )
}

/**
 * Whether a channel is actually admins-only right now (finding 4 of the
 * SRV-6..8 rework) — read from `channelOverwrites` (the channel's own) when
 * it has any, since an explicit overwrite for `@everyone`/the students role
 * on the channel itself always decides it regardless of its category.
 * A channel with none of its own (SRV-3's "omitted entirely... the channel
 * then inherits its category's" — `client.ts`'s own `createGuildChannel` doc
 * comment) falls back to `categoryOverwrites` — the same cascade Discord
 * itself applies, one level deep, which is as deep as this platform's own
 * category/channel nesting ever goes.
 */
export function channelIsAdminsOnly(
  channelOverwrites: DiscordPermissionOverwrite[],
  categoryOverwrites: DiscordPermissionOverwrite[],
  studentsRoleId: string | undefined,
  guildId: string,
  formerStudentsRoleIds: readonly string[] = []
): boolean {
  const overwrites =
    channelOverwrites.length > 0 ? channelOverwrites : categoryOverwrites

  // SRV-17 — students still holding a role the course has moved on from can
  // read what that role is granted.
  if (
    overwrites.some(
      (entry) =>
        formerStudentsRoleIds.includes(entry.id) && overwriteAllowsView(entry)
    )
  ) {
    return false
  }

  // The students role, explicitly granted or denied view on `overwrites`,
  // always settles it — an admin-only channel/category never grants it.
  if (studentsRoleId) {
    const studentOverwrite = overwrites.find(
      (entry) => entry.id === studentsRoleId
    )
    if (studentOverwrite) return !overwriteAllowsView(studentOverwrite)
  }

  // No resolved students role, or no overwrite naming it: whether
  // `@everyone` itself is denied is the only signal left.
  return everyoneIsDenied(overwrites, guildId)
}

/**
 * `withheld`: may be private to one person, so never named. `private`: a team
 * channel, listed as private by a sync that names it, but not by a scaffold.
 */
export type ChannelPrivacy = 'ordinary' | 'private' | 'withheld'

/**
 * Judges one category by its name and everything in it. A record of who owns a
 * channel can be gone while the channel is not (a deleted course or person), so
 * the name and the sibling channels count too.
 */
export function readCategory({
  category,
  children,
  assigned,
  studentsRoleId,
  formerStudentsRoleIds,
  guildId,
  botUserId,
}: {
  category: DiscordChannel
  /** Every channel inside it, of any type. */
  children: DiscordChannel[]
  /** Channels on record as one person's own. */
  assigned: ReadonlySet<string>
  studentsRoleId: string | undefined
  /** SRV-17 — the students' old roles, while a change of role is pending. */
  formerStudentsRoleIds?: readonly string[] | undefined
  guildId: string
  botUserId: string
}) {
  const categoryOverwrites = category.permissionOverwrites ?? []
  // A channel with no overwrites of its own has its category's.
  const namesSomeone = (channel: DiscordChannel): boolean => {
    const own = channel.permissionOverwrites ?? []
    return namesAPerson(own.length > 0 ? own : categoryOverwrites, botUserId)
  }
  const adminsOnly = (channel: DiscordChannel): boolean =>
    channelIsAdminsOnly(
      channel.permissionOverwrites ?? [],
      categoryOverwrites,
      studentsRoleId,
      guildId,
      formerStudentsRoleIds
    )

  const studentNamed = studentCategoryNumber(category.name) !== undefined
  const teamNamed = teamCategoryNumber(category.name) !== undefined
  const recorded = children.some((entry) => assigned.has(entry.id))
  const holdsNamed = children.some(namesSomeone)
  // A category named for teams is not a student one just for holding a record.
  const studentCategory = studentNamed || (recorded && !teamNamed)

  const classify = (channel: DiscordChannel): ChannelPrivacy => {
    if (studentCategory) return 'withheld'
    if (teamNamed) {
      // On record as one student's own.
      if (assigned.has(channel.id)) return 'withheld'
      return namesSomeone(channel) || (adminsOnly(channel) && holdsNamed)
        ? 'private'
        : 'ordinary'
    }
    // May be a student's own, a tutor added or not; beside a person's channel,
    // an admins-only one may be a student's who was never resolved.
    return holdsNamed && (namesSomeone(channel) || adminsOnly(channel))
      ? 'withheld'
      : 'ordinary'
  }

  return { studentNamed, recorded, holdsNamed, adminsOnly, classify }
}
