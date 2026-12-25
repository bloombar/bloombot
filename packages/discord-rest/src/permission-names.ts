/**
 * SRV-18/PORT-9: the one table of Discord's channel permission names and bits
 * (API v10), and the rules for which of them may be recorded, carried in a
 * course file and applied. Names are stored and exported, never bit numbers.
 *
 * Bits are `BigInt` for the reason `channel-overwrites.ts` gives.
 */

const BITS = {
  create_instant_invite: 0,
  kick_members: 1,
  ban_members: 2,
  administrator: 3,
  manage_channels: 4,
  manage_guild: 5,
  add_reactions: 6,
  view_audit_log: 7,
  priority_speaker: 8,
  stream: 9,
  view_channel: 10,
  send_messages: 11,
  send_tts_messages: 12,
  manage_messages: 13,
  embed_links: 14,
  attach_files: 15,
  read_message_history: 16,
  mention_everyone: 17,
  use_external_emojis: 18,
  view_guild_insights: 19,
  connect: 20,
  speak: 21,
  mute_members: 22,
  deafen_members: 23,
  move_members: 24,
  use_vad: 25,
  change_nickname: 26,
  manage_nicknames: 27,
  manage_roles: 28,
  manage_webhooks: 29,
  manage_guild_expressions: 30,
  use_application_commands: 31,
  request_to_speak: 32,
  manage_events: 33,
  manage_threads: 34,
  create_public_threads: 35,
  create_private_threads: 36,
  use_external_stickers: 37,
  send_messages_in_threads: 38,
  use_embedded_activities: 39,
  moderate_members: 40,
  view_creator_monetization_analytics: 41,
  use_soundboard: 42,
  create_guild_expressions: 43,
  create_events: 44,
  use_external_sounds: 45,
  send_voice_messages: 46,
  set_voice_channel_status: 48,
  send_polls: 49,
  use_external_apps: 50,
  pin_messages: 51,
  bypass_slowmode: 52,
} as const

export type PermissionName = keyof typeof BITS

export const PERMISSION_NAMES = Object.keys(BITS) as PermissionName[]

/** Powers over the server or other people: never allowed to `everyone` or `students`. */
const MANAGEMENT: ReadonlySet<string> = new Set<PermissionName>([
  'kick_members',
  'ban_members',
  'administrator',
  'manage_channels',
  'manage_guild',
  'view_audit_log',
  'priority_speaker',
  'manage_messages',
  'mention_everyone',
  'view_guild_insights',
  'mute_members',
  'deafen_members',
  'move_members',
  'manage_nicknames',
  'manage_roles',
  'manage_webhooks',
  'manage_guild_expressions',
  'manage_events',
  'manage_threads',
  'moderate_members',
  'view_creator_monetization_analytics',
  'create_guild_expressions',
  'create_events',
  'pin_messages',
  'bypass_slowmode',
])

/** The only three targets whose permissions are recorded. */
export const PERMISSION_SUBJECTS = ['everyone', 'admins', 'students'] as const
export type PermissionSubject = (typeof PERMISSION_SUBJECTS)[number]

export interface SubjectPermissions {
  allow: string[]
  deny: string[]
}

export type ChannelPermissions = {
  [Subject in PermissionSubject]?: SubjectPermissions | undefined
}

export function isPermissionName(name: string): name is PermissionName {
  return Object.hasOwn(BITS, name)
}

/** Discord's decimal bitfield as names, counting the bits this table lacks. */
export function permissionNames(bitfield: string): {
  names: PermissionName[]
  unknown: number
} {
  let rest = /^\d+$/.test(bitfield) ? BigInt(bitfield) : 0n
  const names: PermissionName[] = []
  for (const name of PERMISSION_NAMES) {
    const bit = 1n << BigInt(BITS[name])
    if ((rest & bit) === 0n) continue
    names.push(name)
    rest &= ~bit
  }
  let unknown = 0
  for (; rest > 0n; rest >>= 1n) unknown += Number(rest & 1n)
  return { names, unknown }
}

/** Names as Discord's decimal bitfield. An unknown name adds nothing. */
export function permissionBits(names: readonly string[]): string {
  return names
    .filter(isPermissionName)
    .reduce((bits, name) => bits | (1n << BigInt(BITS[name])), 0n)
    .toString()
}

/**
 * SRV-18 — what may be recorded, carried or applied. Unknown names go; so does
 * a management ALLOW for `everyone` or `students`, and, on an admins-only
 * channel, their ALLOW of `view_channel`. Denies are always kept, and win over
 * an allow of the same name. A subject left with nothing is left out.
 * `dropped` counts what was removed for safety or for being unknown.
 */
export function safePermissions(
  permissions: ChannelPermissions,
  { adminsOnly = false }: { adminsOnly?: boolean } = {}
): { permissions: ChannelPermissions; dropped: number } {
  const safe: ChannelPermissions = {}
  let dropped = 0
  for (const subject of PERMISSION_SUBJECTS) {
    const entry = permissions[subject]
    if (!entry) continue
    const deny = [...new Set(entry.deny)].filter((name) => {
      if (isPermissionName(name)) return true
      dropped += 1
      return false
    })
    const allow = [...new Set(entry.allow)].filter((name) => {
      if (
        !isPermissionName(name) ||
        (subject !== 'admins' &&
          (MANAGEMENT.has(name) || (adminsOnly && name === 'view_channel')))
      ) {
        dropped += 1
        return false
      }
      return !deny.includes(name)
    })
    if (allow.length + deny.length > 0) safe[subject] = { allow, deny }
  }
  return { permissions: safe, dropped }
}

/** Whether there is anything here to apply. */
export function hasPermissions(
  permissions: ChannelPermissions | null | undefined
): boolean {
  return PERMISSION_SUBJECTS.some((subject) => permissions?.[subject])
}

/**
 * SRV-18 — what a bot holding these role bitfields (its own roles' and
 * `@everyone`'s) may set in a channel: Discord allows only what it holds
 * itself, `Administrator` being everything, and setting `manage_roles` needs
 * `Administrator`.
 */
export function heldPermissions(
  roleBitfields: readonly string[]
): ReadonlySet<string> {
  const held = new Set<string>(
    roleBitfields.flatMap((bitfield) => permissionNames(bitfield).names)
  )
  if (held.has('administrator')) return new Set(PERMISSION_NAMES)
  held.delete('manage_roles')
  return held
}

/** A permission's name in words, for a person to find in Discord. */
export function permissionLabel(name: string): string {
  return name
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')
}

/**
 * PORT-9 — whether creating with these recorded permissions would leave
 * `@everyone` able to view; `undefined` when nothing in them would be applied,
 * so the usual permissions, or the category's, decide. `named` says which of
 * the two roles the course names.
 */
export function opensToEveryone(
  permissions: ChannelPermissions,
  named: { admins: boolean; students: boolean }
): boolean | undefined {
  // The denies of a role the course does not name are put on `@everyone`.
  const applied = PERMISSION_SUBJECTS.some(
    (subject) =>
      permissions[subject] &&
      (subject === 'everyone' ||
        named[subject] ||
        permissions[subject].deny.length > 0)
  )
  if (!applied) return undefined
  return !PERMISSION_SUBJECTS.some(
    (subject) =>
      (subject === 'everyone' || !named[subject]) &&
      permissions[subject]?.deny.includes('view_channel')
  )
}
