/**
 * SRV-18: between Discord's permission overwrites (ids and bits) and the
 * permissions a course records (three subjects and names). `observePermissions`
 * reads them for a sync; `recordedOverwrites` turns them back into overwrites
 * for a category or channel about to be created. Which names may pass either
 * way is `@bloombot/discord-rest`'s `safePermissions`.
 */

import {
  courses,
  jobs,
  normalizeCategoryName,
  normalizeChannelName,
  type Database,
  type schema,
} from '@bloombot/db'
import {
  heldPermissions,
  PERMISSION_SUBJECTS,
  permissionLabel,
  permissionBits,
  permissionNames,
  safePermissions,
  type ChannelPermissions,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
  type DiscordRestClient,
  type DiscordRole,
  type PermissionSubject,
} from '@bloombot/discord-rest'
import type { JobContext } from '@bloombot/jobs'

import { resolveRoleId, type ScaffoldRun } from './discord-scaffold.js'

const CHANNEL_TYPE_GUILD_CATEGORY = 4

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
 * What `@everyone`, or a member holding one role besides, may view and post in
 * a place: the server's permissions for those roles, then the place's
 * overwrites for them, as Discord works it out. A server with no readable
 * `@everyone` role allows nothing, so what is recreated from it is closed.
 */
function accessOf(
  roleId: string,
  guildId: string,
  roles: DiscordRole[],
  overwrites: DiscordPermissionOverwrite[]
): { view: boolean; send: boolean } {
  const targets = [...new Set([guildId, roleId])]
  const held = new Set<string>(
    roles
      .filter((role) => targets.includes(role.id))
      .flatMap((role) => permissionNames(role.permissions ?? '0').names)
  )
  if (held.has('administrator')) return { view: true, send: true }
  for (const target of targets) {
    const entry = overwrites.find(
      (other) => other.type === 0 && other.id === target
    )
    if (!entry) continue
    for (const name of permissionNames(entry.deny).names) held.delete(name)
    for (const name of permissionNames(entry.allow).names) held.add(name)
  }
  const view = held.has('view_channel')
  return { view, send: view && held.has('send_messages') }
}

/**
 * SRV-18 — adds to what a place's overwrites say the view and send access the
 * three subjects actually had there, so that another server's defaults cannot
 * open it. Posting is stated only where the place can be seen. Other
 * server-wide permissions (threads, reactions, files) are not carried.
 */
function stateAccess(
  seen: ChannelPermissions,
  overwrites: DiscordPermissionOverwrite[],
  roles: DiscordRole[],
  ids: SubjectIds,
  adminsOnly: boolean
): void {
  const say = (
    subject: PermissionSubject,
    list: 'allow' | 'deny',
    name: 'view_channel' | 'send_messages'
  ) => {
    // An admins-only channel allows no view to anyone but the admins, and
    // saying so here would only count as dropped.
    if (adminsOnly && subject !== 'admins' && list === 'allow') return
    const entry = (seen[subject] ??= { allow: [], deny: [] })
    if (!entry[list].includes(name)) entry[list].push(name)
  }
  const everyone = accessOf(ids.guildId, ids.guildId, roles, overwrites)
  say('everyone', everyone.view ? 'allow' : 'deny', 'view_channel')
  if (everyone.view) {
    say('everyone', everyone.send ? 'allow' : 'deny', 'send_messages')
  }
  for (const subject of ['admins', 'students'] as const) {
    const id = subject === 'admins' ? ids.adminsRoleId : ids.studentsRoleId
    if (!id) continue
    const own = accessOf(id, ids.guildId, roles, overwrites)
    // On an admins-only channel `@everyone` is closed whatever it could do,
    // so the admins' view is always stated.
    if (own.view !== everyone.view || (adminsOnly && subject === 'admins')) {
      say(subject, own.view ? 'allow' : 'deny', 'view_channel')
    }
    if (own.view && !own.send) say(subject, 'deny', 'send_messages')
    else if (own.send && everyone.view && !everyone.send) {
      say(subject, 'allow', 'send_messages')
    }
  }
}

/**
 * What to record for one category, or for one channel when
 * `categoryOverwrites` is given. A channel synced with its category (its
 * overwrites are the category's, which is how Discord reports one) records
 * nothing of its own. `undefined` when an old role still has an overwrite
 * here (SRV-17): the stored value is then left alone.
 */
export function observePermissions({
  overwrites,
  categoryOverwrites,
  ids,
  roles,
  botUserId,
  formerRoleIds,
  adminsOnly = false,
}: {
  overwrites: DiscordPermissionOverwrite[]
  categoryOverwrites?: DiscordPermissionOverwrite[]
  ids: SubjectIds
  /** The server's roles, with their server-wide permissions. */
  roles: DiscordRole[]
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
    fingerprint(overwrites, botUserId) ===
      fingerprint(categoryOverwrites, botUserId)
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
  stateAccess(seen, overwrites, roles, ids, adminsOnly)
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
      roles: run.roles,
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

/** SRV-18 — every category and channel a scaffold of `course` will create, with what it has recorded. */
function placesToCreate(
  course: ScaffoldRun['course'],
  existing: DiscordChannel[]
) {
  const places: {
    permissions: schema.StoredPermissions | null
    adminsOnly: boolean
  }[] = []
  // The first category of a name, and one of each channel name within it, as
  // the scaffold's own loop matches.
  const planned = new Map<string, Set<string>>()
  for (const category of course.categories) {
    const key = normalizeCategoryName(category.name)
    let channels = planned.get(key)
    if (!channels) {
      const found = existing.find(
        (entry) =>
          entry.type === CHANNEL_TYPE_GUILD_CATEGORY &&
          normalizeCategoryName(entry.name) === key
      )
      if (!found) {
        places.push({ permissions: category.permissions, adminsOnly: false })
      }
      channels = new Set(
        existing
          .filter((entry) => found && entry.parentId === found.id)
          .map((entry) => normalizeChannelName(entry.name))
      )
      planned.set(key, channels)
    }
    for (const channel of category.channels) {
      const name = normalizeChannelName(channel.name)
      if (channel.private || channels.has(name)) continue
      channels.add(name)
      places.push({
        permissions: channel.permissions,
        adminsOnly: channel.adminsOnly,
      })
    }
  }
  return places
}

/**
 * SRV-18 — before anything is created: what the bot may set, when something to
 * be created has recorded permissions (`undefined` when nothing does, and
 * nothing is asked of Discord). A recorded DENY the bot does not hold cannot
 * be applied, and leaving it out would open access, so it fails for good here.
 */
export async function checkRecordedPermissions({
  discordRestClient,
  botToken,
  course,
  guildId,
  botUserId,
  roles,
  existing,
}: {
  discordRestClient: DiscordRestClient
  botToken: string
  course: ScaffoldRun['course']
  guildId: string
  botUserId: string
  roles: DiscordRole[]
  existing: DiscordChannel[]
}): Promise<ReadonlySet<string> | undefined> {
  // Stand-in ids: a named role is resolved or created later.
  const ids = {
    guildId,
    adminsRoleId: course.adminsRole === null ? undefined : 'admins',
    studentsRoleId: course.studentsRole === null ? undefined : 'students',
  }
  const applied = placesToCreate(course, existing).flatMap(
    ({ permissions, adminsOnly }) =>
      recordedOverwrites(permissions, ids, { adminsOnly }).overwrites
  )
  if (applied.length === 0) return undefined

  const botRoles = new Set([
    guildId,
    ...(await discordRestClient.getGuildMemberRoleIds(
      botToken,
      guildId,
      botUserId
    )),
  ])
  const held = heldPermissions(
    roles
      .filter((role) => botRoles.has(role.id))
      .map((role) => role.permissions ?? '0')
  )
  const blocked = [
    ...new Set(applied.flatMap((entry) => permissionNames(entry.deny).names)),
  ]
    .filter((name) => !held.has(name))
    .sort()
  if (blocked.length > 0) {
    const names = blocked.map((name) => `“${permissionLabel(name)}”`).join(', ')
    const administrator = blocked.includes('manage_roles')
      ? ' (for “Manage Roles”, that means Administrator)'
      : ''
    throw Object.assign(
      new Error(
        `Nothing was created. The course’s recorded permissions block ${names}, and the bot cannot block a permission it does not have in this server. Give the bot’s role ${blocked.length === 1 ? 'that permission' : 'those permissions'} in Discord${administrator}, then sync again.`
      ),
      { permanent: true }
    )
  }
  return held
}

/**
 * SRV-18 — the ALLOWs this job left out for want of them, by permission and by
 * created place. Kept in the job's payload so that a retry, which finds those
 * places already there, still reports them.
 */
export function leftOutTally(context: JobContext) {
  const { organizationId, jobId, db } = context
  const payload = (): Record<string, unknown> => {
    const stored = jobs.getJob(organizationId, jobId, db)?.payload
    return stored ? (JSON.parse(stored) as Record<string, unknown>) : {}
  }
  const places = new Map<string, Set<string>>(
    Object.entries(
      (payload()['leftOut'] ?? {}) as Record<string, string[]>
    ).map(([name, ids]) => [name, new Set(ids)])
  )
  /** Writes the tally beside whatever else the payload holds. */
  const save = (): void => {
    if (places.size === 0) return
    jobs.updateRunningJobPayload(
      organizationId,
      jobId,
      {
        ...payload(),
        leftOut: Object.fromEntries(
          [...places].map(([name, ids]) => [name, [...ids]])
        ),
      },
      db
    )
  }
  const add = (names: string[], placeId: string): void => {
    if (names.length === 0) return
    for (const name of names) {
      places.set(name, (places.get(name) ?? new Set()).add(placeId))
    }
    save()
  }
  const report = () =>
    [...places]
      .map(([permission, ids]) => ({ permission, places: ids.size }))
      .sort((a, b) => a.permission.localeCompare(b.permission))
  return { add, save, report }
}

/**
 * The overwrites recorded permissions stand for in this server, without the
 * bot's, and the names in them. With `held`, an ALLOW the bot does not hold is
 * left out, keeping its entry, and named in `leftOut`. A subject with no role
 * id is skipped. `[]`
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
  {
    adminsOnly = false,
    held,
  }: { adminsOnly?: boolean; held?: ReadonlySet<string> | undefined } = {}
): {
  overwrites: DiscordPermissionOverwrite[]
  names: string[]
  leftOut: string[]
} {
  const { permissions } = safePermissions(recorded ?? {}, { adminsOnly })
  if (PERMISSION_SUBJECTS.every((subject) => !permissions[subject])) {
    return { overwrites: [], names: [], leftOut: [] }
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
  const leftOut = new Set<string>()
  const overwrites = PERMISSION_SUBJECTS.flatMap((subject) => {
    const entry = permissions[subject]
    const id = subjects[subject]
    if (!entry || !id) return []
    const allow = entry.allow.filter((name) => {
      if (!held || held.has(name)) return true
      leftOut.add(name)
      return false
    })
    for (const name of [...allow, ...entry.deny]) names.add(name)
    return [
      {
        id,
        type: 0 as const,
        allow: permissionBits(allow),
        deny: permissionBits(entry.deny),
      },
    ]
  })
  return { overwrites, names: [...names].sort(), leftOut: [...leftOut] }
}
