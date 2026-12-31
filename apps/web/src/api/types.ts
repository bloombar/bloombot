/**
 * The shapes `apps/api` actually returns, as this app reads them.
 *
 * Not `@bloombot/schemas` — the boundary rule (PLAT-2, WEB-6) is "this app
 * may import `@bloombot/schemas` and nothing else from the workspace," it
 * does not require every type to come from there, and nothing in
 * `packages/schemas` describes an account, a membership or an action
 * result today (it holds only the legacy `bot_config.yml` contract). These
 * interfaces mirror `apps/api`'s own route handlers
 * (`apps/api/src/routes/*.ts`) by hand; if the two drift, the mismatch
 * surfaces as a runtime shape this app cannot make sense of, the same risk
 * any HTTP client carries against a server it does not share types with.
 */

/**
 * One organization a signed-in account belongs to, and the account's role in
 * it — `GET /auth/me`.
 *
 * `organizationName` (TEN-7, finding 4 of the rework pass): `apps/api`'s own
 * `/auth/me` (`routes/auth.ts`) has carried this alongside `organizationId`
 * since the slice that added this read surface — nothing here read it back,
 * so `OrganizationSwitcher.tsx` could only ever show a raw id. Required, not
 * optional: the route always sends it (falling back to the id itself only
 * for the account/organization race its own comment documents), so there is
 * no real case this app needs to render around a missing name.
 */
export interface MembershipSummary {
  organizationId: string
  organizationName: string
  role: string
}

/**
 * One organization a signed-in account has a *connected person* in, but no
 * membership (LINK-10) — a student reaching the institution's course they
 * connected to, not an administrator. No `role`, unlike `MembershipSummary`:
 * connecting proves an identity (LINK-3), it does not grant any of the
 * administrative authority a membership role names, so there is no role
 * here to show. `GET /auth/me` never lists the same organization in both
 * `memberships` and `connectedOrganizations` — `apps/api`'s own
 * `routes/auth.ts` excludes anything already present in `memberships`.
 */
export interface ConnectedOrganizationSummary {
  organizationId: string
  organizationName: string
}

/** `GET /auth/me`'s `account` field — `null` for an anonymous or dead session. `email` (LINK-6): `pages/Connect.tsx` names the account signed in, not merely which organizations it belongs to. `isPlatformAdministrator` (WEB-59): read live, per request, by `apps/api`'s own `routes/auth.ts` — `components/SignedInChrome.tsx` reads this to decide whether the drawer offers an **Admin** link, never inferring it itself from the email or a membership. */
export interface AccountSummary {
  id: string
  email: string
  isPlatformAdministrator: boolean
  memberships: MembershipSummary[]
  connectedOrganizations: ConnectedOrganizationSummary[]
}

export interface MeResponse {
  account: AccountSummary | null
  // COST-8/SURF-10 — `CONFIG.SUPPORT_CONTACT`, deployment-wide rather than
  // account-specific (present whether or not `account` is), so
  // `pages/CourseEditor.tsx`'s own pending-approval banner can name it —
  // the same contact `routes/chat.ts`'s own decline notice already names.
  // `''` when the deployment has not configured one.
  supportContact: string
}

/** `POST /auth/redeem`, `POST /auth/google`. */
export interface SignedInResponse {
  accountId: string
  /** AUTH-6 — set only by `/auth/redeem`, and only when the token that produced this session was issued with one (`pages/SignIn.tsx`'s own `destination` prop): the same-origin path this sign-in should return to, regardless of which tab redeemed the link. `/auth/google` never sets this — see `pages/RedeemLink.tsx`'s own module comment for why only the emailed-link path needs one at all. */
  destination?: string
}

/**
 * `GET /oauth/mcp/request` (MCP-11) — signed out, only the client name a
 * pending authorization was registered with (`clientName` omitted, never a
 * placeholder, when it registered none — `routes/mcp-oauth-consent.ts`'s
 * own module comment on why). Signed in, this claims the pending
 * authorization for this account and additionally names the redirect URI's
 * own **host** — never the full URI, which could carry a path or query a
 * person has no reason to read before deciding whether to trust it.
 */
export type ConnectAssistantRequest =
  | { signedIn: false; clientName?: string }
  | { signedIn: true; clientName?: string; redirectHost: string }

/** `POST /oauth/mcp/decide` (MCP-11) — the URL the browser must go to next: the client's own `redirect_uri` carrying either `code`+`state` (allow) or `error=access_denied` (deny). Never a redirect itself — the caller is `fetch`, not a browser following a `Location` header. */
export interface ConnectAssistantDecision {
  redirectTo: string
}

/** `POST /organizations/:organizationId/discord-servers/install/begin`. */
export interface InstallBeginResponse {
  authorizationUrl: string
  expiresAt: number
}

/** `POST /organizations/:organizationId/discord-servers/install/callback`. */
export interface InstallCallbackResponse {
  serverId: string
}

/** `POST /organizations/:organizationId/person-link/discord/begin` (LINK-7). */
export interface PersonLinkBeginResponse {
  authorizationUrl: string
  expiresAt: number
}

/**
 * `@bloombot/auth`'s own `PersonLinkPreview` (`person-link.ts`), as
 * `routes/person-link.ts` passes it through — mirrored by hand, the same
 * "this app does not import `@bloombot/auth`" boundary (PLAT-2) this
 * file's own module comment already explains for every other shape here.
 * LINK-6: this is what a connect screen names before asking anyone to
 * confirm.
 */
export type PersonLinkOutcome =
  | { kind: 'attach' }
  | { kind: 'already-connected' }
  | { kind: 'merge'; existingPersonId: string }

export interface PersonLinkPreview {
  organizationId: string
  survivorPersonId: string
  identity: { surface: 'discord' | 'mcp'; externalId: string }
  outcome: PersonLinkOutcome
}

/** `POST /organizations/:organizationId/person-link/discord/preview` (LINK-6/7). */
export interface DiscordPersonLinkPreviewResponse {
  preview: PersonLinkPreview
  discordUsername?: string
}

/** `POST /organizations/:organizationId/person-link/mcp/preview` (LINK-6/8). */
export interface McpPersonLinkPreviewResponse {
  preview: PersonLinkPreview
}

/**
 * `GET /organizations/:organizationId/person-link/status` (LINK-7) — the
 * durable status `Connect.tsx` reads on mount so a returning visit shows
 * "connected" even without the post-OAuth navigation that first proved it.
 * `username` is omitted rather than `undefined` when the server has none to
 * report (`person_identities` keeps a Discord snowflake, not a display
 * name — `routes/person-link.ts`'s own doc comment on why).
 */
export interface PersonLinkStatusResponse {
  discord: { connected: boolean; username?: string }
}

/**
 * The one shape every action dispatched through
 * `POST /organizations/:organizationId/actions/:name` returns on success
 * (`routes/actions.ts`) — `result` is whatever that particular action's own
 * `execute` returned, which this app never inspects beyond passing it
 * through, so it is typed no more precisely than `unknown`.
 */
export interface ActionResponse {
  result: unknown
}

/**
 * A field-level issue on a validation failure — the shape zod's own
 * `issues` array takes (`middleware/errors.ts`, `routes/auth.ts`), read
 * only for its `path` and `message` (WEB-5: naming the field that was
 * wrong, nothing more).
 */
export interface ApiIssue {
  path: (string | number)[]
  message: string
}

/**
 * Every error body this API is known to send — one `error` code
 * (`middleware/errors.ts`'s `HTTP_STATUS_BY_ACTION_ERROR` table, plus the
 * handful of route-level codes: `not_signed_in`, `invalid_token`,
 * `invalid_request`, `origin_refused`, `internal_error`), an optional
 * `issues` array (`ActionInputError`/AUTH-1's malformed-address case) and
 * an optional `conflict` (`ActionConflictError` — the one refusal ACT-4
 * allows to name what it collided with).
 */
export interface ApiErrorBody {
  error: string
  issues?: ApiIssue[]
  conflict?: unknown
}

/**
 * PROJ-1/PROJ-2 (WEB-7): one project (a term or cohort), the shape
 * `projects.list`/`projects.create`/`projects.unarchive` all return —
 * mirrors `packages/db`'s `projects` row by hand, the same "not imported
 * from the workspace" discipline this whole file's module comment already
 * explains.
 */
export interface Project {
  id: string
  organizationId: string
  name: string
  archivedAt: number | null
  createdAt: number
}

/** `projects.duplicate`'s own result — PROJ-4/D-23: every copied course arrives disabled, unconditionally, so the panel can say so without a second read. */
export interface DuplicateProjectResult {
  project: Project
  coursesCopied: number
  coursesDisabled: true
}

/**
 * `discordServers.list`'s own return shape (`packages/actions`, TEN-8) —
 * mirrors `packages/db`'s `discord_server_bindings` row by hand, the same
 * "not imported from the workspace" discipline this file's own module
 * comment already explains. Every binding an organization has ever held,
 * active or removed, comes back this way — `removedAt` set is what lets
 * `pages/Shell.tsx` tell "never installed" from "installed, then removed"
 * (the action's own doc comment), rather than the list narrowing to
 * active-only and throwing that distinction away.
 */
export interface DiscordServerBindingSummary {
  serverId: string
  organizationId: string
  installedByAccountId: string
  installedAt: number
  removedAt: number | null
  // WEB-68 — the guild's display name, recorded at install time
  // (`packages/db`'s own `discord_server_bindings.server_name`). Null for a
  // binding installed before this column existed, and left that way rather
  // than backfilled — `InstallButton.tsx`'s `DiscordServerRow` falls back to
  // the id when this is null.
  serverName: string | null
}

/**
 * SRV-6/TEN-9 — "active" means never removed, the one distinction
 * `discordServerId: null` already encodes on a binding. Shared here so
 * `pages/Shell.tsx`, `pages/CourseEditor.tsx` and `ScaffoldButton.tsx`
 * narrow to active bindings the same way rather than each carrying its own
 * copy of `removedAt === null`.
 */
export function isActiveDiscordBinding(
  binding: DiscordServerBindingSummary
): boolean {
  return binding.removedAt === null
}

/** SRV-18 — recorded Discord permissions, by name. The panel only carries them. */
export interface RecordedPermissions {
  everyone?: { allow: string[]; deny: string[] }
  admins?: { allow: string[]; deny: string[] }
  students?: { allow: string[]; deny: string[] }
  otherRoles?: number
  members?: number
  dropped?: number
}

/** CFG-4: a channel inside one of a course's categories. */
export interface CourseChannel {
  id: string
  name: string
  adminsOnly: boolean
  /** SRV-16 — never created on Discord. */
  private?: boolean
  /** SRV-18 — `null` when none have been recorded. */
  permissions?: RecordedPermissions | null
}

/** CFG-4: a Discord category belonging to a course, with its channels in declared order. */
export interface CourseCategory {
  id: string
  name: string
  channels: CourseChannel[]
  permissions?: RecordedPermissions | null
}

/**
 * PROJ-1/CFG-2/CFG-3 (WEB-8): one course's base fields — what `courses.list`
 * returns, before its categories and channels (`courses.get` adds those,
 * see `Course` below) — matching `courses.list`'s own "base rows only" split
 * (`packages/actions/src/actions/courses.ts`).
 */
export interface CourseSummary {
  id: string
  organizationId: string
  projectId: string
  title: string
  enabled: boolean
  // PROJ-7 — `null` means this course names no role at all: the platform
  // does not attempt role-based identification for it.
  adminsRole: string | null
  studentsRole: string | null
  // SRV-17 — a role's earlier names, while a saved change to it has not been
  // applied to Discord by a sync. Absent from an API older than this.
  pendingAdminsRoles?: string[] | null
  pendingStudentsRoles?: string[] | null
  promptId: string | null
  instructions: string | null
  model: string | null
  vectorStoreId: string | null
  maxRequestsPerDay: number | null
  conversationScope: 'course' | 'course_surface'
  // ENRL-13 — whether asking this course is itself a request to enrol
  // (`pages/CourseEditor.tsx`'s own checkbox). Defaults `false` for a
  // course that has never set it (`packages/db/src/schema.ts`).
  selfEnrolFromDiscord: boolean
  // ENRL-14 — whether this course answers a student it has never enrolled.
  // Defaults `true` — "the behaviour every existing course already has."
  answerUnenrolled: boolean
  // TEN-9 — which of the organization's (possibly several) Discord servers
  // this course routes in. `null` resolves through the organization's own
  // single active binding when it has exactly one (`repos/discord-servers.ts#resolveCourseDiscordServer`);
  // `pages/CourseEditor.tsx`'s own server selector is always shown (WEB-80).
  discordServerId: string | null
  // TEN-11 — whether this course uses Discord at all. `false` means it is
  // never routed a Discord message and `discordServerId` is always `null`.
  discordEnabled: boolean
  createdAt: number
  // COST-8 — read-only: no course owner can set this (`courses.save`'s own
  // input schema declares no such field), only read it. `null` means
  // pending — `pages/CourseEditor.tsx`'s own banner reads this to show the
  // same pending state SURF-10 requires "is not discovered only by
  // asking."
  aiApprovedAt: number | null
}

/** `courses.get`'s own shape: a course with its categories and channels attached (CFG-4). */
export interface Course extends CourseSummary {
  categories: CourseCategory[]
}

/**
 * PORT-3 — what a course export could not bring with it, as
 * `courses.export`/`courses.import` both report it. Booleans and a count,
 * never an identifier: a vector store id or a Discord snowflake means
 * nothing in the organization a file is going to, so the format records only
 * that the course had one.
 */
export interface CourseExportNotCarried {
  vectorStore: boolean
  /** SRV-16 — absent when none were left out. */
  privateChannels?: number
  /** PORT-9 — counts, each absent when zero. */
  otherRoleOverwrites?: number
  memberOverwrites?: number
  droppedPermissions?: number
  unrecordedPermissions?: number
  storedPrompt: boolean
  attachments: number
  discordServer: boolean
}

/** PORT-1 — `courses.export`'s own result: the file's name and its text, which this app turns into a download. */
export interface CourseExportResult {
  filename: string
  content: string
  /** PORT-9 — categories and channels never recorded; `0` when none. */
  unrecordedPermissions?: number
  notCarried: CourseExportNotCarried
}

/** PORT-7 — `courses.import`'s own report: the course, the title it was actually given (PORT-5), that it is disabled (PORT-6), and what the file could not carry. */
export interface ImportCourseResult {
  course: Course
  title: string
  titleChanged: boolean
  disabled: true
  /** PORT-9 — how many would be visible to everyone in the server. */
  openToEveryone?: number
  notCarried: CourseExportNotCarried
}

/**
 * FILE-4/WEB-19 — one revision of a course's instructions, as
 * `courseInstructions.list` returns it, newest first: what
 * `components/CourseInstructions.tsx`'s own history list reads, and what a
 * restore reads back from. `savedByAccountId` is the account id only — this
 * app has no directory read that turns one into a display name or email
 * (`docs/DECISIONS.md` D-54), so the history shows the id itself.
 */
export interface CourseInstructionRevisionSummary {
  id: string
  instructions: string
  savedByAccountId: string
  createdAt: number
}

/**
 * FILE-1..3 (WEB-18) — one of a course's knowledge-file attachments, as
 * `courseAttachments.list` returns it. Deliberately narrower than
 * `packages/db`'s own `CourseAttachment` row: `providerFileId` and the
 * course's `vectorStoreId` are never mirrored here at all — an instructor
 * never needs the provider's own bookkeeping (FILE-1's own "replacing a
 * vector store id typed in from a vendor dashboard"), only what a file is
 * called, its size, and whether it is grounding answers yet (FILE-2).
 */
export interface CourseAttachmentSummary {
  id: string
  filename: string
  contentType: string
  sizeBytes: number
  status: 'pending' | 'ready' | 'failed'
  /** The provider's own rejection message — set only when `status: 'failed'` (FILE-2). */
  failureReason: string | null
  createdAt: number
}

/**
 * FILE-6/MDL-9 — one of a course's websites, as `courseWebSources.list`
 * returns it. Mirrors `packages/actions/src/actions/course-web-sources.ts`'s
 * own `courseWebSources.CourseWebSource` (`@bloombot/db`'s repo row) by
 * hand, the same "not imported from the workspace" discipline this file's
 * own module comment already explains — `domain` is already the
 * normalized, bare form an instructor's typed URL was reduced to (WEB-31),
 * never the raw string they entered.
 */
export interface CourseWebSourceSummary {
  id: string
  courseId: string
  domain: string
  createdAt: number
}

/**
 * WEB-20 — one of a course's join links, as `courseJoinLinks.list` returns
 * it. Mirrors `packages/actions/src/actions/course-join-links.ts`'s own
 * `CourseJoinLinkSummary` by hand, the same "not imported from the
 * workspace" discipline this file's own module comment already explains —
 * and, just as deliberately, narrower than the database row it is drawn
 * from: there is no `secretHash` field here for the same reason
 * `CourseAttachmentSummary` above carries no `providerFileId` — the secret
 * is shown once, at creation (`CreatedCourseJoinLink` below), or again later
 * (ENRL-12, `RevealedCourseJoinLink` below), never on this listing itself.
 *
 * `revealable` (ENRL-12) says whether `courseJoinLinks.reveal` can plausibly
 * succeed for this link — `false` for a link created before ENRL-12
 * shipped, or created while no encryption key was configured — so
 * `components/JoinLinks.tsx` can withhold the reveal control rather than
 * offer one certain to fail; it carries no secret material itself
 * (`CourseJoinLinkSummary`'s own doc comment, `packages/actions`).
 */
export interface CourseJoinLinkSummary {
  id: string
  courseId: string
  expiresAt: number | null
  revokedAt: number | null
  createdByAccountId: string
  createdAt: number
  revealable: boolean
}

/**
 * WEB-20 — what `courseJoinLinks.create` hands back once, and only once: the
 * plaintext secret itself. Mirrors `packages/actions`' own
 * `CreatedCourseJoinLink`. Never stored by this app past the component that
 * renders it — a reload has nothing left to show, because the database
 * itself does not either (`repos/course-join-links.ts`'s own module
 * comment).
 */
export interface CreatedCourseJoinLink {
  linkId: string
  secret: string
  expiresAt: number | null
}

/**
 * ENRL-12 — what `courseJoinLinks.reveal` hands back: the plaintext secret
 * again, for a live link an instructor already asked to see once, at
 * creation. Mirrors `packages/actions`' own `RevealedCourseJoinLink`. The
 * same "never stored past the component that renders it" discipline
 * `CreatedCourseJoinLink` above already holds itself to —
 * `components/JoinLinks.tsx` keeps at most one of these in memory at a
 * time, cleared explicitly or replaced by the next reveal, never folded
 * into `CourseJoinLinkSummary`'s own list state.
 */
export interface RevealedCourseJoinLink {
  secret: string
}

/**
 * WEB-22 — one enrolment in a course's own people screen, active or ended,
 * as `enrolments.listForCourse` returns it. Mirrors
 * `packages/db/src/repos/enrolments.ts`'s own `CourseEnrolmentEntry` by
 * hand, the same "not imported from the workspace" discipline this file's
 * own module comment already explains.
 *
 * WEB-52 reverses this interface's own earlier "no email" choice: `email`,
 * `firstName` and `lastName` are now included alongside `displayName`, so
 * `components/CoursePeople.tsx` can show a name, an email and a Discord
 * display name side by side, falling back to `personId` only when every one
 * of `displayName`/`email`/`firstName`/`lastName` is `null`
 * (`docs/DECISIONS.md`'s own note on why this is scoped to this
 * instructor-only screen). `endedAt`/`reinstatedByAccountId`/`reinstatedAt`
 * are all `null` for an enrolment that has never been ended (ENRL-6) or,
 * having been ended, never reinstated (ENRL-9).
 */
export interface CourseEnrolment {
  id: string
  personId: string
  displayName: string | null
  email: string | null
  firstName: string | null
  lastName: string | null
  // ENRL-13 — 'self_enrolment' added by this slice; see
  // `packages/db/src/schema.ts#ENROLMENT_SOURCES`.
  source: 'join_link' | 'discord_role' | 'roster' | 'self_enrolment'
  createdAt: number
  endedAt: number | null
  reinstatedByAccountId: string | null
  reinstatedAt: number | null
}

/** ROST-21/WEB-82 — one open invitation, as `courseInvitations.list` returns it: a student a roster invited by email who has not signed in yet. Mirrors `packages/actions/src/actions/course-invitations.ts`'s own `CourseInvitationSummary` by hand, the same "this app does not import `@bloombot/actions`" boundary as every other shape here. */
export interface CourseInvitation {
  id: string
  email: string
  firstName: string | null
  lastName: string | null
  createdAt: number
}

/** WEB-10 — `GET /organizations/:organizationId/chat/courses`'s own entries: just enough to pick one, not `CourseSummary`'s full instructor-facing shape. */
export interface ChatCourse {
  id: string
  title: string
}

/** SRV-14: a `discordServers.sync` job's result (`apps/worker`'s `discord-sync.ts`). */
export interface DiscordSyncResult {
  courseId: string
  guildId: string
  created: { categories: number; channels: number }
  categories: {
    name: string
    channels: {
      name: string
      adminsOnly: boolean
      permissions?: RecordedPermissions
    }[]
    permissions?: RecordedPermissions
  }[]
  /** SRV-16 — channels to list as private, apart so that an older panel sees none. */
  privateChannels: DiscordSyncResult['categories']
  /** SRV-16 — channels of listed categories left out; counts, never names. */
  notListed: { category: string; count: number }[]
  /** SRV-18 — recorded ALLOWs the bot could not set; absent when none. */
  leftOutAllows?: { permission: string; places: number }[]
  /** SRV-18 — places where an unnamed role's denies were put on everyone. */
  unnamedRoleDenies?: number
  /** SRV-18 — channels given their category's recorded permissions. */
  closedInCategory?: number
  /** Roles the course names that could not be resolved or created. */
  unresolvedRoles?: string[]
  /** SRV-18 — places whose permissions could not be read in full. */
  partlyRead?: number
  /** SRV-19 — roles renamed in Discord, whose new names the course took. */
  renamedRoles?: { role: 'admins' | 'students'; from: string; to: string }[]
  /** SRV-19 — renamed roles whose saved name another role has, so was kept. */
  keptRoleNames?: {
    role: 'admins' | 'students'
    name: string
    nowCalled: string
  }[]
  /** SRV-17 — what was done about a changed role; absent when none was pending. */
  roleTransfer?: {
    moved: { categories: number; channels: number }
    refused: { categories: number; channels: number }
    skippedCategories: string[]
    skippedChannels: number
    oldRoleMissing: ('admins' | 'students')[]
    newRoleMissing: ('admins' | 'students')[]
    stopped: boolean
    pending: boolean
    /** Absent from a result stored by an earlier version. */
    checked?: boolean
    unreachableChannels?: number
    adminsOnlyChannels?: number
    adminsOnlyCategories?: string[]
  }
}

/**
 * SRV-6/JOB-1..5 — a job's status and outcome, as `jobs.get` (dispatched
 * through the ordinary action route) hands it back, and as each entry in
 * `jobs.list`'s own array (JOB-2) is shaped too — both actions share the
 * same `toJobStatus` mapping server-side (`packages/actions/src/actions/jobs.ts`'s
 * own module comment), so one interface here mirrors both. Mirrors
 * `packages/actions/src/actions/jobs.ts`'s own `JobStatus` by hand, the
 * same "this app does not import `@bloombot/actions`" boundary this
 * file's own module comment already explains for every other shape here.
 */
export interface JobStatus {
  id: string
  kind: string
  status: 'pending' | 'running' | 'succeeded' | 'failed'
  attempts: number
  maxAttempts: number
  lastError: string | null
  result: unknown
  createdAt: number
  updatedAt: number
}

/**
 * WEB-21/ROST-9..12 — a `roster.import` job's own report, once
 * `JobStatus.result` carries one (`status: 'succeeded'`). Mirrors
 * `apps/worker/src/handlers/roster-import.ts`'s own `RosterImportReport` by
 * hand — this app cannot import an app it does not build with (the same
 * "not imported from the workspace" boundary this file's own module
 * comment states for every other shape here, one level stricter: apps do
 * not import each other's source at all, workspace package or not). Every
 * field here narrows to what the panel's own import screen actually shows
 * an instructor — `line`/`discord`/`email` on each row-shaped entry so a
 * spreadsheet can be corrected and re-uploaded (ROST-9), never the raw
 * Discord ids or category bookkeeping the worker's own report also carries
 * for its own diagnostic purposes.
 */
export interface RosterImportReport {
  parseErrors: { line: number; message: string }[]
  /** ROST-21: invitations newly made / refreshed by a roster for a course without Discord. Absent on a report from before they existed. */
  invitationsCreated?: number
  invitationsUpdated?: number
  /** ROST-21: invitations an existing account accepted straight away, and what accepting did. */
  /** ROST-21: rows ignored for repeating an earlier row's address, and rows whose address was removed from the course earlier (no invitation made). */
  invitationDuplicateRows?: { line: number; email: string; firstLine: number }[]
  invitationsPreviouslyRemoved?: { line: number; email: string }[]
  invitationsAccepted?: {
    line: number
    email: string
    outcome: 'enrolled' | 'already_enrolled' | 'refused_ended'
  }[]
  peopleCreated: { line: number; discord: string; personId: string }[]
  peopleMerged: { line: number; discord: string; personId: string }[]
  unresolvedHandles: { line: number; discord: string; email: string }[]
  ambiguousHandles: {
    line: number
    discord: string
    email: string
    matchedDisplayNames: string[]
  }[]
  channelsCreated: {
    line: number
    email: string
    channelName: string
    category: string
  }[]
  channelsAlreadyPresent: {
    line: number
    email: string
    channelName: string
    category: string
  }[]
  channelsNotCreated: { line: number; email: string; reason: string }[]
  channelsFailed: {
    line: number
    email: string
    channelName: string
    category: string
    reason: string
  }[]
  /** ROST-14: a row whose channel name was disambiguated by domain (`ada-school`, `ada-gmail`) because another distinct address in this roster shares its local part — a channel it still got, not one it was refused; see `apps/worker`'s own `ChannelNameDisambiguatedEntry` doc comment. */
  channelNameDisambiguated: {
    line: number
    email: string
    baseChannelName: string
    channelName: string
    sharesSlugWith: string[]
  }[]
  /** ROST-16: a row whose matched, same-named channel already belonged to a different student *on this same roster* — refused, and given its own channel under a name derived from its own address instead; see `apps/worker`'s own `ChannelOwnershipConflictEntry` doc comment. */
  channelOwnershipConflicts: {
    line: number
    email: string
    conflictingChannelName: string
    newChannelName: string
  }[]
  /** Round 2's honesty finding: a fresh channel was created for a student who already had a different one under a name this run no longer generates for them — see `apps/worker`'s own `ChannelOrphanedEntry` doc comment. */
  channelsOrphaned: {
    line: number
    email: string
    previousChannelName: string
    newChannelName: string
  }[]
  /**
   * SRV-10: a course role name (the admins role) this run tried to create,
   * because the server had nothing matching it, and Discord refused —
   * `reason` names why (a bot missing Manage Roles, say), the same shape
   * `channelsFailed`/`channelAccessGrantFailed` above already carry a
   * reason with. A name the server lacked that this run *did* manage to
   * create is not here — see `rolesCreated` below.
   */
  unresolvedRoles: { role: string; reason: string }[]
  /** SRV-19 — as a sync's (`DiscordSyncResult`). */
  renamedRoles?: DiscordSyncResult['renamedRoles']
  keptRoleNames?: DiscordSyncResult['keptRoleNames']
  /** SRV-10: a course role name the server lacked, created by this run — never one that already existed (an existing role is used exactly as it is, untouched). */
  rolesCreated: string[]
  /** ROST-15: a student category created because the roster needed more room than already existed under the base name the import asked for — never one this run merely reused. Empty unless the import turned this on and the roster did not already fit. */
  categoriesCreated: string[]
  /** ROST-15: a student category this run could not make usable for placement at all — a brand-new one Discord permanently refused to create, or an adopted one whose own bot access this run could not repair — `reason` names why, the same shape `channelsFailed`/`unresolvedRoles` already carry a reason with. */
  categoriesFailed: { name: string; reason: string }[]
  /** ROST-15, round 2: an adopted category (found already existing under the base name, never declared) whose own `@everyone` denial or admins-role grant this run could not repair — still used for placement (every child channel carries its own explicit overwrite regardless — ROST-16), so this is a category-level honesty gap an instructor needs to go fix by hand, not a per-student access leak. */
  categoriesPermissionsNotRepaired: { name: string; reason: string }[]
  /** ROST-6's own welcome message, and any other structural gap this run wants named plainly — see `RosterImportReport.limitations`'s own doc comment in `apps/worker`. */
  limitations: string[]
}

/**
 * ROST-20 — one recorded acknowledgement of a roster import: who
 * acknowledged, when, the file, and which wording they were shown
 * (`acknowledgementVersion`). Mirrors `@bloombot/db`'s own
 * `rosterImportAcknowledgements.RosterImportAcknowledgement` by hand — what
 * `rosterAcknowledgements.listForCourse` returns, newest first.
 */
export interface RosterImportAcknowledgement {
  id: string
  organizationId: string
  courseId: string
  accountId: string
  filename: string
  jobId: string
  acknowledgementVersion: string
  acknowledgedAt: number
}

/**
 * WEB-10 — one message on a chat transcript (`GET .../chat/courses/:courseId/messages`),
 * and the shape `POST .../messages` appends locally once its own
 * `ChatAnswerResult` confirms the reply.
 *
 * WEB-65 — `surface`/`channelRef`/`categoryRef` mirror `TranscriptEntry`'s
 * own fields below, for the identical reason: a chat thread can carry
 * messages from more than one surface (a course whose own `conversationScope`
 * merges them, `schema.ts`'s own comment on that column), so the same
 * "where did this one come from" a Discord-mixed transcript needs applies
 * here too. `null` for a message recorded before surfaces were tracked, or
 * (`channelRef`/`categoryRef`) for any surface but Discord.
 */
export interface ChatMessageEntry {
  id: string
  role: 'student' | 'assistant'
  text: string
  createdAt: number
  surface: 'discord' | 'web' | 'mcp' | null
  channelRef: string | null
  categoryRef: string | null
}

/**
 * `@bloombot/core`'s own `AnswerResult` (`packages/core/src/answer.ts`),
 * exactly as `routes/chat.ts` passes it through — mirrored by hand rather
 * than imported, the same "this app does not import `@bloombot/core`"
 * boundary (PLAT-2) this whole file's own module comment already explains
 * for every other shape here.
 */
export type ChatAnswerResult =
  | { kind: 'answered'; conversationId: string; text: string }
  | { kind: 'answered-last-request'; conversationId: string; text: string }
  | { kind: 'declined-over-limit' }
  | { kind: 'declined-over-cap' }
  | { kind: 'declined-busy' }
  | {
      kind: 'failed-with-apology'
      conversationId: string
      text: string
      lastRequestOfDay: boolean
    }
  | { kind: 'course-disabled' }
  | { kind: 'not-configured' }
  | { kind: 'not-connected' }
  // COST-8/SURF-10 — `notice` is the fully rendered text
  // (`@bloombot/core`'s `courseNotApprovedNotice`, already naming the
  // deployment's configured support contact), attached by `routes/chat.ts`
  // so this app never has to read `SUPPORT_CONTACT` itself (PLAT-2's own
  // "this app does not import `@bloombot/config`" boundary).
  | { kind: 'declined-not-approved'; notice: string }

/**
 * ADMIN-1: one message in a read-back transcript — mirrors `@bloombot/db`'s
 * own `transcriptAccess.TranscriptEntry` by hand, the same "this app does
 * not import `@bloombot/db`" boundary this whole file's own module comment
 * already explains for every other shape here.
 *
 * WEB-65 — `personFirstName`/`personLastName`/`personEmail` join
 * `personDisplayName` (the person's own Discord display name — never
 * renamed, matching `@bloombot/db`'s own field, even though it reads
 * ambiguously alongside the other three; `components/CoursePeople.tsx`'s
 * own `entry.displayName` carries the identical meaning) so a caller can
 * apply WEB-52's own "who is this" rule to a message's own heading, not
 * only to a People row. `surface`/`channelRef`/`categoryRef` say where the
 * message arrived — `null` for a message recorded before surfaces were
 * tracked, or (`channelRef`/`categoryRef`) for any surface but Discord.
 */
export interface TranscriptEntry {
  personId: string
  personDisplayName: string | null
  personFirstName: string | null
  personLastName: string | null
  personEmail: string | null
  direction: 'from_person' | 'to_person'
  content: string
  createdAt: number
  surface: 'discord' | 'web' | 'mcp' | null
  channelRef: string | null
  categoryRef: string | null
}

/** `transcripts.read`'s own result — a course's transcript, already filtered by whatever the request asked for. */
export interface TranscriptReadResult {
  courseId: string
  courseTitle: string
  entries: TranscriptEntry[]
}

/** `transcripts.listStudents`'s own entries — ADMIN-1's student filter, every person the transcript covers. */
export interface TranscriptStudent {
  personId: string
  personDisplayName: string | null
}

/** ADMIN-3 — one requested export, mirroring `@bloombot/db`'s own `transcriptExports.TranscriptExport` by hand. */
export interface TranscriptExport {
  id: string
  courseId: string
  personId: string | null
  status: 'pending' | 'ready' | 'failed'
  filename: string | null
  contentType: string | null
  sizeBytes: number | null
  failureReason: string | null
  createdAt: number
  updatedAt: number
}

/** ADMIN-2 — one row of a course's transcript-access audit trail, mirroring `@bloombot/actions`'s own `TranscriptAccessLogRow` by hand — a display name for both the reading account and, when the read was filtered, the student it named, never an email (`packages/actions/src/actions/transcripts.ts`'s own module comment on why). */
export interface TranscriptAccessLogEntry {
  id: string
  actorAccountId: string
  actorDisplayName: string
  personId: string | null
  personDisplayName: string | null
  kind: 'read' | 'export'
  startAt: number | null
  endAt: number | null
  /** WEB-66 — the surface filter this access actually applied; `null` covered every surface. */
  surface: 'discord' | 'web' | 'mcp' | null
  createdAt: number
}

/** ADMIN-4 — `GET /admin/organizations`'s own per-organization row: usage only, never a course, a person or a message. */
export interface AdminOrganizationSummary {
  organizationId: string
  organizationName: string
  totalCostMicros: number
  estimatedCostMicros: number
  callCount: number
  /** COST-7 — the totals above, broken down by surface. */
  bySurface: CostBySurface[]
}

/** COST-5's own aggregate, as `checkPlatformHealth` (`@bloombot/actions`) reports it — mirrored by hand, the same boundary this file's own module comment already explains. */
export interface AdminProcessHealth {
  reachable: boolean
  status?: unknown
}
export interface AdminPlatformHealth {
  bot: AdminProcessHealth
  worker: AdminProcessHealth
  api: AdminProcessHealth
}

export interface AdminOrganizationsResponse {
  organizations: AdminOrganizationSummary[]
  platformHealth: AdminPlatformHealth
}

/**
 * WEB-53 — `GET /admin/courses`'s own row, one course, pending or approved,
 * across every organization. Mirrors `@bloombot/db`'s own
 * `courseApproval.CourseForApproval` by hand, the same boundary this file's
 * own module comment already explains for every other admin-console type
 * here.
 */
export interface AdminCourseSummary {
  courseId: string
  courseTitle: string
  projectId: string
  projectName: string
  organizationId: string
  organizationName: string
  /** Each active owner's account id and email (ADMIN-12/ADMIN-7) — the id lets `CoursesView.tsx` link each owner to its own `'admin-account'` screen, mirroring `@bloombot/db`'s `courseApproval.CourseForApproval.owners` by hand. */
  owners: { accountId: string; email: string }[]
  createdAt: number
  aiApprovedAt: number | null
  aiApprovedByAccountId: string | null
  aiApprovedByEmail: string | null
  /** ADMIN-16 — set only while the approval request stands denied (the archived list). */
  aiApprovalDeniedAt: number | null
  aiApprovalDeniedByEmail: string | null
}

export interface AdminCoursesResponse {
  courses: AdminCourseSummary[]
}

/** ADMIN-6 — a Discord category a course routes on, as `GET /admin/courses/:courseId` reads it back: names only, mirroring `apps/api`'s own `AdminCourseCategory` by hand. */
export interface AdminCourseCategory {
  name: string
  channels: { name: string; adminsOnly: boolean; private?: boolean }[]
}

/** ADMIN-6 — one of a course's knowledge files, metadata only — mirrors `apps/api`'s own `AdminCourseAttachment` by hand (`routes/admin.ts`'s own doc comment on why never `contentType`, `providerFileId` or `failureReason`). */
export interface AdminCourseAttachment {
  filename: string
  sizeBytes: number
  status: 'pending' | 'ready' | 'failed'
}

/** ADMIN-6 — one of a course's websites: the domain it is grounded in, nothing else. */
export interface AdminCourseWebSource {
  domain: string
}

/** ADMIN-7/ADMIN-8/ADMIN-11 — the least an account needs to be linked to from another entity's own screen. Mirrors `apps/api`'s own `AdminAccountRef` by hand. */
export interface AdminAccountRef {
  accountId: string
  email: string
  displayName: string
}

/** ADMIN-7/ADMIN-8 — one course as it appears inside a project's or an organization's own console screen. Mirrors `apps/api`'s own `AdminCourseBrief` by hand. */
export interface AdminCourseBrief {
  courseId: string
  title: string
  enabled: boolean
  aiApprovedAt: number | null
  aiApprovalDeniedAt: number | null
  enrolmentCount: number
  totalCostMicros: number
}

/** ADMIN-7 — `GET /admin/organizations/:organizationId`'s own shape: an organization's identity, its usage, the accounts that own it, its full membership, and every project it holds, nested with that project's own courses. Mirrors `apps/api`'s own `AdminOrganizationDetail` by hand. */
export interface AdminOrganizationDetail {
  organizationId: string
  name: string
  isPersonal: boolean
  spendingCapMicros: number | null
  createdAt: number
  usage: {
    totalCostMicros: number
    callCount: number
    hasEstimated: boolean
    bySurface: CostBySurface[]
  }
  owners: AdminAccountRef[]
  members: {
    accountId: string
    email: string
    displayName: string
    role: string
    grantedAt: number | null
  }[]
  projects: {
    projectId: string
    name: string
    archivedAt: number | null
    createdAt: number
    courses: AdminCourseBrief[]
  }[]
}

/** ADMIN-8 — `GET /admin/projects/:projectId`'s own shape. Mirrors `apps/api`'s own `AdminProjectDetail` by hand. */
export interface AdminProjectDetail {
  projectId: string
  name: string
  organizationId: string
  organizationName: string
  archivedAt: number | null
  createdAt: number
  courses: AdminCourseBrief[]
}

/** ADMIN-9 — one entry of a course's own approval history, the acting account's email resolved. Mirrors `apps/api`'s own `AdminCourseApprovalEvent` by hand. */
export interface AdminCourseApprovalEvent {
  id: string
  action: 'approve' | 'revoke' | 'auto-approve' | 'deny'
  accountId: string | null
  accountEmail: string | null
  createdAt: number
}

/** ADMIN-9 — one person enrolled in the course, with their own usage in it and a link to their console account when they are reachable as one. Mirrors `apps/api`'s own `AdminCoursePerson` by hand. */
export interface AdminCoursePerson {
  personId: string
  displayName: string | null
  email: string | null
  enroledAt: number
  connectedAt: number | null
  accountId: string | null
  totalCostMicros: number
  callCount: number
}

/** ROST-20 — one of a course's own roster-import acknowledgements, the acknowledging account's email resolved. Mirrors `apps/api`'s own `AdminRosterAcknowledgement` by hand. */
export interface AdminRosterAcknowledgement {
  id: string
  accountId: string
  accountEmail: string | null
  filename: string
  acknowledgementVersion: string
  acknowledgedAt: number
}

/**
 * ADMIN-6 — `GET /admin/courses/:courseId`'s own shape: one course's
 * settings, read-only, grouped by `pages/Admin.tsx` into General, AI and
 * Knowledge the same way `pages/CourseEditor.tsx` groups them for the
 * course's own owner. Mirrors `apps/api`'s own `AdminCourseDetail` by hand,
 * the same boundary discipline this file's own module comment already
 * explains for every other admin-console type here — never a person, an
 * enrolment, a conversation, a message, a transcript or a join link.
 */
export interface AdminCourseDetail {
  courseId: string
  courseTitle: string
  enabled: boolean
  projectId: string
  projectName: string
  organizationId: string
  organizationName: string
  adminsRole: string | null
  studentsRole: string | null
  categories: AdminCourseCategory[]
  conversationScope: 'course' | 'course_surface'
  model: string | null
  promptId: string | null
  instructions: string | null
  maxRequestsPerDay: number | null
  selfEnrolFromDiscord: boolean
  answerUnenrolled: boolean
  attachments: AdminCourseAttachment[]
  webSources: AdminCourseWebSource[]
  aiApprovedAt: number | null
  aiApprovedByAccountId: string | null
  aiApprovedByEmail: string | null
  aiApprovalDecidedAt: number | null
  aiApprovalDeniedAt: number | null
  aiApprovalDeniedByEmail: string | null
  // ADMIN-9's own widening from ADMIN-6's settings-only read.
  approvalEvents: AdminCourseApprovalEvent[]
  usage: {
    totalCostMicros: number
    callCount: number
    bySurface: CostBySurface[]
  }
  people: AdminCoursePerson[]
  // ROST-20 — the course's own roster-import acknowledgements.
  rosterAcknowledgements: AdminRosterAcknowledgement[]
}

/** ADMIN-10 — one row of `GET /admin/accounts`'s own list. Mirrors `apps/api`'s own `AdminAccountSummary` by hand. */
export interface AdminAccountSummary {
  accountId: string
  email: string
  displayName: string
  firstName: string | null
  lastName: string | null
  createdAt: number
  disabledAt: number | null
  isPlatformAdministrator: boolean
  organizationCount: number
  totalCostMicros: number
}

export interface AdminAccountsResponse {
  accounts: AdminAccountSummary[]
}

/** ADMIN-11 — one organization `AdminAccountDetail.memberships` names. Mirrors `apps/api`'s own `AdminAccountMembership` by hand. */
export interface AdminAccountMembership {
  organizationId: string
  organizationName: string
  role: string
  grantedAt: number | null
}

/** ADMIN-11 — one organization `AdminAccountDetail.connectedOrganizations` names — a proven identity, not a membership. Mirrors `apps/api`'s own `AdminAccountConnectedOrganization` by hand. */
export interface AdminAccountConnectedOrganization {
  organizationId: string
  organizationName: string
  personId: string
}

/** ADMIN-11 — one person record (PPL-1) `AdminAccountDetail.people` names, with every identity it has been proven on (PPL-2). Mirrors `apps/api`'s own `AdminAccountPerson` by hand. */
export interface AdminAccountPerson {
  personId: string
  organizationId: string
  organizationName: string
  displayName: string | null
  email: string | null
  githubHandle: string | null
  connectedAt: number | null
  createdAt: number
  identities: { surface: string; externalId: string; createdAt: number }[]
}

/** ADMIN-11 — one course `AdminAccountDetail.enrolments` names. Mirrors `apps/api`'s own `AdminAccountEnrolment` by hand. */
export interface AdminAccountEnrolment {
  courseId: string
  courseTitle: string
  projectId: string
  projectName: string
  organizationId: string
  organizationName: string
  enroledAt: number
}

/** ROST-20 — one acknowledgement `AdminAccountDetail.rosterAcknowledgements` names, across every course and organization. Mirrors `apps/api`'s own `AdminAccountRosterAcknowledgement` by hand. */
export interface AdminAccountRosterAcknowledgement {
  id: string
  courseId: string
  courseTitle: string
  organizationId: string
  organizationName: string
  filename: string
  acknowledgementVersion: string
  acknowledgedAt: number
}

/** ADMIN-11 — an account's own usage across every organization. Mirrors `@bloombot/db`'s own `costLedger.AccountUsageSummary` by hand. */
export interface AdminAccountUsageSummary {
  totalCostMicros: number
  callCount: number
  hasEstimated: boolean
  bySurface: CostBySurface[]
  byCourse: {
    courseId: string
    courseTitle: string
    organizationId: string
    totalCostMicros: number
    callCount: number
  }[]
  lastActiveAt: number | null
}

/** ADMIN-11 — `GET /admin/accounts/:accountId`'s own shape. Mirrors `apps/api`'s own `AdminAccountDetail` by hand. */
export interface AdminAccountDetail {
  accountId: string
  email: string
  displayName: string
  firstName: string | null
  lastName: string | null
  createdAt: number
  disabledAt: number | null
  isPlatformAdministrator: boolean
  memberships: AdminAccountMembership[]
  connectedOrganizations: AdminAccountConnectedOrganization[]
  people: AdminAccountPerson[]
  enrolments: AdminAccountEnrolment[]
  usage: AdminAccountUsageSummary
  // ROST-20 — every roster import this account has ever acknowledged.
  rosterAcknowledgements: AdminAccountRosterAcknowledgement[]
}

/** ADMIN-5's own "names exactly what will be deleted before it happens". */
export interface OrganizationDeletionPreview {
  organizationId: string
  organizationName: string
  courses: number
  people: number
  conversations: number
  messages: number
  enrolments: number
  discordServerBindings: number
  courseAttachments: number
  queuedJobs: number
}

/** PROJ-8's own "names exactly what will be deleted before it happens" — mirrored by hand from `@bloombot/db`'s `deletions.CourseDeletionPreview`, the same boundary this file's own module comment already explains. */
export interface CourseDeletionPreview {
  organizationId: string
  courseId: string
  courseTitle: string
  conversations: number
  messages: number
  enrolments: number
  courseAttachments: number
  /** SRV-15 — on `courses.previewDelete` only. */
  discord?: CourseDiscordDeletionOffer
}

/** SRV-15: whether deleting a course can delete it from Discord too — mirrored by hand from `@bloombot/actions`. A `reason` follows "because". */
export type CourseDiscordDeletionOffer =
  | { uses: false }
  | {
      uses: true
      available: true
      serverId: string
      serverName: string | null
      categoryNames: string[]
      /** Student channels roster import has on record for the course. */
      studentChannelCount: number
    }
  | { uses: true; available: false; reason: string }

/** PROJ-9's own preview — PROJ-8's own counts, totalled across every course in the project, plus how many courses will go. Mirrors `@bloombot/db`'s `deletions.ProjectDeletionPreview` by hand. */
export interface ProjectDeletionPreview {
  organizationId: string
  projectId: string
  projectName: string
  courses: number
  conversations: number
  messages: number
  enrolments: number
  courseAttachments: number
}

/** ADMIN-5's own audit trail, read back. */
export interface TenantDeletion {
  id: string
  organizationId: string
  organizationName: string
  deletedByAccountId: string
  summary: string
  deletedAt: number
}

/** COST-7 — one surface's own slice of a `CourseUsageSummary`/`OrganizationUsageReport`'s totals. Mirrors `@bloombot/db`'s own `CostBySurface` by hand. */
export interface CostBySurface {
  surface: 'discord' | 'web' | 'mcp' | 'unknown'
  costMicros: number
  estimatedCostMicros: number
  callCount: number
}

/** COST-4 — one course's own usage, as `costLedger.organizationUsage` reports it. Mirrors `@bloombot/db`'s own `CourseUsageSummary` by hand, the same boundary this file's own module comment already explains. */
export interface CourseUsageSummary {
  courseId: string
  courseTitle: string
  /** WEB-79 — what `pages/Usage.tsx` links a course's own title to its settings' Usage tab with. */
  projectId: string
  costMicros: number
  /** The portion of `costMicros` that came from an estimate rather than a measurement (COST-6) — see `pages/Usage.tsx`'s own module comment for what this changes about how a total is shown. */
  estimatedCostMicros: number
  callCount: number
  /** COST-7 — the totals above, broken down by which surface the call was asked through. */
  bySurface: CostBySurface[]
}

/**
 * COST-4 — one (course, person) pair whose count for a given day has
 * reached a course's own near-limit threshold. Mirrors `@bloombot/db`'s own
 * `usage.UsageNearLimit` by hand. `personDisplayName`/`personFirstName`/
 * `personLastName`, never the student's own email — the same "no genuine
 * need to disambiguate by it" reasoning `api/types.ts#CourseEnrolment`'s
 * own doc comment already gives for the identical case;
 * `components/usageFormat.ts#studentLabel` is the shared fallback
 * (`pages/Usage.tsx`/`components/CourseUsage.tsx` both use it) that needs
 * all three fields, not `personDisplayName` alone (round 2, must-fix 5).
 */
export interface UsageNearLimit {
  courseId: string
  courseTitle: string
  personId: string
  personDisplayName: string | null
  personFirstName: string | null
  personLastName: string | null
  count: number
  maxRequestsPerDay: number
}

/** WEB-77 — one person with usage in the organization, and the courses they have usage in. Mirrors `@bloombot/db`'s own `costLedger.OrganizationUsagePerson` by hand — same no-email rule as `UsageNearLimit` above. */
export interface OrganizationUsagePerson {
  personId: string
  personDisplayName: string | null
  personFirstName: string | null
  personLastName: string | null
  courseIds: string[]
}

/** COST-4 — `costLedger.organizationUsage`'s own report: every course's usage in the caller's organization, its cap (if any), and which students are approaching a course's own daily limit. Mirrors `@bloombot/actions`' own `OrganizationUsageReport` by hand. */
export interface OrganizationUsageReport {
  organizationId: string
  spendingCapMicros: number | null
  totalCostMicros: number
  totalEstimatedCostMicros: number
  /** WEB-78 — the organization's own whole-organization spend, unaffected by any filter passed to `fetchOrganizationUsage` — what the spending-cap banner's own "spent"/"reached" judgement must always compare against. */
  unfilteredTotalCostMicros: number
  courses: CourseUsageSummary[]
  studentsNearLimit: UsageNearLimit[]
  /** COST-7 — the organization's own totals above, broken down by surface across every course. */
  bySurface: CostBySurface[]
  /** WEB-77 — every person with usage in the organization, unfiltered. */
  people: OrganizationUsagePerson[]
}

/** COST-3 — `costLedger.setSpendingCap`'s own return: what is now stored, after the call. Mirrors `@bloombot/actions`' own `SetSpendingCapResult` by hand. */
export interface SetSpendingCapResult {
  organizationId: string
  spendingCapMicros: number | null
}

/**
 * ENRL-5 — one membership in the caller's organization, as `memberships.list`
 * returns it. Mirrors `@bloombot/actions`' own `MembershipEntry` by hand, the
 * same boundary this file's own module comment already explains.
 * `displayName`/`grantedByDisplayName`, never an email — an account's
 * `displayName` is never `null` (unlike a student's own, `CourseEnrolment`'s
 * own doc comment), so there is no id fallback to render here the way
 * `components/CoursePeople.tsx#label` needs one. `grantedByAccountId`/
 * `grantedByDisplayName`/`grantedAt` are all `null` for the one membership
 * nobody grants — the founding owner row `accounts.createAccount` writes
 * inline at sign-up (`@bloombot/db`'s own `schema.ts`).
 */
export interface OrganizationMembership {
  accountId: string
  displayName: string
  role: 'owner' | 'instructor' | 'assistant'
  grantedByAccountId: string | null
  grantedByDisplayName: string | null
  grantedAt: number | null
  createdAt: number
}

/**
 * ENRL-5 — `memberships.grant`'s own return: `@bloombot/db`'s raw
 * `memberships` row (`packages/db/src/repos/memberships.ts`'s own
 * `Membership`), not `OrganizationMembership` above — the grant action
 * hands back exactly what it wrote, with no display name attached (that
 * enrichment is `memberships.list`'s own job, above). `components/Team.tsx`
 * re-fetches the list after a grant rather than reading a display name off
 * this, the same "refresh after a write" shape `pages/Usage.tsx`'s own
 * `handleSave` already takes after `setSpendingCap`.
 */
export interface GrantMembershipResult {
  organizationId: string
  accountId: string
  role: 'owner' | 'instructor' | 'assistant'
  grantedByAccountId: string | null
  grantedAt: number | null
  createdAt: number
}

/**
 * ENRL-10 — one invitation an organization has issued, as
 * `membershipInvitations.list` returns it. Mirrors `@bloombot/actions`' own
 * `MembershipInvitationSummary` by hand, the same boundary this file's own
 * module comment already explains. Unlike `OrganizationMembership` above,
 * `email` is present — an outstanding invitation has no account yet to
 * attach a `displayName` to, and the address an owner typed is the only
 * thing that identifies it (`membership-invitations.ts`'s own doc comment
 * on why that omission is load-bearing for a granted role but not here).
 * Never `secretHash` — that redeems the invitation, and only ever existed,
 * in plaintext, at creation (`CreatedMembershipInvitation`, below).
 */
export interface MembershipInvitation {
  id: string
  email: string
  role: 'owner' | 'instructor' | 'assistant'
  expiresAt: number | null
  revokedAt: number | null
  redeemedAt: number | null
  createdByAccountId: string
  createdAt: number
}

/**
 * ENRL-10 — what `membershipInvitations.create` hands back once, and only
 * once: the plaintext secret itself. Mirrors `@bloombot/actions`' own
 * `CreatedMembershipInvitation`. Never stored by this app past the
 * component that renders it — a reload has nothing left to show, because
 * the database itself does not either (`repos/membership-invitations.ts`'s
 * own module comment), the same "shown once" shape
 * `CreatedCourseJoinLink` already gives WEB-20's own join links.
 */
export interface CreatedMembershipInvitation {
  invitationId: string
  secret: string
  expiresAt: number | null
}

/** SRV-21 — a category, or a channel in it, removed from a course. */
export interface DiscordRemoval {
  categoryName: string
  channelName?: string
}

/** `discordServers.listRemovals`'s result. */
export interface DiscordRemovalList {
  /** `null` when there is no one server to delete from. */
  serverId: string | null
  serverName: string | null
  removals: DiscordRemoval[]
  /** Cannot be deleted now, and why. */
  blocked: (DiscordRemoval & { reason: string })[]
  /** A deletion is unfinished, so nothing can be asked of these yet. */
  deletionInProgress: boolean
}
