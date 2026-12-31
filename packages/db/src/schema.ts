/**
 * The tenancy tables every later slice hangs off (TEN-1, TEN-2, TEN-3).
 *
 * Held to the portable subset D-2 requires: plain `text`/`integer` columns, no
 * SQLite-only column types, and `CHECK`/`ON CONFLICT DO UPDATE ... WHERE` — both
 * standard SQL, supported by Postgres too — rather than anything SQLite-specific.
 * SQLite-only idioms belong in `migrations/`, never here.
 *
 * Ids are application-generated UUIDs (`crypto.randomUUID()`, in `src/repos/`),
 * not `AUTOINCREMENT`: an auto-incrementing integer key is a SQLite/Postgres
 * detail a portable schema should not depend on, and a client-generated id lets
 * a repo function return the id of a row it has not read back yet.
 *
 * Timestamps are epoch milliseconds stored as `INTEGER`, set by the repo layer
 * with `Date.now()` rather than a SQL default — `CURRENT_TIMESTAMP` differs
 * between SQLite (seconds, as text) and Postgres (a timestamp type), so a SQL
 * default would be one more thing to rewrite when the engine changes.
 */

import { sql, getTableColumns } from 'drizzle-orm'
import {
  check,
  index,
  primaryKey,
  sqliteTable,
  text,
  integer,
  uniqueIndex,
  type AnySQLiteColumn,
} from 'drizzle-orm/sqlite-core'

// TEN-1 — the tenant is an organization. An account gets a personal
// organization on sign-up (`is_personal`); every other scoped table carries
// this id.
export const organizations = sqliteTable('organizations', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  isPersonal: integer('is_personal', { mode: 'boolean' }).notNull(),
  // COST-3 — the total the organization may spend before `answerQuestion`
  // (`@bloombot/core`'s `answer.ts`) refuses to ask the model at all. `null`
  // is "no cap configured", the same "no default value is invented"
  // reasoning `courses.maxRequestsPerDay`'s own comment already applies —
  // an organization with no cap set is never silently capped at some
  // platform-wide number. Integer micros, the same unit
  // `cost_ledger_entries.cost_micros` below uses, for the same reason (D-2's
  // own "money as INTEGER micros" rule): comparing a float cap against a
  // float running total is exactly how a ledger stops adding up.
  spendingCapMicros: integer('spending_cap_micros'),
  // DATA-7 — the tombstone: a soft delete marks a record rather than
  // removing it, reversible for `DELETED_DATA_RETENTION_DAYS` (DATA-8's
  // sweep, a later slice, is what actually removes it once that window
  // passes). `deletedAt` null means "not deleted" everywhere this package
  // reads it (DATA-9); both columns are set together, by
  // `repos/organizations.ts#softDeleteOrganization`, and both cleared
  // together by its own `restoreOrganization`. Not to be confused with
  // ADMIN-5's `deleteOrganizationData`, which still physically removes a
  // tenant's rows outright — that operation is unrelated to this tombstone
  // and this slice does not change it.
  deletedAt: integer('deleted_at'),
  // `accounts` is declared further down this file — the explicit
  // `AnySQLiteColumn` return type is what lets Drizzle reference it before
  // its own declaration, the same forward-reference shape `people.ts`'s own
  // `mergedIntoPersonId` (below) already uses for its self-reference.
  deletedByAccountId: text('deleted_by_account_id').references(
    (): AnySQLiteColumn => accounts.id
  ),
  createdAt: integer('created_at').notNull(),
})

// An account is a person's sign-in identity. It is deliberately *not*
// organization-scoped — the same account can belong to more than one
// organization through `memberships` — which is why `getAccountByEmail` (in
// `repos/accounts.ts`) is one of the two documented TEN-2 exceptions: an
// account has to be found before any organization is known at all.
export const accounts = sqliteTable(
  'accounts',
  {
    id: text('id').primaryKey(),
    // Stored lowercased by the repo layer (`repos/accounts.ts`) so `email`
    // uniqueness cannot be bypassed by case alone. DATA-7 rework, must-fix
    // 1 — no longer `.unique()` (a plain, table-wide unique column): that
    // left a soft-deleted account's own email permanently unusable by
    // anyone else, the same shape `projects_org_name_active_unique` and
    // `conversations`' own two indexes were both found to have — moved to
    // the partial unique index below instead, so a deleted account's email
    // frees up the moment it is deleted, the same as a project's name does.
    email: text('email').notNull(),
    displayName: text('display_name').notNull(),
    // AUTH-7 — filled only from a Google ID token's `given_name`/`family_name`
    // claims, fill-only (never overwritten once set) the same as `people`'s
    // own roster fields — `repos/accounts.ts#setAccountNames`. `null` for an
    // account that has never signed in with Google (email magic-link sign-in
    // supplies no name claim to fill these from).
    firstName: text('first_name'),
    lastName: text('last_name'),
    // Set to disable sign-in without deleting the account or anything it owns.
    // Not a tombstone (DATA-7's own text is explicit about this): a disabled
    // account still exists, still shows up to a platform administrator, and
    // is not what this slice's `deletedAt` means.
    disabledAt: integer('disabled_at'),
    // DATA-7 — the tombstone, the same pair `organizations` above carries and
    // for the same reason (see that column's own comment). Self-referencing:
    // an account can be deleted by another account (a platform administrator
    // deleting somebody else's), so this is not the row's own id.
    deletedAt: integer('deleted_at'),
    deletedByAccountId: text('deleted_by_account_id').references(
      (): AnySQLiteColumn => accounts.id
    ),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // DATA-7 rework, must-fix 1 — partial, not plain: unique only among
    // accounts that are not soft-deleted, so a deleted account's email is
    // free to reuse (this table's own `email` column comment).
    uniqueIndex('accounts_email_active_unique')
      .on(table.email)
      .where(sql`${table.deletedAt} is null`),
  ]
)

// The roles a membership can hold. A single source for the TypeScript `enum`
// column below and the `CHECK` constraint that backs it, so the two can never
// drift apart.
export const MEMBERSHIP_ROLES = ['owner', 'instructor', 'assistant'] as const
export type MembershipRole = (typeof MEMBERSHIP_ROLES)[number]

// TEN-1 — membership is a separate record from the account, so a second
// instructor or a teaching assistant can be added to an organization without
// restructuring anything. The composite primary key is what makes "is this
// account in this organization" a single indexed lookup.
export const memberships = sqliteTable(
  'memberships',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    role: text('role', { enum: MEMBERSHIP_ROLES }).notNull(),
    // ENRL-5 — who granted this role, and when. Null for the one membership
    // nobody grants: the founding owner row `accounts.createAccount` writes
    // atomically with a brand-new account (TEN-1) — a person cannot grant
    // themselves the very membership that first gives them anything to act
    // with, so that row has no grantor and is not created through
    // `repos/memberships.ts#grantMembershipRole` at all. Every other
    // membership — a second instructor added later, a role changed later —
    // goes through `grantMembershipRole`, which always stamps both columns:
    // "granted only by an existing owner, through an action that is
    // recorded" (ENRL-5) is this pair of columns, not a separate audit log,
    // the same "record it on the row itself" shape
    // `course_instruction_revisions.savedByAccountId` already uses for FILE-4.
    grantedByAccountId: text('granted_by_account_id').references(
      () => accounts.id
    ),
    grantedAt: integer('granted_at'),
    // ENRL-11 — who revoked this membership, and when. Both null for a row
    // that has never been revoked — every row created before this slice,
    // and every row this slice's own `grantMembershipRole` reactivates
    // (`repos/memberships.ts`'s own comment on why a fresh grant clears
    // both columns rather than leaving a stale revocation on a row it just
    // brought back). Marking, not deleting, is this requirement's own
    // choice: ENRL-5 already requires a grant be recorded on the row itself
    // (`grantedByAccountId`/`grantedAt`, above), and a deleted row records
    // nothing — "who revoked whom, and when" is exactly the kind of thing
    // an institution has to account for, the same reasoning TEN-6 already
    // gives `discord_server_bindings.removed_at`, immediately below.
    // `repos/memberships.ts#getMembership` excludes a revoked row from its
    // own `WHERE`, so a revoked membership stops conferring anything the
    // moment this column is set — every authorization path in this
    // platform already reaches a membership through that one function.
    revokedByAccountId: text('revoked_by_account_id').references(
      () => accounts.id
    ),
    revokedAt: integer('revoked_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.accountId] }),
    // Belt-and-suspenders on top of the TypeScript `enum` above: `enum` narrows
    // the type this package writes, but does nothing to a row written by a
    // future direct SQL statement or a different process. The CHECK is what
    // actually stops a bad value reaching the table.
    check(
      'memberships_role_check',
      sql`${table.role} in ('owner', 'instructor', 'assistant')`
    ),
  ]
)

// TEN-3 — one organization per Discord server, enforced structurally: the
// snowflake is the primary key, so a second `INSERT` for an already-bound
// server fails at the database level rather than relying on an application
// check that a future call site could forget. TEN-6 — removal never deletes
// the row, it sets `removed_at`, which is also what lets the same snowflake
// be re-claimed later (`repos/discord-servers.ts`).
export const discordServerBindings = sqliteTable('discord_server_bindings', {
  // The Discord guild (server) snowflake. Snowflakes exceed
  // `Number.MAX_SAFE_INTEGER`, so this is text, not integer, to avoid
  // precision loss — and text is what makes it usable as a primary key
  // Postgres can mirror with the same type.
  serverId: text('server_id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id),
  installedByAccountId: text('installed_by_account_id')
    .notNull()
    .references(() => accounts.id),
  installedAt: integer('installed_at').notNull(),
  removedAt: integer('removed_at'),
  // WEB-68 — the guild's own display name, read from Discord at install
  // time (`apps/api`'s install callback already has it, from the same
  // `userGuilds` lookup that resolves the guild id) and persisted so the
  // Discord screen can name a server without asking Discord again on every
  // page load. Nullable: a binding installed before this column existed has
  // no name recorded, and is deliberately left that way rather than
  // backfilled — the UI falls back to the id for those (`InstallButton.tsx`'s
  // `DiscordServerRow`) — and it gains a name only if it is ever
  // reinstalled.
  serverName: text('server_name'),
})

// PROJ-1 — course configurations are grouped into a project, typically a
// term (e.g. "Fall 2026"), replacing the convention of encoding the term
// into Discord role names. PROJ-2 — archiving a project stops its courses
// routing without deleting anything; `archivedAt` is nullable and
// reversible, the same shape `discordServerBindings.removedAt` above uses
// for TEN-6.
export const projects = sqliteTable(
  'projects',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    name: text('name').notNull(),
    archivedAt: integer('archived_at'),
    // DATA-7 — the tombstone, unrelated to `archivedAt` above (that column's
    // own comment, and `schema.ts`'s own module note at the top of this
    // file, are both explicit that the two never merge). Same pair every
    // other deletable table in this file carries.
    deletedAt: integer('deleted_at'),
    deletedByAccountId: text('deleted_by_account_id').references(
      () => accounts.id
    ),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // A project name is unique within an organization, but only among
    // projects that are *not* archived: once a term is archived, its name is
    // free for a new project to reuse (PROJ-2). Enforced structurally with a
    // partial unique index — the same "let the database refuse it rather
    // than trust an application check" approach `discordServerBindings`
    // takes for TEN-3 — and a partial unique index is portable SQL Postgres
    // supports too (D-2), so this does not become a rewrite later.
    // DATA-7 rework, must-fix 1 — also excludes a soft-deleted project:
    // `archivedAt IS NULL` alone left a tombstoned project's name still
    // occupying this index (a soft delete never touches `archivedAt`), so a
    // name freed by deleting its project was still refused here while
    // `repos/projects.ts#findActiveProjectConflict`'s own pre-check (already
    // filtered on `deletedAt`) reported no conflict at all — a name the
    // application thought was free, the database still rejected.
    uniqueIndex('projects_org_name_active_unique')
      .on(table.organizationId, table.name)
      .where(sql`${table.archivedAt} is null and ${table.deletedAt} is null`),
  ]
)

// CONV-1 — a course's conversation scope: `course` (the default) is one
// conversation per person per course across every surface; `course_surface`
// keeps each surface's conversation distinct, for instructors who want a web
// session kept separate from a Discord thread. Read by
// `repos/conversations.ts#getOrCreateConversation`, which is the only place
// this column is interpreted — see `conversations` below.
export const CONVERSATION_SCOPES = ['course', 'course_surface'] as const
export type ConversationScope = (typeof CONVERSATION_SCOPES)[number]

// PROJ-1 — one course configuration. This is the database form of a
// `server.courses` entry in `bot_config.yml` (CFG-1 … CFG-4): the columns
// below are that YAML shape carried into a row, not a redesign of it, so a
// later slice can import a course unchanged.
export const courses = sqliteTable(
  'courses',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    projectId: text('project_id')
      .notNull()
      .references(() => projects.id),
    title: text('title').notNull(),
    // ROST-13 — no `file_prefix` column: the platform now owns a course's
    // uploads and imports directly, so nothing reads a CSV-file prefix any
    // more. Dropped by migration `0023_cute_scarecrow.sql`.
    // A disabled course routes nothing — the database equivalent of
    // commenting a course out of `bot_config.yml` (CFG-1) — and is excluded
    // from the PROJ-3 name-collision check below, the same way a course in an
    // archived project is.
    enabled: integer('enabled', { mode: 'boolean' }).notNull(),
    // CFG-3 — the two Discord role names this course is taught through.
    // PROJ-3 requires these unique across every *enabled* course in the
    // organization; that check is conditional on other tables (which project
    // a course belongs to, whether it is archived) and needs to name the
    // conflicting course and project in its refusal, so it is enforced in
    // `repos/courses.ts`, not with a SQL constraint here — see that file.
    //
    // PROJ-7 — nullable: a course may name no role at all, meaning the
    // platform does not attempt role-based identification for it (it can
    // still be reached by Discord category, or by join link/self-enrolment).
    // `null` is "absent," not a role literally named "" — `routing.ts` and
    // the PROJ-3 collision check in `repos/courses.ts` both treat the two
    // very differently (an absent role never matches an author, and two
    // role-less courses never collide with each other).
    adminsRole: text('admins_role'),
    studentsRole: text('students_role'),
    // SRV-19 — the Discord ids of those two roles, so that one renamed in
    // Discord is recognized. Recorded when a job uses the role; a save that
    // changes the name or the server forgets it. Left out of `courseColumns`
    // below: no read of a course, or export, carries them.
    adminsRoleId: text('admins_role_id'),
    studentsRoleId: text('students_role_id'),
    // Every Discord role id each has been used with, the current one included,
    // so that no job hands one of them to the other role: a role keeps its
    // access in Discord until a change of it has been applied, whatever it is
    // renamed. Kept through saves; `repos/courses.ts` says when it is forgotten.
    adminsUsedRoleIds: text('admins_used_role_ids', { mode: 'json' }).$type<
      string[]
    >(),
    studentsUsedRoleIds: text('students_used_role_ids', {
      mode: 'json',
    }).$type<string[]>(),
    // SRV-17 — per role, the earlier names whose channel access a Discord sync
    // has yet to move to the current one, earliest remembered first; `null`
    // when there are none. Written by `repos/courses.ts` alone: a save adds
    // names (`pendingRole`), jobs mark a role used and a sync clears.
    pendingAdminsRoles: text('pending_admins_roles', { mode: 'json' }).$type<
      string[]
    >(),
    pendingStudentsRoles: text('pending_students_roles', {
      mode: 'json',
    }).$type<string[]>(),
    // Whether the role's current name has been, or is about to be, given access
    // on Discord for this course. Only such a name is remembered when the role
    // changes.
    adminsRoleUsed: integer('admins_role_used', { mode: 'boolean' })
      .notNull()
      .default(false),
    studentsRoleUsed: integer('students_role_used', { mode: 'boolean' })
      .notNull()
      .default(false),
    // CFG-2 / D-3 — answering settings. All nullable, and nullable means "not
    // configured, fall back to the platform default": no default value is
    // invented here, the same reasoning D-10 already applied to the YAML
    // schema this table mirrors. `promptId` is D-3's escape hatch — when set
    // it wins over `instructions`.
    promptId: text('prompt_id'),
    instructions: text('instructions'),
    model: text('model'),
    vectorStoreId: text('vector_store_id'),
    maxRequestsPerDay: integer('max_requests_per_day'),
    // CONV-1 / D-4 — see `CONVERSATION_SCOPES` above. Defaulted at the
    // database level (unlike every other column here) because it is added
    // by a later migration onto a table that may already hold rows, and
    // every one of them means "the default behaviour", not "unset".
    conversationScope: text('conversation_scope', {
      enum: CONVERSATION_SCOPES,
    })
      .notNull()
      .default('course'),
    // TEN-9 — which of the organization's (possibly several) Discord servers
    // this course routes in. Nullable, and unlike `conversationScope` above
    // that nullability is not a migration convenience but the requirement
    // itself: an organization with exactly one active binding keeps working
    // with every existing course unedited, resolving through
    // `repos/discord-servers.ts#resolveCourseDiscordServer`'s single-binding
    // fallback. Only once an organization holds a second binding does a null
    // become undecidable, and only enabling a course enforces that
    // (`repos/courses.ts`) — a course is allowed to sit disabled with an
    // ambiguous server rather than have a second install silently break it.
    discordServerId: text('discord_server_id').references(
      () => discordServerBindings.serverId
    ),
    // TEN-11 — whether this course uses Discord at all. `discordServerId`
    // above cannot say "none": null there means "the organization's only
    // server". Defaulted to `true` at the database level for the reason
    // `selfEnrolFromDiscord` below gives for its default: every existing row
    // means "uses Discord exactly as before". When false, the repo stores
    // `discordServerId` as null (see `repos/courses.ts`), and every Discord
    // path (routing, scaffold, role assignment, PROJ-3 name checks, the
    // second-binding backfill) skips the course. Roles and categories stay
    // stored so turning Discord back on restores them.
    discordEnabled: integer('discord_enabled', { mode: 'boolean' })
      .notNull()
      .default(true),
    // ENRL-13 — whether asking this course is itself a request to enrol.
    // Defaulted at the database level (the same reasoning `conversationScope`
    // above gives for its own default): added by a migration onto a table
    // already holding rows, and every one of them means "the behaviour this
    // course had before this column existed" — nothing about messaging it
    // ever enrolled anyone, so the default is `false`, not `true`.
    // `@bloombot/discord`'s `handle-mention.ts` is the only place this is
    // read to decide whether to admit or record an intent
    // (`repos/self-enrolment.ts`); see `docs/DECISIONS.md`.
    selfEnrolFromDiscord: integer('self_enrol_from_discord', {
      mode: 'boolean',
    })
      .notNull()
      .default(false),
    // ENRL-14 — whether this course answers a student it has never enrolled.
    // Defaulted at the database level for the identical reason
    // `selfEnrolFromDiscord` above is: every existing course already answers
    // anyone whose message routes and who has connected an account
    // (`@bloombot/core`'s `answer.ts`, LINK-1), so the default is `true` —
    // "the behaviour this course had before this column existed," not a new
    // restriction every course wakes up with. `@bloombot/discord`'s
    // `handle-mention.ts` reads this to refuse an unenrolled student before
    // `answerQuestion` is ever called.
    answerUnenrolled: integer('answer_unenrolled', { mode: 'boolean' })
      .notNull()
      .default(true),
    // COST-8 — a course answers only once approved for AI use. All three
    // columns are nullable, and `null` on every one of them is exactly what
    // a freshly-migrated or newly-created non-administrator course starts
    // as: "pending", not a distinct state to model separately.
    // `aiApprovedAt`/`aiApprovedByAccountId` describe the approval itself
    // (`aiApprovedByAccountId` is `null` for an automatic approval — nobody
    // decided it, `repos/course-approval.ts`'s own module comment); revoking
    // clears both back to `null` but does *not* clear
    // `aiApprovalDecidedAt` below — that column, once set, means "a human or
    // the automatic rule has already decided this course's approval at
    // least once," which is what stops `answerQuestion`'s own lazy
    // auto-approval (`repos/course-approval.ts`) from re-approving a course
    // a platform administrator deliberately revoked. See `docs/DECISIONS.md`
    // D-116.
    aiApprovedAt: integer('ai_approved_at'),
    aiApprovedByAccountId: text('ai_approved_by_account_id').references(
      () => accounts.id
    ),
    aiApprovalDecidedAt: integer('ai_approval_decided_at'),
    // ADMIN-16 — set when a platform administrator denies a pending course,
    // which archives its approval request: it leaves the pending list for the
    // archived one. `null` otherwise, and approving or revoking clears it.
    // It counts only while it equals `aiApprovalDecidedAt` and the course is
    // unapproved (`repos/course-approval.ts#isDenied`), so a decision written
    // by a process that predates this column still supersedes it. Who denied
    // it is in `course_approval_events`. Left out of `courseColumns` below:
    // owner-facing reads never carry it.
    aiApprovalDeniedAt: integer('ai_approval_denied_at'),
    // DATA-7 — the tombstone. A soft-deleted course answers nothing
    // (DATA-9's own "a record marked deleted answers no question on any
    // surface") — `@bloombot/core`'s own approval check refuses it the same
    // way it refuses an unapproved course; see that package's own
    // `answer.ts`.
    deletedAt: integer('deleted_at'),
    deletedByAccountId: text('deleted_by_account_id').references(
      () => accounts.id
    ),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    check(
      'courses_conversation_scope_check',
      sql`${table.conversationScope} in ('course', 'course_surface')`
    ),
  ]
)

// ADMIN-16 — every `courses` column an ordinary read returns. The denial is
// the platform administrator's own note, so it is left out here and read only
// through `repos/course-approval.ts`.
// SRV-19 — the role ids are the jobs' own, read through
// `repos/courses.ts#getRoleIds`.
const {
  /* eslint-disable @typescript-eslint/no-unused-vars */
  aiApprovalDeniedAt: _aiApprovalDeniedAt,
  adminsRoleId: _adminsRoleId,
  studentsRoleId: _studentsRoleId,
  adminsUsedRoleIds: _adminsUsedRoleIds,
  studentsUsedRoleIds: _studentsUsedRoleIds,
  /* eslint-enable @typescript-eslint/no-unused-vars */
  ...ownerVisibleColumns
} = getTableColumns(courses)
export const courseColumns = ownerVisibleColumns

/** SRV-18 — one subject's allowed and denied permission names. */
export interface StoredSubjectPermissions {
  allow: string[]
  deny: string[]
}

/**
 * SRV-18 — what a sync saw of a category's or channel's permissions. The names
 * are Discord's (`@bloombot/discord-rest`'s table). No ids and no role names.
 * The three counts are what was left out, kept for export (PORT-9), which
 * cannot ask Discord.
 */
export interface StoredPermissions {
  everyone?: StoredSubjectPermissions | undefined
  admins?: StoredSubjectPermissions | undefined
  students?: StoredSubjectPermissions | undefined
  otherRoles?: number | undefined
  members?: number | undefined
  dropped?: number | undefined
}

// CFG-4 — a Discord category belonging to a course. `ordering` is the
// position categories are declared in — the YAML list's order today — kept
// explicit here since a database table otherwise has no inherent order.
export const courseCategories = sqliteTable('course_categories', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id),
  courseId: text('course_id')
    .notNull()
    .references(() => courses.id),
  name: text('name').notNull(),
  // SRV-18 — `null` until a sync, an import or a save records them.
  permissions: text('permissions', {
    mode: 'json',
  }).$type<StoredPermissions>(),
  ordering: integer('ordering').notNull(),
  createdAt: integer('created_at').notNull(),
})

// CFG-4 — a channel inside a category. `adminsOnly` mirrors the YAML's
// `admins_only` flag; `ordering` is the channel list's declared order,
// carried the same way `courseCategories.ordering` carries the category
// list's. SRV-16 — `private` marks a channel a Discord sync imported as
// belonging to particular people: it is never created on Discord.
export const courseChannels = sqliteTable('course_channels', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id),
  categoryId: text('category_id')
    .notNull()
    .references(() => courseCategories.id),
  name: text('name').notNull(),
  adminsOnly: integer('admins_only', { mode: 'boolean' }).notNull(),
  private: integer('is_private', { mode: 'boolean' }).notNull().default(false),
  // SRV-18 — as `course_categories.permissions`; always `null` when private.
  permissions: text('permissions', {
    mode: 'json',
  }).$type<StoredPermissions>(),
  ordering: integer('ordering').notNull(),
  createdAt: integer('created_at').notNull(),
})

// PPL-2 / CONV-1 / CONV-2 — the surfaces a person can be reached through, or
// a conversation or message can have occurred on. One source for the
// TypeScript `enum` columns below and the `CHECK` constraints that back
// them, the same reasoning `MEMBERSHIP_ROLES` already applies.
export const SURFACES = ['discord', 'web', 'mcp'] as const
export type Surface = (typeof SURFACES)[number]

// PPL-1 — a person is the human a course serves, distinct from the account
// that signs in to administer a tenant (`accounts`, above). Every field but
// the id, organization and `createdAt` is nullable: PPL-3 creates a person
// with none of them set, on the first message from an identity nobody has
// seen, and they are filled in later — `firstName`/`lastName`/`email`/
// `githubHandle` when a roster is imported, `displayName` from whatever
// surface first names them — never invented here (D-10's "no default value
// is invented" reasoning applies the same way to "no roster data is
// invented").
// LINK-1/LINK-4 — `connectedAt` is the platform's own record of "this
// identity is attributed to a connected account" (LINK-1's own phrase): null
// for a person PPL-3 created on first sight and never proven since,
// non-null from the moment a proof first attaches an identity to this
// person, whether that attaches directly (`repos/people.ts#connectIdentity`)
// or merges two records (`#mergePeople`) — both go through `#markConnected`
// (LINK-3's proof, LINK-4's merge) — set
// once and never moved backward on a later merge (`mergePeople`'s own
// comment), so it always reads as "when this person first connected", not
// "when they were last merged". `mergedIntoPersonId`/`mergedAt` are the
// other half of LINK-4's "recorded, because it rewrites who owns a
// transcript": a person who has been merged away is never deleted (the same
// never-delete discipline `discordServerBindings.removedAt` already holds
// itself to) — its row, and everything still keyed on its old id that a
// merge deliberately leaves in place (see `mergePeople`'s own comment), stay
// exactly where they were, with `mergedIntoPersonId` naming who to read
// instead. Both are nullable and self-referencing, so a fresh person (the
// ordinary case) carries neither.
export const people = sqliteTable('people', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id),
  displayName: text('display_name'),
  email: text('email'),
  firstName: text('first_name'),
  lastName: text('last_name'),
  githubHandle: text('github_handle'),
  connectedAt: integer('connected_at'),
  mergedIntoPersonId: text('merged_into_person_id').references(
    (): AnySQLiteColumn => people.id
  ),
  mergedAt: integer('merged_at'),
  // DATA-7 — the tombstone, unrelated to `mergedAt` above: a merged-away
  // person is never a deletion (that column's own comment — "never
  // deleted"), and a *deleted* person here is a distinct, later act a
  // platform administrator takes, never something a merge triggers on its
  // own.
  deletedAt: integer('deleted_at'),
  deletedByAccountId: text('deleted_by_account_id').references(
    () => accounts.id
  ),
  createdAt: integer('created_at').notNull(),
})

// PPL-2 — a person is reached through identities, one per surface: a
// Discord snowflake, an email address, a web account id. Unique per
// (organization, surface, external id) so the same Discord account cannot
// resolve to two people in one organization — enforced structurally, the
// same "let the database refuse it" approach `projects`' partial unique
// index takes for PROJ-2, rather than trusted to an application check.
export const personIdentities = sqliteTable(
  'person_identities',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    surface: text('surface', { enum: SURFACES }).notNull(),
    externalId: text('external_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('person_identities_org_surface_external_unique').on(
      table.organizationId,
      table.surface,
      table.externalId
    ),
    check(
      'person_identities_surface_check',
      sql`${table.surface} in ('discord', 'web', 'mcp')`
    ),
  ]
)

// CONV-1 — the continuity of one person's exchange with one course, keyed on
// the course and the person rather than on the surface account it arrived
// through. `surface` is null when the owning course's `conversationScope`
// is `course` (the default: one conversation per person per course across
// every surface) and set to the arrival surface when it is `course_surface`
// (`repos/conversations.ts#getOrCreateConversation` is the only place that
// decides which). `upstreamThreadId` is nullable: the model thread this
// conversation resumes is only known once the first request to it is made.
//
// Structural uniqueness needs two partial indexes, not one plain unique
// index on `(organizationId, courseId, personId, surface)`: SQL treats every
// `NULL` in a unique index as distinct from every other `NULL` (standard
// behaviour, not a SQLite quirk — Postgres does the same), so a plain index
// would let an unbounded number of `course`-scoped (surface-`null`) rows
// through for the same person and course, exactly the case CONV-1 requires
// to be a single row. Splitting the constraint on `surface IS NULL` closes
// that: at most one `course`-scoped conversation per (organization, course,
// person), and at most one `course_surface`-scoped conversation per
// (organization, course, person, surface) — both partial unique indexes,
// portable SQL Postgres supports too (D-2), the same device `projects`' own
// `archivedAt IS NULL` index already uses for PROJ-2.
export const conversations = sqliteTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    surface: text('surface', { enum: SURFACES }),
    upstreamThreadId: text('upstream_thread_id'),
    // DATA-7 — the tombstone: WEB-73's "a person deletes their own
    // conversation history in a course" is this column, set on every
    // conversation row for that (course, person) pair. `messages` carries
    // no tombstone of its own (`schema.ts`'s own module comment on why —
    // CONV-2's "no delete path for a message" still holds; a message's own
    // visibility is entirely derived from the conversation it belongs to,
    // DATA-9's read filter joins through this column rather than
    // duplicating it onto every message row).
    deletedAt: integer('deleted_at'),
    deletedByAccountId: text('deleted_by_account_id').references(
      () => accounts.id
    ),
    createdAt: integer('created_at').notNull(),
    lastMessageAt: integer('last_message_at').notNull(),
  },
  (table) => [
    // DATA-7 rework, must-fix 1 — both partial indexes below also exclude a
    // soft-deleted conversation, the same "widen the predicate, not the
    // pre-check" fix `projects_org_name_active_unique` gets above: a
    // soft-deleted conversation never touches `surface`, so it still
    // occupied this slot and refused `getOrCreateConversation` from ever
    // opening a fresh conversation for the same (course, person, surface)
    // after the old one was deleted.
    uniqueIndex('conversations_org_course_person_unscoped_unique')
      .on(table.organizationId, table.courseId, table.personId)
      .where(sql`${table.surface} is null and ${table.deletedAt} is null`),
    uniqueIndex('conversations_org_course_person_surface_unique')
      .on(table.organizationId, table.courseId, table.personId, table.surface)
      .where(sql`${table.surface} is not null and ${table.deletedAt} is null`),
    check(
      'conversations_surface_check',
      sql`${table.surface} is null or ${table.surface} in ('discord', 'web', 'mcp')`
    ),
  ]
)

// CONV-2 — every message, in both directions. `personId` and `courseId` are
// carried alongside `conversationId` (denormalized, but always consistent
// with the conversation they belong to — `repos/conversations.ts#appendMessage`
// derives them from the conversation itself rather than trusting a caller's
// copy) so a query keyed on a person or a course, like the usage counters
// below, never has to join through `conversations` to reach them.
// `channelRef`/`categoryRef` are nullable: DATA-4's Discord `category` and
// `channel` context, present on Discord messages and absent on every other
// surface. Indexed by conversation (a transcript read) and by `createdAt`
// (the analytics notebook's other axis, DATA-4). There is no delete path
// for this table anywhere in this package (TEN-6): a transcript is a record
// an instructor may be required to retain.
export const MESSAGE_DIRECTIONS = ['from_person', 'to_person'] as const
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number]

export const messages = sqliteTable(
  'messages',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    direction: text('direction', { enum: MESSAGE_DIRECTIONS }).notNull(),
    content: text('content').notNull(),
    surface: text('surface', { enum: SURFACES }),
    channelRef: text('channel_ref'),
    categoryRef: text('category_ref'),
    // CONV-2 — `createdAt` alone does not order a transcript: it is
    // millisecond precision, `appendMessage` can be called for several
    // messages within the same millisecond, and SQL does not define an
    // order among rows tied on the `ORDER BY` column. `sequence` is a
    // monotonic counter assigned per conversation inside `appendMessage`'s
    // own transaction (`repos/conversations.ts`), so it is what
    // `getTranscript` actually orders by — `createdAt` stays for display and
    // for the DATA-4 analytics index below, not for ordering.
    sequence: integer('sequence').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('messages_conversation_id_idx').on(table.conversationId),
    index('messages_created_at_idx').on(table.createdAt),
    check(
      'messages_direction_check',
      sql`${table.direction} in ('from_person', 'to_person')`
    ),
    check(
      'messages_surface_check',
      sql`${table.surface} is null or ${table.surface} in ('discord', 'web', 'mcp')`
    ),
  ]
)

// CONV-3 — a person's daily allowance, counted per course per calendar day.
// `day` is an explicit `YYYY-MM-DD` string set by the repo layer from a
// caller-supplied value, never derived from `createdAt` when the row is
// read — that derivation-on-read is the exact defect BOT-11 fixed in the
// Python bot (a boundary check that trusted an in-memory counter's own idea
// of "today" instead of re-deriving it). The primary key is the same
// four-part composite the two partial unique indexes on `conversations`
// approximate with `NULL`-splitting, except every column here is always
// set, so a single composite primary key is enough — no partial index
// needed.
export const usageCounters = sqliteTable(
  'usage_counters',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    day: text('day').notNull(),
    count: integer('count').notNull(),
  },
  (table) => [
    primaryKey({
      columns: [
        table.organizationId,
        table.courseId,
        table.personId,
        table.day,
      ],
    }),
    // BOT-11's class of defect, closed a second way: `repos/usage.ts`
    // already refuses a `day` that is not `YYYY-MM-DD` before it ever
    // reaches SQL, but a `CHECK` is what stops a future direct writer that
    // skips the repo layer from creating a counter row under a malformed
    // day string — which `incrementUsage`'s `ON CONFLICT` target would then
    // never match again, silently bypassing `max_requests_per_day`. Written
    // with `length`/`substr`/`BETWEEN` rather than a SQLite-only `GLOB` or a
    // Postgres-only `~`, so it stays inside D-2's portable subset.
    check(
      'usage_counters_day_check',
      sql`length(${table.day}) = 10
        and substr(${table.day}, 1, 1) between '0' and '9'
        and substr(${table.day}, 2, 1) between '0' and '9'
        and substr(${table.day}, 3, 1) between '0' and '9'
        and substr(${table.day}, 4, 1) between '0' and '9'
        and substr(${table.day}, 5, 1) = '-'
        and substr(${table.day}, 6, 1) between '0' and '9'
        and substr(${table.day}, 7, 1) between '0' and '9'
        and substr(${table.day}, 8, 1) = '-'
        and substr(${table.day}, 9, 1) between '0' and '9'
        and substr(${table.day}, 10, 1) between '0' and '9'`
    ),
  ]
)

// AUTH-1 — a single-use, passwordless sign-in link. Keyed on the email
// address it was requested for, not an account id: the account a link
// resolves to may not exist yet (AUTH-1's "an account is created and
// accessed by a link" — a first-time sign-in creates it on redemption, see
// `@bloombot/auth`'s `sign-in.ts`), so there is nothing to scope this row to
// until the token is redeemed. Organization-independent for the same reason
// `accounts` itself is (TEN-1: an account exists before any organization
// does) — this table sits one step earlier still, before even the account.
// `tokenHash` only: the plaintext value is generated and returned to the
// caller exactly once, by `@bloombot/auth`'s `tokens.ts`, and is never
// written to this table (AUTH-1's "stored as hashes"). `usedAt` is the
// single-use marker; `repos/sign-in-tokens.ts#consumeSignInToken` sets it
// with one conditional `UPDATE` rather than a `SELECT` then an `UPDATE`, so
// two concurrent redemptions of the same token cannot both succeed — the
// same reasoning `discordServerBindings`' re-claim guard documents for
// TEN-3.
// AUTH-6 (this table's own rework): `destination` is the same-origin path
// (`/join/:secret`, `/connect/:organizationId`, ...) this token's issuer
// asked to return to once it is redeemed — `packages/auth`'s
// `sign-in.ts#requestSignInLink` writes it, and `redeemSignInLink` reads it
// back off the *token*, not off any tab, which is the whole point: the
// intent belongs to the sign-in that was issued, not the browsing context
// that requested it, so it survives an emailed link a mail client opens in a
// fresh tab (see `docs/DECISIONS.md` D-55's own `sessionStorage` choice, and
// this rework's own entry for why that stopped being enough). `null` for an
// ordinary sign-in with nowhere in particular to return to.
export const signInTokens = sqliteTable(
  'sign_in_tokens',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    destination: text('destination'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('sign_in_tokens_email_idx').on(table.email)]
)

// AUTH-3 — an opaque, revocable session. Keyed on the account, not an
// organization: a session authenticates a person across every organization
// their account belongs to (which organization is acting is a separate,
// per-request concern the API layer resolves), the same account-not-org
// scoping `accounts` itself uses. `tokenHash` only, never the token itself —
// this is *why* hashes are stored rather than tokens at all: administrative
// revocation (single session, or every session of an account) only needs to
// find and mark rows, never to recover a secret a stolen database row could
// then replay (SPEC.md AUTH-3). `lastSeenAt` is touched on every successful
// validation; `revokedAt` is nullable and covers both a single-session
// revoke and a rotate-on-sign-in (the old row is revoked, a new one
// created) — see `@bloombot/auth`'s `sessions.ts`.
export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    tokenHash: text('token_hash').notNull().unique(),
    createdAt: integer('created_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    expiresAt: integer('expires_at').notNull(),
    revokedAt: integer('revoked_at'),
  },
  (table) => [index('sessions_account_id_idx').on(table.accountId)]
)

// TEN-4 — the Discord install flow's server-side OAuth+PKCE state: one row
// per installation attempt, from a signed-in caller beginning it
// (`@bloombot/auth`'s `discord-install.ts#beginDiscordInstall`) to the
// callback redeeming it exactly once. `stateHash` is looked up the same way
// `sign_in_tokens.token_hash` is — the plaintext `state` value is generated
// and returned to the caller exactly once, and never written here. Unlike
// every other secret in this schema, `codeVerifier` is stored in plain
// text: PKCE's verifier is not a bearer credential a caller ever presents
// back to us to prove anything, it is a value this server generated for
// itself and must hand to Discord's token endpoint, verbatim, to complete
// the exchange — hashing it would make it unusable rather than safer. See
// docs/DECISIONS.md D-21. `usedAt` is the single-use marker, the same
// device `signInTokens` uses; `organizationId`/`accountId` are what the
// callback claims the eventual binding for and records as its installer,
// carried forward from whichever signed-in session began the attempt.
export const discordInstallStates = sqliteTable(
  'discord_install_states',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    stateHash: text('state_hash').notNull().unique(),
    codeVerifier: text('code_verifier').notNull(),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('discord_install_states_account_id_idx').on(table.accountId),
  ]
)

// JOB-1..3 — the background queue: anything that cannot finish inside a
// request (provisioning a server's channels, importing a roster, attaching a
// knowledge file, duplicating a term) is a row here rather than work held
// open on an HTTP connection. `organizationId` is carried on every job, the
// same TEN-1 discipline every other scoped table holds itself to — JOB-1's
// own text is explicit that a queue must not be a way around it. `kind` and
// `payload` are deliberately opaque to this table: `kind` selects a handler
// a caller registered (`packages/jobs`), and `payload` is that handler's own
// JSON, not a shape this schema tries to model — a handler that reads a
// foreign id out of its own payload still reaches it only through
// `repos/**`'s usual organization-scoped functions, so a payload naming
// another tenant's record is refused the same way any other cross-tenant
// read or write is (`repos/jobs.ts`'s own module comment has the worked
// example). JOB-6: `payload` is retention-bounded, not kept for the life of
// the row the way `kind` is — see the column's own comment below.
export const JOB_STATUSES = [
  'pending',
  'running',
  'succeeded',
  'failed',
] as const
export type JobStatus = (typeof JOB_STATUSES)[number]

export const jobs = sqliteTable(
  'jobs',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    kind: text('kind').notNull(),
    // JOB-6: not-null while a job can still be claimed or retried (pending,
    // running, or awaiting a scheduled retry) — nulled by `repos/jobs.ts`'s
    // own `completeJob`/`markJobFailed`, in the same write that records the
    // terminal `succeeded`/`failed` status, so a job that has finished stops
    // carrying whatever real names, emails or Discord handles it was given
    // (`roster.import`'s own `csvText`, worked example). Left populated by
    // `rescheduleJobForRetry` — JOB-2's retry and JOB-3's once-only
    // execution across a worker restart both still need it for the next
    // attempt, so the one state that is not terminal is deliberately left
    // untouched here.
    payload: text('payload'),
    status: text('status', { enum: JOB_STATUSES }).notNull(),
    // How many attempts this job has been claimed for, incremented by
    // `repos/jobs.ts#claimNextJob` at the moment of claim — attempt 1 is the
    // first run, not the first retry (JOB-2).
    attempts: integer('attempts').notNull(),
    // JOB-2's bound. Set once, from the caller's retry policy, when the job
    // is enqueued — not read from a platform default here, the same "no
    // default value is invented" reasoning `courses.maxRequestsPerDay`'s own
    // comment already applies to a column like this.
    maxAttempts: integer('max_attempts').notNull(),
    // When this job next becomes claimable: the enqueue time on a fresh job,
    // or `now + backoff` after a retryable failure (JOB-2) — always an
    // explicit value the repo layer sets, never derived from a clock read
    // inside a query, the same BOT-11 discipline `usage_counters.day`'s own
    // comment holds itself to.
    nextAttemptAt: integer('next_attempt_at').notNull(),
    // JOB-3's lease: who currently holds this job (an opaque worker-instance
    // id) and until when. Both null when the job is not currently claimed —
    // pending, succeeded, or failed. A claim whose `claimExpiresAt` has
    // passed is treated as released, so a worker that dies mid-job does not
    // strand it (see `repos/jobs.ts#claimNextJob`).
    claimedBy: text('claimed_by'),
    claimExpiresAt: integer('claim_expires_at'),
    // The most recent failure's reason, kept even once a job reaches its
    // terminal `failed` status — JOB-2's "stays visible with the reason it
    // stopped, rather than disappearing". Also set (without a status change)
    // on a retryable failure, so the row shows why the *last* attempt failed
    // while it waits for the next one.
    lastError: text('last_error'),
    // SRV-6..8 — what a succeeded handler resolved with, JSON, opaque to
    // this table the same way `payload` above is (this file's own module
    // comment): `repos/jobs.ts#completeJob`'s own optional `result` argument
    // sets this, `@bloombot/jobs`'s `runNextJob` passes through whatever the
    // handler's promise resolved to, and `@bloombot/actions`'s `jobs.get`
    // read action is what a caller (the panel, eventually) reads it back
    // through. Null until a job succeeds — a job still running, still
    // pending, or that failed instead, has no report to show.
    result: text('result'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    // The shape `claimNextJob`'s own candidate lookup filters and orders
    // by (`repos/jobs.ts`) — an eligible job is always found by `status`
    // first, then ordered by `nextAttemptAt`.
    index('jobs_status_next_attempt_idx').on(table.status, table.nextAttemptAt),
    index('jobs_organization_id_idx').on(table.organizationId),
    check(
      'jobs_status_check',
      sql`${table.status} in ('pending', 'running', 'succeeded', 'failed')`
    ),
  ]
)

// FILE-1..5 — the knowledge files an instructor attaches to a course, and
// FILE-2's own visible lifecycle for one: `pending` from the moment the
// bytes land on disk and the job that will upload them is enqueued,
// `ready` once `apps/worker`'s handler has uploaded the bytes to the
// provider and attached them to the course's vector store, or `failed`
// (with `failureReason`, the provider's own message) when the provider
// rejects the file — a course must never look configured while an
// attachment sits `failed` (FILE-2's own text), which is exactly why this
// is a status a caller reads rather than something inferred from
// `providerFileId` being null.
export const ATTACHMENT_STATUSES = ['pending', 'ready', 'failed'] as const
export type AttachmentStatus = (typeof ATTACHMENT_STATUSES)[number]

export const courseAttachments = sqliteTable(
  'course_attachments',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    // A display value only (FILE-5) — never part of the path the bytes are
    // actually written under (`attachment-storage.ts`'s own module
    // comment), so nothing about what an instructor's browser calls the
    // file can influence where it lands on disk.
    filename: text('filename').notNull(),
    contentType: text('content_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    status: text('status', { enum: ATTACHMENT_STATUSES }).notNull(),
    // Set once the provider has uploaded the file and reported its own id
    // back (FILE-1) — null until then. Recorded as soon as the upload
    // itself succeeds (`repos/course-attachments.ts#recordProviderFileId`,
    // a rework finding), *before* the file is attached to a vector store —
    // so a `failed` attachment still carries it whenever the upload itself
    // succeeded, and `courseAttachments.detach` can still reach the
    // provider to remove it rather than stranding it there permanently.
    providerFileId: text('provider_file_id'),
    // The provider's own rejection message (FILE-2) — null unless
    // `status = 'failed'`.
    failureReason: text('failure_reason'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('course_attachments_course_id_idx').on(table.courseId),
    index('course_attachments_organization_id_idx').on(table.organizationId),
    check(
      'course_attachments_status_check',
      sql`${table.status} in ('pending', 'ready', 'failed')`
    ),
  ]
)

// FILE-4 / D-3 — every save of a course's instructions is kept, not just the
// current one, so an instructor can see what the assistant was told last
// week and restore it. `courses.instructions` (above) is always the
// *current* text an answer is built from (D-3); this table is purely a
// history of how it got there — restoring an earlier revision (FILE-4)
// updates `courses.instructions` and adds a *new* row here recording the
// restore, rather than deleting or rewriting anything: "restore" is never
// destructive, the same "never delete" discipline SRV-8 already holds
// scaffolding to.
export const courseInstructionRevisions = sqliteTable(
  'course_instruction_revisions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    instructions: text('instructions').notNull(),
    // The account that saved this revision (FILE-4) — never null: every
    // revision, including one created by a restore, has an author.
    savedByAccountId: text('saved_by_account_id')
      .notNull()
      .references(() => accounts.id),
    // A real tiebreaker for `listRevisionsForCourse`'s "newest first" order
    // — the same reason `messages.sequence` exists (that column's own
    // comment): `createdAt` is millisecond precision, two saves can land in
    // the same millisecond, and SQL defines no order among rows tied on the
    // `ORDER BY` column. One more than the highest `sequence` already
    // recorded for this course, assigned in the same transaction as the
    // insert (`repos/course-instruction-revisions.ts#createRevision`).
    sequence: integer('sequence').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('course_instruction_revisions_course_id_idx').on(table.courseId),
    index('course_instruction_revisions_organization_id_idx').on(
      table.organizationId
    ),
  ]
)

// COST-8 — every approval decision a course has ever had, the audit trail
// `courses.aiApprovedAt`/`aiApprovedByAccountId` alone do not keep: those two
// columns only ever hold the *current* decision (D-3's "current, not
// history" pattern, the same split `courseInstructionRevisions` above draws
// against `courses.instructions`), so a revoke followed by a re-approval
// would otherwise leave no trace that the course was ever revoked at all.
// `accountId` is `null` for `'auto-approve'` — nobody decided it
// (`repos/course-approval.ts`'s own module comment) — and always set for
// `'approve'`/`'revoke'`/`'deny'`, the decisions a platform administrator
// makes by hand (WEB-53, ADMIN-16).
export const COURSE_APPROVAL_ACTIONS = [
  'auto-approve',
  'approve',
  'revoke',
  // ADMIN-16 — a pending course's approval request was denied and archived.
  'deny',
] as const
export type CourseApprovalAction = (typeof COURSE_APPROVAL_ACTIONS)[number]

export const courseApprovalEvents = sqliteTable(
  'course_approval_events',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    action: text('action', { enum: COURSE_APPROVAL_ACTIONS }).notNull(),
    accountId: text('account_id').references(() => accounts.id),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('course_approval_events_course_id_idx').on(table.courseId),
    index('course_approval_events_organization_id_idx').on(
      table.organizationId
    ),
    check(
      'course_approval_events_action_check',
      sql`${table.action} in ('auto-approve', 'approve', 'revoke', 'deny')`
    ),
  ]
)

// COST-1/COST-6 — a call's cost is either `measured` (the provider reported
// token counts, `repos/cost-ledger.ts#recordCostLedgerEntry` priced them
// against a configured rate) or `estimated` — either because the provider
// reported no usage at all (`@bloombot/openai`'s own `extractUsage` returns
// `undefined` rather than inventing zeros, MDL-5), or because the model it
// billed for has no configured rate (`@bloombot/config`'s pricing table
// falls back to a documented default rate rather than pricing it at zero).
// One column, not a boolean, so a future third case (a provider that reports
// *partial* usage, say) has somewhere to go without a schema rewrite.
export const COST_MEASUREMENTS = ['measured', 'estimated'] as const
export type CostMeasurement = (typeof COST_MEASUREMENTS)[number]

// COST-7 — which surface asked for the call the row prices. Deliberately
// wider than `SURFACES`: `'unknown'` exists for exactly one row shape — the
// ones written before this column existed at all, which genuinely cannot be
// attributed to `discord`/`web`/`mcp` after the fact. Backfilling them to a
// real surface (say, `discord`, the surface this platform started on) would
// write a false fact into a ledger that COST-3's cap and COST-4's instructor
// read both trust; `'unknown'` says, honestly, "asked before we could tell."
// Nothing writes `'unknown'` after this migration — every call through
// `repos/cost-ledger.ts#recordCostLedgerEntry` now carries a real `Surface`
// (see `NewCostLedgerEntry.surface` below, typed to the narrower three-value
// type for exactly that reason). Added here **and** to
// `cost_ledger_entries_surface_check` below — a value absent from that SQL
// check fails at write time, not compile time (`ENROLMENT_SOURCES`' own
// `'self_enrolment'` comment above describes what goes wrong when only one
// of the two is updated).
export const COST_LEDGER_SURFACES = [...SURFACES, 'unknown'] as const
export type CostLedgerSurface = (typeof COST_LEDGER_SURFACES)[number]

// COST-1/COST-2 — one row per model call, attributed to the organization,
// course and person it was made for. `organizationId` and `personId` are
// `.notNull()` — COST-2's "a call that cannot be attributed is a defect, not
// a row with a null" is enforced structurally here, the same "let the
// database refuse it" approach `discordServerBindings` takes for TEN-3,
// rather than trusted to an application check alone: nothing can construct a
// row with either missing, not even a future direct writer that skips
// `repos/cost-ledger.ts` entirely.
// PROJ-8 — `courseId` is nullable, the one exception to that: spending
// already incurred must survive the course it was charged to (this table's
// own row is a fact about money already spent, not about the course), so
// `repos/deletions.ts#deleteCourse` sets it to `null` rather than deleting
// the row, before the course itself is removed. Every reader that sums this
// table (COST-3's cap, COST-4's per-course read) already filters or groups
// by whatever `courseId` a row happens to carry, so a `null` here simply
// never joins a `courses` row again — it still counts toward an
// organization's own total (COST-3), which is the one invariant PROJ-8
// requires: deleting a course never lowers a recorded spend against a cap.
// `inputTokens`/`outputTokens` are nullable, for a caller with genuinely
// nothing to report — `0` would read as a fact ("this call used zero
// tokens") rather than what it actually is. In practice
// `@bloombot/core`'s own `computeCost` (finding 2 of the COST-1 rework)
// fills both even when the provider reported no usage at all, from a
// character-based estimate of the request and answer text, rather than
// leaving them `null` while `costMicros` is priced from them anyway —
// `measurement` (below), not nullness, is what tells a reader the count is
// an estimate rather than what the provider actually reported. `costMicros`
// is always set, integer micros (D-2), never a float — a ledger a float can
// silently drift is not a ledger.
export const costLedgerEntries = sqliteTable(
  'cost_ledger_entries',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id').references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    model: text('model').notNull(),
    inputTokens: integer('input_tokens'),
    outputTokens: integer('output_tokens'),
    costMicros: integer('cost_micros').notNull(),
    measurement: text('measurement', { enum: COST_MEASUREMENTS }).notNull(),
    // COST-7 — see `COST_LEDGER_SURFACES` above for why this enum is wider
    // than the `Surface` type every write path outside a migration is typed
    // to. `.notNull()` — every row names a surface; rows written before this
    // column existed backfill to `'unknown'` (this column's own migration),
    // never left null.
    surface: text('surface', { enum: COST_LEDGER_SURFACES }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // COST-3's cap check sums every row for an organization; COST-4's
    // instructor read sums by course within it — both index the columns
    // they filter by, the same "index what a real query filters by" pattern
    // `messages`/`course_attachments` already follow above. `surface` has no
    // index of its own — COST-7's per-surface breakdown is always read
    // grouped within an already-filtered `organizationId`/`courseId` scan
    // (the two indexes above), never filtered by `surface` alone, so a third
    // index here would sit unused.
    index('cost_ledger_entries_organization_id_idx').on(table.organizationId),
    index('cost_ledger_entries_course_id_idx').on(table.courseId),
    check(
      'cost_ledger_entries_measurement_check',
      sql`${table.measurement} in ('measured', 'estimated')`
    ),
    // COST-7 rework — derived from `COST_LEDGER_SURFACES` itself (`sql.raw`,
    // below), not hardcoded the way `enrolments_source_check`/
    // `ENROLMENT_SOURCES` above still is: that comment's own warning ("a
    // value absent from that SQL check fails at write time, not compile
    // time") describes exactly the hazard a hardcoded list here would
    // reopen — a fourth entry added to `SURFACES` would compile everywhere
    // (including the widened `COST_LEDGER_SURFACES`) and fail only at
    // insert time, silently, inside `answer.ts`'s own try/catch around
    // `recordCostLedgerEntry` (COST-3's cap would then under-count that
    // surface's spend with no error a reviewer would see). Deriving the SQL
    // list from the same constant the TypeScript enum already uses makes
    // that divergence impossible rather than merely documented; left
    // `ENROLMENT_SOURCES`'s own check hardcoded rather than changing it too
    // — this is a deliberate improvement on that pattern for a new column,
    // not evidence the old one was wrong to begin with.
    check(
      'cost_ledger_entries_surface_check',
      sql`${table.surface} in (${sql.raw(COST_LEDGER_SURFACES.map((surface) => `'${surface}'`).join(', '))})`
    ),
  ]
)

// ENRL-1..3 — which courses a person may ask, a stored relation rather than
// something inferred per message (ENRL-1). `source` is which of the three
// admission decisions created the row — ENRL-3's "the platform records
// which of the three admitted them" — and, structurally, is the only fact
// `repos/enrolments.ts` lets a caller assert about a new row at all: that
// file exports no function that takes an arbitrary `source`, only three
// that each write their own literal (`enrolViaJoinLink`/`enrolViaDiscordRole`/
// `enrolViaRoster`), so "a person never enrols themselves out of nothing"
// is a fact about which functions exist, not a convention a caller has to
// remember.
// ENRL-13 — 'self_enrolment' is the fourth source, alongside the original
// three: an enrolment admitted because the course itself carries
// `selfEnrolFromDiscord` and the person either messaged it while already
// connected, or connected after messaging it and redeemed the intent that
// message recorded (`repos/self-enrolment.ts`). Added here **and** to
// `enrolments_source_check` below — a source absent from that SQL check
// fails at write time, not at compile time (`repos/enrolments.ts`'s own
// `enrolViaSelfEnrolment` doc comment).
export const ENROLMENT_SOURCES = [
  'join_link',
  'discord_role',
  'roster',
  'self_enrolment',
] as const
export type EnrolmentSource = (typeof ENROLMENT_SOURCES)[number]

// ENRL-6 — ending an enrolment stops the person asking; it deletes neither
// the row nor anything it touched. `endedAt` is nullable and reversible,
// the same "let the database refuse it, never delete it" shape
// `discordServerBindings.removedAt`/`projects.archivedAt` already use for
// TEN-6/PROJ-2 — "currently active" means `endedAt is null`, read that way
// everywhere in `repos/enrolments.ts` rather than a separate boolean this
// column would only ever duplicate.
//
// ENRL-9 — `reinstatedByAccountId`/`reinstatedAt` record the one fact ENRL-9
// requires: reinstating an ended enrolment is an instructor-initiated act,
// and who did it and when is kept. "Record it on the row itself" is the same
// shape `memberships.grantedByAccountId`/`grantedAt` already uses for ENRL-5
// — chosen over a separate history table (the `course_instruction_revisions`
// shape, a new row per event) because ENRL-9 asks only "who reinstated this,
// and when," not a full audit of every end/reinstate cycle a row might see;
// a second table, its own migration, its own repo functions and its own
// tenant-scoping test rows would all exist to answer a question nobody asked
// for. The trade this makes, honestly: like `grantedByAccountId`/`grantedAt`,
// a *second* reinstatement overwrites the first's record on the same row —
// this pair names the most recent reinstatement, not the row's whole
// history, exactly as `grantedByAccountId`/`grantedAt` already names only
// the most recent grant. Both null on every row until `reinstateEnrolment`
// (`repos/enrolments.ts`) first touches it — most enrolments are never
// ended at all, let alone reinstated.
export const enrolments = sqliteTable(
  'enrolments',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    source: text('source', { enum: ENROLMENT_SOURCES }).notNull(),
    createdAt: integer('created_at').notNull(),
    endedAt: integer('ended_at'),
    reinstatedByAccountId: text('reinstated_by_account_id').references(
      () => accounts.id
    ),
    reinstatedAt: integer('reinstated_at'),
  },
  (table) => [
    // At most one *active* enrolment per (organization, course, person) —
    // enforced structurally, the same partial-unique-index approach
    // `conversations`' own pair of indexes uses above, rather than trusted
    // to an application check: redeeming the same join link twice, or
    // re-importing the same roster row, admits the same person into the
    // same course at most once at a time. A person may hold more than one
    // *ended* row for the same course (re-enrolled after leaving), which is
    // exactly why this index is partial rather than plain.
    uniqueIndex('enrolments_org_course_person_active_unique')
      .on(table.organizationId, table.courseId, table.personId)
      .where(sql`${table.endedAt} is null`),
    index('enrolments_organization_id_idx').on(table.organizationId),
    // Cheap-fix 10: `repos/enrolments.ts#listCoursesForPerson` (ENRL-2) and
    // `#getActiveEnrolment`/`#admit` all filter by `personId` alongside
    // `organizationId`, but the unique index above has `courseId` between
    // them — a query that does not also filter on `courseId` (`listCoursesForPerson`
    // does not) cannot use it past the leading `organizationId` column, so
    // it scanned every enrolment row in the tenant. `personId` first here
    // (rather than appended after `organizationId`) is what actually serves
    // that query without also filtering by course.
    index('enrolments_person_id_idx').on(table.personId, table.organizationId),
    check(
      'enrolments_source_check',
      sql`${table.source} in ('join_link', 'discord_role', 'roster', 'self_enrolment')`
    ),
  ]
)

// ENRL-13 — a student's message, in a course carrying `selfEnrolFromDiscord`,
// recorded as an intent to enrol rather than an enrolment itself: it is
// redeemed by the deliberate, later act of connecting (LINK-6), not by the
// message alone. `repos/self-enrolment.ts` is the only file that writes or
// reads this table.
//
// Intents never expire (see `docs/DECISIONS.md`) — unlike
// `person_link_challenges`/`discord_install_states`, both of which carry an
// `expiresAt` because an unfinished OAuth round trip is worthless once
// stale, an unredeemed intent costs nothing to keep: it names no secret, and
// a student who messaged in September and connects in December still means
// the same thing by having done both — "I asked this course; when I
// connect, admit me." There is nothing here for staleness to protect
// against.
//
// **At most one *unredeemed* intent per (organization, course, person)** —
// enforced structurally, the same partial-unique-index device
// `enrolments_org_course_person_active_unique` already uses: a student who
// messages the same course five times before connecting produces one row,
// not five (`recordSelfEnrolmentIntent`'s own idempotence). A person may
// still hold more than one *redeemed* intent for the same course over time
// — re-enrolling after leaving, the same way `enrolments` allows more than
// one ended row — which is exactly why this index, like that one, is
// partial rather than plain.
export const courseSelfEnrolmentIntents = sqliteTable(
  'course_self_enrolment_intents',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    createdAt: integer('created_at').notNull(),
    redeemedAt: integer('redeemed_at'),
  },
  (table) => [
    uniqueIndex(
      'course_self_enrolment_intents_org_course_person_unredeemed_unique'
    )
      .on(table.organizationId, table.courseId, table.personId)
      .where(sql`${table.redeemedAt} is null`),
    index('course_self_enrolment_intents_organization_id_idx').on(
      table.organizationId
    ),
    // The same "person first" ordering `enrolments_person_id_idx` uses
    // (Cheap-fix 10, above): `redeemSelfEnrolmentIntents` filters by
    // `personId` alongside `organizationId` but never also by `courseId`, so
    // `personId` leads here too.
    index('course_self_enrolment_intents_person_id_idx').on(
      table.personId,
      table.organizationId
    ),
  ]
)

// ENRL-3/ENRL-4 — a course join link: an instructor-issued admission
// decision a student redeems. `secretHash` is what redemption looks up —
// the same "returned once, stored only as a hash" shape `sign_in_tokens`
// already uses (AUTH-1), for the same reason: a claim link is a bearer
// secret, and a stolen database row must not be able to replay it. Hashing
// is not searchable, so it cannot also be *shown back* to an instructor who
// lost the link — ENRL-12 adds a second, independent copy for exactly that:
// `secretCiphertext`/`secretNonce`/`secretAuthTag`, an AES-256-GCM
// encryption of the same secret under a key that lives in the environment,
// never this database (`@bloombot/actions`' `course-join-links.ts` is where
// both the hash and the ciphertext are computed — this table only stores
// what it is given). All three are nullable together, never independently:
// null on every row created before this shipped (nothing to reveal, ENRL-12's
// own deployment-compatibility promise) and on any row created while no key
// was configured, regardless of how many rows *do* carry one.
// `revokedAt` is nullable and never un-set — ENRL-4's "revoking does not
// un-enrol anybody" is a fact about `repos/enrolments.ts` (it never reads
// this table at all), not something this column has to express by itself;
// this column's own job is only "does this link currently admit anyone
// new", read as `revokedAt is null and (expiresAt is null or expiresAt >
// now)` everywhere `repos/course-join-links.ts` checks it.
export const courseJoinLinks = sqliteTable('course_join_links', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .references(() => organizations.id),
  courseId: text('course_id')
    .notNull()
    .references(() => courses.id),
  secretHash: text('secret_hash').notNull().unique(),
  // ENRL-12 — base64: ciphertext, the 12-byte GCM nonce, and the 16-byte
  // auth tag, each stored alongside rather than derived, since a nonce must
  // never be regenerated (it would no longer match what encrypted the
  // ciphertext) and the tag is what makes a tampered ciphertext fail to
  // decrypt rather than silently return garbage.
  secretCiphertext: text('secret_ciphertext'),
  secretNonce: text('secret_nonce'),
  secretAuthTag: text('secret_auth_tag'),
  // Nullable — a link with no expiry is valid until revoked, the same
  // "nullable means not configured" reading `courses.maxRequestsPerDay`'s
  // own comment gives a nullable column elsewhere in this schema.
  expiresAt: integer('expires_at'),
  revokedAt: integer('revoked_at'),
  createdByAccountId: text('created_by_account_id')
    .notNull()
    .references(() => accounts.id),
  createdAt: integer('created_at').notNull(),
})

// LINK-3 — the proof half of connecting a second surface: one row per
// attempt, from `@bloombot/auth#beginDiscordPersonLink`/`issueMcpPersonLinkToken`
// generating a secret (and, for Discord, a PKCE verifier — the same
// OAuth+PKCE shape `discordInstallStates` already uses for TEN-4, mirrored
// here rather than shared: that table's `accountId` anchors an
// *administrator* proving they run a server; this table anchors a person on
// one side of the proof, never an account) to the caller consuming it
// exactly once. `surface` distinguishes the two proof shapes LINK-3 names —
// `discord` (Discord's own OAuth, `codeVerifier` set) and `mcp` (a bearer
// token with nothing else to verify against, `codeVerifier` null) — one
// table rather than two, since both are otherwise the same "single-use,
// expiring, hashed" secret shape `sign_in_tokens` already is.
//
// D-35 rework, finding 3 — which side is bound at issue time is *not* the
// same for both surfaces, because what each surface actually proves is not
// the same thing. Discord's OAuth genuinely proves a snowflake once the
// callback runs, so at issue time only the survivor (`personId`, "the
// account being connected", D-28) is known — the identity is unknown until
// the proof itself comes back, and `completeDiscordPersonLink` additionally
// has to check whoever calls it *back* is the same caller who began it
// (this table alone cannot enforce that; see `@bloombot/auth`'s own doc
// comment on the finding). MCP has no sign-in of its own — LINK-3's "a
// single-use, expiring token delivered where only that caller can read it"
// is itself the proof of the *identity*, delivered to the unconnected MCP
// caller at issue time, before any survivor is known — so for `mcp` it is
// `identityExternalId` that is set at issue, and the survivor is supplied
// only at redemption, by the signed-in account completing it. Getting this
// backwards (binding the survivor at issue and trusting a caller-supplied
// identity at redemption, this table's own shape before the rework) is an
// account-takeover: whoever redeems the token gets to *assert* whatever
// identity they like, merging its real owner into a survivor of the
// redeemer's choosing. The `CHECK` below makes the two shapes structural,
// not merely a convention two functions have to remember: a `discord` row
// always has `personId` and never `identityExternalId`; an `mcp` row is the
// exact opposite.
//
// `secretHash` only, never the plaintext value — the same "returned once,
// stored only as a hash" reasoning `sign_in_tokens`/`discord_install_states`
// already give themselves. Structurally does not *bind* anything by itself
// (LINK-3's "an identity is never bound on a visit alone"): nothing in this
// table's own shape can attach an identity to a person — only
// `repos/people.ts#connectIdentity`/`mergePeople`, called after
// `consumeChallenge` here succeeds, does that; `peekChallenge` (same repo)
// is the read-only counterpart that lets a caller show what a challenge
// *would* connect without spending it, for the "the page names the account
// being connected and waits to be told to proceed" half of LINK-3 the
// connect screens (a later slice) will need.
export const LINK_PROOF_SURFACES = ['discord', 'mcp'] as const
export type LinkProofSurface = (typeof LINK_PROOF_SURFACES)[number]

export const personLinkChallenges = sqliteTable(
  'person_link_challenges',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    // The survivor — set at issue for `discord`, null until redemption for
    // `mcp` (see this table's own module comment).
    personId: text('person_id').references(() => people.id),
    surface: text('surface', { enum: LINK_PROOF_SURFACES }).notNull(),
    // The identity being connected — null at issue for `discord` (unknown
    // until the OAuth callback), set at issue for `mcp` (this table's own
    // module comment). `surface` itself already says which surface this
    // external id belongs to; there is no separate `identitySurface`
    // column for the same reason `person_identities` needs no such thing
    // when it already has one row per (surface, external id).
    identityExternalId: text('identity_external_id'),
    secretHash: text('secret_hash').notNull().unique(),
    // Only set for `surface: 'discord'` — see `discordInstallStates.codeVerifier`'s
    // own comment (D-21) for why this is plain text rather than hashed.
    codeVerifier: text('code_verifier'),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('person_link_challenges_person_id_idx').on(table.personId),
    check(
      'person_link_challenges_surface_check',
      sql`${table.surface} in ('discord', 'mcp')`
    ),
    // Structural enforcement of this table's own module comment: a
    // `discord` row is issue-time-survivor-bound, an `mcp` row is
    // issue-time-identity-bound — never both, never neither.
    check(
      'person_link_challenges_binding_shape_check',
      sql`(${table.surface} = 'discord' and ${table.personId} is not null and ${table.identityExternalId} is null)
        or (${table.surface} = 'mcp' and ${table.personId} is null and ${table.identityExternalId} is not null)`
    ),
  ]
)

// ADMIN-1..3 — reading a course's transcript is a disclosure event, and
// ADMIN-2 requires it to be written to an audit trail: who read whose
// conversation, and when. One row per *request*, not per message —
// `repos/transcript-access.ts#readCourseTranscript` is the single function
// both `transcripts.read` (ADMIN-1) and `transcripts.export` (ADMIN-3) call
// to actually fetch the messages, and it writes this row in the same call,
// so a future third caller of that function is audited for free rather
// than having to remember a separate "log it" step of its own — the design
// ADMIN-2's own text asks for ("the recording should live where the read
// happens, not in the one screen that happens to call it today").
export const TRANSCRIPT_ACCESS_KINDS = ['read', 'export'] as const
export type TranscriptAccessKind = (typeof TRANSCRIPT_ACCESS_KINDS)[number]

export const transcriptAccessLog = sqliteTable(
  'transcript_access_log',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    // The instructor (or other accountable staff member) who read or
    // exported — never null: `repos/transcript-access.ts` refuses to log,
    // or to run the read at all, without one (see that file's own module
    // comment).
    actorAccountId: text('actor_account_id')
      .notNull()
      .references(() => accounts.id),
    // Which student's conversation this access named, or `null` for an
    // unfiltered read/export across the whole course — ADMIN-2's "who read
    // whose conversation" for the common, single-student case, and an
    // honest "nobody in particular, everybody in the course" for the other.
    personId: text('person_id').references(() => people.id),
    kind: text('kind', { enum: TRANSCRIPT_ACCESS_KINDS }).notNull(),
    // The date filter actually applied, if any (ADMIN-1's own "filtered by
    // ... date") — recorded alongside the access itself so the audit trail
    // says not just *that* a read happened but what it covered.
    startAt: integer('start_at'),
    endAt: integer('end_at'),
    // WEB-66 — the surface filter actually applied, if any, the same
    // "what it covered" reasoning `startAt`/`endAt` already give: without
    // this, a Discord-only read and a whole-course read over the same
    // dates were indistinguishable on this row, even though ADMIN-2's own
    // "an institution has to be able to account for" means what an access
    // covered, not merely that one happened.
    surface: text('surface', { enum: SURFACES }),
    // A real tiebreaker for `listAccessLogForCourse`'s "newest first" order
    // — the same reason `messages.sequence`/`transcript_exports.sequence`
    // exist (those tables' own comments): `createdAt` is millisecond
    // precision, and two reads (an instructor's screen and a concurrent
    // export job, say) can land within the same millisecond. Assigned by
    // `repos/transcript-access.ts#readCourseTranscript` inside the same
    // transaction as the read and the insert it accompanies, one more than
    // the highest already recorded for this course.
    //
    // `.default(0)`, unlike its siblings on `messages`/`course_instruction_revisions`/
    // `transcript_exports`: this column was added to an *already-shipped*
    // table by a later migration (`0013_opposite_selene.sql`), which makes
    // it the one `sequence` column in this file that a real, already-running
    // deployment can have existing rows to violate `NOT NULL` against —
    // every other one was part of its own table's original `CREATE TABLE`,
    // so a fresh table with no rows yet closes the same gap structurally.
    // A rework finding: this used to have no default at all — a plain
    // `ALTER TABLE ... ADD sequence integer NOT NULL` — which SQLite
    // accepts only on an empty table, and refuses (rolling the whole
    // migration back, no partial effect) the moment a real deployment
    // already has one `transcript_access_log` row, which any reviewer who
    // ran ADMIN-1's own read even once already does; both `apps/api` and
    // `apps/worker` call `runMigrations` at boot, so that migration
    // refused every one of those processes' own startup. `0` is a safe
    // backfill value precisely because it is wrong in the same direction
    // reading a transcript already is: an old row backfilled to `0` sorts
    // as if it happened first, which is the least-recent position
    // `desc(sequence)` gives it anyway once a real `sequence` value exists
    // for anything read after this migration runs.
    sequence: integer('sequence').notNull().default(0),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('transcript_access_log_course_id_idx').on(table.courseId),
    index('transcript_access_log_organization_id_idx').on(table.organizationId),
    check(
      'transcript_access_log_kind_check',
      sql`${table.kind} in ('read', 'export')`
    ),
    // WEB-66 — the same "null or one of `SURFACES`" shape
    // `messages_surface_check`/`transcript_exports_surface_check` already
    // give their own `surface` column.
    check(
      'transcript_access_log_surface_check',
      sql`${table.surface} is null or ${table.surface} in ('discord', 'web', 'mcp')`
    ),
  ]
)

// ADMIN-3 — an export is a job (JOB-1): an instructor asks, a file is
// produced, they collect it. `status` mirrors `course_attachments`' own
// pending/ready/failed lifecycle (this file's own comment on
// `ATTACHMENT_STATUSES`) for the same reason — a caller needs to tell
// "still working" from "dead" rather than polling a job row whose own
// `result` this table's `id` is merely named inside.
export const TRANSCRIPT_EXPORT_STATUSES = [
  'pending',
  'ready',
  'failed',
] as const
export type TranscriptExportStatus = (typeof TRANSCRIPT_EXPORT_STATUSES)[number]

export const transcriptExports = sqliteTable(
  'transcript_exports',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    // `null` — every student the course's transcript covers; set — one
    // student's own history, the shape PPL-5's own `hasVerifiedAddress`
    // gate applies to (see `packages/actions/src/actions/transcripts.ts`'s
    // own module comment for the reasoning).
    personId: text('person_id').references(() => people.id),
    requestedByAccountId: text('requested_by_account_id')
      .notNull()
      .references(() => accounts.id),
    status: text('status', { enum: TRANSCRIPT_EXPORT_STATUSES }).notNull(),
    startAt: integer('start_at'),
    endAt: integer('end_at'),
    // WEB-66 — the surface filter this export was requested with, if any;
    // `null` reads every surface, the same "omitted means unfiltered"
    // convention `startAt`/`endAt` already use on this row. Carried through
    // to `apps/worker`'s own handler so the file it produces reflects
    // exactly the same filter the panel read applied, the same "an export
    // reflects whatever filter is in force" WEB-66 asks of `startAt`/`endAt`
    // already.
    surface: text('surface', { enum: SURFACES }),
    // Set once the job produces the file — the bytes themselves live in
    // FILE-5's own `AttachmentStorage`, addressed by this row's own `id`
    // (`apps/worker`'s handler writes them there, never this table).
    filename: text('filename'),
    contentType: text('content_type'),
    sizeBytes: integer('size_bytes'),
    failureReason: text('failure_reason'),
    // A real tiebreaker for `listExportsForCourse`'s "most recent first"
    // order — the same reason `course_instruction_revisions.sequence`
    // exists (that table's own comment): `createdAt` is millisecond
    // precision, two exports can be requested within the same millisecond,
    // and SQL defines no order among rows tied on the `ORDER BY` column.
    // Assigned by `repos/transcript-exports.ts#createPendingExport` inside
    // its own transaction, one more than the highest already recorded for
    // this course.
    sequence: integer('sequence').notNull(),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (table) => [
    index('transcript_exports_course_id_idx').on(table.courseId),
    index('transcript_exports_organization_id_idx').on(table.organizationId),
    check(
      'transcript_exports_status_check',
      sql`${table.status} in ('pending', 'ready', 'failed')`
    ),
    // WEB-66 — the same "null or one of `SURFACES`" shape
    // `messages_surface_check` already gives `messages.surface`, above.
    check(
      'transcript_exports_surface_check',
      sql`${table.surface} is null or ${table.surface} in ('discord', 'web', 'mcp')`
    ),
  ]
)

// ADMIN-5 — deleting a tenant's data is a platform-administrator operation,
// separate from TEN-6's "removal preserves data" (removing a bot from a
// server, which never deletes anything). This table is the audit record
// that operation leaves behind, deliberately *not* scoped by — or
// foreign-keyed to — `organizations.id` the way every other table in this
// file is: the whole point of the row is to outlive the organization it
// describes, so `organizationId` here is a plain value, not a reference
// this platform's own deletion would immediately have to violate.
export const tenantDeletions = sqliteTable('tenant_deletions', {
  id: text('id').primaryKey(),
  organizationId: text('organization_id').notNull(),
  // Captured before the delete, since the row it would otherwise be read
  // from is gone immediately afterward — an audit entry that could only be
  // read back as "(unknown organization)" once its own subject no longer
  // exists would defeat the point of keeping it.
  organizationName: text('organization_name').notNull(),
  deletedByAccountId: text('deleted_by_account_id')
    .notNull()
    .references(() => accounts.id),
  // What was actually removed, as `repos/organizations.ts#deleteOrganizationData`'s
  // own summary reports it — opaque JSON here, the same "not this table's
  // to interpret" discipline `jobs.result` (above) already holds itself to.
  summary: text('summary').notNull(),
  deletedAt: integer('deleted_at').notNull(),
})

// PROJ-8/PROJ-9 — the audit record a course or a project deletion leaves
// behind, the same shape `tenantDeletions` above already gives ADMIN-5's own
// tenant delete: who deleted what, when, and a count of what went with it.
// Unlike `tenantDeletions`, `organizationId` here *is* a real foreign key —
// the organization the deletion happened in always survives it (only the
// course or project, and what belonged to it, is gone), so there is no
// "outlive the row it describes" problem this table has to work around.
export const CONTENT_DELETION_KINDS = ['course', 'project'] as const
export type ContentDeletionKind = (typeof CONTENT_DELETION_KINDS)[number]

export const contentDeletions = sqliteTable(
  'content_deletions',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    kind: text('kind', { enum: CONTENT_DELETION_KINDS }).notNull(),
    // The course's or project's own id — not a foreign key: the row it
    // named is, by definition, the thing this delete just removed.
    subjectId: text('subject_id').notNull(),
    // Captured before the delete, the same reason `tenantDeletions.organizationName`
    // is: the row it would otherwise be read from is gone immediately after.
    subjectName: text('subject_name').notNull(),
    deletedByAccountId: text('deleted_by_account_id')
      .notNull()
      .references(() => accounts.id),
    // What was actually removed, as `repos/deletions.ts`'s own preview
    // reports it — opaque JSON here, the same "not this table's to
    // interpret" discipline `tenantDeletions.summary` above already holds
    // itself to.
    summary: text('summary').notNull(),
    deletedAt: integer('deleted_at').notNull(),
  },
  (table) => [
    index('content_deletions_organization_id_idx').on(table.organizationId),
    check(
      'content_deletions_kind_check',
      sql`${table.kind} in ('course', 'project')`
    ),
  ]
)

// ENRL-10 — an invitation: the missing layer beneath ENRL-5's
// `memberships.grant`, which only ever changes the role of an account that
// already holds a membership in this organization
// (`packages/actions/src/actions/memberships.ts`'s own module comment) —
// nothing in production creates that first membership. Same shape as
// `course_join_links`/`sign_in_tokens`: a bearer secret, returned once and
// stored only as `secretHash`, revocable and optionally expiring. Unlike a
// join link — deliberately shared with a whole class, admitting whoever
// redeems it, repeatedly, until revoked — an invitation is addressed to one
// `email` and is single-use: `redeemedAt`/`redeemedByAccountId` are the
// claim, set the moment `repos/membership-invitations.ts#redeemMembershipInvitation`
// consumes it, and never un-set. That single-use property, together with
// binding the redeemer's own account email to `email` (that function's own
// doc comment), is what ENRL-10 means by an invitation admitting "exactly
// the person who received it" rather than whoever first gets hold of the
// secret. `createdByAccountId` is the inviting owner — redemption stamps it
// onto the granted membership's own `grantedByAccountId`, never the
// redeemer, so a role stays traceable to the owner who actually decided to
// extend it (ENRL-5's own "recorded" requirement).
export const membershipInvitations = sqliteTable(
  'membership_invitations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    // Stored lowercased by the repo layer (`repos/membership-invitations.ts`),
    // the same convention `accounts.email` already uses — an invitation
    // addressed to `Foo@Bar.com` must still bind to an account stored as
    // `foo@bar.com`.
    email: text('email').notNull(),
    role: text('role', { enum: MEMBERSHIP_ROLES }).notNull(),
    secretHash: text('secret_hash').notNull().unique(),
    // Nullable — an invitation with no expiry is valid until revoked or
    // redeemed, the same "nullable means not configured" reading
    // `courseJoinLinks.expiresAt` already gives.
    expiresAt: integer('expires_at'),
    revokedAt: integer('revoked_at'),
    redeemedAt: integer('redeemed_at'),
    redeemedByAccountId: text('redeemed_by_account_id').references(
      () => accounts.id
    ),
    createdByAccountId: text('created_by_account_id')
      .notNull()
      .references(() => accounts.id),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // What `repos/membership-invitations.ts#listInvitations` filters an
    // organization's own outstanding invitations by — the same
    // "organization first" index shape most scoped tables in this file
    // carry.
    index('membership_invitations_organization_id_idx').on(
      table.organizationId
    ),
    // Belt-and-suspenders on top of the TypeScript `enum` above, the same
    // reasoning `memberships`' own identical CHECK gives.
    check(
      'membership_invitations_role_check',
      sql`${table.role} in ('owner', 'instructor', 'assistant')`
    ),
  ]
)

// ROST-21 — an invitation to a course for an email address, made by a roster
// import of a course without Discord (TEN-11). It is not a person: it holds no
// conversations or allowance, only the address and the name the roster gave.
// An account that has proven the address accepts it (`repos/course-invitations.ts
// #claimInvitationsForAccount`), which enrols that account's own person.
// One open invitation per (course, email); accepting or removing one frees the
// slot. A hard-deleted course or organization deletes its invitations.
export const COURSE_INVITATION_OUTCOMES = [
  'enrolled',
  'already_enrolled',
  'refused_ended',
] as const
export type CourseInvitationOutcome =
  (typeof COURSE_INVITATION_OUTCOMES)[number]

export const courseInvitations = sqliteTable(
  'course_invitations',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    // Trimmed and lower-cased by the repo, the same convention `accounts.email`
    // uses, so it matches the account that proved it.
    email: text('email').notNull(),
    firstName: text('first_name'),
    lastName: text('last_name'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    acceptedAt: integer('accepted_at'),
    acceptedPersonId: text('accepted_person_id').references(() => people.id),
    // What accepting did; null until accepted.
    outcome: text('outcome', { enum: COURSE_INVITATION_OUTCOMES }),
    revokedAt: integer('revoked_at'),
    revokedByAccountId: text('revoked_by_account_id').references(
      () => accounts.id
    ),
  },
  (table) => [
    // At most one open (neither accepted nor removed) invitation per
    // (course, email): a re-import updates it instead of duplicating it.
    uniqueIndex('course_invitations_course_email_open_unique')
      .on(table.courseId, table.email)
      .where(sql`${table.acceptedAt} is null and ${table.revokedAt} is null`),
    // What the sign-in claim looks invitations up by.
    index('course_invitations_email_idx').on(table.email),
    index('course_invitations_organization_id_idx').on(table.organizationId),
    check(
      'course_invitations_outcome_check',
      sql`${table.outcome} is null or ${table.outcome} in ('enrolled', 'already_enrolled', 'refused_ended')`
    ),
  ]
)

// FILE-6/MDL-9 — a course's own websites: named by an instructor alongside
// its uploaded knowledge files, and turned by `@bloombot/openai`'s adapter
// into a `web_search` tool restricted to exactly this list of domains
// (`packages/openai/src/responses.ts`'s own `filters.allowed_domains`). One
// row per `(courseId, domain)` pair — `domain` is always the *normalized*
// form `@bloombot/schemas`'s `normalizeWebSourceDomain` produces (WEB-31: bare,
// lowercased, no scheme/path/port), never whatever an instructor happened
// to type, so the unique constraint below actually catches
// `https://Example.edu/` and `example.edu` as the same site rather than
// letting both land as separate rows that the model would then be told to
// treat as two different allowed domains for no reason a caller could see.
export const courseWebSources = sqliteTable(
  'course_web_sources',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    domain: text('domain').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // What `repos/course-web-sources.ts#listWebSourcesForCourse` filters a
    // course's own websites by.
    index('course_web_sources_course_id_idx').on(table.courseId),
    // The same "organization first" index shape most scoped tables in this
    // file carry (`membership_invitations_organization_id_idx`, above).
    index('course_web_sources_organization_id_idx').on(table.organizationId),
    // A course never names the same domain twice — the same "let the
    // database refuse it, never trust an application check" discipline
    // `projects_org_name_active_unique` (above) already holds itself to.
    // Scoped to `courseId` alone, not `(organizationId, courseId)`: a
    // course id already belongs to exactly one organization
    // (`courses.organizationId`), so adding `organizationId` to this
    // constraint would only widen what SQLite has to compare on every
    // insert without changing which rows it actually lets collide.
    uniqueIndex('course_web_sources_course_domain_unique').on(
      table.courseId,
      table.domain
    ),
  ]
)

// ROST-17 — which Discord channel belongs to which person in which course,
// recorded when `apps/worker`'s `roster.import` handler creates or adopts
// one, and read back on every later import so a student's channel is found
// by *this* rather than by recomputing the name it would create — a name
// that can legitimately drift (a second student disambiguates the first,
// ROST-14; an instructor renames a channel by hand; an address is
// corrected), which is exactly what made the old name-only lookup create a
// second channel for a student who already had one. One row per
// `(courseId, personId)` pair: a student has at most one remembered channel
// per course, and re-importing after that channel is deleted from the
// server (`repos/roster-channel-assignments.ts#recordChannelAssignment`'s
// own doc comment) updates this same row to the replacement rather than
// adding a second. `discordChannelId` is also unique on its own — a
// Discord channel snowflake belongs to exactly one person, so two rows
// pointing at the same channel would mean two people share one private
// conversation, the exact hazard this table exists to close.
export const rosterChannelAssignments = sqliteTable(
  'roster_channel_assignments',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    personId: text('person_id')
      .notNull()
      .references(() => people.id),
    discordChannelId: text('discord_channel_id').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // What `repos/roster-channel-assignments.ts#getChannelAssignmentForPerson`
    // looks a student's own channel up by, and the first of the two reads
    // `recordChannelAssignment`'s own read-then-write transaction runs (that
    // function's own doc comment) to replace a deleted-and-recreated
    // channel's id on the same row rather than inserting a second one.
    uniqueIndex('roster_channel_assignments_course_person_unique').on(
      table.courseId,
      table.personId
    ),
    // What `#getChannelAssignmentByDiscordChannelId` looks a channel up by
    // before it is adopted for somebody, to refuse adopting one already
    // remembered as another person's (ROST-17's own requirement 3) — and
    // what stops a future direct writer from ever recording the same
    // channel for two people, the same "let the database refuse it"
    // discipline `course_web_sources_course_domain_unique` above already
    // holds itself to.
    uniqueIndex('roster_channel_assignments_channel_unique').on(
      table.discordChannelId
    ),
    index('roster_channel_assignments_organization_id_idx').on(
      table.organizationId
    ),
  ]
)

// MCP-7 — this server is its own OAuth 2.1 authorization server (the
// rewritten brief for this requirement id; an earlier, bespoke
// session-plus-connect-tool design was discarded before any of this shipped
// — see `docs/DECISIONS.md`'s MCP-7 entry). Five tables, one per stage of
// the flow, deliberately not one wide table: a client is long-lived and
// reused across many authorizations; a pending authorization exists only
// between `authorize()`'s own redirect and a person's consent; a code is
// spent once, at `/token`; an access token is short-lived; a refresh token
// rotates. Collapsing these into fewer tables would make every one of those
// different lifetimes a nullable-column special case on top of the others.
//
// None of these five carry `organizationId` — MCP-3's own "a connection
// authenticates as an account and carries that account's memberships and
// nothing more" holds here exactly as it does for `person_link_challenges`
// (that table's own module comment): an OAuth token proves an *account*,
// never one organization, so every row here is scoped to `accountId` (or,
// for a client, to no account at all — a client is registered once and
// reused by whichever account later authorizes it). `tests/tenant-scoping-convention.test.ts`'s
// own allowlist for `repos/mcp-oauth.ts` names every exported function here
// for the identical reason `person-link-challenges.ts`'s own entry does.

/**
 * A dynamically registered OAuth client (RFC 7591) — one row per connector
 * (a ChatGPT or Claude MCP install, in practice). **No client secret is
 * stored, ever, because none is ever issued**: `repos/mcp-oauth.ts#createClient`
 * always persists `tokenEndpointAuthMethod: 'none'`, regardless of what a
 * registration request asks for — a deliberate scope decision, not an
 * oversight (`docs/DECISIONS.md`), because the SDK's own `authenticateClient`
 * middleware (`@modelcontextprotocol/sdk/server/auth/middleware/clientAuth.js`)
 * compares a presented `client_secret` against `OAuthRegisteredClientsStore#getClient`'s
 * own return value with a plain `!==`, which only works at all if that
 * return value is the *plaintext* secret — the "hash every secret at rest"
 * discipline this file holds every other secret in this migration to would
 * have to be undone at the one call site that actually checks it. A public,
 * PKCE-only client (OAuth 2.1's own recommended shape for exactly this kind
 * of installed connector, which cannot hold a confidential secret safely
 * regardless of what a database does) sidesteps the conflict entirely rather
 * than resolving it: there is no secret, so there is nothing to leak, hash,
 * or compare in the clear.
 */
export const mcpOauthClients = sqliteTable('mcp_oauth_clients', {
  id: text('id').primaryKey(),
  // RFC 7591's own array — this file's own module comment on why a JSON
  // column, not a child table: a client's own redirect URIs are read and
  // written together, in full, every time (registration, and every
  // `authorize()`/`exchangeAuthorizationCode()` exact-match check), never
  // queried by one URI alone.
  redirectUris: text('redirect_uris').notNull(),
  clientName: text('client_name'),
  scope: text('scope'),
  grantTypes: text('grant_types'),
  // Always `'none'` — this table's own module comment.
  tokenEndpointAuthMethod: text('token_endpoint_auth_method')
    .notNull()
    .default('none'),
  createdAt: integer('created_at').notNull(),
})

/**
 * The gap between `authorize()`'s own redirect and a person's consent
 * (LINK-6's own "a visit is not consent," applied to OAuth rather than
 * LINK-3's connect flow): `apps/mcp`'s `authorize()` writes one of these and
 * redirects the browser to `apps/api`'s consent route rather than deciding
 * anything itself — the two processes share one database (D-2, PLAT-4), so
 * a row here is how the request's own client, redirect URI, PKCE challenge,
 * `state` and scope survive that redirect with no other channel between the
 * two processes at all.
 *
 * **Not a bearer secret in the usual sense — but not harmless either; say
 * what is actually true.** `id` is a correlator carried in a URL, not
 * hashed the way every credential below it is, because it alone proves no
 * identity and spends nothing by itself. But combined with a signed-in
 * account's own cookie and one click on the consent screen, this row *is*
 * the capability: whoever's browser completes it grants that account's
 * authority to the client `clientId` names, at whatever `redirectUri`
 * names. A security review (`docs/DECISIONS.md`'s MCP-7 entry) found
 * exactly that gap exploitable — an attacker-registered client's own
 * `request` id, handed to a signed-in victim, produced a consent screen
 * naming neither the client nor the destination, and one click leaked a
 * full grant to the attacker's own `redirectUri`. `accountId`, below, and
 * the consent screen's own rendering of the client name and the redirect
 * host (`apps/api/src/routes/mcp-oauth-consent.ts`) are the fix.
 *
 * `accountId` — nullable, set once: the first signed-in account whose
 * browser loads this pending authorization's own consent screen "claims"
 * it, and every later request against this same row (a reload, the
 * `Allow`/`Deny` POST) is refused if it names a *different* account — the
 * identical state-fixation defence `person-link.ts`'s own
 * `completeDiscordPersonLink` doc comment describes for LINK-7 ("the
 * exchange is tied to the browser session that began it, so a link
 * prepared by one person cannot be finished by another"), applied here to
 * a request a real MCP client began rather than a person. This does not by
 * itself stop the disclosed attack above — the victim genuinely is the
 * first (and only) account to see the screen, so it "claims" them
 * correctly — the consent screen's own honesty is what has to stop that;
 * this column is the second, independent guard against a *different*
 * failure mode: the same `request` id, if it ever leaks further (a proxy
 * log, browser history, a copy-pasted link shared twice), being completed
 * by a second signed-in account after a first one has already started
 * deciding.
 */
export const mcpOauthPendingAuthorizations = sqliteTable(
  'mcp_oauth_pending_authorizations',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id),
    redirectUri: text('redirect_uri').notNull(),
    codeChallenge: text('code_challenge').notNull(),
    state: text('state'),
    scope: text('scope'),
    resource: text('resource'),
    // This table's own doc comment — set once, by the first signed-in
    // account to load the consent screen; every later request against
    // this row must match it.
    accountId: text('account_id').references(() => accounts.id),
    expiresAt: integer('expires_at').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('mcp_oauth_pending_authorizations_client_id_idx').on(table.clientId),
  ]
)

/**
 * An issued authorization code (RFC 6749 §4.1) — single-use, short-lived,
 * hashed at rest (`codeHash`, the same "returned once, stored only as a
 * hash" discipline `person_link_challenges` already uses), bound to the
 * client and the redirect URI it was issued for (checked again at
 * `/token`, not only at `/authorize`), and to the PKCE challenge
 * `challengeForAuthorizationCode` hands back for the SDK's own local
 * verification. `accountId` is set once — when a signed-in person actually
 * consents, in `apps/api`'s own consent route, never before: nothing about
 * a pending authorization names an account, the same "an identity is never
 * bound on a visit alone" LINK-3 already holds this platform to.
 */
export const mcpOauthAuthorizationCodes = sqliteTable(
  'mcp_oauth_authorization_codes',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => mcpOauthClients.id),
    codeHash: text('code_hash').notNull().unique(),
    codeChallenge: text('code_challenge').notNull(),
    redirectUri: text('redirect_uri').notNull(),
    scope: text('scope'),
    resource: text('resource'),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    expiresAt: integer('expires_at').notNull(),
    usedAt: integer('used_at'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('mcp_oauth_authorization_codes_client_id_idx').on(table.clientId),
  ]
)

/**
 * A refresh token (RFC 6749 §6) — hashed at rest, single-use: exchanging one
 * rotates it (`usedAt` set, a fresh row issued), rather than handing the
 * same value back again, so a stolen-and-replayed refresh token is
 * detectable (a second exchange of the same hash finds `usedAt` already
 * set and refuses, `repos/mcp-oauth.ts#consumeAndRotateRefreshToken`).
 * `revokedAt` is independent of `usedAt` — `/revoke` sets it directly,
 * without touching `usedAt` at all, so a revoked-but-never-used token and a
 * rotated one are both refused for their own, distinguishable reason if this
 * were ever surfaced to an operator.
 */
export const mcpOauthRefreshTokens = sqliteTable('mcp_oauth_refresh_tokens', {
  id: text('id').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => mcpOauthClients.id),
  tokenHash: text('token_hash').notNull().unique(),
  accountId: text('account_id')
    .notNull()
    .references(() => accounts.id),
  scope: text('scope'),
  resource: text('resource'),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  revokedAt: integer('revoked_at'),
  createdAt: integer('created_at').notNull(),
})

/**
 * An access token (RFC 6749 §1.4) — hashed at rest, the same discipline
 * every other credential on this page holds itself to. `refreshTokenId`
 * (nullable — a code exchange's own first access token is issued alongside
 * a refresh token, but a future client credentials-less flow might not be)
 * is what lets revoking or rotating away a refresh token also revoke the
 * access token it was issued with in the same call
 * (`repos/mcp-oauth.ts#revokeAccessTokensForRefreshToken`) — RFC 6749 does
 * not require this, but leaving the access token live after its own refresh
 * token is gone is a real credential outliving the thing meant to bound its
 * lifetime, not a case this schema should make easy to reach by accident.
 */
export const mcpOauthAccessTokens = sqliteTable('mcp_oauth_access_tokens', {
  id: text('id').primaryKey(),
  clientId: text('client_id')
    .notNull()
    .references(() => mcpOauthClients.id),
  tokenHash: text('token_hash').notNull().unique(),
  accountId: text('account_id')
    .notNull()
    .references(() => accounts.id),
  scope: text('scope'),
  resource: text('resource'),
  refreshTokenId: text('refresh_token_id').references(
    () => mcpOauthRefreshTokens.id
  ),
  expiresAt: integer('expires_at').notNull(),
  revokedAt: integer('revoked_at'),
  createdAt: integer('created_at').notNull(),
})

// SURF-9 — the durable record of which Discord messages a catch-up scan has
// already handled (answered, apologised to, or otherwise dispositioned),
// keyed on Discord's own message snowflake as the primary key: the same
// "let the database refuse a duplicate rather than trust an application
// check" discipline `discordServerBindings` already holds itself to for
// TEN-3, applied here so a message can never be recorded, and therefore
// answered, twice. `apps/bot`'s own `catch-up.ts` reads this table's ids on
// every fresh gateway session (`Events.ShardReady`/`Events.ClientReady`,
// SURF-9 rework round 2's own MF-A) to decide, per candidate message,
// `answer` / `apologise` / `skip` (`packages/discord/src/catch-up.ts`'s own
// pure decision function) — this table only ever remembers *that* a message
// was handled, never *how*, since the live path (`handle-mention.ts`) and
// the catch-up path both write the same row the same way.
export const discordHandledMessages = sqliteTable(
  'discord_handled_messages',
  {
    // The Discord message snowflake. Text, not integer, for the same
    // precision reason `discordServerBindings.serverId` is text — a
    // snowflake exceeds `Number.MAX_SAFE_INTEGER`.
    messageId: text('message_id').primaryKey(),
    serverId: text('server_id').notNull(),
    channelId: text('channel_id').notNull(),
    handledAt: integer('handled_at').notNull(),
  },
  (table) => [
    // What `repos/discord-handled-messages.ts#pruneHandledMessagesOlderThan`
    // sweeps on: a catch-up scan bounded by `DISCORD_CATCHUP_LOOKBACK_MS`
    // never needs a row older than that window, so pruning by `handledAt`
    // keeps this table from growing without bound across a long-running
    // process.
    index('discord_handled_messages_handled_at_idx').on(table.handledAt),
  ]
)

// SURF-9 rework round 2, MF-B — a single durable row recording the last
// moment `apps/bot` is *known* to have been connected to the Discord
// gateway, independent of message traffic entirely: `discordHandledMessages`
// above cannot serve as the catch-up scan's own window floor, because
// pruning it (deliberately, to bound its own growth) deletes the very row
// the floor read on any server quieter than the configured lookback — the
// table empties, catch-up's own cold-start guard treats that identically to
// "never connected," and the feature goes permanently silent after the
// first restart on a quiet server. This table is never pruned and never
// keyed on a message at all: `apps/bot`'s own `connected-marker.ts` upserts
// its one row periodically while connected, and once more on a clean
// shutdown, so it always names approximately the true last-connected moment
// regardless of how much (or how little) traffic the server saw.
export const discordGatewayStatus = sqliteTable('discord_gateway_status', {
  // Always the literal string `'singleton'` — there is exactly one row,
  // enforced by this being the primary key rather than by application
  // discipline (the same "let the database refuse it" approach
  // `discordServerBindings` already takes for TEN-3).
  id: text('id').primaryKey(),
  lastKnownConnectedAt: integer('last_known_connected_at').notNull(),
})

// ROST-20 — one row per roster import, recording that ROST-19's
// acknowledgement was shown and agreed to: who agreed, when, which course
// and organization it was for, the file they imported, the import job it
// started, and `acknowledgementVersion` — an identifier for the wording
// shown that day (`apps/web/src/components/RosterImport.tsx`'s own
// `ROSTER_ACKNOWLEDGEMENT_VERSION`), so a later edit to that wording can
// never be mistaken for what an earlier instructor agreed to. Append-only —
// `repos/roster-import-acknowledgements.ts` exposes no update or delete, the
// same "an account of something that happened, not a setting" discipline
// `courseApprovalEvents` above already holds itself to.
//
// "Never deleted and never edited" describes what an ordinary operation can
// reach, not what outlives the course, organization or job it is about — the
// same distinction `courseApprovalEvents`' own comment draws for COST-8.
// This table's four foreign keys are all `ON DELETE no action`
// (`foreign_keys = ON` on every connection, `client.ts`'s own module
// comment, actually enforces that), so `repos/deletions.ts#emptyCourse` and
// `repos/organizations.ts#deleteOrganizationData` both empty it ahead of
// `courses`/`organizations`/`jobs` — an acknowledgement does not outlive the
// course it is about, exactly the ADMIN-5/PROJ-8 rework finding
// `docs/DECISIONS.md` D-136 records.
export const rosterImportAcknowledgements = sqliteTable(
  'roster_import_acknowledgements',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    accountId: text('account_id')
      .notNull()
      .references(() => accounts.id),
    // A display value only, the same "never part of a path" caveat
    // `courseAttachments.filename` already carries — this column exists so
    // the record names which upload it accompanied, not to locate any bytes
    // by it.
    filename: text('filename').notNull(),
    // The `roster.import` job this acknowledgement accompanied
    // (`repos/jobs.ts`) — written in the same transaction as the enqueue
    // (`repos/roster-import-acknowledgements.ts`'s own module comment), so
    // this always names a job that really started.
    jobId: text('job_id')
      .notNull()
      .references(() => jobs.id),
    // ROST-20's own point: an identifier for the acknowledgement wording as
    // it stood the day this was recorded — never inferred from `createdAt`,
    // since a version and the day it shipped are two different facts.
    acknowledgementVersion: text('acknowledgement_version').notNull(),
    acknowledgedAt: integer('acknowledged_at').notNull(),
  },
  (table) => [
    index('roster_import_acknowledgements_course_id_idx').on(table.courseId),
    index('roster_import_acknowledgements_organization_id_idx').on(
      table.organizationId
    ),
    index('roster_import_acknowledgements_account_id_idx').on(table.accountId),
  ]
)

// SRV-21 — a category or channel removed from a course but not yet deleted
// from Discord, or said to be kept there. `channelName` is null for a whole
// category. `serverId` is the Discord server the course used when it was
// removed.
export const courseDiscordRemovals = sqliteTable(
  'course_discord_removals',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organizations.id),
    courseId: text('course_id')
      .notNull()
      .references(() => courses.id),
    serverId: text('server_id').notNull(),
    categoryName: text('category_name').notNull(),
    channelName: text('channel_name'),
    removedAt: integer('removed_at').notNull(),
  },
  (table) => [
    index('course_discord_removals_course_id_idx').on(table.courseId),
    index('course_discord_removals_organization_id_idx').on(
      table.organizationId
    ),
  ]
)
