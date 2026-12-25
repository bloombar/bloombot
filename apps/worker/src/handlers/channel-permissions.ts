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
  hasPermissions,
  heldPermissions,
  PERMISSION_NAMES,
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
  /** SRV-17 — each role's earlier ids, where a change is still to be applied. */
  former?: { admins: string[]; students: string[] }
}

/** SRV-17 — the ids of the earlier names a role change is still waiting on. */
function formerRoles(
  course: ScaffoldRun['course'],
  roles: DiscordRole[],
  current: (string | undefined)[]
): { admins: string[]; students: string[] } {
  const ids = (names: string[] | null | undefined) =>
    (names ?? [])
      .flatMap((name) => resolveRoleId(roles, name) ?? [])
      .filter((id) => !current.includes(id))
  return {
    admins: ids(course.pendingAdminsRoles),
    students: ids(course.pendingStudentsRoles),
  }
}

/**
 * `overwrites` as SRV-17's pending move will leave them for the new roles: each
 * without an entry of its own is given its earliest old role's.
 */
function afterMove(
  overwrites: DiscordPermissionOverwrite[],
  ids: SubjectIds
): DiscordPermissionOverwrite[] {
  let moved = overwrites
  for (const [id, former] of [
    [ids.adminsRoleId, ids.former?.admins],
    [ids.studentsRoleId, ids.former?.students],
  ] as const) {
    if (!id || moved.some((entry) => entry.id === id)) continue
    const [held] = (former ?? []).flatMap(
      (old) => moved.find((entry) => entry.type === 0 && entry.id === old) ?? []
    )
    if (held) moved = [...moved, { ...held, id }]
  }
  return moved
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
 * What `@everyone`, or a member holding one role besides, is allowed in a
 * place: the server's permissions for those roles, then the place's overwrites
 * for them, as Discord works it out. Nothing at all where they cannot view. A
 * server with no readable `@everyone` role allows nothing, so what is recreated
 * from it is closed.
 */
function allowedTo(
  roleId: string,
  guildId: string,
  roles: DiscordRole[],
  overwrites: DiscordPermissionOverwrite[]
): ReadonlySet<string> {
  const targets = [...new Set([guildId, roleId])]
  const held = new Set<string>(
    roles
      .filter((role) => targets.includes(role.id))
      .flatMap((role) => permissionNames(role.permissions ?? '0').names)
  )
  if (held.has('administrator')) return new Set(PERMISSION_NAMES)
  for (const target of targets) {
    const entry = overwrites.find(
      (other) => other.type === 0 && other.id === target
    )
    if (!entry) continue
    for (const name of permissionNames(entry.deny).names) held.delete(name)
    for (const name of permissionNames(entry.allow).names) held.add(name)
  }
  return held.has('view_channel') ? held : new Set()
}

/** `allowedTo`, as the two things a record states: viewing and posting. */
function accessOf(
  roleId: string,
  guildId: string,
  roles: DiscordRole[],
  overwrites: DiscordPermissionOverwrite[]
): { view: boolean; send: boolean } {
  const held = allowedTo(roleId, guildId, roles, overwrites)
  return { view: held.has('view_channel'), send: held.has('send_messages') }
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
    else if (own.send && seen.everyone?.deny.includes('send_messages')) {
      // Also where `@everyone` cannot view: Administrator passes that deny.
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
  const former = formerRoles(course, run.roles, [
    guildId,
    adminsRoleId,
    studentsRoleId,
  ])
  const formerRoleIds = [...former.admins, ...former.students]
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

  /** Returns how many places could not be read in full. */
  const store = (organizationId: string, db: Database): number => {
    const partly = courses.recordCoursePermissions(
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
    return partly || 0
  }

  return { observe, listed, store }
}

/**
 * SRV-18 — whether a category already in Discord lets `@everyone` or either
 * role do something there that a channel given the category's record would
 * not. Such a channel, though recorded as synced, may not simply inherit.
 */
function moreOpenThanRecorded(
  existing: DiscordPermissionOverwrite[],
  recorded: schema.StoredPermissions | null,
  ids: SubjectIds,
  roles: DiscordRole[]
): boolean {
  const wanted = recordedOverwrites(recorded, ids).overwrites
  if (wanted.length === 0) return false
  // Both as the roles stand and as a waiting change would leave them: Discord
  // may refuse the move, or SRV-17 may leave this category alone.
  const states = [existing, afterMove(existing, ids)]
  return [ids.guildId, ids.adminsRoleId, ids.studentsRoleId].some((id) => {
    if (!id) return false
    const then = allowedTo(id, ids.guildId, roles, wanted)
    return states.some((there) =>
      [...allowedTo(id, ids.guildId, roles, there)].some(
        (name) => !then.has(name)
      )
    )
  })
}

/**
 * SRV-18 — the record a channel about to be created is given: its own, or its
 * category's when it has none of its own (recorded as synced, which a course
 * file writes as no permissions at all) and the category it is created in,
 * already there, is more open than that record. Never for an admins-only
 * channel, which with no record is closed by SRV-3's own overwrites.
 */
export function channelRecord(
  channel: {
    permissions?: schema.StoredPermissions | null | undefined
    adminsOnly: boolean
  },
  category: schema.StoredPermissions | null,
  /** The overwrites of a category already in Discord; absent for a new one. */
  existing: DiscordPermissionOverwrite[] | undefined,
  ids: SubjectIds,
  roles: DiscordRole[]
): { permissions: schema.StoredPermissions | null; fromCategory: boolean } {
  const fromCategory =
    existing !== undefined &&
    !channel.adminsOnly &&
    !hasPermissions(channel.permissions) &&
    moreOpenThanRecorded(existing, category, ids, roles)
  return {
    permissions: fromCategory ? category : (channel.permissions ?? null),
    fromCategory,
  }
}

/** SRV-18 — every category and channel a scaffold of `course` will create, with the record it will be given. */
function placesToCreate(
  course: ScaffoldRun['course'],
  existing: DiscordChannel[],
  ids: SubjectIds,
  roles: DiscordRole[]
) {
  const places: {
    permissions: schema.StoredPermissions | null
    adminsOnly: boolean
  }[] = []
  // The first category of a name, and one of each channel name within it, as
  // the scaffold's own loop matches.
  const planned = new Map<
    string,
    {
      names: Set<string>
      overwrites: DiscordPermissionOverwrite[] | undefined
    }
  >()
  for (const category of course.categories) {
    const key = normalizeCategoryName(category.name)
    let there = planned.get(key)
    if (!there) {
      const found = existing.find(
        (entry) =>
          entry.type === CHANNEL_TYPE_GUILD_CATEGORY &&
          normalizeCategoryName(entry.name) === key
      )
      if (!found) {
        places.push({ permissions: category.permissions, adminsOnly: false })
      }
      there = {
        names: new Set(
          existing
            .filter((entry) => found && entry.parentId === found.id)
            .map((entry) => normalizeChannelName(entry.name))
        ),
        overwrites: found ? (found.permissionOverwrites ?? []) : undefined,
      }
      planned.set(key, there)
    }
    for (const channel of category.channels) {
      const name = normalizeChannelName(channel.name)
      if (channel.private || there.names.has(name)) continue
      there.names.add(name)
      places.push({
        permissions: channelRecord(
          channel,
          category.permissions,
          there.overwrites,
          ids,
          roles
        ).permissions,
        adminsOnly: channel.adminsOnly,
      })
    }
  }
  return places
}

/**
 * The ids to judge a course's roles by before, or after, they are resolved: a
 * role it names that has no id yet, or could not be given one, stands as a
 * role with no permissions of its own.
 */
function idsOrStandIns(
  course: ScaffoldRun['course'],
  guildId: string,
  adminsRoleId: string | undefined,
  studentsRoleId: string | undefined,
  roles: DiscordRole[]
): SubjectIds {
  return {
    guildId,
    adminsRoleId:
      course.adminsRole === null ? undefined : (adminsRoleId ?? 'admins'),
    studentsRoleId:
      course.studentsRole === null ? undefined : (studentsRoleId ?? 'students'),
    former: formerRoles(course, roles, [guildId, adminsRoleId, studentsRoleId]),
  }
}

/**
 * SRV-18 — fails for good, before any category or channel is created, when a
 * role the course names could not be resolved or made and a place about to be
 * created records something for it: skipping it could open that place.
 */
export function requireRecordedRoles({
  course,
  existing,
  roles,
  guildId,
  adminsRoleId,
  studentsRoleId,
}: {
  course: ScaffoldRun['course']
  existing: DiscordChannel[]
  roles: DiscordRole[]
  guildId: string
  adminsRoleId: string | undefined
  studentsRoleId: string | undefined
}): void {
  const places = placesToCreate(
    course,
    existing,
    idsOrStandIns(course, guildId, adminsRoleId, studentsRoleId, roles),
    roles
  )
  const missing = (
    [
      ['admins', course.adminsRole, adminsRoleId],
      ['students', course.studentsRole, studentsRoleId],
    ] as const
  ).filter(
    ([subject, name, id]) =>
      name !== null &&
      id === undefined &&
      places.some(
        ({ permissions, adminsOnly }) =>
          safePermissions(permissions ?? {}, { adminsOnly }).permissions[
            subject
          ]
      )
  )
  if (missing.length === 0) return
  const named = missing
    .map(([subject, name]) => `${subject} role “${name}”`)
    .join(' and its ')
  throw Object.assign(
    new Error(
      `No category or channel was created. The course’s recorded permissions include its ${named}, not in the Discord server and not able to be created. Create it in Discord, or let the bot manage roles, then sync again.`
    ),
    { permanent: true }
  )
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
  // A named role is resolved or created later.
  const ids = idsOrStandIns(
    course,
    guildId,
    course.adminsRole === null
      ? undefined
      : resolveRoleId(roles, course.adminsRole),
    course.studentsRole === null
      ? undefined
      : resolveRoleId(roles, course.studentsRole),
    roles
  )
  const applied = placesToCreate(course, existing, ids, roles).flatMap(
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
 * created place, and (under keys no permission has) the places given denies of
 * an unnamed role or their category's record. Kept in the job's payload so that a retry, which finds those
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
  /** How many places were noted under one of the other keys. */
  const count = (key: '#folded' | '#closed') => places.get(key)?.size ?? 0
  const report = () =>
    [...places]
      .filter(([key]) => !key.startsWith('#'))
      .map(([permission, ids]) => ({ permission, places: ids.size }))
      .sort((a, b) => a.permission.localeCompare(b.permission))
  return { add, save, report, count }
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
  /** Denies moved to `@everyone` from a role with no id. */
  folded: string[]
} {
  const { permissions } = safePermissions(recorded ?? {}, { adminsOnly })
  if (PERMISSION_SUBJECTS.every((subject) => !permissions[subject])) {
    return { overwrites: [], names: [], leftOut: [], folded: [] }
  }
  if (adminsOnly) {
    const everyone = permissions.everyone ?? { allow: [], deny: [] }
    permissions.everyone = {
      allow: everyone.allow,
      deny: [...new Set([...everyone.deny, 'view_channel'])],
    }
    // The admins role can always view it, whatever its own entry says.
    const admins = permissions.admins ?? {
      allow: ['view_channel', 'send_messages'],
      deny: [],
    }
    permissions.admins = {
      allow: [...new Set([...admins.allow, 'view_channel'])],
      deny: admins.deny.filter((name) => name !== 'view_channel'),
    }
  }
  const subjects = {
    everyone: ids.guildId,
    admins: ids.adminsRoleId,
    students: ids.studentsRoleId,
  }
  // A subject with no id here is a role the course does not name
  // (`requireRecordedRoles` has refused the other case). Its denies fall on
  // everyone, the closed side, and whoever had one of them through `@everyone`
  // is allowed it back: what was viewable by an allow, and posting by default.
  const folded = new Set<string>(
    (['admins', 'students'] as const)
      .filter((subject) => !subjects[subject])
      .flatMap((subject) => permissions[subject]?.deny ?? [])
      .filter((name) => !permissions.everyone?.deny.includes(name))
  )
  if (folded.size > 0) {
    const everyone = permissions.everyone ?? { allow: [], deny: [] }
    for (const subject of ['admins', 'students'] as const) {
      if (!subjects[subject]) continue
      const own = permissions[subject] ?? { allow: [], deny: [] }
      const back = everyone.allow.filter(
        (name) => folded.has(name) && !own.deny.includes(name)
      )
      if (folded.has('send_messages') && !own.deny.includes('send_messages')) {
        back.push('send_messages')
      }
      if (back.length === 0) continue
      permissions[subject] = {
        allow: [...new Set([...own.allow, ...back])],
        deny: own.deny,
      }
    }
    permissions.everyone = {
      allow: everyone.allow.filter((name) => !folded.has(name)),
      deny: [...everyone.deny, ...folded],
    }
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
  return {
    overwrites,
    names: [...names].sort(),
    leftOut: [...leftOut],
    folded: [...folded],
  }
}

/** SRV-18 — the bot's own overwrite, also allowing it what was folded onto everyone. */
export function botKeeping(
  bot: DiscordPermissionOverwrite,
  folded: string[],
  held: ReadonlySet<string> | undefined
): DiscordPermissionOverwrite {
  if (folded.length === 0) return bot
  return {
    ...bot,
    allow: permissionBits([
      ...new Set([
        ...permissionNames(bot.allow).names,
        ...folded.filter((name) => held?.has(name)),
      ]),
    ]),
  }
}
