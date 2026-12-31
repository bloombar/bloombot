/**
 * The `discordServers.scaffold` job handler (SRV-6..8) — this platform's
 * `hydrate_server.py`, moved behind the queue the previous slice built, and
 * the first real handler `apps/worker` registers (its own module comment,
 * before this slice, said none was — see `index.ts`).
 *
 * `createDiscordScaffoldHandler` closes over the two dependencies a job
 * handler cannot get from `JobContext` (`@bloombot/jobs`'s own registry.ts)
 * — a `DiscordRestClient` and the bot token every guild-management call
 * needs — the same factory shape `@bloombot/openai`'s
 * `createOpenAiModelClient` already uses for its own closed-over API key.
 *
 * SRV-7's idempotence: every category and channel this handler creates is
 * matched against the guild's existing ones *by name* (case- and
 * whitespace-insensitive, the same normalization `discord_manager.py`'s own
 * `get_category_id`/`get_channel_id` already apply) before it creates
 * anything — what already exists is left alone, what is missing is
 * created, and the returned `ScaffoldReport` names both. Two categories (or
 * two channels in the same category) that share a name after that
 * normalization are indistinguishable to this match — the first one found
 * wins, and the second is treated as "already present" even though it is a
 * different row; `docs/DECISIONS.md` has the fuller reasoning for why this
 * is an acceptable simplification for this slice rather than a bug to
 * chase (a course's own categories are named by an instructor who has every
 * reason not to reuse a name, and the platform's own `courses.save` action
 * does not police it either). A *channel*'s own name needs one more
 * transform before that comparison: Discord silently slugs a `GUILD_TEXT`
 * channel's name at creation (lowercases it, collapses whitespace to `-`),
 * so a declared `general chat` comes back from the guild as `general-chat`
 * — `normalizeChannelName`, below, applies that same transform to both
 * sides before comparing, which `normalizeName` alone does not (finding 1 of
 * the SRV-6..8 rework). Categories are not slugged this way and keep using
 * `normalizeName`.
 *
 * SRV-8: scaffolding never deletes. `DiscordRestClient`'s one deletion,
 * `deleteGuildChannel`, is SRV-13's (`discord-delete.ts`) and is never called
 * from here, even for a guild holding a category or channel the course no
 * longer declares — `undeclaredCategories`/`undeclaredChannels` in
 * the report below are exactly that: named (unless possibly private to a
 * person, SRV-16, which are only counted), never touched. Both are diffed
 * against every course *this organization* declares, not only the one being
 * scaffolded (finding 2/3 of the rework) — a guild can host more than one
 * course at once (one Discord server binding per organization, courses
 * spread across its projects), so diffing against a single course's own
 * declarations reported every other course's categories and channels as
 * undeclared, which is precisely the "hand-delete a live course's channels"
 * outcome SRV-8 exists to prevent.
 *
 * SRV-9 is the one deliberate exception to that structural no-edit, and it
 * is narrow on purpose: a course category denies `@everyone`, and Discord
 * applies that denial to the bot too unless it is missing from a category's
 * or channel's own overwrites — so an `already_present` category or channel
 * this run adopts gets a single `PUT /channels/{id}/permissions/{botId}`
 * whenever the bot is missing there, and nowhere else. That repair applies
 * one level deeper than it first shipped: an `already_present` *category*
 * missing the bot has been repaired since `allowBotOverwrite` existed
 * (below), but an `already_present` *channel* with its own overwrites
 * (Discord copies a category's overwrites into a channel at creation, then
 * stops syncing them the moment the channel gets any of its own) did not
 * inherit that fix and stayed silently unreachable — D-51 has the fuller
 * reasoning, including why a channel with *no* overwrites of its own is
 * left alone entirely (it already inherits the category's, repair
 * included, and writing to it would only desync it from the category in
 * Discord's UI).
 *
 * A category or channel this run finds `already_present` never had any
 * *other* permission written by this run (SRV-8's structural no-edit,
 * SRV-9's one exception above) — so
 * `ScaffoldCategoryReport.everyoneDenied`/`ScaffoldChannelReport.adminsOnly`
 * for one of those is *read* from Discord's own response (including the
 * bot's own repair, if this run made one), not copied from what the course
 * declares, and `establishedByThisRun: false` says so (finding 4 of the
 * rework). See `docs/DECISIONS.md` for what a wrong observed value means
 * for an instructor, given this package's structural inability to fix it.
 */

import {
  courses,
  discordServers,
  normalizeCategoryName,
  rosterChannelAssignments,
  type Database,
} from '@bloombot/db'
import type { JobContext, JobHandler } from '@bloombot/jobs'
import {
  allowBotOverwrite,
  allowRoleOverwrite,
  denyEveryoneOverwrite,
  describeDiscordError,
  DiscordRequestError,
  normalizeChannelName,
  type DiscordChannel,
  type DiscordPermissionOverwrite,
  type DiscordRestClient,
  type UnresolvedRoleEntry,
} from '@bloombot/discord-rest'

import {
  channelIsAdminsOnly,
  everyoneIsDenied,
  namesAPerson,
  readCategory,
} from './channel-privacy.js'
import {
  botKeeping,
  channelRecord,
  checkRecordedPermissions,
  requireRecordedRoles,
  leftOutTally,
  recordedOverwrites,
} from './channel-permissions.js'
import {
  reconcileRenamedRoles,
  recordRoleUse,
  type RoleNameReport,
} from './role-changes.js'

type CourseWithCategories = NonNullable<ReturnType<typeof courses.getCourse>>
type CourseCategoryWithChannels = CourseWithCategories['categories'][number]

/** Discord's own channel-type enum (API v10) — the one value this handler needs to tell a category apart from a text channel in `listGuildChannels`' own flat list. */
const CHANNEL_TYPE_GUILD_CATEGORY = 4

/** SRV-4's placeholder — a bare category (a plain string in the YAML this table mirrors, per `schema.ts`'s own `courseCategories` comment) declares no channels of its own, so while it is empty on Discord it gets exactly one, named `temp`, to keep Discord from hiding it. It is created with no permissions of its own, so it has its category's. `discord-delete.ts` (SRV-20) leaves the same one behind. */
export const PLACEHOLDER_CHANNEL_NAME = 'temp'

/** The most channels Discord lets one category hold. */
const MAX_CHANNELS_PER_CATEGORY = 50

/**
 * The job `kind` this handler is registered under (`index.ts`), and the one
 * `@bloombot/actions`' `discordServers.scaffold` action enqueues
 * (`packages/actions/src/actions/discord-servers.ts`) — the two packages
 * cannot share this as an import (an app does not import from another app,
 * and a package does not depend on `apps/worker`), so it is a literal
 * string in both places, matched by this comment cross-referencing the
 * other rather than a shared constant.
 */
export const DISCORD_SCAFFOLD_JOB_KIND = 'discordServers.scaffold'

export interface DiscordScaffoldHandlerDependencies {
  discordRestClient: DiscordRestClient
  /** The same bot token `apps/bot`'s own gateway connection uses — this handler reaches Discord over REST with it (this file's own module comment), never a gateway connection of its own. */
  botToken: string
}

export interface ScaffoldChannelReport {
  name: string
  status: 'created' | 'already_present'
  /**
   * Whether this channel is actually admins-only right now. For `status:
   * 'created'` this is exactly what this run just requested (SRV-3) — a
   * fact, not an observation. For `status: 'already_present'` this run wrote
   * nothing (SRV-8), so it is read from the channel's own overwrites
   * instead, falling back to its category's cascade for a channel with none
   * of its own — see `channelIsAdminsOnly`, below. Finding 4 of the SRV-6..8
   * rework: this used to be copied from the *declaration* regardless of
   * status, so an instructor who set `admins_only: true` on a channel
   * students could already read was told `adminsOnly: true` even though
   * nothing had changed.
   */
  adminsOnly: boolean
  /** `true` only for `status: 'created'` — whether `adminsOnly` above is a permission state this run actually set, or merely one it observed on a pre-existing channel it never wrote to. See this file's own module comment and `docs/DECISIONS.md`. */
  establishedByThisRun: boolean
  /**
   * SRV-9's own field, distinct from `establishedByThisRun` above: `true`
   * only for `status: 'already_present'`, and only when this run found the
   * bot missing from *this channel's own* overwrites and wrote it a single
   * `PUT /channels/{id}/permissions/{id}` to fix that (D-51) — the channel
   * half of the same repair `already_present` categories have had since
   * `allowBotOverwrite`. `false` for a channel that inherits its category's
   * overwrites (nothing of its own to be missing the bot from) and for one
   * that already named the bot, so an instructor can tell "I just fixed
   * this" from "this was already fine" instead of both collapsing into
   * `already_present`.
   */
  accessRepaired: boolean
}

export interface ScaffoldCategoryReport {
  name: string
  status: 'created' | 'already_present'
  /**
   * Whether `@everyone` is actually denied view access on this category
   * right now — `true` unconditionally for `status: 'created'` (SRV-2 always
   * denies it at creation), read from the category's own overwrites for
   * `status: 'already_present'`, the same "observe, do not assume" fix as
   * `ScaffoldChannelReport.adminsOnly` (finding 4 of the SRV-6..8 rework): a
   * pre-existing, still-public category is never locked down by this run,
   * and every channel created inside it inherits that openness whether or
   * not this field says so honestly.
   */
  everyoneDenied: boolean
  /** `true` only for `status: 'created'` — see `ScaffoldChannelReport.establishedByThisRun`. */
  establishedByThisRun: boolean
  channels: ScaffoldChannelReport[]
  /** SRV-16 — private channels the course lists and Discord lacks: left uncreated, which is not a failure. Absent when there are none. */
  privateNotCreated?: string[]
}

/** SRV-6..8's own report — what `@bloombot/actions`' `jobs.get` read action hands back once a scaffold job succeeds. */
export interface ScaffoldReport extends RoleNameReport {
  courseId: string
  guildId: string
  categories: ScaffoldCategoryReport[]
  /** A category present in the guild that no course in this organization declares (SRV-8, finding 2 of the rework) — reported, never removed. */
  undeclaredCategories: string[]
  /** A channel present in a *declared* category that no course in this organization declares (SRV-8, finding 3 of the rework) — a category the organization does not declare at all is already covered by naming the category itself, above; this only names a channel one level inside a category that is still recognised. Reported, never removed. */
  undeclaredChannels: string[]
  /** SRV-16 — how many undeclared channels and categories are left out of the two lists above, since each may be private to a person and its name may say who. */
  undeclaredPrivate: number
  /**
   * A course role name (`adminsRole`/`studentsRole`) this run could not end
   * up with an id for — before SRV-10, that meant "absent from the guild"
   * (SRV-2's "skipped rather than treated as fatal"); since SRV-10, an
   * absent name is created rather than skipped (see `rolesCreated` below),
   * so this now means the name resolved to nothing *and* creating it
   * failed on a *permanent* Discord error too (requirement 6 — a `403` for
   * a bot missing Manage Roles, say; a transient failure, a `429` or a
   * transport error, is never caught here at all and instead throws out of
   * this function the same way every other Discord call in this file does,
   * so JOB-2 retries rather than this run reporting `succeeded` having
   * silently skipped a grant SRV-8 then forbids ever repairing).
   */
  unresolvedRoles: UnresolvedRoleEntry[]
  /** SRV-18 — recorded ALLOWs left out because the bot does not hold them: by permission name, in how many created places. Absent when none. */
  leftOutAllows?: { permission: string; places: number }[]
  /** SRV-18 — places where denies recorded for a role the course does not name were put on `@everyone`. Absent when none. */
  unnamedRoleDenies?: number
  /** SRV-18 — channels recorded as synced that were given their category's record, the category in Discord being more open. Absent when none. */
  closedInCategory?: number
  /** SRV-10: a course role name the guild lacked, created this run with an empty permission bitfield — never one that already resolved (`unresolvedRoles`' own doc comment covers what "still missing" means now). */
  rolesCreated: string[]
}

/**
 * Case- and whitespace-insensitive *role* name matching — `discord_manager.py`'s
 * own `.lower().strip()` comparison, carried over. Only used for
 * `resolveRoleId`, below — a *category*'s own name uses `normalizeCategoryName`
 * (`@bloombot/db`, BOT-13/PROJ-10) instead, which also removes every inner
 * whitespace character rather than merely trimming, matching what
 * `courses.ts`'s own save-time uniqueness check and `@bloombot/core`'s
 * `routeMessage` now both require. Role names are not part of that slice's
 * scope and keep this narrower, trim-only comparison unchanged.
 */
function normalizeName(name: string): string {
  return name.trim().toLowerCase()
}

/**
 * Finding 1 of the SRV-6..8 rework: Discord slugs a `GUILD_TEXT` channel's
 * own name at creation time — lowercases it and collapses each run of
 * whitespace to a single `-` — silently, with no way to opt out through the
 * API. A declared channel named `general chat` therefore comes back from
 * `listGuildChannels` as `general-chat`, never `general chat`; comparing a
 * declared name against the guild's own by trimming and lowercasing alone
 * never matches it, so every scaffold run after the first created a fresh
 * duplicate — SRV-7 broken on the first channel name with a space in it.
 * Applying this same transform to *both* sides of a channel name comparison
 * before normalizing is what fixes that: a declared `general chat` and a
 * guild's own `general-chat` compare equal. `GUILD_CATEGORY` names are not
 * slugged this way — Discord stores and returns a category's name verbatim
 * but for case/whitespace, so categories keep using `normalizeCategoryName`
 * (BOT-13/PROJ-10) instead. `normalizeChannelName` itself now lives in
 * `@bloombot/discord-rest` (`channel-naming.ts`'s own module comment has
 * the reasoning for why this stopped being copied by hand) — imported
 * above, not redefined here.
 */

export function resolveRoleId(
  roles: { id: string; name: string }[],
  roleName: string
): string | undefined {
  return roles.find(
    (role) => normalizeName(role.name) === normalizeName(roleName)
  )?.id
}

/**
 * SRV-10's own review rework: the two overwrite arrays built from
 * `adminsRoleId`/`studentsRoleId` are built by concatenation, so any path
 * that resolves the same Discord id into more than one slot of one of
 * these arrays — the admins/students aliasing this file already refuses
 * above, or a course naming a role "@everyone" (also refused above,
 * `guildId` doubling as both the everyone-deny target and the resolved
 * role id) — would post Discord a body naming that id twice. A plain
 * `[a, b, c]` array offers Discord no guarantee against that on its own.
 *
 * Keeps only the *first* occurrence of each `id`. That is a narrow,
 * fail-closed guard, not a correct resolution: in the one case this file
 * knows can reach it if a refusal above were ever bypassed (`@everyone` as
 * a course's own role), the first occurrence is `denyEveryoneOverwrite`'s
 * deny, so the *second* — the admin grant — is the one silently dropped.
 * Kept anyway, deliberately, because the alternative (posting the same id
 * twice, deny then allow) is worse: Discord's own last-write-wins behavior
 * for a duplicate target in one overwrite array is undocumented, so this
 * guards against whichever way that resolves rather than trusting it.
 */
function dedupeOverwritesById(
  overwrites: DiscordPermissionOverwrite[]
): DiscordPermissionOverwrite[] {
  const seen = new Set<string>()
  return overwrites.filter((overwrite) => {
    if (seen.has(overwrite.id)) return false
    seen.add(overwrite.id)
    return true
  })
}

export function parsePayload(raw: unknown): { courseId: string } {
  if (
    typeof raw !== 'object' ||
    raw === null ||
    typeof (raw as { courseId?: unknown }).courseId !== 'string'
  ) {
    throw new Error(
      'discordServers.scaffold: payload must be an object shaped { courseId: string }'
    )
  }
  return { courseId: (raw as { courseId: string }).courseId }
}

/** SRV-16 — whether a category lists nothing this handler may create: no channels, or only private ones. */
function needsPlaceholder(category: CourseCategoryWithChannels): boolean {
  return category.channels.every((channel) => channel.private)
}

/** A category the course declares as a bare string has no `channels` of its own — SRV-4 fills that in with the one placeholder channel. Whether the placeholder is needed is the create loop's to decide. */
function declaredChannels(category: CourseCategoryWithChannels): {
  name: string
  adminsOnly: boolean
  private?: boolean
  permissions?: CourseCategoryWithChannels['permissions']
}[] {
  if (!needsPlaceholder(category)) return category.channels
  return [
    ...category.channels,
    { name: PLACEHOLDER_CHANNEL_NAME, adminsOnly: false },
  ]
}

/**
 * Runs one Discord write and, if it is refused, says which one: a bare status
 * told nobody what to change. `step` names only what the course lists, never
 * something read from Discord, and of Discord's response only its numeric
 * error code is repeated. `permanent` is kept, so retries are unchanged.
 */
async function namingStep<T>(
  step: string,
  write: Promise<T>,
  /** SRV-18 — the recorded permissions this write applies, if any. */
  applying: string[] = []
): Promise<T> {
  try {
    return await write
  } catch (error) {
    if (!(error instanceof DiscordRequestError)) throw error
    const code = (error.body as { code?: unknown } | null | undefined)?.code
    // Discord refuses a whole create that sets a permission the bot lacks.
    const hint =
      error.status === 403 && applying.length > 0
        ? ` Its recorded permissions were being applied (${applying.join(', ')}), and Discord lets a bot set only permissions it has in the server itself (manage_roles needs Administrator).`
        : ''
    throw Object.assign(
      new Error(
        `Could not ${step}. ${describeDiscordError(error)}${typeof code === 'number' ? ` (Discord error ${code})` : ''}${hint}`,
        { cause: error }
      ),
      { permanent: error.permanent }
    )
  }
}

/** Every category name, and every channel name within it, every course in `organizationId` declares — the diff base for `undeclaredCategories`/`undeclaredChannels` (finding 2/3 of the SRV-6..8 rework, this file's own module comment). Deliberately every course, not only enabled ones in a non-archived project: PROJ-3's name-uniqueness guarantee only covers those, so a disabled or archived-project course could still share a name with something real on the guild, and treating it as undeclared risks exactly the false positive — reporting a live course's own category as safe to delete — this fix exists to remove. Under-reporting a genuinely stale leftover is the direction it is safe to err in; over-reporting a live course's own category is not. */
function loadOrganizationDeclaredNames(
  organizationId: string,
  db: Database
): {
  categoryNames: Set<string>
  channelNamesByCategory: Map<string, Set<string>>
} {
  const categoryNames = new Set<string>()
  const channelNamesByCategory = new Map<string, Set<string>>()

  for (const courseRow of courses.listCourses(organizationId, db)) {
    const fullCourse = courses.getCourse(organizationId, courseRow.id, db)
    if (!fullCourse) continue // Deleted between the list and this read — nothing left to declare.

    for (const category of fullCourse.categories) {
      const normalizedCategory = normalizeCategoryName(category.name)
      categoryNames.add(normalizedCategory)
      const channelNames =
        channelNamesByCategory.get(normalizedCategory) ?? new Set<string>()
      for (const channel of declaredChannels(category)) {
        channelNames.add(normalizeChannelName(channel.name))
      }
      channelNamesByCategory.set(normalizedCategory, channelNames)
    }
  }

  return { categoryNames, channelNamesByCategory }
}

/**
 * Runs one course's scaffold. Loads the course and its bound guild through
 * the usual organization-scoped repo functions (TEN-2) — a payload naming
 * another organization's course resolves to nothing here exactly as it does
 * anywhere else in the platform (`packages/db/src/repos/jobs.ts`'s own
 * module comment has the general case), refusing the whole job rather than
 * reaching across a tenant boundary.
 *
 * A Discord call that fails mid-run (a rate limit, a transport error, the
 * guild becoming unreachable) simply throws out of this function — JOB-2's
 * ordinary retry/backoff takes it from there, and this handler's own
 * match-by-name idempotence (SRV-7) is exactly what makes that safe to
 * retry: whatever categories or channels the failed attempt already
 * created are found "already present" on the next attempt rather than
 * recreated. See `docs/DECISIONS.md` for the fuller reasoning, including
 * what a fired `JOB_HANDLER_TIMEOUT_MS` means for a call still in flight
 * underneath it (`packages/jobs/src/runner.ts`'s own module comment).
 */
export function createDiscordScaffoldHandler(
  deps: DiscordScaffoldHandlerDependencies
): JobHandler {
  return async (
    rawPayload: unknown,
    context: JobContext
  ): Promise<ScaffoldReport> =>
    (await runDiscordScaffold(deps, parsePayload(rawPayload), context)).report
}

/** What a scaffold run learned about the guild, beyond its report — `discord-sync.ts` (SRV-14) reads the guild again with these. */
export interface ScaffoldRun {
  report: ScaffoldReport
  course: CourseWithCategories
  guildId: string
  botUserId: string
  adminsRoleId: string | undefined
  studentsRoleId: string | undefined
  /** SRV-17 — the students' old roles while a change waits; they may still have access. */
  formerStudentsRoleIds: string[]
  /** The guild's roles, including any this run created. */
  roles: { id: string; name: string }[]
  /** SRV-18 — for a caller that writes the job's payload after this. */
  leftOut: ReturnType<typeof leftOutTally>
}

/**
 * The scaffold itself, shared by this job and `discordServers.sync` (SRV-14)
 * so there is one implementation of "create what the course declares".
 */
export async function runDiscordScaffold(
  deps: DiscordScaffoldHandlerDependencies,
  payload: { courseId: string },
  context: JobContext,
  /** SRV-19 — the role names a caller already took or kept in this run. */
  earlierRoleNames?: RoleNameReport
): Promise<ScaffoldRun> {
  const stored: CourseWithCategories | undefined = courses.getCourse(
    context.organizationId,
    payload.courseId,
    context.db
  )
  if (!stored) {
    throw new Error(
      `discordServers.scaffold: course "${payload.courseId}" was not found in this organization`
    )
  }

  // SRV-19 — read with the course (`reconcileRenamedRoles`).
  const storedRoleIds = courses.getRoleIds(
    context.organizationId,
    stored.id,
    context.db
  )

  // TEN-11 — a course with no Discord has no guild to scaffold into. The
  // web panel disables the button, but a queued or MCP-issued job still
  // gets here, so it is refused with a reason rather than falling through
  // to "the organization's one binding".
  if (!stored.discordEnabled) {
    throw new Error(
      `discordServers.scaffold: course "${stored.id}" uses no Discord — choose a Discord server for it before scaffolding`
    )
  }

  // TEN-9 — the guild this course scaffolds into is resolved through the
  // course's *own* server, not "the organization's one binding": an
  // organization holding two or more active bindings is an ordinary case
  // now, not the edge case this handler used to refuse identically to
  // "none bound" (`getActiveDiscordServerBindingForOrganization`'s own
  // module comment, before this slice). `resolveCourseDiscordServer`'s
  // three outcomes each get their own message so an instructor reading
  // the job's failure can tell them apart.
  const serverResolution = discordServers.resolveCourseDiscordServer(
    context.organizationId,
    stored.discordServerId,
    context.db
  )
  if (!serverResolution.ok) {
    throw new Error(
      serverResolution.reason === 'ambiguous'
        ? `discordServers.scaffold: organization "${context.organizationId}" has more than one active Discord server, and course "${stored.id}" does not say which one it routes in`
        : `discordServers.scaffold: course "${stored.id}" is bound to a Discord server that is no longer active`
    )
  }
  if (!serverResolution.binding) {
    throw new Error(
      `discordServers.scaffold: organization "${context.organizationId}" has no active Discord server bound`
    )
  }
  const guildId = serverResolution.binding.serverId

  const [existingChannels, roles, botUserId] = await Promise.all([
    deps.discordRestClient.listGuildChannels(deps.botToken, guildId),
    deps.discordRestClient.listGuildRoles(deps.botToken, guildId),
    deps.discordRestClient.getBotUserId(deps.botToken),
  ])

  // SRV-19 — first, before anything is created: a role renamed in Discord is
  // not a missing one, and SRV-17's and its refusals are made here.
  const { course, report: roleNames } = reconcileRenamedRoles(
    stored,
    storedRoleIds,
    roles,
    context,
    DISCORD_SCAFFOLD_JOB_KIND,
    earlierRoleNames
  )

  // SRV-18 — before anything, roles included, is created.
  const held = await checkRecordedPermissions({
    discordRestClient: deps.discordRestClient,
    botToken: deps.botToken,
    course,
    guildId,
    botUserId,
    roles,
    existing: existingChannels,
  })
  const leftOut = leftOutTally(context)

  // SRV-10: a role named in the config but absent from the guild is
  // created, not skipped (requirement 1: with an empty permission
  // bitfield of its own — this role exists to be named in a channel
  // overwrite, never to carry a server-wide power). A name that already
  // resolves is used exactly as it is (requirement 2) — `resolveRoleId`
  // is tried first, and `createGuildRole` is reached only when it finds
  // nothing.
  //
  // Two rework fixes on top of the original slice:
  //
  // - The created role is pushed into `roles` itself (mutated in place),
  //   not merely returned. `courses.ts`'s own admins/students uniqueness
  //   check now normalizes the same way `resolveRoleId` does (SRV-10
  //   round 3's own fix at the root — see `docs/DECISIONS.md`), so a
  //   *new* course can no longer be saved with `adminsRole: "Staff"` and
  //   `studentsRole: "staff"`; a course saved before that fix landed
  //   already exists with exactly that shape, though, and without this
  //   push the second call below would not see the role the first call
  //   just created, creating a second, colliding "staff" role and (on
  //   the next run) resolving both names onto whichever one
  //   `listGuildRoles` happens to return first — the students role then
  //   admin-granted on every admins-only channel. This file's own
  //   `adminsRoleId === studentsRoleId` refusal, below, is the other half
  //   of defending a course already stored that way.
  // - A creation failure is caught only when Discord's own response says
  //   it is permanent (`DiscordRequestError.permanent` — a `403` for a
  //   bot missing Manage Roles, requirement 6). A transient failure (a
  //   `429`, a `5xx`, a raw transport error with no `.permanent` to
  //   consult at all) is rethrown — this file's own module comment states
  //   the contract for every other Discord call here ("simply throws out
  //   of this function — JOB-2's ordinary retry/backoff takes it from
  //   there"), and a role creation absorbed here unconditionally used to
  //   turn a one-off rate limit into a course whose channels are created
  //   moments later missing the admins/students overwrite, reported
  //   `succeeded`, and never repairable afterward (SRV-8 forbids editing
  //   an `already_present` channel's overwrites, so a retry finds
  //   everything already there and fixes nothing).
  const unresolvedRoles: UnresolvedRoleEntry[] = []
  const rolesCreated: string[] = []
  async function resolveOrCreateRole(
    roleName: string | null
  ): Promise<string | undefined> {
    // PROJ-7: a course naming no role here has nothing to resolve or
    // create — `undefined` is exactly what every caller below already
    // treats as "no overwrite for this role," the same as a name that
    // failed to resolve.
    if (roleName === null) return undefined
    const existingId = resolveRoleId(roles, roleName)
    if (existingId) return existingId
    try {
      const created = await deps.discordRestClient.createGuildRole(
        deps.botToken,
        guildId,
        { name: roleName }
      )
      roles.push(created)
      rolesCreated.push(roleName)
      return created.id
    } catch (error) {
      if (error instanceof DiscordRequestError && error.permanent) {
        unresolvedRoles.push({
          role: roleName,
          reason: describeDiscordError(error),
        })
        return undefined
      }
      throw error
    }
  }
  const adminsRoleId = await resolveOrCreateRole(course.adminsRole)
  const studentsRoleId = await resolveOrCreateRole(course.studentsRole)

  // Defense in depth, not the primary fix: `packages/db/src/repos/courses.ts`'s
  // own `findSelfConflict` now refuses to *save* a course whose admins and
  // students role names normalize to the same thing (SRV-10's own
  // rework — see `docs/DECISIONS.md`), so a course saved after that fix
  // landed can never reach this point with `adminsRoleId === studentsRoleId`.
  // A course saved *before* that fix already exists in the database with
  // exactly that shape, though, and this run has no way to tell "the two
  // names genuinely alias in this guild" apart from "coincidence" — either
  // way, proceeding would silently grant the students role every
  // admins-only channel's own overwrite, unrepairable once created (SRV-8).
  // Refused outright, the same "state it and stop" every other
  // configuration problem in this handler gets (the ambiguous-server-binding
  // check, above), rather than guessed at or silently half-honoured.
  if (
    adminsRoleId !== undefined &&
    studentsRoleId !== undefined &&
    adminsRoleId === studentsRoleId
  ) {
    throw new Error(
      `discordServers.scaffold: course "${course.id}" resolves its admins role ("${course.adminsRole}") and students role ("${course.studentsRole}") to the same Discord role in guild "${guildId}" — refusing to scaffold, since every admins-only channel would then grant the students role too. Rename one of the two roles in the guild (or the course's own role names) so they resolve to two different roles, then retry.`
    )
  }

  // SRV-10 round 3, must-fix 3: Discord's own `@everyone` role's id
  // *equals the guild's own id* (`channel-overwrites.ts`'s own doc
  // comment) — a course naming its admins or students role "@everyone"
  // (or a course category role legitimately named that in the guild)
  // resolves straight onto `guildId` the same way any other role name
  // would, colliding with `denyEveryoneOverwrite(guildId)`'s own entry
  // below. `dedupeOverwritesById` (its own comment, below) would then
  // keep the `@everyone` deny and silently drop the admin grant, since
  // both share `id: guildId` — an admins-only channel created that way
  // denies everyone and grants nobody, reported `succeeded`, and
  // unrepairable once created (SRV-8). Refused the same way the aliasing
  // above is, before either overwrite array is even built.
  if (adminsRoleId === guildId || studentsRoleId === guildId) {
    const offending =
      adminsRoleId === guildId
        ? { which: 'admins', name: course.adminsRole }
        : { which: 'students', name: course.studentsRole }
    throw new Error(
      `discordServers.scaffold: course "${course.id}" resolves its ${offending.which} role ("${offending.name}") to guild "${guildId}"'s own "@everyone" role — refusing to scaffold, since an overwrite naming "@everyone" would collide with the mandatory @everyone-deny overwrite every category and admins-only channel gets. Point the course's role at a real Discord role, not "@everyone", then retry.`
    )
  }

  // SRV-17 — recorded before any write below can grant either role.
  if (adminsRoleId !== undefined) {
    recordRoleUse(
      course,
      'admins',
      adminsRoleId,
      context,
      DISCORD_SCAFFOLD_JOB_KIND
    )
  }
  if (studentsRoleId !== undefined) {
    recordRoleUse(
      course,
      'students',
      studentsRoleId,
      context,
      DISCORD_SCAFFOLD_JOB_KIND
    )
  }
  const formerStudentsRoleIds = (course.pendingStudentsRoles ?? []).flatMap(
    (name) => resolveRoleId(roles, name) ?? []
  )

  // Discord's own `@everyone` role shares its guild's id (`channel-overwrites.ts`'s
  // own doc comment) — nothing to resolve for it.
  const everyoneOverwrite = denyEveryoneOverwrite(guildId)
  // The bot grants itself access to every category it closes to
  // `@everyone`. Without this the run locks itself out: Discord applies the
  // `@everyone` view denial to the bot too (unless it is an Administrator),
  // so the category is created and then every `createGuildChannel` inside
  // it comes back `403` — observed in the field, and the reason
  // `allowBotOverwrite` exists.
  const botOverwrite = allowBotOverwrite(botUserId)
  // `dedupeOverwritesById`, below — narrow protection, not the primary
  // fix; the two refusals above are what actually keep a duplicate id out
  // of these arrays today.
  const categoryOverwrites: DiscordPermissionOverwrite[] = dedupeOverwritesById(
    [
      everyoneOverwrite,
      botOverwrite,
      ...(adminsRoleId ? [allowRoleOverwrite(adminsRoleId)] : []),
      ...(studentsRoleId ? [allowRoleOverwrite(studentsRoleId)] : []),
    ]
  )
  const adminsOnlyOverwrites: DiscordPermissionOverwrite[] =
    dedupeOverwritesById([
      everyoneOverwrite,
      botOverwrite,
      ...(adminsRoleId ? [allowRoleOverwrite(adminsRoleId)] : []),
    ])

  // SRV-18 — a role that records name but Discord lacks stops the run here.
  requireRecordedRoles({
    course,
    existing: existingChannels,
    roles,
    guildId,
    adminsRoleId,
    studentsRoleId,
  })

  // Mutated locally as this run creates categories/channels, so a course
  // declaring the same name twice (or a bare category's own placeholder
  // colliding with a later real channel of the same name) still matches
  // against what this very run has already created, not only what the
  // guild held when the run started.
  let guildCategories = existingChannels.filter(
    (channel) => channel.type === CHANNEL_TYPE_GUILD_CATEGORY
  )
  let guildChannels = existingChannels.filter(
    (channel) => channel.type !== CHANNEL_TYPE_GUILD_CATEGORY
  )

  // SRV-18 — what recorded permissions are applied to, by subject.
  const subjectIds = {
    guildId,
    adminsRoleId,
    studentsRoleId,
    // SRV-17 — what these old ids hold is about to move to the new roles.
    former: {
      admins: (course.pendingAdminsRoles ?? []).flatMap(
        (name) => resolveRoleId(roles, name) ?? []
      ),
      students: formerStudentsRoleIds,
    },
  }

  const categoryReports: ScaffoldCategoryReport[] = []

  for (const category of course.categories) {
    const existingCategory = guildCategories.find(
      (channel) =>
        normalizeCategoryName(channel.name) ===
        normalizeCategoryName(category.name)
    )

    let categoryId: string
    let categoryStatus: 'created' | 'already_present'
    // What this run knows the category's overwrites actually are, used
    // both for the report below and as the channel loop's own fallback
    // for a channel with no overwrites of its own (finding 4 of the
    // rework). For `created`, this is `categoryOverwrites` itself — what
    // this run just requested, known accurate regardless of how faithfully
    // Discord's create response happens to echo it back. For
    // `already_present`, this run wrote nothing, so it is read from the
    // existing row instead.
    let categoryOverwritesObserved: DiscordPermissionOverwrite[]
    if (existingCategory) {
      categoryId = existingCategory.id
      categoryStatus = 'already_present'
      categoryOverwritesObserved = existingCategory.permissionOverwrites ?? []

      // Repair the one overwrite this run cannot work without.
      //
      // A category created before the bot granted itself access — every
      // category any earlier version of this handler made — denies
      // `@everyone` and names the bot nowhere, so Discord refuses the very
      // next `createGuildChannel` inside it with a `403`. Adopting such a
      // category unchanged fails identically on every future run, which is
      // exactly what happened in the field.
      //
      // This is not a general "make the guild match the config" rewrite,
      // which SRV-8 and this file's observe-rather-than-assume discipline
      // both rule out: `PUT /channels/{id}/permissions/{id}` replaces one
      // target's entry and leaves every other alone, so the course's own
      // admins and students grants, its `@everyone` denial, and anything an
      // instructor added by hand all survive untouched. The only thing that
      // changes is whether the bot can act inside a category it owns.
      const botAlreadyGranted = categoryOverwritesObserved.some(
        (entry) => entry.id === botUserId
      )
      if (!botAlreadyGranted) {
        await namingStep(
          `give the bot access to the category “${category.name}”`,
          deps.discordRestClient.grantBotChannelAccess(
            deps.botToken,
            categoryId,
            botUserId
          )
        )
        categoryOverwritesObserved = [
          ...categoryOverwritesObserved,
          botOverwrite,
        ]
      }
    } else {
      // SRV-18 — recorded permissions replace the default ones.
      const recorded = recordedOverwrites(category.permissions, subjectIds, {
        held,
      })
      const overwrites =
        recorded.overwrites.length > 0
          ? dedupeOverwritesById([
              botKeeping(botOverwrite, recorded.folded, held),
              ...recorded.overwrites,
            ])
          : categoryOverwrites
      const created: DiscordChannel = await namingStep(
        `create the category “${category.name}”`,
        deps.discordRestClient.createGuildCategory(deps.botToken, guildId, {
          name: category.name,
          permissionOverwrites: overwrites,
        }),
        recorded.names
      )
      leftOut.add(recorded.leftOut, created.id)
      if (recorded.folded.length > 0) leftOut.add(['#folded'], created.id)
      categoryId = created.id
      categoryStatus = 'created'
      categoryOverwritesObserved = overwrites
      guildCategories = [...guildCategories, created]
    }

    const channelReports: ScaffoldChannelReport[] = []
    const privateNotCreated: string[] = []
    // SRV-4's placeholder only makes an empty category visible. One that
    // already holds channels (a student category, say, which may be full)
    // needs none, so there it is neither created nor looked for.
    const siblings = guildChannels.filter(
      (candidate) => candidate.parentId === categoryId
    )
    const wanted =
      needsPlaceholder(category) &&
      siblings.length > 0 &&
      !siblings.some(
        (candidate) =>
          normalizeChannelName(candidate.name) === PLACEHOLDER_CHANNEL_NAME
      )
        ? category.channels
        : declaredChannels(category)
    for (const channel of wanted) {
      const existingChannel = guildChannels.find(
        (candidate) =>
          candidate.parentId === categoryId &&
          normalizeChannelName(candidate.name) ===
            normalizeChannelName(channel.name)
      )
      if (existingChannel) {
        // SRV-9's channel half. Discord copies a category's own overwrites
        // into a channel at creation time, but stops syncing them the
        // moment the channel gets any of its own — so an instructor who
        // hand-made a channel before its category was repaired (or a
        // channel this handler itself made admins-only, before
        // `allowBotOverwrite` existed) holds a snapshot that never picks
        // up the category's own repair. `channelOverwritesObserved.length
        // === 0` is exactly "this channel has none of its own", the same
        // fallback `channelIsAdminsOnly` already reasons about below —
        // that channel inherits the category's overwrites (including,
        // now, the bot's) through Discord's own cascade, so writing here
        // would be redundant *and* would desync it from its category in
        // Discord's UI, a real cost to an instructor managing permissions
        // at the category level. Only a channel with its own overwrites
        // that omit the bot gets the single repair `PUT`.
        const channelOverwritesObserved =
          existingChannel.permissionOverwrites ?? []
        const botAlreadyGrantedOnChannel = channelOverwritesObserved.some(
          (entry) => entry.id === botUserId
        )
        const accessRepaired =
          channelOverwritesObserved.length > 0 && !botAlreadyGrantedOnChannel
        if (accessRepaired) {
          // The same single-target `PUT` the category repair above uses —
          // it replaces only the bot's own entry, so every role grant, any
          // per-member permission an instructor added by hand, and the
          // `@everyone` denial that makes an admins-only channel
          // admins-only all survive untouched.
          await namingStep(
            `give the bot access to the channel “${channel.name}” in “${category.name}”`,
            deps.discordRestClient.grantBotChannelAccess(
              deps.botToken,
              existingChannel.id,
              botUserId
            )
          )
        }
        channelReports.push({
          name: channel.name,
          status: 'already_present',
          // Finding 4 of the rework: read, not copied from the
          // declaration — this run wrote nothing to an existing channel's
          // *other* permissions (SRV-8). Computed from what this run now
          // knows the channel's overwrites actually are, so the repair
          // above (if it happened) is reflected here too.
          adminsOnly: channelIsAdminsOnly(
            accessRepaired
              ? [...channelOverwritesObserved, botOverwrite]
              : channelOverwritesObserved,
            categoryOverwritesObserved,
            studentsRoleId,
            guildId,
            formerStudentsRoleIds
          ),
          establishedByThisRun: false,
          accessRepaired,
        })
        continue
      }

      // SRV-16 — a private channel is never created: a new one would take
      // the category's access, open to the whole class.
      if (channel.private) {
        privateNotCreated.push(channel.name)
        continue
      }

      // Discord would answer a bare 400, naming neither.
      if (
        guildChannels.filter((candidate) => candidate.parentId === categoryId)
          .length >= MAX_CHANNELS_PER_CATEGORY
      ) {
        throw Object.assign(
          new Error(
            `The channel “${channel.name}” could not be created: the category “${category.name}” already holds ${MAX_CHANNELS_PER_CATEGORY} channels, the most Discord allows.`
          ),
          { permanent: true }
        )
      }

      // SRV-18 — recorded permissions, else SRV-3's admins-only ones. An
      // admins-only channel stays one whatever was recorded.
      // A channel recorded as synced, in a category already there and more
      // open than recorded, takes the category's record as its own.
      // SRV-4's placeholder is no channel of the course: nothing is recorded
      // for it.
      const given = (category.channels as unknown[]).includes(channel)
        ? channelRecord(
            channel,
            category.permissions,
            categoryStatus === 'already_present'
              ? categoryOverwritesObserved
              : undefined,
            subjectIds,
            roles
          )
        : { permissions: null, fromCategory: false }
      const recorded = recordedOverwrites(given.permissions, subjectIds, {
        adminsOnly: channel.adminsOnly,
        held,
      })
      const overwrites =
        recorded.overwrites.length > 0
          ? dedupeOverwritesById([
              botKeeping(botOverwrite, recorded.folded, held),
              ...recorded.overwrites,
            ])
          : channel.adminsOnly
            ? adminsOnlyOverwrites
            : undefined
      const created = await namingStep(
        `create the channel “${channel.name}” in “${category.name}”`,
        deps.discordRestClient.createGuildChannel(deps.botToken, guildId, {
          name: channel.name,
          parentId: categoryId,
          // SRV-3: an admins-only channel gets its own overwrite; every
          // other channel is created with none at all, so it inherits its
          // category's through Discord's own permission cascade
          // (`createGuildChannel`'s own doc comment in `client.ts`).
          ...(overwrites ? { permissionOverwrites: overwrites } : {}),
        }),
        recorded.names
      )
      leftOut.add(recorded.leftOut, created.id)
      if (recorded.folded.length > 0) leftOut.add(['#folded'], created.id)
      if (given.fromCategory) leftOut.add(['#closed'], created.id)
      guildChannels = [...guildChannels, created]
      channelReports.push({
        name: channel.name,
        status: 'created',
        adminsOnly: channel.adminsOnly,
        establishedByThisRun: true,
        // Not a repair — this run created the channel with the bot's own
        // overwrite already baked in where it needs one (an admins-only
        // channel's own `adminsOnlyOverwrites`) or inheriting the
        // category's (every other channel), never adopting one missing it.
        accessRepaired: false,
      })
    }

    categoryReports.push({
      name: category.name,
      status: categoryStatus,
      // For a created category, what was just sent: SRV-2's denial, unless
      // recorded permissions (SRV-18) say otherwise.
      everyoneDenied: everyoneIsDenied(categoryOverwritesObserved, guildId),
      establishedByThisRun: categoryStatus === 'created',
      channels: channelReports,
      ...(privateNotCreated.length > 0 ? { privateNotCreated } : {}),
    })
  }

  // SRV-8, finding 2/3 of the rework: named, never removed, diffed against
  // every course this organization declares — not only the one being
  // scaffolded. See this file's own module comment and
  // `loadOrganizationDeclaredNames` for why. SRV-16: what may be private to a
  // person is counted instead, since the job's result is stored and readable.
  const declaredNames = loadOrganizationDeclaredNames(
    context.organizationId,
    context.db
  )
  const assigned = new Set(
    rosterChannelAssignments.listAssignedDiscordChannelIds(
      context.organizationId,
      context.db
    )
  )
  const undeclaredCategories: string[] = []
  const undeclaredChannels: string[] = []
  let undeclaredPrivate = 0
  for (const category of guildCategories) {
    const declared = declaredNames.categoryNames.has(
      normalizeCategoryName(category.name)
    )
    const declaredChannelNames =
      declaredNames.channelNamesByCategory.get(
        normalizeCategoryName(category.name)
      ) ?? new Set<string>()
    const children = guildChannels.filter(
      (channel) => channel.parentId === category.id
    )
    const reading = readCategory({
      category,
      children,
      assigned,
      studentsRoleId,
      formerStudentsRoleIds,
      guildId,
      botUserId,
    })
    if (!declared) {
      // A category naming a person, or holding one's channel, may be named
      // after them.
      if (
        reading.recorded ||
        reading.holdsNamed ||
        namesAPerson(category.permissionOverwrites ?? [], botUserId)
      ) {
        undeclaredPrivate += 1
      } else {
        undeclaredCategories.push(category.name)
      }
      continue
    }
    // Finding 3 of the rework: a channel inside a category the organization
    // *does* declare, whose own name no course lists any more. An undeclared
    // category's channels are covered by naming the category.
    for (const channel of children) {
      const name = normalizeChannelName(channel.name)
      if (declaredChannelNames.has(name)) continue
      // SRV-4's own placeholder is nobody's.
      if (
        name !== PLACEHOLDER_CHANNEL_NAME &&
        reading.classify(channel) !== 'ordinary'
      ) {
        undeclaredPrivate += 1
      } else {
        undeclaredChannels.push(channel.name)
      }
    }
  }

  return {
    report: {
      courseId: course.id,
      guildId,
      categories: categoryReports,
      undeclaredCategories,
      undeclaredChannels,
      undeclaredPrivate,
      unresolvedRoles,
      rolesCreated,
      ...roleNames,
      ...(leftOut.report().length > 0
        ? { leftOutAllows: leftOut.report() }
        : {}),
      ...(leftOut.count('#folded') > 0
        ? { unnamedRoleDenies: leftOut.count('#folded') }
        : {}),
      ...(leftOut.count('#closed') > 0
        ? { closedInCategory: leftOut.count('#closed') }
        : {}),
    },
    leftOut,
    course,
    guildId,
    botUserId,
    adminsRoleId,
    studentsRoleId,
    formerStudentsRoleIds,
    roles,
  }
}
