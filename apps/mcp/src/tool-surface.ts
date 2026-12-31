/**
 * MCP-2: the tool surface is an explicit allowlist, edited deliberately —
 * not everything `packages/actions`' catalog (ACT-6) happens to contain.
 * `MCP_TOOL_SURFACE` below is the only thing that decides what an assistant
 * may reach: registering a new action in `createPlatformRegistry`
 * (`packages/actions/src/actions/index.ts`) does not, by itself, add
 * anything here — a reviewer has to add its name to this array by hand for
 * it to become callable. `tests/tool-surface.test.ts` proves this directly:
 * a fresh action registered into a throwaway registry does not appear in
 * `buildToolDefinitions`'s own output unless this array names it, and that
 * test fails without the allowlist filter in `buildToolDefinitions` below —
 * the requirement is the test, not merely the array.
 *
 * `destructive: true` marks a tool that deletes, exports, or spends money
 * (MCP-4) and requires `describeTarget` — `buildToolDefinitions` throws at
 * build time if a destructive entry omits one (this file's own module
 * comment further down has why: a confirmation that only names the tool,
 * not the record, is not a real confirmation). Five entries qualify today:
 *
 *   - `courseAttachments.detach` removes a knowledge-file both from the
 *     model provider and from this platform's own record of it, and there
 *     is no `courseAttachments.restore` — see that action's own module
 *     comment.
 *   - `courses.save` **replaces** a course's categories and channels on
 *     every call (its own description: "replacing its categories and
 *     channels") — `packages/actions/src/actions/courses.ts`'s
 *     `updateCourse` deletes every existing category row and re-inserts
 *     from `input.categories`, with no restore path. `saveInputSchema`
 *     makes `categories` required, so a model that resupplies a partial or
 *     stale list — or one that never read the course's current categories
 *     at all — silently discards the rest. This was found live, against a
 *     real SDK client, in this slice's own rework round: `courses.save`
 *     shipped unmarked, with `destructiveHint: false`, and deleted every
 *     category and channel with no elicitation raised at all. Marking it
 *     destructive (rather than dropping it from the surface, the other
 *     option this repository's own review considered) keeps the tool
 *     useful — an instructor's assistant can still rename a course or
 *     toggle it on/off — while requiring a human to actually see what is
 *     about to be replaced before it happens (`describeTarget`, below).
 *     `docs/DECISIONS.md` D-36 has the full record. ACT-7 is the fix that
 *     record called future work: `courses.updateSettings` changes any of a
 *     course's settings without touching its categories or channels at all,
 *     so it carries no `describeTarget` and is not marked destructive here —
 *     an assistant changing a setting should reach for it instead of
 *     `courses.save`, which stays destructive and reserved for the panel's
 *     whole-form save (categories and channels included).
 *   - `courseChannels.removeCategory` (SRV-12) removes a category **and
 *     every channel declared inside it**, with no restore path — the SPEC
 *     requirement this action exists to satisfy is explicit that a caller
 *     who meant to remove one channel must not discover it removed six, so
 *     its `describeTarget` (`describeRemoveCourseCategoryTarget`, below)
 *     names the category *and* the channel count before it runs.
 *   - `courseChannels.removeChannel` (SRV-12) removes a single channel, no
 *     restore path — a narrower version of the same "delete, no restore"
 *     shape `courseAttachments.detach` already carries. `describeTarget`
 *     (`describeRemoveCourseChannelTarget`, below) names the channel and its
 *     category, since a course may declare the same channel name in more
 *     than one category.
 *   - `discordServers.scaffold` (MCP-10) does not delete or discard
 *     anything — SRV-7 makes it idempotent (running it again fills in only
 *     what is still missing) and SRV-8 forbids it from removing a category
 *     or channel a caller has since deleted by hand — but its effects are
 *     visible to every member of a live Discord server the moment it runs,
 *     the same "a human should see what is about to happen before it does"
 *     reason MCP-4 exists for, applied to a blast radius outside this
 *     platform's own records rather than inside them. `describeTarget`
 *     (`describeScaffoldTarget`, below) names the course and, when the
 *     course's own row already names one, the Discord server it will build
 *     in.
 *
 * Nothing else registered today qualifies: `discordServers.remove` "marks
 * the binding inactive without deleting anything" (its own description),
 * `courseJoinLinks.revoke` disables a link rather than deleting it, and
 * `enrolments.end` ends access without discarding the enrolment row
 * (ENRL-6's "ended, not deleted"). No action in this catalog exports data
 * or spends money yet (ADMIN-3 is not built; nothing here calls a paid
 * model) — MCP-4's other two triggers have nothing to mark until one does.
 *
 * Deliberately left off this slice's surface, for a future edit to add
 * explicitly rather than by default (`docs/DECISIONS.md` D-36):
 * `courseAttachments.attach` (an arbitrary base64 file upload — a large,
 * unusual argument shape for a model to be filling in without a size
 * conversation this slice has not had), `discordServers.remove` (an
 * operational action against a live Discord server binding — meaningful
 * blast radius for a first cut), `roster.import` (a bulk write of students'
 * own names and emails — PII at a different scale than anything else here),
 * `memberships.grant` (grants account-level authority within the
 * organization — a privilege change deserving its own confirmation design,
 * not folded into MCP-4's "destructive" bucket as an afterthought), and,
 * this slice, `memberships.leave` (WEB-58) for the identical reason —
 * revoking the caller's own account-level authority is the same class of
 * privilege change `memberships.grant` is already excluded for, even
 * though it acts on the caller alone rather than a peer.
 * `discordServers.scaffold` (MCP-10) is on the surface, below — it is *also*
 * an operational action against a live Discord server, but it is the one
 * such action a course's own instructor plainly needs to reach without a
 * person pasting a job id at their assistant, and SRV-7/SRV-8 (idempotent,
 * no deletion) bound its blast radius the way `discordServers.remove` and
 * `roster.import` are not yet bounded.
 *
 * `discordServers.deleteCategory`, `.deleteChannel` (SRV-13) and
 * `.deleteCourse` (SRV-15) are excluded
 * for good, not merely for now: they destroy messages in a live Discord server
 * with no way back, and SPEC says they are not offered to assistants.
 * `courseChannels.removeCategory`/`.removeChannel`, which only edit the
 * declaration, remain the tools an assistant has. `discordServers.listRemovals`,
 * `.deleteRemoved` and `.forgetRemoved` (SRV-21) are excluded with them.
 *
 * `discordServers.sync` (SRV-14) is excluded too: what it finds in Discord is
 * reviewed and saved by a person in the panel, and an assistant has no such
 * step — `jobs.get` withholds a job's `result` from it.
 *
 * `jobs.get` is on the surface, but its output is reduced to an allowlist
 * (`sanitizeOutput`, below: `allowlistJobFields`) — never a denylist of one
 * field at a time. A job's own `payload` can carry whatever the action that
 * enqueued it wrote (`roster.import`'s own is `{ courseId, csvText }`, a
 * raw CSV of students' names and emails) and its `result` can carry
 * whatever the *handler* that ran it wrote back: a completed
 * `roster.import` job's own `RosterImportReport`
 * (`apps/worker/src/handlers/roster-import.ts`) carries a student's email
 * or Discord handle in ten of its own array fields
 * (`unresolvedHandles`, `channelsCreated`, `channelsAlreadyPresent`,
 * `channelAccessGranted`, `channelsNotCreated`, `channelsFailed`,
 * `channelNameDisambiguated`, `channelOwnershipConflicts`,
 * `channelsOrphaned`, `ambiguousHandles`, plus `peopleCreated`/
 * `peopleMerged`/`rosterFieldsDeclined`). `roster.import` itself is
 * deliberately off this surface for exactly that reason (previous
 * paragraph); a first version of this file stripped only `payload` and
 * left `result` untouched, which handed the same PII back through the same
 * tool one job-state later — found live, in this slice's own rework round,
 * by claiming and completing a roster-import job with a real report and
 * reading it straight back through `jobs.get`. Denylisting a second field
 * closes today's finding and reopens the same shape the moment a future
 * handler's own report carries something else this tool has no business
 * repeating — an allowlist does not: `allowlistJobFields` names every field
 * this tool may return, once, and a handler that starts returning a richer
 * `result` does not silently widen what a model can read through it.
 * `jobs.list` is not on the surface either, so a job id is not otherwise
 * guessable from this surface, but that was never the actual guard: this
 * file's own reasoning has to hold regardless of what else is or is not
 * exposed, not lean on an id being hard to find.
 *
 * `lastError` is on the allowlist — checked directly, not merely assumed
 * safe: every `throw` in every handler this catalog registers today
 * (`roster.import`, `courseAttachments.attach`/`.detach`,
 * `discordServers.scaffold`/`.delete`) names a course, an organization, a job
 * kind, a declared category or channel, or a malformed-payload shape, never a
 * row from a roster or a specific
 * student — a per-row failure in `roster.import` (a Discord API error
 * creating one student's channel, say) is caught and pushed into
 * `report.channelsFailed` (still a `result` field, still excluded), never
 * re-thrown to become this job's own `lastError`. This is a property of
 * today's handlers, not one `jobs.get` enforces mechanically — a future
 * handler that threw a per-row error including a student's own address
 * would reopen exactly this shape through the one field this tool does
 * still return, the same way `result` did. See `docs/DECISIONS.md` D-36
 * for the fuller reasoning and what would have to change to make that
 * mechanical rather than reviewed.
 */

import type { ActionRegistry, AnyAction } from '@bloombot/actions'
import { z, type ZodRawShape } from 'zod'

import { ASK_TEXT_MAX_LENGTH } from './chat-tools.js'

/** One entry in the explicit allowlist above. */
export interface ToolSurfaceEntry {
  /** The dotted action name this tool dispatches — must be registered in `createPlatformRegistry`; `buildToolDefinitions` throws if it is not (a renamed or removed action should fail loudly, not silently drop a tool a reviewer expects to see). */
  actionName: string
  /** MCP-4 — see this file's own module comment for which actions qualify. Defaults to `false`. Requires `describeTarget` when `true` (checked in `buildToolDefinitions`, below). */
  destructive?: boolean
  /**
   * Required whenever `destructive` is `true`. Resolves what a destructive
   * call is actually about to do, in words a human confirming it can act
   * on — a confirmation naming only the tool ("courseAttachments.detach")
   * and a raw organization id is not a real confirmation, because "detach
   * the old syllabus" and "detach the final exam key" would read
   * identically. Handed the entity the action's own `policy.resolve`
   * already resolved (never re-fetched separately — the same record
   * `execute` itself will act on, read once) and the validated input, so a
   * create path with no prior record (`courses.save` with no `id`) can
   * still describe what is about to be created.
   */
  describeTarget?: (entity: unknown, input: unknown) => string
  /**
   * Reduces this tool's own output to what it may actually hand to a model
   * — `jobs.get`'s own `allowlistJobFields` (this file's own module
   * comment on why an allowlist, not a denylist). Applied after `dispatch`
   * succeeds, never before — a refusal or a validation failure never
   * reaches this at all.
   */
  sanitizeOutput?: (output: unknown) => unknown
}

/**
 * `jobs.get`'s own output, reduced to an allowlist — this file's own
 * module comment on why an allowlist, not a denylist, and on why
 * `lastError` is on it. Neither `payload` (what the action that enqueued
 * this job wrote) nor `result` (what the handler that ran it wrote back)
 * is named here, on purpose: whatever either one carries, for any job kind
 * this platform ever registers, stays off this tool's own output unless a
 * future, deliberate edit adds a specific field of one to this list by
 * name — the same "a reviewer has to add it by hand" discipline
 * `MCP_TOOL_SURFACE` itself already holds every tool to.
 */
const JOBS_GET_ALLOWED_FIELDS = [
  'id',
  'kind',
  'status',
  'attempts',
  'maxAttempts',
  'lastError',
  'createdAt',
  'updatedAt',
] as const

function allowlistJobFields(output: unknown): unknown {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) {
    return output
  }
  const source = output as Record<string, unknown>
  const allowed: Record<string, unknown> = {}
  for (const field of JOBS_GET_ALLOWED_FIELDS) {
    if (field in source) allowed[field] = source[field]
  }
  return allowed
}

/** `courseAttachments.detach`'s own entity — `packages/actions/src/actions/course-attachments.ts`'s `Attachment`, narrowed to the one field this needs. */
function describeAttachmentTarget(entity: unknown): string {
  const filename = (entity as { filename?: unknown } | null)?.filename
  return typeof filename === 'string'
    ? `the attachment "${filename}"`
    : 'an attachment'
}

/** `courses.save`'s own entity (`CourseSaveEntity`) — an existing course being replaced, or (no `id` in the input) a new one about to be created, in which case there is nothing to destroy yet but the confirmation still names what will exist. */
function describeCourseSaveTarget(entity: unknown, input: unknown): string {
  const existingTitle = (
    entity as { existingCourse?: { title?: unknown } } | null
  )?.existingCourse?.title
  if (typeof existingTitle === 'string') {
    return `the course "${existingTitle}" — every existing category and channel is replaced by what this call supplies`
  }
  const newTitle = (input as { title?: unknown } | null)?.title
  return typeof newTitle === 'string'
    ? `a new course titled "${newTitle}"`
    : 'a new course'
}

/**
 * SRV-12: `courseChannels.removeCategory`'s own entity (`ResolvedCourseCategory`,
 * `packages/db/src/repos/courses.ts`) — names the category *and* how many
 * channels will go with it, since that count is the whole point of the SPEC
 * requirement this tool exists to satisfy: a caller that meant to remove one
 * channel must not discover it removed six.
 */
function describeRemoveCourseCategoryTarget(entity: unknown): string {
  const category = (
    entity as { category?: { name?: unknown; channels?: unknown[] } } | null
  )?.category
  const name = typeof category?.name === 'string' ? category.name : undefined
  const channelCount = Array.isArray(category?.channels)
    ? category.channels.length
    : undefined
  if (name === undefined) return 'a category'
  if (channelCount === undefined) return `the category "${name}"`
  return channelCount === 1
    ? `the category "${name}" and the 1 channel declared inside it`
    : `the category "${name}" and the ${channelCount} channels declared inside it`
}

/**
 * SRV-12: `courseChannels.removeChannel`'s own entity (`ResolvedCourseChannel`,
 * `packages/db/src/repos/courses.ts`) — names the channel *and* its
 * category, so a confirmation cannot read as "a channel" when a course may
 * declare dozens sharing the same name across different categories.
 */
function describeRemoveCourseChannelTarget(entity: unknown): string {
  const resolved = entity as {
    channel?: { name?: unknown }
    category?: { name?: unknown }
  } | null
  const channelName =
    typeof resolved?.channel?.name === 'string'
      ? resolved.channel.name
      : undefined
  const categoryName =
    typeof resolved?.category?.name === 'string'
      ? resolved.category.name
      : undefined
  if (channelName === undefined) return 'a channel'
  return categoryName === undefined
    ? `the channel "${channelName}"`
    : `the channel "${channelName}" in category "${categoryName}"`
}

/**
 * MCP-10: `discordServers.scaffold`'s own entity — a `courses.getCourse`
 * row (`CourseWithCategories`, `packages/db/src/repos/courses.ts`), the
 * same shape the action's own `policy.resolve` hands `execute`. Names the
 * course; also names the Discord server the run will build in, but only
 * when the course's own `discordServerId` is set — a `null` here falls back
 * to the organization's single active binding at run time
 * (`resolveCourseDiscordServer`, that same file), a resolution this
 * function cannot repeat without a second database read `describeTarget`'s
 * own contract (this file's own module comment: "the same record `execute`
 * itself will act on, read once") does not give it, so it says only what
 * the entity itself already knows rather than guessing.
 *
 * **This is not the under-informative gap it looks like.** A `null`
 * `discordServerId` only ever falls back silently when the organization has
 * exactly one active Discord server binding to fall back to —
 * `resolveCourseDiscordServer` returns `ambiguous` (and `execute` never
 * runs at all) the moment a `null` course would have to choose between two
 * or more active bindings, which is the identical case `apps/web`'s own
 * course editor only offers a server *selector* for in the first place
 * (one binding needs no choice; several does — TEN-11/WEB-80 since made the
 * selector always visible, which does not change this reasoning). So the server name is
 * omitted from this confirmation only when there is exactly one candidate
 * (nothing to disambiguate) or none at all (nothing to name) — never the
 * case where naming it would actually have told a human something they
 * could not already infer, or that this action itself could not already
 * resolve unambiguously by the time it runs.
 */
function describeScaffoldTarget(entity: unknown): string {
  const course = entity as {
    title?: unknown
    discordServerId?: unknown
    discordEnabled?: unknown
  } | null
  const title = typeof course?.title === 'string' ? course.title : undefined
  const serverId =
    typeof course?.discordServerId === 'string'
      ? course.discordServerId
      : undefined
  // TEN-11 — a course with no Discord has nothing to build; the job will be
  // refused, and the confirmation says why instead of naming a server.
  if (course?.discordEnabled === false) {
    return title === undefined
      ? 'a course that uses no Discord (the scaffold will be refused)'
      : `the course "${title}", which uses no Discord (the scaffold will be refused)`
  }
  if (title === undefined) {
    return serverId ? `a course, in Discord server ${serverId}` : 'a course'
  }
  return serverId
    ? `the course "${title}" — its declared categories and channels, in Discord server ${serverId}`
    : `the course "${title}" — its declared categories and channels`
}

export const MCP_TOOL_SURFACE: readonly ToolSurfaceEntry[] = [
  // Reads — every one of these declares `access: 'read'` in its own policy
  // descriptor (`packages/actions/tests/access-audit.test.ts` pins that),
  // so nothing in this half of the list can change data.
  { actionName: 'projects.list' },
  { actionName: 'courses.list' },
  { actionName: 'courses.get' },
  { actionName: 'courseAttachments.list' },
  { actionName: 'courseInstructions.list' },
  { actionName: 'discordServers.list' },
  { actionName: 'enrolments.listForPerson' },
  { actionName: 'enrolments.checkAccess' },
  { actionName: 'costLedger.organizationUsage' },
  { actionName: 'jobs.get', sanitizeOutput: allowlistJobFields },
  // Ordinary writes — reversible, or end/disable access without discarding
  // the record itself (this file's own module comment above).
  { actionName: 'projects.create' },
  { actionName: 'projects.archive' },
  { actionName: 'projects.unarchive' },
  { actionName: 'projects.rename' },
  { actionName: 'projects.duplicate' },
  // WEB-57 — renames the organization itself, reversible (another rename
  // undoes it) the same way `projects.rename` above already is; not marked
  // destructive for the identical reason. `memberships.leave` (WEB-58) is
  // deliberately left off this surface: it is account-level authority over
  // the caller's own membership, the same class this file's own module
  // comment already excludes `memberships.grant` for — a privilege change
  // deserving its own confirmation design, not folded in here by default
  // (`docs/DECISIONS.md` D-120).
  { actionName: 'organizations.rename' },
  {
    actionName: 'courses.save',
    destructive: true,
    describeTarget: describeCourseSaveTarget,
  },
  // ACT-7 — an ordinary write: never touches categories or channels, so
  // there is nothing here for `describeTarget` to warn about (this file's
  // own module comment above).
  { actionName: 'courses.updateSettings' },
  { actionName: 'courses.enable' },
  { actionName: 'courses.disable' },
  // SRV-12 — a course's declared categories and channels, edited one piece
  // at a time. `addCategory`/`renameCategory`/`addChannel`/`updateChannel`
  // are ordinary writes: each names the one category or channel it acts on,
  // so there is nothing here for `describeTarget` to warn about, the same
  // reasoning `courses.updateSettings` above already carries.
  // `removeCategory` and `removeChannel` are destructive (this file's own
  // module comment) and get their own `describeTarget`, below.
  { actionName: 'courseChannels.addCategory' },
  { actionName: 'courseChannels.renameCategory' },
  {
    actionName: 'courseChannels.removeCategory',
    destructive: true,
    describeTarget: describeRemoveCourseCategoryTarget,
  },
  { actionName: 'courseChannels.addChannel' },
  { actionName: 'courseChannels.updateChannel' },
  {
    actionName: 'courseChannels.removeChannel',
    destructive: true,
    describeTarget: describeRemoveCourseChannelTarget,
  },
  { actionName: 'courseInstructions.save' },
  { actionName: 'courseInstructions.restore' },
  { actionName: 'courseJoinLinks.create' },
  { actionName: 'courseJoinLinks.revoke' },
  { actionName: 'enrolments.end' },
  // Destructive — MCP-4.
  {
    actionName: 'courseAttachments.detach',
    destructive: true,
    describeTarget: describeAttachmentTarget,
  },
  // MCP-10 — not a delete, but a live-Discord-server side effect a human
  // must see before it runs (this file's own module comment above).
  {
    actionName: 'discordServers.scaffold',
    destructive: true,
    describeTarget: describeScaffoldTarget,
  },
]

/**
 * One tool this MCP server exposes, resolved against a real registry:
 * everything `server.ts` needs to register it with the SDK, and everything
 * `call-tool.ts` needs to dispatch it — plain data plus a reference to the
 * action itself, nothing from `@modelcontextprotocol/sdk` anywhere in this
 * file, so both are testable with no transport standing up at all.
 */
export interface McpToolDefinition {
  name: string
  description: string
  /**
   * Real JSON Schema (draft 2020-12) for this tool's arguments — the
   * action's own input schema (`z.toJSONSchema`, the same derivation
   * `ActionRegistry#catalog` (ACT-6) already uses), with `organizationId`
   * merged in as a required top-level property. Every action's own schema
   * omits `organizationId` on purpose (`dispatch.ts`'s own doc comment:
   * "never read out of the action's own input") — a connection
   * authenticates as an account, not a single organization (MCP-3), so
   * which organization a call acts within has to travel as part of the
   * call itself, the same way `apps/api`'s own `:organizationId` route
   * parameter does for the HTTP surface.
   */
  inputSchema: object
  destructive: boolean
  describeTarget?: (entity: unknown, input: unknown) => string
  sanitizeOutput?: (output: unknown) => unknown
  action: AnyAction
}

/** The JSON Schema shape `z.toJSONSchema` produces for a `z.object(...)` — narrow, just enough of it to merge a property in. */
interface ObjectJsonSchema {
  type?: string
  properties?: Record<string, unknown>
  required?: string[]
  [key: string]: unknown
}

/** Merges a required `organizationId: string` property into an action's own JSON Schema — see `McpToolDefinition.inputSchema`'s own doc comment for why every tool needs one. */
function withOrganizationId(schema: object): object {
  const objectSchema = schema as ObjectJsonSchema
  return {
    ...objectSchema,
    properties: {
      organizationId: {
        type: 'string',
        minLength: 1,
        description:
          'The organization to act within — must be one the connected account belongs to.',
      },
      ...objectSchema.properties,
    },
    required: ['organizationId', ...(objectSchema.required ?? [])],
  }
}

/**
 * Resolves `surface` (defaulting to the real `MCP_TOOL_SURFACE`) against a
 * real registry, building the tool definitions `server.ts` registers with
 * the SDK and `call-tool.ts` dispatches through. `surface` is a parameter,
 * not always the module constant, so a test can build definitions around a
 * fake action (a metered one, say — MCP-5's own coverage needs one this
 * platform's real catalog does not have) without touching
 * `MCP_TOOL_SURFACE` itself or `createPlatformRegistry`'s real action set.
 *
 * Throws if an entry names an action that is not actually registered, or
 * is `destructive` with no `describeTarget` — both loud failures at the
 * point this function is called (`index.ts`, once, before this process
 * starts listening) rather than a silently dropped or silently
 * under-described tool discovered later, mid-session.
 */
/**
 * MCP-8: the two chat tools, declared explicitly here (MCP-2's own "chosen,
 * not derived") alongside `MCP_TOOL_SURFACE` — but deliberately a second,
 * separate array rather than two more entries in it. `chat-tools.ts`'s own
 * module comment has the full reasoning; the short version: every entry in
 * `MCP_TOOL_SURFACE` dispatches one `organizationId`-scoped action through
 * `call-tool.ts#callTool` (`@bloombot/actions#dispatch`'s own
 * single-organization contract), and its own membership check
 * (`memberships.getMembership`) is correct for that catalog precisely
 * because every one of those tools *is* organization-scoped course
 * administration. Neither tool below is: `chat.listCourses` is explicitly
 * cross-organization (MCP-7's own account-wide link is the point of it),
 * and `chat.ask` takes no `organizationId` at all — the organization a
 * `courseId` belongs to is resolved from the course itself, not named by
 * the caller (`chat-tools.ts#resolveAdmittedCourse`), so a refused or
 * hallucinated id never leaks which organization it would have belonged to.
 * `server.ts#registerChatTools` registers these directly, the same way
 * `registerPersonLinkTool` (LINK-8) already registers a tool whose own
 * shape does not fit `call-tool.ts#callTool`'s dispatch pipeline either —
 * both bypass `call-tool.ts`'s membership gate entirely, never weaken it,
 * because neither is authorized by membership in the first place:
 * `chat-tools.ts`'s own functions authorize through
 * `enrolments.resolveChatAdmission`/`listChatAdmittedCourses` alone, called
 * fresh, per course, at call time — the one rule this whole slice exists to
 * hold to (a student with an enrolment and no membership must be able to
 * use these two tools, and must still be refused every tool on
 * `MCP_TOOL_SURFACE` above, which this separation gives for free: nothing
 * about adding these two tools touches `call-tool.ts` or its own membership
 * check at all).
 *
 * Tool descriptions are the model's only instructions (MCP clients cache
 * tool lists, so nothing here can rely on a prior turn to explain a call):
 * `chat.ask`'s own description spells out that `courseId` is optional, that
 * ids come from `chat.listCourses`, and that this tool itself names the
 * admitted courses when it cannot tell which one is meant, so a model
 * reads all of that from the one place it can — not from this file's own
 * comments, which it never sees.
 */
export interface ChatToolSurfaceEntry {
  name: string
  description: string
  /** A real zod object shape (not JSON Schema) — handed straight to `McpServer#registerTool` (`server.ts`), which takes a `ZodRawShape` directly rather than `MCP_TOOL_SURFACE`'s own JSON-Schema-via-`z.toJSONSchema` detour (that detour exists only so `McpToolDefinition` stays testable with no `@modelcontextprotocol/sdk` import at all — this file's own module comment on `McpToolDefinition.inputSchema` — which these two tools do not need since `server.ts` builds and registers them directly). */
  inputSchema: ZodRawShape
}

export const MCP_CHAT_TOOL_SURFACE: readonly ChatToolSurfaceEntry[] = [
  {
    name: 'chat.listCourses',
    description:
      'Every course this account may currently ask a question in, across every organization it can reach — the organization, the project and the course for each. Call this first when you do not already have a courseId, or when chat.ask says it cannot tell which course is meant.',
    inputSchema: {},
  },
  {
    name: 'chat.ask',
    description:
      "Ask a course's assistant a question and get an answer, the same one a student would see on the web or in Discord. " +
      'courseId is optional — omit it when the person you are helping has exactly one course available (chat.listCourses lists them); ' +
      'if there is more than one, or the id you supply is not one this account may ask in, this tool refuses and lists the ' +
      'admitted courses (by project and course name) instead of guessing — call chat.listCourses or re-ask with one of those ids. ' +
      'The reply always names which course it came from.',
    inputSchema: {
      courseId: z
        .string()
        .min(1)
        .optional()
        .describe(
          'The course to ask, from chat.listCourses. Omit when there is exactly one course available.'
        ),
      text: z
        .string()
        .min(1)
        .max(ASK_TEXT_MAX_LENGTH)
        .describe("The question to ask the course's assistant."),
    },
  },
]

/**
 * MCP-9: `courses.listAdministered`, declared here the same way
 * `MCP_CHAT_TOOL_SURFACE` declares its own two tools — a real zod shape
 * (`ChatToolSurfaceEntry`), registered directly by `server.ts`'s own
 * `registerAdminTools`, never dispatched through `call-tool.ts`.
 * `admin-tools.ts`'s own module comment has the full reasoning for why: this
 * tool is explicitly cross-organization, the identical shape mismatch
 * `chat.listCourses` already has with `MCP_TOOL_SURFACE`'s single-organization
 * dispatch contract.
 *
 * Takes no input at all (an empty shape, the same as `chat.listCourses`'s
 * own): every other tool on `MCP_TOOL_SURFACE` needs an `organizationId`
 * named by the caller, and this is the one place that id is discoverable in
 * the first place, so it cannot itself require one.
 */
export const MCP_ADMIN_TOOL_SURFACE: readonly ChatToolSurfaceEntry[] = [
  {
    name: 'courses.listAdministered',
    description:
      'Every organization this account administers, with every course in each — the organization, the project and the course for each. ' +
      'An organization is listed even when it has no courses yet (a brand-new organization, say), so this is also how to find an organizationId ' +
      'before the first projects.create or courses.save call. ' +
      'Every other tool on this server acts within one organizationId named in the call; this is how you learn what those ids are. ' +
      'An account with no administrative membership anywhere gets an empty list back, not an error.',
    inputSchema: {},
  },
]

export function buildToolDefinitions(
  registry: ActionRegistry,
  surface: readonly ToolSurfaceEntry[] = MCP_TOOL_SURFACE
): McpToolDefinition[] {
  return surface.map((entry): McpToolDefinition => {
    const action = registry.get(entry.actionName)
    if (!action) {
      throw new Error(
        `apps/mcp: "${entry.actionName}" is on the MCP tool surface but is not registered in the platform's action registry.`
      )
    }
    if (entry.destructive && !entry.describeTarget) {
      throw new Error(
        `apps/mcp: "${entry.actionName}" is marked destructive but has no describeTarget — a destructive tool's confirmation must name what it is about to do (see this file's own module comment).`
      )
    }
    return {
      name: action.name,
      description: action.description,
      inputSchema: withOrganizationId(z.toJSONSchema(action.inputSchema)),
      destructive: entry.destructive ?? false,
      ...(entry.describeTarget ? { describeTarget: entry.describeTarget } : {}),
      ...(entry.sanitizeOutput ? { sanitizeOutput: entry.sanitizeOutput } : {}),
      action,
    }
  })
}
