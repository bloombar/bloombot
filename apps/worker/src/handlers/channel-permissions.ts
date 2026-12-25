/**
 * SRV-18: between Discord's permission overwrites (ids and bits) and the
 * permissions a course records (three subjects and names). `observePermissions`
 * reads them for a sync; `recordedOverwrites` turns them back into overwrites
 * for a category or channel about to be created. Which names may pass either
 * way is `@bloombot/discord-rest`'s `safePermissions`.
 */

import {
  courses,
  normalizeChannelName,
  type Database,
  type schema,
} from '@bloombot/db'
import {
  PERMISSION_SUBJECTS,
  permissionBits,
  permissionNames,
  safePermissions,
  type ChannelPermissions,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
} from '@bloombot/discord-rest'

import { resolveRoleId, type ScaffoldRun } from './discord-scaffold.js'

/** Text and announcement: the channel types a course channel can be. */
const RECORDED_CHANNEL_TYPES = new Set([0, 5])

export interface SubjectIds {
  /** `@everyone`'s role id, which is the guild's. */
  guildId: string
  adminsRoleId: string | undefined
  studentsRoleId: string | undefined
}

/** The overwrites that are not the bot's own, as one comparable string. */
function fingerprint(
  overwrites: DiscordPermissionOverwrite[],
  botUserId: string
): string {
  return overwrites
    .filter((entry) => entry.id !== botUserId)
    .map((entry) => `${entry.id}:${entry.type}:${entry.allow}:${entry.deny}`)
    .sort()
    .join()
}

/**
 * What to record for one category, or for one channel when
 * `categoryOverwrites` is given. A channel synced with its category (none of
 * its own, or a copy of the category's, which is how Discord reports one)
 * records nothing of its own. `undefined` when an old role still has an
 * overwrite here (SRV-17): the stored value is then left alone.
 */
export function observePermissions({
  overwrites,
  categoryOverwrites,
  ids,
  botUserId,
  formerRoleIds,
  adminsOnly = false,
}: {
  overwrites: DiscordPermissionOverwrite[]
  categoryOverwrites?: DiscordPermissionOverwrite[]
  ids: SubjectIds
  botUserId: string
  formerRoleIds: readonly string[]
  adminsOnly?: boolean
}): courses.ObservedPermissions | undefined {
  if (
    overwrites.some(
      (entry) => entry.type === 0 && formerRoleIds.includes(entry.id)
    )
  ) {
    return undefined
  }
  if (
    categoryOverwrites &&
    (overwrites.length === 0 ||
      fingerprint(overwrites, botUserId) ===
        fingerprint(categoryOverwrites, botUserId))
  ) {
    return { inherits: true, permissions: {} }
  }

  const subjects = {
    everyone: ids.guildId,
    admins: ids.adminsRoleId,
    students: ids.studentsRoleId,
  }
  const seen: ChannelPermissions = {}
  let otherRoles = 0
  let members = 0
  let unknown = 0
  for (const entry of overwrites) {
    if (entry.type === 1) {
      if (entry.id !== botUserId) members += 1
      continue
    }
    const subject = PERMISSION_SUBJECTS.find(
      (name) => subjects[name] === entry.id
    )
    if (!subject) {
      otherRoles += 1
      continue
    }
    const allow = permissionNames(entry.allow)
    const deny = permissionNames(entry.deny)
    unknown += allow.unknown + deny.unknown
    seen[subject] = { allow: allow.names, deny: deny.names }
  }
  const { permissions, dropped } = safePermissions(seen, { adminsOnly })
  const stored: schema.StoredPermissions = { ...permissions }
  if (otherRoles > 0) stored.otherRoles = otherRoles
  if (members > 0) stored.members = members
  if (dropped + unknown > 0) stored.dropped = dropped + unknown
  return { inherits: false, permissions: stored }
}

/**
 * One sync's reading of permissions: `observe` for a row it returns, `listed`
 * for a category the course has, then `store` for all that was `listed`.
 */
export function permissionReading(run: ScaffoldRun) {
  const { course, guildId, botUserId, adminsRoleId, studentsRoleId } = run
  // SRV-17 — the roles' old ids, where a change is still to be applied.
  const formerRoleIds = [
    ...(course.pendingAdminsRoles ?? []),
    ...(course.pendingStudentsRoles ?? []),
  ]
    .flatMap((name) => resolveRoleId(run.roles, name) ?? [])
    .filter(
      (id) => id !== guildId && id !== adminsRoleId && id !== studentsRoleId
    )
  const observed: courses.ObservedCategory[] = []

  const observe = (
    channel: DiscordChannel,
    category?: DiscordChannel,
    adminsOnly = false
  ) =>
    observePermissions({
      overwrites: channel.permissionOverwrites ?? [],
      ...(category
        ? { categoryOverwrites: category.permissionOverwrites ?? [] }
        : {}),
      ids: { guildId, adminsRoleId, studentsRoleId },
      botUserId,
      formerRoleIds,
      adminsOnly,
    })

  const listed = (
    declared: ScaffoldRun['course']['categories'][number],
    category: DiscordChannel,
    children: DiscordChannel[]
  ): void => {
    observed.push({
      name: declared.name,
      observed: observe(category),
      channels: declared.channels.flatMap((wanted) => {
        // The first of the name, as the scaffold matches.
        const channel = children.find(
          (entry) =>
            RECORDED_CHANNEL_TYPES.has(entry.type) &&
            normalizeChannelName(entry.name) ===
              normalizeChannelName(wanted.name)
        )
        if (!channel || wanted.private) return []
        const seen = observe(channel, category, wanted.adminsOnly)
        return seen ? [{ name: wanted.name, observed: seen }] : []
      }),
    })
  }

  const store = (organizationId: string, db: Database): void => {
    courses.recordCoursePermissions(
      organizationId,
      course.id,
      course,
      observed,
      [
        ...(adminsRoleId ? [] : ['admins' as const]),
        ...(studentsRoleId ? [] : ['students' as const]),
      ],
      db
    )
  }

  return { observe, listed, store }
}

/**
 * The overwrites recorded permissions stand for in this server, without the
 * bot's, and the names in them. A subject with no role id is skipped. `[]`
 * means there is nothing to apply, so the caller creates as it would with
 * nothing recorded.
 *
 * With `adminsOnly`, whatever was recorded, `@everyone` is denied view, no
 * `everyone` or `students` view is allowed, and the admins role has its usual
 * access if nothing is recorded for it.
 */
export function recordedOverwrites(
  recorded: ChannelPermissions | null | undefined,
  ids: SubjectIds,
  { adminsOnly = false }: { adminsOnly?: boolean } = {}
): { overwrites: DiscordPermissionOverwrite[]; names: string[] } {
  const { permissions } = safePermissions(recorded ?? {}, { adminsOnly })
  if (PERMISSION_SUBJECTS.every((subject) => !permissions[subject])) {
    return { overwrites: [], names: [] }
  }
  if (adminsOnly) {
    const everyone = permissions.everyone ?? { allow: [], deny: [] }
    permissions.everyone = {
      allow: everyone.allow,
      deny: [...new Set([...everyone.deny, 'view_channel'])],
    }
    permissions.admins ??= {
      allow: ['view_channel', 'send_messages'],
      deny: [],
    }
  }
  const subjects = {
    everyone: ids.guildId,
    admins: ids.adminsRoleId,
    students: ids.studentsRoleId,
  }
  const names = new Set<string>()
  const overwrites = PERMISSION_SUBJECTS.flatMap((subject) => {
    const entry = permissions[subject]
    const id = subjects[subject]
    if (!entry || !id) return []
    for (const name of [...entry.allow, ...entry.deny]) names.add(name)
    return [
      {
        id,
        type: 0 as const,
        allow: permissionBits(entry.allow),
        deny: permissionBits(entry.deny),
      },
    ]
  })
  return { overwrites, names: [...names].sort() }
}
