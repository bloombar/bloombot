/**
 * WEB-8/WEB-9: a course, defined entirely in the panel — CFG-2 (OpenAI
 * settings), CFG-3 (roles) and CFG-4 (categories and channels), saved
 * through `courses.save` (create when `courseId` is `undefined`, update
 * otherwise). Whether a course is enabled is one of those fields, saved
 * with the rest — this screen no longer carries an immediate
 * `courses.enable`/`courses.disable` control of its own (`enabledControl`,
 * below, on why, and `pages/Courses.tsx` for the one that remains).
 *
 * WEB-9: the category and role names are what decides which questions reach
 * this course, so they are shown together, prominently, at the top of the
 * form — not buried among the other fields — and a save refused for a
 * PROJ-3 collision is rendered through the same `ErrorMessage` every other
 * refusal in this app uses, which already renders `conflict.message`
 * (`components/ErrorMessage.tsx`) — the sentence `repos/courses.ts` writes
 * naming the other course and its project (D-18).
 *
 * How this form's fields map onto `courses.save`'s own partial-update rule
 * (an omitted field preserves what is stored, an explicit `null` clears
 * it — `docs/DECISIONS.md`): this form always submits every field it
 * manages, translating an empty input into an explicit `null` rather than
 * ever omitting the key — so it never relies on "omitted" at all for those
 * fields (that distinction exists for a partial API caller, not a form that
 * always knows the whole record it is editing). `conversationScope` is the
 * one field this form does not manage at all (CFG-2..4 do not mention it);
 * leaving it out of the request body is a deliberate use of "omitted", not
 * an oversight — the save preserves it on an update and lets `courses.save`
 * apply its own default on a create.
 *
 * MDL-8: `promptId` is the other field this form does not manage as an
 * editable control — it is read-only where a course already has one (a
 * banner above Instructions says the stored prompt is what actually
 * answers, and the field itself, plain text below it), and never rendered
 * for a course that does not. The request never carries the key at all
 * (see `handleSave`'s own comment on why) — this is not another instance of
 * this file's own "always submit every field it manages" rule, since this
 * form does not manage this one; `courses.save`'s own execute enforces the
 * write-side half (no new course may acquire one even if a caller supplies
 * one directly, `packages/actions/src/actions/courses.ts`'s own comment).
 *
 * WEB-19/FILE-4: Instructions is not one of this form's own fields at all
 * any more — `components/CourseInstructions.tsx`, embedded below, saves it
 * through the versioned `courseInstructions.save` instead of this form's
 * `courses.save`, which no longer accepts the field
 * (`packages/actions/src/actions/courses.ts`'s own comment,
 * `docs/DECISIONS.md` D-54). Offered on the same "existing record only" gate
 * as the knowledge files and Discord channels sections below — a course
 * that does not exist yet has nothing for a revision's `courseId` to point
 * at. Its own dirtiness is folded into this form's one `isDirty`
 * (`instructionsDirty`, below) rather than that component registering a
 * second navigation guard — see its own module comment for why.
 *
 * WEB-18/FILE-1..3: a course's knowledge files (what it is grounded in) are
 * `components/CourseAttachments.tsx`'s own screen, embedded below — see
 * that file's module comment for the upload/pending/ready/failed/detach
 * shape; this file only decides where it sits and that it is offered for
 * an existing course, the same "existing record only" gate the Discord
 * channels section and the enable/disable toggle both already use.
 *
 * WEB-20/WEB-21: a course's join links and roster import are, respectively,
 * `components/JoinLinks.tsx` and `components/RosterImport.tsx`'s own
 * screens, embedded below on the same "existing record only" gate — see
 * each file's own module comment for its own shape (a link's secret shown
 * once at creation; an import's format description, progress and per-row
 * report). This file only decides where the two sit, keeping this already
 * large form's own growth to that.
 *
 * WEB-22/ENRL-9: a course's people — everyone it has ever enrolled, active
 * and ended alike, with ending (ENRL-6) and reinstating (ENRL-9) both
 * offered — are `components/CoursePeople.tsx`'s own screen, embedded below
 * on the same "existing record only" gate as everything else in this list.
 *
 * WEB-35: an existing course renders these sections under named tabs
 * (General/AI/Discord/Roster/People, joined by Usage and Transcripts —
 * WEB-63/WEB-64, below) rather than one long scroll — the tab
 * is part of the course's own canonical address
 * (`routing/route.ts#CourseEditorTab`), so `activeTab`, below, is seeded
 * from the `tab` prop `pages/ProjectsPanel.tsx` reads off the route, and a
 * click on a tab calls `onNavigateTab` so that address changes too, the
 * same "a tab is a real address" discipline WEB-32/WEB-34 already hold this
 * whole panel to.
 *
 * Rework round 1, must-fix 1: every tab this course editor has ever shown
 * stays mounted — hidden with the `hidden` attribute, never unmounted —
 * once it has been shown once (`visitedTabs`, below); a tab never opened
 * this render still does not mount at all, so a course editor still does
 * not fetch attachments, people or websites until asked. Conditionally
 * rendering each panel (mounting only the active one) used to unmount
 * whatever was not showing, which cost `CourseInstructions` and
 * `JoinLinks` their own local state (an in-progress edit, a shown-once
 * plaintext secret) and killed `RosterImport`/`CourseAttachments`'s
 * in-flight polling outright — so switching tabs now genuinely cannot
 * strand anything on this whole screen, not merely the `form`/`baseline`
 * object every tab already shared. `activeTab` only ever decides which
 * mounted panel is *visible*.
 *
 * WEB-38: leaving a tab with unsaved settings asks first — save, discard,
 * or stay put (`goToTabGuarded`, below). Nothing is lost by switching
 * tabs (every panel stays mounted), so this is about not wandering away
 * from an edit and forgetting it, not about rescuing state.
 *
 * WEB-83/SRV-13: removing a saved category or channel from a course that
 * uses Discord can also delete it from the Discord server. That one path does
 * not wait for `Save course`: it removes the row from `form` and `baseline`
 * alike, and saving is blocked while its request is in flight, since
 * `courses.save` rewrites the whole list. The request carries the names and
 * server the person confirmed, and is refused if they have since changed. If
 * no answer arrives, saving stays blocked until the course is reloaded.
 *
 * WEB-84/SRV-14: the button beside "Categories" syncs a saved course with
 * Discord. What only Discord has arrives as unsaved rows (`discord-structure-
 * merge.ts`), merged into the form as it then stands.
 *
 * A brand-new course (`courseId === undefined`) has none of this — it
 * cannot have join links, a roster import, people, attachments,
 * instructions or websites (they are all already gated on
 * `courseId !== undefined`, unchanged by this slice), so there is nothing
 * worth splitting into tabs; it keeps the single-form layout it always
 * had, and `tab`/`onNavigateTab` are simply not read.
 *
 * WEB-62: this screen also carries a **Chat** button, in the row holding
 * the course title, at its trailing edge — the same way into a course's
 * chat `components/CourseRows.tsx`'s own row already offers on the project
 * and organization screens (WEB-28), rather than this screen having no way
 * in at all. Gated the same "existing record only" way as everything else
 * above — a course that has not been saved yet has no chat to open.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react'

import { normalizeCategoryName, normalizeChannelName } from '@bloombot/schemas'

import {
  ApiError,
  deleteDiscordCategory,
  deleteDiscordChannel,
  getCourse,
  listDiscordServers,
  saveCourse,
} from '../api/client.js'
import type { SaveCourseCategoryInput, SaveCourseInput } from '../api/client.js'
import { isActiveDiscordBinding } from '../api/types.js'
import type {
  Course,
  DiscordRemoval,
  DiscordServerBindingSummary,
  Project,
  RecordedPermissions,
} from '../api/types.js'
import {
  COURSE_EDITOR_TABS as COURSE_EDITOR_TAB_IDS,
  type CourseEditorTab,
  type Route,
} from '../routing/route.js'
import { DangerZoneSection } from '../components/DangerZoneSection.js'
import { DiscordDeletionStatus } from '../components/DiscordDeletionStatus.js'
import {
  DiscordSyncButton,
  DiscordSyncStatus,
  type CourseAfterSync,
} from '../components/DiscordSync.js'
import { Button } from '../components/Button.js'
import { CourseAttachments } from '../components/CourseAttachments.js'
import { CourseInstructions } from '../components/CourseInstructions.js'
import type { CourseInstructionsActions } from '../components/CourseInstructions.js'
import { CoursePeople } from '../components/CoursePeople.js'
import { CourseUsage } from '../components/CourseUsage.js'
import { CourseWebSources } from '../components/CourseWebSources.js'
import { ErrorMessage } from '../components/ErrorMessage.js'
import { checkboxClasses, textInputClasses } from '../components/fieldStyles.js'
import { FormField } from '../components/FormField.js'
import { JoinLinks } from '../components/JoinLinks.js'
import { useModal } from '../components/modal/ModalProvider.js'
import { RosterImport } from '../components/RosterImport.js'
import { ScaffoldButton } from '../components/ScaffoldButton.js'
import {
  LoadingStatus,
  Skeleton,
  SkeletonLine,
} from '../components/Skeleton.js'
import { TranscriptBrowser } from '../components/TranscriptBrowser.js'
import { useDeleteCourse } from '../hooks/useDeleteCourse.js'
import { useDiscordSync } from '../hooks/useDiscordSync.js'
import { useSyncWithRemovals } from '../hooks/useSyncWithRemovals.js'
import { useFormDirty } from '../hooks/useFormDirty.js'
import { useUnsavedChangesGuard } from '../hooks/useUnsavedChangesGuard.js'
import {
  AddIcon,
  ChatIcon,
  DeleteIcon,
  ErrorIcon,
  WarningIcon,
} from '../icons.js'
import {
  foundInDiscord,
  mergeDiscordStructure,
  withoutSyncedRows,
} from './discord-structure-merge.js'
import { hasCustomPermissions } from './custom-permissions.js'
import {
  pendingCourseWrite,
  trackCourseWrite,
} from './pending-course-writes.js'
import { syncQuestion, type SyncQuestion } from './sync-question.js'

export interface CourseEditorProps {
  organizationId: string
  project: Project
  /** COST-8/SURF-10 — named in the pending-approval banner below, the same contact every decline notice already names (`App.tsx`'s own module comment on where this originates, `GET /auth/me`). Optional and defaults to `''` (banner shows with no contact clause) — most of `tests/course-editor.test.tsx` does not care. */
  supportContact?: string
  /** `undefined` — define a new course. A string — edit the course with that id. */
  courseId: string | undefined
  /**
   * WEB-64 — threaded straight to the Transcripts tab's own Access log
   * section, the same `isOwner` shape `pages/Usage.tsx`/`pages/Transcripts.tsx`
   * already take (`pages/Shell.tsx`'s own module comment): whether the
   * caller's own membership in this organization is `'owner'`. Optional,
   * defaulting to `false` — most of `tests/course-editor.test.tsx` does not
   * care, and withholding an owner-only section by default is the safer
   * default for a prop nobody passed.
   */
  isOwner?: boolean
  /**
   * WEB-35 — which tab is on screen, for an existing course.
   * `undefined` for a new course (this file's own module comment on why),
   * and optional here besides — every call site that does not care which
   * tab is showing (most of `tests/course-editor.test.tsx`) can leave it
   * out and get `'general'`, the same default `routing/route.ts` gives a
   * bare `/courses/:courseId` URL.
   */
  tab?: CourseEditorTab
  /** WEB-35 — called when a tab control is clicked, so the caller (`pages/ProjectsPanel.tsx`) can push the new address; this component's own `activeTab` state updates immediately regardless, so a caller that ignores this (a unit test with no `navigate`) still sees the tab switch render. */
  onNavigateTab?: (tab: CourseEditorTab) => void
  /** WEB-36 — threaded straight through to `components/CoursePeople.tsx`'s own People tab, so a click on a person's name there can push that person's transcript address; see that file's own module comment for the click itself. */
  navigate: (route: Route, options?: { replace?: boolean }) => void
  /**
   * WEB-62 — the same Chat handoff `components/CourseRows.tsx`'s own row
   * already offers on the project and organization screens (WEB-28), so
   * this screen's own Chat button opens the identical chat rather than a
   * second implementation of "switch the shell to its Chat tab with this
   * course selected." Only ever called with `courseId` itself — the button
   * that calls it is gated on `courseId !== undefined` below (a new,
   * unsaved course has no chat to open).
   *
   * Required, unlike `onNavigateTab` above (round-2 review, "worth doing"):
   * that prop's own absence degrades gracefully — no tab bar renders at all
   * for the one case (`courseId === undefined`) it would ever matter, so
   * nothing is left half-working. This one does not degrade at all — the
   * Chat button always renders once `courseId` is defined, so an absent
   * handler would leave a visible, clickable control that silently does
   * nothing, which is worse than the mechanical cost of the roughly thirty
   * `tests/course-editor.test.tsx` call sites this requires supply
   * `vi.fn()` for.
   */
  onOpenChat: (courseId: string) => void
  onSaved: (course: Course) => void
  onCancel: () => void
  /**
   * WEB-43 — test-only override of `DEFAULT_SAVED_CLEAR_AFTER_MS`, the same
   * device `components/CourseAttachments.tsx`'s own `stillQueuedHintAfterMs`
   * uses: a test driving the "Saved" confirmation off the clock would
   * otherwise have to wait out the real default for no reason.
   */
  savedClearAfterMs?: number
  /** WEB-84 — test-only override of how often a Discord sync's job is read. */
  syncPollIntervalMs?: number
  /**
   * Rework finding (cheap-fix) — threaded straight to the Roster tab's own
   * `RosterImport` (that component's own doc comment on why: the D-54 gap
   * that keeps a roster acknowledgement's own `accountId` unresolved to an
   * email or display name). Optional, defaulting to `undefined` — most of
   * this file's own tests do not care.
   */
  viewerAccountId?: string
}

/** WEB-35 — a label for each of `routing/route.ts#COURSE_EDITOR_TABS`'s own ids — the tab bar's own concern, not the routing module's, so it stays here rather than growing that array into something UI-shaped. */
const TAB_LABELS: Record<CourseEditorTab, string> = {
  general: 'General',
  ai: 'AI',
  discord: 'Discord',
  roster: 'Roster',
  people: 'People',
  // WEB-63/WEB-64 — the two labels the module comment on
  // `routing/route.ts#COURSE_EDITOR_TABS` promised: "one edit there, plus
  // one label above."
  usage: 'Usage',
  transcripts: 'Transcripts',
}

/** WEB-35 (rework round 1, cheap fix) — derived from `routing/route.ts#COURSE_EDITOR_TABS`, the one array the type, the parser's runtime guard and this tab bar all now agree with — a sixth tab is one edit there, plus one label above. */
const COURSE_EDITOR_TABS: { id: CourseEditorTab; label: string }[] =
  COURSE_EDITOR_TAB_IDS.map((id) => ({ id, label: TAB_LABELS[id] }))

/**
 * WEB-35/WEB-16: which tab a given `SaveCourseInput` field's name lives
 * under — a refused save's `error.body.issues` names a field
 * (`fieldErrorMessage`, above), and a field on a tab other than the one
 * showing would otherwise refuse silently, with `fieldErrorProp`'s own
 * inline message rendered on a tab nobody is looking at. `categories` maps
 * here too even though no single `FormField` reads it through
 * `fieldErrorProp` — the fieldset itself lives on the Discord tab, so a
 * collision naming it still lands somewhere the category/channel rows are
 * visible. Every field named here has a `fieldErrorProp` somewhere in this
 * form (rework round 1, must-fix 5: `model` used not to, which meant a
 * refusal naming it switched tabs and pushed a history entry for a message
 * that then rendered nowhere at all — `aiFields`, below, now reads it).
 */
const FIELD_TABS: Record<string, CourseEditorTab> = {
  title: 'general',
  adminsRole: 'discord',
  studentsRole: 'discord',
  discordServerId: 'discord',
  categories: 'discord',
  model: 'ai',
  maxRequestsPerDay: 'ai',
}

/**
 * SRV-13: a row as last saved — absent on a row never saved. Deleting from
 * Discord targets this, not whatever has since been typed over the name.
 */
interface StoredRow {
  id: string
  name: string
}

/** Form-local shape for one category being edited — a generated `key` for React's list identity. Neither it nor `stored` is sent by a save (`SaveCourseCategoryInput` carries no id at all — `courses.save` always replaces a course's whole category/channel list). */
interface EditableChannel {
  key: string
  stored?: StoredRow
  name: string
  adminsOnly: boolean
  /** SRV-16 — set only by a sync or a load; nothing here turns it on or off. */
  private?: boolean
  /** SRV-18 — carried, never edited. They hold only while `adminsOnly` is the value they came with. */
  permissions?: RecordedPermissions | undefined
  permissionsAdminsOnly?: boolean | undefined
  /** WEB-89 — set on a row a sync brought, until it is saved. */
  discordName?: string
  discordCategory?: string
}
interface EditableCategory {
  key: string
  stored?: StoredRow
  name: string
  channels: EditableChannel[]
  permissions?: RecordedPermissions | undefined
  discordName?: string
}

/**
 * SRV-21 — the saved rows the form no longer has, by their saved names. Judged
 * by row, so a renamed row is not one, and rows never saved are not counted.
 * A channel gone with its category is left to the category.
 */
function removedRows(
  saved: EditableCategory[],
  now: EditableCategory[]
): DiscordRemoval[] {
  const kept = new Set(
    now.flatMap((category) => [
      category.stored?.id,
      ...category.channels.map((channel) => channel.stored?.id),
    ])
  )
  return saved.flatMap(({ stored, channels }) => {
    if (!stored) return []
    if (!kept.has(stored.id)) return [{ categoryName: stored.name }]
    return channels.flatMap((channel) =>
      channel.stored && !kept.has(channel.stored.id)
        ? [{ categoryName: stored.name, channelName: channel.stored.name }]
        : []
    )
  })
}

/** SRV-18 — a channel's permissions, unless its admins-only choice has changed since. */
function currentPermissions(
  channel: EditableChannel
): RecordedPermissions | undefined {
  return channel.permissionsAdminsOnly === channel.adminsOnly
    ? channel.permissions
    : undefined
}

/**
 * SRV-18 — the form with the permissions a sync has just stored, row by row id.
 * Applied to `form` and `baseline` alike, so it never makes the form dirty.
 */
function withRecordedPermissions<
  Form extends { categories: EditableCategory[] },
>(form: Form, course: Course): Form {
  return {
    ...form,
    categories: form.categories.map((category) => {
      const read = course.categories.find(
        (entry) => entry.id === category.stored?.id
      )
      if (!read) return category
      return {
        ...category,
        permissions: read.permissions ?? undefined,
        channels: category.channels.map((channel) => {
          const row = read.channels.find(
            (entry) => entry.id === channel.stored?.id
          )
          if (!row) return channel
          return {
            ...channel,
            permissions: row.permissions ?? undefined,
            permissionsAdminsOnly: row.permissions ? row.adminsOnly : undefined,
          }
        }),
      }
    }),
  }
}

/**
 * SRV-19/WEB-88 — `state`'s role names as `course`, just read, has them. A
 * field is changed only while it still says what was agreed (`before`), so an
 * edit, and a save made meanwhile, are left alone.
 */
function withRoleNames<
  Form extends { adminsRole: string; studentsRole: string },
>(state: Form, before: Form, course: Course): Form {
  const next = { ...state }
  for (const field of ['adminsRole', 'studentsRole'] as const) {
    if (state[field] === before[field]) next[field] = course[field] ?? ''
  }
  return next
}

// WEB-43 — how long the "Saved" confirmation beside `Save course` stays up
// once a save lands, before it clears on its own; it also clears
// immediately if the form is edited again first (`isDirty`'s own effect,
// below) — a fixed default long enough to be seen, short enough that it is
// gone well before anyone could mistake it for the form's current state.
const DEFAULT_SAVED_CLEAR_AFTER_MS = 3_000

function newKey(): string {
  return crypto.randomUUID()
}

function emptyCategory(): EditableCategory {
  return { key: newKey(), name: '', channels: [] }
}

// WEB-51 — shown under every category name field, always, regardless of
// whether that field is currently in error: an instructor should know the
// uniqueness rule up front, not discover it only after typing a name that
// happens to collide.
const CATEGORY_NAME_HINT =
  'Category names must be unique on this Discord server, ignoring capitalisation and spaces.'

/**
 * WEB-51 — every category after the first with a given normalized name
 * (`normalizeCategoryName`, `@bloombot/schemas` — the same case/whitespace
 * comparison the server's own PROJ-3/BOT-13 check applies) is flagged as a
 * duplicate of that first one; returns a map from the flagged category's own
 * `key` to the first occurrence's *current* spelling, which is what the
 * inline message below names. Flagging the later entry rather than every
 * matching one (or the earlier one instead) is this slice's own judgement
 * call — reading the list top-to-bottom, the first occurrence is the one
 * that was "already there" (`docs/DECISIONS.md`).
 *
 * A blank name (before or after trimming) is never a duplicate of another
 * blank one — two not-yet-named categories are not "the same name," they are
 * both simply unfinished, and the existing "a category needs a name" save
 * refusal (server-side, unrelated to this check) is what actually holds a
 * blank one back.
 */
function findCategoryDuplicates(
  categories: EditableCategory[]
): Map<string, string> {
  const firstKeyByNormalized = new Map<string, string>()
  const duplicateOfName = new Map<string, string>()
  for (const category of categories) {
    const trimmed = category.name.trim()
    if (trimmed === '') continue
    const normalized = normalizeCategoryName(trimmed)
    const firstKey = firstKeyByNormalized.get(normalized)
    if (firstKey === undefined) {
      firstKeyByNormalized.set(normalized, category.key)
      continue
    }
    const first = categories.find((candidate) => candidate.key === firstKey)
    duplicateOfName.set(category.key, first?.name.trim() ?? trimmed)
  }
  return duplicateOfName
}

/** WEB-51 — the inline message for a same-course duplicate, naming the category it collides with by its own (current) spelling. */
function categoryDuplicateMessage(otherName: string): string {
  return (
    `Another category in this course is already named “${otherName}”. ` +
    'Category names must be unique, ignoring capitalisation and spaces.'
  )
}

/**
 * `form.maxRequestsPerDay` is a raw text input, so it has to be validated
 * before it can become `SaveCourseInput.maxRequestsPerDay` — `courses.save`
 * requires it to be either absent (kept), `null` (cleared) or a positive
 * integer (`packages/actions/src/actions/courses.ts`'s own
 * `z.number().int().positive()`). Blank means "clear it," anything else has
 * to parse as that same positive integer or this returns `{ ok: false }` —
 * never a `NaN`, which `JSON.stringify` would silently turn into `null` and
 * clear the stored cap without telling anyone (finding 2 of the WEB-7
 * rework).
 */
function parseMaxRequestsPerDay(
  raw: string
): { ok: true; value: number | null } | { ok: false } {
  const trimmed = raw.trim()
  if (trimmed === '') return { ok: true, value: null }
  if (!/^\d+$/.test(trimmed)) return { ok: false }
  const value = Number(trimmed)
  if (!Number.isSafeInteger(value) || value <= 0) return { ok: false }
  return { ok: true, value }
}

/**
 * WEB-16: "a refusal names the field it concerns and appears next to it
 * rather than only at the top." `error.body.issues` already carries
 * `{ path, message }` per field — both this form's own client-side check
 * (`handleSave`'s own `maxRequestsPerDay` refusal, above) and a refused
 * `courses.save` (`action_input_invalid`) build it the same way — this
 * just reads the one issue naming `fieldName`, if any, so the field's own
 * `FormField` can render it right there. `ErrorMessage` at the top of this
 * form still renders the same summary it always has (WEB-5's own
 * convention every other refusal in this app already follows); this is
 * additive, not a replacement for it.
 */
function fieldErrorMessage(
  error: ApiError | undefined,
  fieldName: string
): string | undefined {
  return error?.body.issues?.find((issue) => issue.path[0] === fieldName)
    ?.message
}

/**
 * `FormField`'s own `error?: string` is exact-optional (`tsconfig.base.json`),
 * so passing `error={fieldErrorMessage(...)}` directly fails to typecheck
 * whenever it is `undefined` — this spreads the prop in only when there
 * actually is a message, the same `{...(x ? { prop: x } : {})}` device this
 * file's own `handleSave` already uses for `SaveCourseInput`'s optional
 * fields.
 */
function fieldErrorProp(
  error: ApiError | undefined,
  fieldName: string
): { error: string } | Record<string, never> {
  const message = fieldErrorMessage(error, fieldName)
  return message !== undefined ? { error: message } : {}
}

/** Blank editable state for a brand-new course — `enabled: false`: a fresh course's category and role names have not been confirmed against this term's Discord server yet, so it starts disabled the same way a duplicated course does (D-23), rather than defaulting to routing immediately. Carries no `instructions` field at all (WEB-19) — `components/CourseInstructions.tsx` manages that on its own, gated to an existing course. */
function blankForm() {
  return {
    title: '',
    enabled: false,
    adminsRole: '',
    studentsRole: '',
    promptId: '',
    model: '',
    vectorStoreId: '',
    maxRequestsPerDay: '',
    // ENRL-13/ENRL-14 — the same defaults `schema.ts`'s own database columns
    // carry: a brand-new course starts with today's behaviour, not with
    // either box already ticked or unticked the other way.
    selfEnrolFromDiscord: false,
    answerUnenrolled: true,
    // TEN-9 — `null` resolves through the organization's own single active
    // binding, the same "not configured yet" reading `promptId`/`model`
    // etc. above already carry — a brand-new course starts undecided, not
    // pinned to whichever server happens to be active right now.
    discordServerId: null as string | null,
    // TEN-11/WEB-80 — a new course starts with no Discord server selected;
    // choosing one in the selector turns this on. (The API default for a
    // caller that omits the field stays `true`.)
    discordEnabled: false,
    categories: [] as EditableCategory[],
  }
}

/**
 * SRV-17 — each role with a saved change still waiting, and whether it was
 * cleared: a sync has no new role to move a cleared one's access to.
 */
function pendingRoleChanges(course: Course) {
  return (['admins', 'students'] as const)
    .filter((role) =>
      role === 'admins'
        ? course.pendingAdminsRoles
        : course.pendingStudentsRoles
    )
    .map((role) => ({
      role,
      cleared: !(role === 'admins' ? course.adminsRole : course.studentsRole),
      names:
        (role === 'admins'
          ? course.pendingAdminsRoles
          : course.pendingStudentsRoles) ?? [],
    }))
}

function formFromCourse(course: Course) {
  return {
    title: course.title,
    enabled: course.enabled,
    // PROJ-7: a role-less course reads back as a blank field, the same
    // "null becomes ''" treatment `model`, just below, already gets.
    adminsRole: course.adminsRole ?? '',
    studentsRole: course.studentsRole ?? '',
    promptId: course.promptId ?? '',
    model: course.model ?? '',
    vectorStoreId: course.vectorStoreId ?? '',
    maxRequestsPerDay:
      course.maxRequestsPerDay === null ? '' : String(course.maxRequestsPerDay),
    selfEnrolFromDiscord: course.selfEnrolFromDiscord,
    answerUnenrolled: course.answerUnenrolled,
    discordServerId: course.discordServerId,
    discordEnabled: course.discordEnabled,
    categories: course.categories.map((category) => ({
      key: newKey(),
      stored: { id: category.id, name: category.name },
      name: category.name,
      ...(category.permissions ? { permissions: category.permissions } : {}),
      channels: category.channels.map((channel) => ({
        key: newKey(),
        stored: { id: channel.id, name: channel.name },
        name: channel.name,
        adminsOnly: channel.adminsOnly,
        ...(channel.private ? { private: true } : {}),
        ...(channel.permissions
          ? {
              permissions: channel.permissions,
              permissionsAdminsOnly: channel.adminsOnly,
            }
          : {}),
      })),
    })),
  }
}

type FormState = ReturnType<typeof blankForm>

export function CourseEditor({
  organizationId,
  project,
  supportContact = '',
  courseId,
  isOwner = false,
  tab,
  onNavigateTab,
  navigate,
  onOpenChat,
  onSaved,
  onCancel,
  savedClearAfterMs = DEFAULT_SAVED_CLEAR_AFTER_MS,
  viewerAccountId,
  syncPollIntervalMs = 2_000,
}: CourseEditorProps) {
  // WEB-35 — local UI state, not part of `form`/`baseline`: which tab is
  // rendered is not part of the record being edited. Seeded from the `tab`
  // prop (the route's own reading, or `'general'` for either a bare URL or
  // a call site that does not pass one), and re-seeded whenever the prop
  // itself changes — the one path a click on a tab control does *not* take
  // (that path sets this directly, below, so the tab switches on the same
  // render as the click rather than waiting on the parent to feed the new
  // `tab` back down) but a browser Back/Forward between tabs does, since
  // `routing/useRoute.ts`'s own `popstate` handler bypasses the
  // unsaved-changes guard for exactly this move
  // (`route.ts#isSameCourseEditorScreen`) and lets the new `tab` prop
  // through directly (WEB-34).
  const [activeTab, setActiveTab] = useState<CourseEditorTab>(tab ?? 'general')
  // COST-8/SURF-10 — read-only, never part of `form` (no field an
  // instructor edits reaches it — `courses.save`'s own input schema
  // declares no such field at all). `undefined` while a new course's blank
  // form is showing (nothing to be pending yet) or before the fetch below
  // resolves; `null` is the pending state the banner (below) renders on.
  const [aiApprovedAt, setAiApprovedAt] = useState<number | null | undefined>(
    undefined
  )
  // Rework round 1, must-fix 3: `switchToTabForField` runs inside a
  // `handleSave` that has just crossed an `await` (the server round trip),
  // so a plain closure over `activeTab` would read whatever tab was active
  // when `handleSave` was *called*, not the one showing when the refusal
  // actually lands — a save started on General, followed by a click to AI
  // before the response arrives, compared the refusal's tab against a
  // `'general'` that is no longer true. Kept in lockstep with `activeTab`
  // everywhere the latter is set, rather than read fresh from state,
  // exactly so `switchToTabForField` (and the keyboard handler below) can
  // read the *current* tab through a ref without waiting on a render.
  const activeTabRef = useRef(activeTab)
  // Rework round 1, must-fix 1: every tab ever shown for this course stays
  // mounted from here on (hidden, not unmounted) — seeded with whichever
  // tab is showing first, the same "General unless the address says
  // otherwise" reasoning `activeTab` itself already uses. Reset to just
  // the incoming tab whenever `courseId` changes (the data-loading effect,
  // below) — otherwise a tab visited on one course would wrongly start
  // "already visited," and therefore mounted and fetching, the moment a
  // different course loaded into this same, reused component instance.
  const [visitedTabs, setVisitedTabs] = useState<Set<CourseEditorTab>>(
    () => new Set([tab ?? 'general'])
  )
  useEffect(() => {
    const next = tab ?? 'general'
    activeTabRef.current = next
    setActiveTab(next)
    setVisitedTabs((current) =>
      current.has(next) ? current : new Set(current).add(next)
    )
  }, [tab])
  // Rework round 1, must-fix 6: the WAI-ARIA tabs keyboard interaction —
  // roving `tabIndex` (`course-editor-tab`'s own `tabIndex` prop, below)
  // plus Left/Right/Home/End moving *and activating* selection (automatic
  // activation, the same model a native `<select>` gives arrow keys) —
  // needs to move DOM focus itself, not only React state, so each tab
  // button's own element is kept here through a ref callback.
  const tabButtonRefs = useRef<Map<CourseEditorTab, HTMLButtonElement>>(
    new Map()
  )
  const goToTab = useCallback(
    (next: CourseEditorTab) => {
      activeTabRef.current = next
      setActiveTab(next)
      setVisitedTabs((current) =>
        current.has(next) ? current : new Set(current).add(next)
      )
      onNavigateTab?.(next)
      // Rework round 1, must-fix 6: also runs for a save-refusal's own
      // auto-switch (`switchToTabForField`, below) — moving focus there is
      // what makes that switch not silent; harmless on an ordinary click,
      // which already put focus on this same button.
      tabButtonRefs.current.get(next)?.focus()
    },
    [onNavigateTab]
  )
  const [form, setForm] = useState<FormState>(blankForm())
  // WEB-16: the form's own last agreed-with-the-server state — set
  // alongside `form` in the same three places `form` is ever set *from* a
  // real record rather than an edit (a fresh blank form, a load, a save),
  // never on a field-by-field edit. `useFormDirty` compares this against
  // the live `form` below; see that hook's own module comment for why
  // "dirty" is a value comparison, not a keystroke count.
  const [baseline, setBaseline] = useState<FormState>(blankForm())
  // WEB-19: `components/CourseInstructions.tsx` manages its own text and
  // its own save, entirely outside `form`/`baseline` above — this is the
  // one piece of *its* dirtiness this page needs, folded into the same
  // `isDirty` the navigation guard already reads, since
  // `hooks/navigation-guard.tsx` only ever honours one registered guard at
  // a time (that component's own module comment).
  const [instructionsDirty, setInstructionsDirty] = useState(false)
  // Kept apart from `isDirty` below because the tab prompt has to act on
  // each half separately: "Save changes" saves the course form through
  // `courses.save` and the instructions through their own
  // `courseInstructions.save`, and either half may be clean while the
  // other is not (`saveDirtyWork`, below).
  const formDirty = useFormDirty(baseline, form)
  const isDirty = formDirty || instructionsDirty
  const { confirmDiscard } = useUnsavedChangesGuard(isDirty)
  const { confirm, choose } = useModal()
  const deleteCourse = useDeleteCourse(organizationId)
  // WEB-72/DATA-7 — the Danger zone's own busy/error state, separate from
  // this form's own `saveError` (below) — a delete is a different async
  // write than a save, the same split every other Danger zone in this
  // slice already holds between its own state and its screen's other ones.
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<ApiError | undefined>(
    undefined
  )
  // SRV-13 — the Discord deletion request in flight (the ref is what
  // `handleSave` reads), its refusal, and every job started here, so each
  // one's progress stays on screen after its row has gone.
  const [deletingFromDiscord, setDeletingFromDiscord] = useState(false)
  const deletingFromDiscordRef = useRef(false)
  const [discordDeleteError, setDiscordDeleteError] = useState<
    ApiError | undefined
  >(undefined)
  const [discordDeletions, setDiscordDeletions] = useState<
    {
      jobId: string
      target: 'category' | 'channel'
      label: string
      /** WEB-90. */
      addPlaceholder?: boolean
    }[]
  >([])
  // SRV-14 — those jobs that have finished; until then a sync would read what
  // is about to be deleted.
  const [settledDeletions, setSettledDeletions] = useState<Set<string>>(
    () => new Set()
  )
  // WEB-91 — tells the waiting sync too. A ref, so this stays stable.
  const removalSettledRef = useRef<(jobId: string, ok: boolean) => void>(
    () => {}
  )
  const handleDeletionSettled = useCallback(
    (jobId: string, succeeded: boolean) => {
      setSettledDeletions((current) => new Set(current).add(jobId))
      removalSettledRef.current(jobId, succeeded)
    },
    []
  )
  const deletionUnfinished = discordDeletions.some(
    (deletion) => !settledDeletions.has(deletion.jobId)
  )
  // A deletion whose answer never arrived: the row may or may not be gone, so
  // a save could write it back. Blocks saving until the course is reloaded.
  const [unconfirmedDeletion, setUnconfirmedDeletion] = useState<
    string | undefined
  >(undefined)
  const unconfirmedDeletionRef = useRef(false)
  // The handles `components/CourseInstructions.tsx` registers, so the tab
  // prompt's own Save/Discard can reach an unsaved instructions edit —
  // that section owns its text and its own save (its module comment), so
  // there is no other way in. `null` whenever the AI tab has never been
  // opened (the section is not mounted) or the course is brand new.
  const instructionsActionsRef = useRef<CourseInstructionsActions | null>(null)
  const handleRegisterInstructionsActions = useCallback(
    (actions: CourseInstructionsActions | null) => {
      instructionsActionsRef.current = actions
    },
    []
  )
  const [loading, setLoading] = useState(courseId !== undefined)
  // Finding 3 (WEB-7 rework): a failed `courses.get` used to clear `loading`
  // and fall through to the same form a real, empty course renders — fillable
  // and saveable straight over the top of the course that failed to load
  // (and `courses.save`'s update path deletes and reinserts, so that save
  // would have destroyed the stored categories, channels, instructions and
  // model settings). Kept apart from `error` below, which is the *save*
  // failure this form already renders inline, over a form that did load —
  // a load failure instead replaces the form entirely; see the render below.
  const [loadError, setLoadError] = useState<ApiError | undefined>(undefined)
  const [error, setError] = useState<ApiError | undefined>(undefined)
  // WEB-51 — a category name field only shows a same-course duplicate error
  // once it has actually been blurred (standard on-blur validation), or once
  // a save attempt has been made and refused client-side — either way, once
  // shown for a given category it stays re-validated on every further edit
  // to that field, rather than hiding again until the next blur.
  const [touchedCategoryKeys, setTouchedCategoryKeys] = useState<Set<string>>(
    () => new Set()
  )
  const [categorySaveAttempted, setCategorySaveAttempted] = useState(false)
  // WEB-51 — a save refused for a `field: 'category'` conflict
  // (PROJ-3/BOT-13, a duplicate against a *different* course this form could
  // not have known about locally), located back to the row it names so it
  // renders there too, not only in the generic `ErrorMessage` above. Cleared
  // the moment that row's own name is edited (`updateCategory`, below) — an
  // instructor trying something else has already moved past the refusal.
  const [categoryConflict, setCategoryConflict] = useState<
    { key: string; message: string } | undefined
  >(undefined)
  // WEB-51 — so a refusal (client-side duplicate or server conflict) can
  // move focus to the row it concerns; a `Map` rather than one ref each,
  // since the number of categories is dynamic (`addCategory`/`removeCategory`).
  const categoryInputRefs = useRef<Map<string, HTMLInputElement>>(new Map())
  // WEB-51 (rework round 1, must-fix 1) — the category row key waiting to
  // be focused, once its own input actually exists in the DOM. A refusal
  // that names a category on the Discord tab, reached while sitting on a
  // *different* tab that has never visited Discord before, calls
  // `switchToTabForField('categories')` and then needs focus — but that
  // tab's own panel is not mounted yet (this file's own module comment: a
  // panel only mounts once its tab has actually been visited), so an
  // immediate `categoryInputRefs.current.get(key)?.focus()` right there
  // finds nothing and silently does nothing. Recording the request here
  // and retrying in the effect just below, on every render, is what
  // survives the render that actually mounts the panel.
  const [categoryFocusRequest, setCategoryFocusRequest] = useState<
    string | undefined
  >(undefined)
  useEffect(() => {
    if (categoryFocusRequest === undefined) return
    const element = categoryInputRefs.current.get(categoryFocusRequest)
    if (!element) return
    element.focus()
    setCategoryFocusRequest(undefined)
  })
  const [saving, setSaving] = useState(false)
  // Review must-fix 1: true for the whole of the tab prompt's own "Save
  // changes" — `saving` alone leaves the `Save course` button live while
  // `saveDirtyWork` is awaiting the instructions half.
  const [switchSaving, setSwitchSaving] = useState(false)
  // True only for the one case that needs saying out loud: the prompt's
  // "Save changes" wrote the instructions and then the form was refused.
  const [halfSaved, setHalfSaved] = useState(false)
  // WEB-43: true for the stretch after a successful `handleSave` during
  // which the `Saved` confirmation is eligible to show beside the button —
  // set only on that success path (never on a refusal or a half-saved
  // outcome, below), and cleared by `savedTimeoutRef`'s own timer.
  // "Eligible" rather than "shows": the render below reads
  // `justSaved && !isDirty`, not `justSaved` alone (review round 1,
  // must-fix 2) — a save that leaves `isDirty` true (an Instructions edit
  // this particular save never touched, or a `courses.save` response that
  // does not exactly echo what was typed) must not claim `Saved` beside a
  // form that still has unsaved work, and an effect keyed on `isDirty`'s
  // own *transition* cannot catch that, because `isDirty` never transitions
  // in either case — it was already `true` before the save completed, and
  // still is after.
  const [justSaved, setJustSaved] = useState(false)
  const savedTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined
  )
  // Cleared on the way out so a save that outlives this component (an
  // unmount mid-request) never fires `setJustSaved` on a component that no
  // longer exists.
  useEffect(() => {
    return () => {
      if (savedTimeoutRef.current !== undefined)
        clearTimeout(savedTimeoutRef.current)
    }
  }, [])

  /**
   * Review must-fix 2 — the synchronous "this is a new course" reset used
   * to live entirely inside the data-loading `useEffect` below, keyed on
   * `[organizationId, courseId]`. An effect runs *after* React has already
   * committed the render it belongs to — on the very render where
   * `courseId` flips from one course to another (`pages/ProjectsPanel.tsx`
   * renders this component with no `key`, so a course switch never
   * remounts it), `visitedTabs` was still the *outgoing* course's set for
   * that whole render, and a tab visited there (Transcripts, say) mounted
   * `<TranscriptBrowser key={courseId}>` fresh, under the *incoming*
   * course's id, before this effect ever ran to reset it — and child
   * effects run before parent effects, so that fresh instance's own
   * mount-time reads (`transcripts.read`, ADMIN-2 audited) had already
   * dispatched by the time the reset landed and unmounted it one render
   * later. The result: an audited access-log row for a course whose
   * Transcripts tab a caller never actually opened, reachable by Back/
   * Forward between two course-editor routes while sitting on that tab.
   *
   * Performed here, during render, rather than in an effect — React's own
   * documented "adjusting state when a prop changes" pattern
   * (react.dev): calling a state setter while rendering makes React
   * discard this render's own output and immediately re-render with the
   * new state already applied, before any child (including
   * `TranscriptBrowser`) ever mounts against a `courseId` this component's
   * own `visitedTabs` has not caught up to yet. `resetForCourseIdRef`
   * guards this to run exactly once per genuine `courseId` change, not on
   * every render.
   */
  const resetForCourseIdRef = useRef(courseId)
  // Counts the courses shown, so leaving a course and coming back to it is
  // told apart from having stayed.
  const visitRef = useRef(0)
  if (resetForCourseIdRef.current !== courseId) {
    resetForCourseIdRef.current = courseId
    visitRef.current += 1
    const initialTab = tab ?? 'general'
    activeTabRef.current = initialTab
    setActiveTab(initialTab)
    setVisitedTabs(new Set([initialTab]))
    // WEB-43 (review round 1, note): a `Saved` earned on one course must
    // not still be showing, for the rest of its timer, beside a
    // completely different course that was never saved.
    setJustSaved(false)
    if (savedTimeoutRef.current !== undefined) {
      clearTimeout(savedTimeoutRef.current)
      savedTimeoutRef.current = undefined
    }
    // WEB-51 — the same "a previous course's own state must not carry
    // over" reasoning as `visitedTabs`/`justSaved`, above.
    setTouchedCategoryKeys(new Set())
    setCategorySaveAttempted(false)
    setCategoryConflict(undefined)
    // Likewise a previous course's save or deletion, in flight or refused.
    setSaving(false)
    setSwitchSaving(false)
    setHalfSaved(false)
    setError(undefined)
    setDeleting(false)
    setDeleteError(undefined)
    // SRV-13 — likewise, a previous course's deletions.
    setDiscordDeletions([])
    setDiscordDeleteError(undefined)
    setUnconfirmedDeletion(undefined)
    unconfirmedDeletionRef.current = false
    setDeletingFromDiscord(false)
    deletingFromDiscordRef.current = false
    // The instructions editor is remounted by the switch, edits and all.
    setInstructionsDirty(false)
  }

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])
  /**
   * Whether the course this render is for is still the one on screen. Asked
   * after every `await`: a slow answer about one course must not change the
   * form of the next, or take the person back to the one they left.
   */
  const visit = visitRef.current
  const isCurrentVisit = () => mountedRef.current && visitRef.current === visit

  /**
   * Shows `Saved` beside the button, then clears it after `savedClearAfterMs`
   * — restarting the timer rather than stacking a second one, in the
   * (test-only, `savedClearAfterMs={0}`) case where a save could land twice
   * before the first timer fires.
   */
  const showSavedConfirmation = useCallback(() => {
    setJustSaved(true)
    if (savedTimeoutRef.current !== undefined)
      clearTimeout(savedTimeoutRef.current)
    savedTimeoutRef.current = setTimeout(() => {
      setJustSaved(false)
      savedTimeoutRef.current = undefined
    }, savedClearAfterMs)
  }, [savedClearAfterMs])
  // TEN-9 — every binding this organization has ever held (active or
  // removed, `discordServers.list`'s own shape), fetched once per
  // organization. Only the active ones (`activeBindings`, below) decide
  // whether the server selector *offers a choice* — "one binding is not a
  // choice worth making anybody make" (this slice's own brief) — so a
  // removed binding never offers itself as a choice, but is still fetched
  // rather than narrowed server-side, matching `pages/Shell.tsx`'s own
  // `listDiscordServers` read.
  const [discordBindings, setDiscordBindings] = useState<
    DiscordServerBindingSummary[]
  >([])
  // WEB-80 — whether `discordBindings` can be believed yet. `[]` means "none
  // connected" only once this is `'ready'`; while `'loading'` or after a
  // `'failed'` read it means "unknown", and nothing below may claim a server
  // is missing, removed or unconnected on that basis.
  const [bindingsStatus, setBindingsStatus] = useState<
    'loading' | 'ready' | 'failed'
  >('loading')
  const bindingsReady = bindingsStatus === 'ready'
  const activeBindings = discordBindings.filter(isActiveDiscordBinding)
  // WEB-80 — the selector is always shown (it used to be offered only for
  // 2+ active bindings or a course already naming a server). A course whose
  // own `discordServerId` names a binding that has since been removed still
  // gets an explicit, disabled "no longer active" option below, so a stale
  // assignment reads as exactly that and can be re-pointed or cleared.
  //
  // Which choice the selector *displays*:
  //  - Discord off (TEN-11)           -> "No Discord"
  //  - a server id stored             -> that server (active or stale)
  //  - null with exactly one active   -> that binding: TEN-9's fallback, so
  //    an existing course keeps reading as using the server it always used
  //  - null otherwise                 -> the disabled "Choose a server…"
  //    placeholder (legacy and undecidable)
  // `selectedServerId` is `undefined` for the first and last of those, and
  // is what every other Discord setting waits for.
  const resolveServerId = (state: {
    discordEnabled: boolean
    discordServerId: string | null
  }): string | undefined => {
    if (!state.discordEnabled) return undefined
    if (state.discordServerId !== null) return state.discordServerId
    // The single-binding fallback needs the list. While it loads the
    // answer is unknown, so nothing is chosen yet; if it failed to load,
    // trust the server-side fallback (TEN-9) rather than lock the course.
    if (bindingsStatus === 'failed') return 'unknown'
    return bindingsReady && activeBindings.length === 1
      ? activeBindings[0]?.serverId
      : undefined
  }
  const selectedServerId = resolveServerId(form)
  const serverChosen = selectedServerId !== undefined
  // The scaffold button and its copy follow what is *saved* (the baseline),
  // not unsaved edits: the job runs against the stored course.
  const savedServerId = resolveServerId(baseline)
  const serverEditedSinceSave =
    form.discordEnabled !== baseline.discordEnabled ||
    form.discordServerId !== baseline.discordServerId
  // The one connected server the saved course uses, when that can be told.
  const savedServer = activeBindings.find(
    (binding) => binding.serverId === savedServerId
  )
  const savedServerName = savedServer?.serverName
  const showServerPlaceholder =
    form.discordEnabled &&
    form.discordServerId === null &&
    !(bindingsReady && activeBindings.length === 1)
  // The course's own id, when it is not one of `activeBindings` — a stale
  // reference the `<select>` below still has to show *as* an option (not
  // silently fall back to showing nothing selected, which would look
  // identical to "cleared" while the form still carries the stale value).
  const staleServerId =
    bindingsReady &&
    form.discordEnabled &&
    form.discordServerId !== null &&
    !activeBindings.some((binding) => binding.serverId === form.discordServerId)
      ? form.discordServerId
      : undefined

  // SRV-17/WEB-87 — a saved role change no sync has applied yet. The server's
  // to decide, so it is taken only from a course just read or saved.
  const [roleChanges, setRoleChanges] = useState<
    ReturnType<typeof pendingRoleChanges>
  >([])

  // SRV-19/WEB-88 — what the status line judges a renamed role by.
  const [courseReread, setCourseReread] = useState<CourseAfterSync>(undefined)

  /**
   * After a sync, or a job that may have renamed a role, the course is read
   * again rather than trust the job's answer, which a save made since may have
   * overtaken: its waiting role changes (SRV-17), its role names (SRV-19) and
   * the permissions a sync stored (SRV-18).
   */
  const rereadCourse = () => {
    if (courseId === undefined) return
    const agreed = baseline
    getCourse(organizationId, courseId).then(
      (course) => {
        if (!isCurrentVisit()) return
        setCourseReread(course)
        setRoleChanges(pendingRoleChanges(course))
        setForm((current) =>
          withRoleNames(
            withRecordedPermissions(current, course),
            agreed,
            course
          )
        )
        setBaseline((current) =>
          withRoleNames(
            withRecordedPermissions(current, course),
            agreed,
            course
          )
        )
      },
      // The form stays as it was; reloading the page reads it again.
      () => {
        if (isCurrentVisit()) setCourseReread('failed')
      }
    )
  }

  // SRV-14/WEB-84
  const sync = useDiscordSync<EditableCategory[]>({
    organizationId,
    courseId,
    // A save or deletion in flight replaces `form`; merge after it.
    holdResult:
      loading ||
      saving ||
      switchSaving ||
      deletingFromDiscord ||
      unconfirmedDeletion !== undefined,
    onFailed: rereadCourse,
    apply: (result, asked) => {
      setCourseReread(undefined)
      rereadCourse()
      const merge = (categories: EditableCategory[]) =>
        mergeDiscordStructure(categories, asked, foundInDiscord(result), newKey)
      // Another server's channels must not be listed for this one.
      if (
        resolveServerId(form) !== result.guildId ||
        resolveServerId(baseline) !== result.guildId
      ) {
        return {
          addedCategories: 0,
          addedChannels: 0,
          skipped: false,
          notListed: [],
          serverChanged: true,
        }
      }
      setForm((current) => ({
        ...current,
        categories: merge(current.categories).categories,
      }))
      const { addedCategories, addedChannels, skipped } = merge(form.categories)
      return {
        addedCategories,
        addedChannels,
        skipped,
        // `?? []` for a worker not yet restarted on this version.
        notListed: result.notListed ?? [],
        serverChanged: false,
      }
    },
    pollIntervalMs: syncPollIntervalMs,
    stillQueuedHintAfterMs: 8_000,
  })

  // WEB-91 — every sync goes through this, which asks first.
  const removals = useSyncWithRemovals<EditableCategory[]>({
    organizationId,
    courseId,
    isCurrentVisit,
    savedRows: baseline.categories,
    startSync: sync.start,
    onQueued: (queued) => {
      // Their status lines report back from the Discord tab, so mount it.
      setVisitedTabs((current) => new Set(current).add('discord'))
      setDiscordDeletions((current) => [
        ...current,
        ...queued.map(({ jobId, categoryName, channelName }) =>
          channelName === undefined
            ? {
                jobId,
                target: 'category' as const,
                label: `the category “${categoryName}”`,
              }
            : {
                jobId,
                target: 'channel' as const,
                label: `the channel “${channelName}” in “${categoryName}”`,
              }
        ),
      ])
    },
  })
  removalSettledRef.current = removals.settled

  useEffect(() => {
    let stale = false
    setBindingsStatus('loading')
    listDiscordServers(organizationId).then(
      (bindings) => {
        if (stale) return
        setDiscordBindings(bindings)
        setBindingsStatus('ready')
      },
      () => {
        if (!stale) setBindingsStatus('failed')
        // Best-effort: a failed lookup is reported beside the selector
        // (`bindingsStatus === 'failed'`) rather than treated as "no server
        // connected". The course keeps saving as it always has (TEN-9's own
        // requirement), and a genuinely ambiguous course still gets refused
        // server-side, with the reason surfaced through this form's ordinary
        // `ErrorMessage` (`handleSave`'s own catch).
      }
    )
    return () => {
      stale = true
    }
  }, [organizationId])

  useEffect(() => {
    // Finding 8 (WEB-7 rework): guards against an out-of-order response —
    // if `courseId` changes again before this fetch resolves, the response
    // that lands is stale and must not overwrite what the current props
    // asked for.
    //
    // Review must-fix 2 — the synchronous "this is a new course" reset
    // (`visitedTabs`, `activeTab`, `justSaved`, the WEB-51 category-touched
    // state) no longer lives here; it runs during render instead
    // (`resetForCourseIdRef`, above this component's own return), so no
    // child ever mounts against a `courseId` this component's own
    // `visitedTabs` has not caught up to yet. This effect is left with
    // only the async fetch itself.
    let stale = false
    if (courseId === undefined) {
      const blank = blankForm()
      setForm(blank)
      setBaseline(blank)
      setLoadError(undefined)
      setLoading(false)
      setAiApprovedAt(undefined)
      setRoleChanges([])
      return
    }
    setLoading(true)
    setLoadError(undefined)
    // Back at a course with a save or deletion unfinished: read it afterwards.
    const pendingWrite = pendingCourseWrite(organizationId, courseId)
    const reading = pendingWrite
      ? pendingWrite.then(() => getCourse(organizationId, courseId))
      : getCourse(organizationId, courseId)
    reading.then(
      (course) => {
        if (stale) return
        const loaded = formFromCourse(course)
        setForm(loaded)
        setBaseline(loaded)
        setAiApprovedAt(course.aiApprovedAt)
        setRoleChanges(pendingRoleChanges(course))
        setLoading(false)
      },
      (caught: unknown) => {
        if (stale) return
        setLoading(false)
        if (caught instanceof ApiError) setLoadError(caught)
        else throw caught
      }
    )
    return () => {
      stale = true
    }
  }, [organizationId, courseId])

  // WEB-35/WEB-16: switches to the tab a refused field lives on, if it is
  // not already the one showing — shared by `handleSave`'s own
  // client-side `maxRequestsPerDay` refusal and its server-refused catch,
  // below, so both refusal paths land the instructor on a tab where
  // `fieldErrorProp`'s inline message is actually visible, not only the
  // top-level `ErrorMessage`. Reads `activeTabRef.current`, not `activeTab`
  // (rework round 1, must-fix 3) — this runs from inside `handleSave`,
  // after an `await` on the server round trip, so a plain closure over
  // `activeTab` would compare against whatever tab was active when the
  // save *started*, not the one showing once the refusal actually lands.
  const switchToTabForField = useCallback(
    (fieldName: string | number | undefined) => {
      const targetTab =
        typeof fieldName === 'string' ? FIELD_TABS[fieldName] : undefined
      // Idempotent: a field already on the tab showing must not push a
      // redundant, identical history entry.
      if (targetTab && targetTab !== activeTabRef.current) goToTab(targetTab)
    },
    [goToTab]
  )

  /**
   * Saves the course form. Resolves with the form as saved when the save
   * landed and `undefined` when it was refused (client-side or by the server) — the
   * refusal is rendered inline either way, but a caller that saves on the
   * way somewhere else (`goToTabGuarded`, below) needs to know not to go.
   * Also `undefined`, with nothing shown, once another course is on screen.
   */
  const handleSave = async (): Promise<FormState | undefined> => {
    if (!isCurrentVisit()) return undefined
    // SRV-13 — a save now could write back the row being deleted.
    if (deletingFromDiscordRef.current || unconfirmedDeletionRef.current) {
      return undefined
    }
    setError(undefined)
    setHalfSaved(false)
    // WEB-51 (rework round 1, must-fix 2) — a category conflict from a
    // *previous* refusal is stale the moment a new save is attempted: this
    // save might refuse for an entirely different reason (a role collision,
    // say), and without this, row A would still show the old category
    // message even though nothing about this attempt's own refusal
    // concerns it.
    setCategoryConflict(undefined)
    const maxRequestsPerDay = parseMaxRequestsPerDay(form.maxRequestsPerDay)
    if (!maxRequestsPerDay.ok) {
      // Finding 2 (WEB-7 rework): refuse client-side rather than ever
      // sending a `NaN` — `JSON.stringify(NaN)` is `null`, which
      // `courses.save` reads as "clear the stored cap," silently, on a
      // typo. Rendered through the same `ErrorMessage` a server-side
      // validation failure uses, so the instructor is told, not obeyed.
      setError(
        new ApiError(400, {
          error: 'action_input_invalid',
          issues: [
            {
              path: ['maxRequestsPerDay'],
              message:
                'Enter a whole number greater than zero, or leave it blank to use the platform default.',
            },
          ],
        })
      )
      switchToTabForField('maxRequestsPerDay')
      return undefined
    }
    // WEB-51 — a same-course category duplicate refuses client-side, the
    // same way `maxRequestsPerDay` does just above: the server would refuse
    // it too (PROJ-3/BOT-13), but there is no reason to round-trip for a
    // check this form can already do against its own `form.categories`.
    // `categorySaveAttempted` makes every duplicate row show its error even
    // if it was never individually blurred, and focus goes to the first one
    // in list order — a refusal that does not say where is not a refusal an
    // instructor can act on.
    const categoryDuplicates = findCategoryDuplicates(form.categories)
    if (categoryDuplicates.size > 0) {
      setCategorySaveAttempted(true)
      const firstDuplicate = form.categories.find((category) =>
        categoryDuplicates.has(category.key)
      )
      if (firstDuplicate) {
        switchToTabForField('categories')
        setCategoryFocusRequest(firstDuplicate.key)
      }
      return undefined
    }
    setSaving(true)
    try {
      const categories: SaveCourseCategoryInput[] = form.categories.map(
        (category) => ({
          name: category.name,
          // SRV-18 — the server keeps these for a row it already has.
          ...(category.permissions
            ? { permissions: category.permissions }
            : {}),
          channels: category.channels.map((channel) => ({
            name: channel.name,
            adminsOnly: channel.adminsOnly,
            // Said either way: the server reads an omitted flag as an older
            // client's (SRV-16).
            private: channel.private === true,
            ...(currentPermissions(channel)
              ? { permissions: currentPermissions(channel)! }
              : {}),
          })),
        })
      )
      const input: SaveCourseInput = {
        ...(courseId !== undefined ? { id: courseId } : {}),
        projectId: project.id,
        title: form.title,
        enabled: form.enabled,
        // PROJ-7: a role name is optional — a blank field means this
        // course does not route on that role at all, not a role literally
        // named "" (`routing.ts`/`repos/courses.ts` both treat absent and
        // present-but-empty very differently, so this form never lets
        // "" reach either). Normalised the same way `model`, just below,
        // already normalises a blank string to `null`.
        adminsRole:
          form.adminsRole.trim() === '' ? null : form.adminsRole.trim(),
        studentsRole:
          form.studentsRole.trim() === '' ? null : form.studentsRole.trim(),
        // Every optional field below is sent explicitly — `null` when the
        // input is empty, the value otherwise — per this module's own
        // comment on why this form never relies on "omitted." `promptId`
        // and `vectorStoreId` are two deliberate exceptions (MDL-8,
        // WEB-18): this form has no control that can change either any
        // more, so neither is ever sent at all
        // — `courses.save`'s own "omitted preserves what is stored" rule
        // is exactly what keeps a course that already has one answered
        // through it, unchanged, save after save. `instructions` is not a
        // field of `SaveCourseInput` at all any more (WEB-19) —
        // `components/CourseInstructions.tsx` saves it through
        // `courseInstructions.save` instead.
        model: form.model.trim() === '' ? null : form.model.trim(),
        maxRequestsPerDay: maxRequestsPerDay.value,
        // ENRL-13/ENRL-14 — sent explicitly, like `enabled` above: this
        // form manages both checkboxes directly, so there is no "omitted"
        // case for it to rely on.
        selfEnrolFromDiscord: form.selfEnrolFromDiscord,
        answerUnenrolled: form.answerUnenrolled,
        // TEN-9/TEN-11 — sent only when changed from what was loaded, so a
        // legacy course with a null server that is saved untouched stays
        // null (and keeps TEN-9's single-binding fallback) rather than being
        // pinned to whichever server the selector happened to display. A
        // brand-new course always sends `discordEnabled`: the API default
        // is `true`, but this form's new-course default is "No Discord".
        ...(courseId === undefined ||
        form.discordEnabled !== baseline.discordEnabled
          ? { discordEnabled: form.discordEnabled }
          : {}),
        ...(form.discordServerId !== baseline.discordServerId
          ? { discordServerId: form.discordServerId }
          : {}),
        categories,
      }
      // SRV-21 — worked out as the save is sent, so discarded edits and
      // refused saves neither lose a removal nor invent one.
      const removed = removedRows(baseline.categories, form.categories)
      if (removed.length > 0) input.removed = removed
      const request = saveCourse(organizationId, input)
      if (courseId !== undefined) {
        trackCourseWrite(organizationId, courseId, request)
      }
      const saved = await request
      if (!isCurrentVisit()) return undefined
      const savedForm = formFromCourse(saved)
      setForm(savedForm)
      setRoleChanges(pendingRoleChanges(saved))
      // WEB-16: a successful save clears the dirty state — the form now
      // agrees with the server again, the same reason `setForm` above is
      // set from `saved` rather than left as whatever was typed.
      setBaseline(savedForm)
      // WEB-43: shown only here, on the one path where the form itself
      // actually saved — never from the catch below, and never for
      // `saveDirtyWork`'s half-saved outcome, which sets `halfSaved`
      // instead of reaching this line at all.
      showSavedConfirmation()
      sync.clearOutcome()
      onSaved(saved)
      // WEB-51 (rework round 1, must-fix 5) — a successful save clears the
      // "a save was attempted" flag too, the same "the form now agrees with
      // the server again" reasoning `setForm`/`setBaseline` just above
      // already apply: `savedForm`'s own categories carry fresh keys
      // (`formFromCourse`'s own `newKey()`), so `touchedCategoryKeys` and
      // `categoryConflict` are already harmless dangling references at this
      // point, but `categorySaveAttempted` is a plain boolean with nothing
      // to key it back to any particular category — left `true`, it would
      // keep showing a duplicate error on a brand-new row added *after*
      // this save, one that was never itself part of a refused attempt.
      setCategorySaveAttempted(false)
      return savedForm
    } catch (caught) {
      if (caught instanceof ApiError) {
        if (!isCurrentVisit()) return undefined
        setError(caught)
        // WEB-35/WEB-16: switches to the first *mapped* issue's own tab,
        // not merely the first issue (rework round 1, must-fix 5) — a
        // refusal whose first issue names a field this form does not
        // render at all (`projectId`, `enabled`) while a later one names
        // `title` used to leave the switch never firing, stranding the
        // inline message `fieldErrorProp` renders on whichever tab
        // happened to be showing. Otherwise the top `ErrorMessage` would
        // be the only sign anything was refused at all, on a tab with
        // nothing else wrong with it.
        const mappedIssue = caught.body.issues?.find(
          (issue) =>
            typeof issue.path[0] === 'string' && issue.path[0] in FIELD_TABS
        )
        switchToTabForField(mappedIssue?.path[0])
        // WEB-51 — a `field: 'category'` conflict (PROJ-3/BOT-13's own
        // `CourseNameConflict` shape, `packages/db/src/repos/courses.ts`) is
        // a duplicate against a *different* course, which this form's own
        // same-course check above cannot catch — located back to the row it
        // names by comparing normalized names (BOT-13's own case/whitespace-
        // insensitive matching), so it renders inline there, is announced,
        // and takes focus, on top of the generic `ErrorMessage` this `error`
        // state already renders. Falls back to that generic rendering alone
        // when the conflict names no field, or names `category` with a
        // `name` that matches no row here — this form never sent a category
        // the server did not just see, so that would be a bug elsewhere, not
        // something to guess at here.
        const conflict = caught.body.conflict as
          | {
              field?: string
              name?: string
              message?: string
            }
          | undefined
        if (
          conflict?.field === 'category' &&
          conflict.name !== undefined &&
          conflict.message !== undefined
        ) {
          const normalizedConflictName = normalizeCategoryName(conflict.name)
          const matchedCategory = form.categories.find(
            (category) =>
              normalizeCategoryName(category.name) === normalizedConflictName
          )
          if (matchedCategory) {
            setCategoryConflict({
              key: matchedCategory.key,
              message: conflict.message,
            })
            switchToTabForField('categories')
            setCategoryFocusRequest(matchedCategory.key)
          }
        }
      } else throw caught
      return undefined
    } finally {
      if (isCurrentVisit()) setSaving(false)
    }
  }

  /** WEB-89 — what saving the form now should ask, if anything. */
  const questionForSave = (): SyncQuestion | undefined => {
    if (courseId === undefined) return undefined
    // A form `handleSave` will refuse says so instead of asking.
    if (
      !parseMaxRequestsPerDay(form.maxRequestsPerDay).ok ||
      findCategoryDuplicates(form.categories).size > 0
    ) {
      return undefined
    }
    const after = resolveServerId(form)
    return syncQuestion(baseline, form, {
      serverBefore: resolveServerId(baseline),
      serverAfter: activeBindings.find((binding) => binding.serverId === after)
        ?.serverId,
      syncBlocked:
        sync.running ||
        removals.busy ||
        removals.unanswered ||
        deleting ||
        deletionUnfinished ||
        unconfirmedDeletionRef.current,
      waiting: Object.fromEntries(
        roleChanges.map((change) => [change.role, change.names])
      ),
    })
  }

  // WEB-89 — true while the question is open, so it is not asked twice.
  const askingRef = useRef(false)

  /** WEB-89 — asks it, with the same three-answer dialog the tabs use. */
  const askToSync = async ({
    renamed,
    roleMoved,
  }: SyncQuestion): Promise<'sync' | 'save' | 'cancel'> => {
    askingRef.current = true
    try {
      const choice = await choose({
        title: 'Sync with Discord too?',
        description: [
          'Some of these changes may not be in Discord yet.',
          ...(renamed
            ? [
                'A renamed category or channel is created under its new name, and any with the old name stays in Discord.',
              ]
            : []),
          ...(roleMoved
            ? [
                'In categories that keep their names, any access the old role has moves to the new one.',
              ]
            : []),
        ].join(' '),
        confirmLabel: 'Save and sync',
        altLabel: 'Save only',
        cancelLabel: 'Cancel',
        // A sync has no undo, so starting one takes a second, deliberate act.
        guarded: true,
      })
      if (choice === 'cancel') return 'cancel'
      return choice === 'confirm' ? 'sync' : 'save'
    } finally {
      askingRef.current = false
    }
  }

  /** WEB-89 — the `Save course` button. */
  const saveFromButton = async () => {
    if (askingRef.current) return
    const question = questionForSave()
    // Nothing to ask: save at once, as before.
    if (!question) {
      await handleSave()
      return
    }
    const answer = await askToSync(question)
    if (answer === 'cancel' || !isCurrentVisit()) return
    // The form may have changed while the dialog was open.
    const now = latestRef.current
    if (now.saving || now.switchSaving) return
    const saved = await now.handleSave()
    if (saved && answer === 'sync' && !now.syncRunning) {
      await now.startSync(saved.categories)
    }
  }

  /**
   * Saves whatever is actually unsaved, and reports whether all of it
   * landed. Instructions first, then the course form: each is its own
   * action with its own failure (`components/CourseInstructions.tsx`'s own
   * module comment on why they were never folded into one call), and a
   * half that is already clean is not re-sent.
   *
   * Review must-fix 4: an instructions edit this page cannot reach is a
   * failure, not a success. `instructionsActionsRef` is `null` only when
   * that section is not mounted, which cannot happen while
   * `instructionsDirty` is true (a tab, once visited, stays mounted — this
   * file's own module comment) — but "cannot happen" is an invariant
   * nothing here asserts, and reading `undefined` as "saved" would move
   * the tab while the edit sat unsaved and unreachable. Refusing is the
   * answer that stays true if the mounting rule ever changes.
   */
  const saveDirtyWork = async (): Promise<{ form?: FormState } | undefined> => {
    let instructionsWritten = false
    if (instructionsDirty) {
      const actions = instructionsActionsRef.current
      if (!actions) return undefined
      if (!(await actions.save())) return undefined
      instructionsWritten = true
    }
    if (formDirty) {
      const savedForm = await handleSave()
      if (!isCurrentVisit()) return undefined
      // The two halves are two requests, not one transaction (review
      // note): the instructions are already stored and no later "Discard"
      // can take them back, so a refusal of the *form* half says so
      // rather than leaving someone to assume nothing was written.
      setHalfSaved(!savedForm && instructionsWritten)
      return savedForm && { form: savedForm }
    }
    return {}
  }

  // WEB-89 — this render's versions, for a save that resumes after a dialog.
  const latest = {
    handleSave,
    saveDirtyWork,
    questionForSave,
    formDirty,
    saving,
    switchSaving,
    syncRunning: sync.running,
    startSync: removals.start,
  }
  const latestRef = useRef(latest)
  latestRef.current = latest

  /** Throws away every unsaved edit on this screen, both halves. */
  const discardDirtyWork = () => {
    setForm(baseline)
    setError(undefined)
    // Round 2, finding 4: cleared with the refusal it explains. Left
    // behind, "your instructions were saved before this was refused"
    // stayed on screen after a later discard, with no refusal in sight.
    setHalfSaved(false)
    sync.clearOutcome()
    instructionsActionsRef.current?.discard()
  }

  /**
   * A tab switch a person actually asked for (a click, or the arrow keys),
   * as opposed to the ones this component makes on its own.
   *
   * WEB-35's own five tabs (General/AI/Discord/Roster/People) share one
   * form and one `Save course` button, so an edit made on one is never
   * *lost* by looking at another — Usage and Transcripts (WEB-63/WEB-64)
   * hold no editable form state at all, so this guard has nothing to ask
   * about on either. "I changed something and then wandered off" is
   * exactly how an edit ends up abandoned, so leaving a *form* tab with
   * unsaved settings asks first. Three
   * answers, not the usual two: save them and carry on, discard them and
   * carry on, or stay on this tab (Cancel, and `Escape`) — a plain
   * confirm would have to fold "discard" and "stay here" together, and
   * either answer is wrong for half the people who meant the other.
   *
   * **A refused save lands wherever the refusal can be read** (WEB-38) —
   * never as a consequence of the click. `switchToTabForField`, not this
   * function, decides: a refusal naming a field goes to that field's own
   * tab so the inline message is visible (WEB-16), which may or may not be
   * the tab that was clicked (`model` and `maxRequestsPerDay` both live on
   * AI, so a refusal naming either lands on AI whether or not AI is where
   * the click was headed); a refusal naming no field this form renders
   * leaves the person exactly where they were. Either way the edit is
   * still unsaved and still theirs to deal with, and the prompt itself
   * never carries them onward. Review round 1 found this comment claiming
   * "stays on the tab they were on"; round 2 found the replacement
   * ("never reaches the tab that was clicked") false in the other
   * direction. This is the narrow true statement.
   *
   * Review must-fix 1: while a save is in flight — this one's, or the
   * `Save course` button's — a tab click is ignored rather than opening a
   * second prompt over a `baseline` that has not moved yet. Clicking Save
   * course and then a tab used to fire a second, concurrent
   * `courses.save`, both racing to set `form`, `baseline` and `onSaved`.
   */
  const goToTabGuarded = async (next: CourseEditorTab) => {
    if (next === activeTabRef.current) return
    // Round 2, finding 5: the instructions section's *own* Save counts as
    // a save in flight too. Without it the prompt opened, "Save changes"
    // hit that section's own in-flight guard, and the whole thing closed
    // having done nothing and said nothing — no duplicate request, but a
    // silent dead end. Not opening the prompt at all is the honest
    // version of "a save is already running."
    if (saving || switchSaving || deletingFromDiscordRef.current) return
    if (askingRef.current) return
    if (instructionsActionsRef.current?.isSaving()) return
    // WEB-89 — rows a sync brought are reviewed on the Discord tab, so going
    // there with nothing else unsaved loses nothing and asks nothing. A save
    // or discard asked for on the way would take away what there is to see.
    const onlySyncedRows =
      next === 'discord' &&
      !instructionsDirty &&
      JSON.stringify(baseline) ===
        JSON.stringify({
          ...form,
          categories: withoutSyncedRows(form.categories),
        })
    if (!isDirty || onlySyncedRows) {
      goToTab(next)
      return
    }
    const choice = await choose({
      title: 'Save your changes?',
      description:
        'You have changed settings that are not saved yet. Save them, discard them, or stay on this tab.',
      confirmLabel: 'Save changes',
      altLabel: 'Discard changes',
      cancelLabel: 'Cancel',
    })
    if (choice === 'cancel' || !isCurrentVisit()) return
    if (choice === 'confirm') {
      // WEB-89 — asked before anything is written, so cancelling leaves the
      // instructions unsaved too.
      let syncToo = false
      const question = latestRef.current.formDirty
        ? latestRef.current.questionForSave()
        : undefined
      if (question) {
        const answer = await askToSync(question)
        if (answer === 'cancel' || !isCurrentVisit()) return
        syncToo = answer === 'sync'
      }
      const now = latestRef.current
      // `switchSaving` covers the whole of `saveDirtyWork`, including the
      // stretch where it is awaiting the *instructions* save and the
      // form's own `saving` is still false — without it the `Save course`
      // button stayed live through that window (must-fix 1's own mirror).
      setSwitchSaving(true)
      let saved: { form?: FormState } | undefined
      try {
        saved = await now.saveDirtyWork()
      } finally {
        if (isCurrentVisit()) setSwitchSaving(false)
      }
      if (!saved || !isCurrentVisit()) return
      goToTab(next)
      // Its progress and outcome wait on the Discord tab, which stays mounted.
      if (syncToo && saved.form && !now.syncRunning) {
        await now.startSync(saved.form.categories)
      }
      return
    }
    discardDirtyWork()
    goToTab(next)
  }

  // Rework round 1, must-fix 6: Left/Right cycle with wraparound (the
  // WAI-ARIA "tabs (automatic activation)" pattern), Home/End jump to the
  // first/last tab — attached to the `tablist` itself so focus anywhere in
  // the row reaches it, not to each individual `tab` button.
  const handleTabListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const ids = COURSE_EDITOR_TAB_IDS
    const currentIndex = ids.indexOf(activeTabRef.current)
    let nextIndex: number
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = (currentIndex + 1) % ids.length
        break
      case 'ArrowLeft':
        nextIndex = (currentIndex - 1 + ids.length) % ids.length
        break
      case 'Home':
        nextIndex = 0
        break
      case 'End':
        nextIndex = ids.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    void goToTabGuarded(ids[nextIndex]!)
  }

  const updateCategory = (key: string, name: string) => {
    setForm((current) => ({
      ...current,
      categories: current.categories.map((category) =>
        category.key === key ? { ...category, name } : category
      ),
    }))
    // WEB-51: a server-refused category conflict is stale the moment its own
    // row is edited — the instructor is trying something else now, and the
    // client-side duplicate check (recomputed every render from `form`) is
    // what takes over from here.
    setCategoryConflict((current) =>
      current?.key === key ? undefined : current
    )
  }
  // WEB-51 — marks a category name field as "visited" the first time it
  // loses focus, so `categoryDuplicates` (below) starts showing a duplicate
  // error for it; a field never blurred yet, with a save never attempted
  // either, stays quiet rather than judging an edit still in progress.
  const handleCategoryNameBlur = (key: string) => {
    setTouchedCategoryKeys((current) =>
      current.has(key) ? current : new Set(current).add(key)
    )
  }
  const addCategory = () => {
    setForm((current) => ({
      ...current,
      categories: [...current.categories, emptyCategory()],
    }))
  }
  /**
   * WEB-83 — asks how a row should be removed. `'bloombot'` is the ordinary
   * removal, applied by the next Save; `'discord'` has been confirmed twice
   * and happens now; `'cancel'` changes nothing.
   */
  const askRemoval = async (options: {
    title: string
    /** Said in the ordinary confirmation and the three-way question alike. */
    note: string
    stored: StoredRow | undefined
    finalDescription: (serverLabel: string) => string
    /** WEB-90: the category that deleting this from Discord would empty. */
    emptiedCategory?: string | undefined
  }): Promise<
    | { how: 'bloombot' }
    | { how: 'cancel' }
    | { how: 'discord'; serverId: string; addPlaceholder: boolean }
  > => {
    const { title, note, stored, finalDescription, emptiedCategory } = options
    // Only a saved row, in a course saved as using Discord, has anything
    // there; and only when one connected server can be told is it offered.
    // Nor while a sync runs: it could re-create or re-list what is deleted.
    const server =
      stored !== undefined &&
      baseline.discordEnabled &&
      !serverEditedSinceSave &&
      !sync.running
        ? savedServer
        : undefined

    if (stored === undefined || server === undefined) {
      let why = ''
      if (stored !== undefined && sync.running) {
        why =
          ' To delete it from Discord as well, wait for the sync with Discord to finish.'
      } else if (stored !== undefined && serverEditedSinceSave) {
        why =
          ' To delete it from Discord as well, save the Discord server choice first.'
      } else if (stored !== undefined && baseline.discordEnabled) {
        why =
          ' It cannot be deleted from Discord here, because Bloombot cannot tell which connected server this course uses.'
      }
      const confirmed = await confirm({
        title,
        description: `${note}This takes effect once the form is saved.${why}`,
        confirmLabel: 'Remove',
        destructive: true,
        focusConfirm: true,
      })
      return confirmed ? { how: 'bloombot' } : { how: 'cancel' }
    }

    const choice = await choose({
      title,
      description: `${note}Removing it from Bloombot only takes effect once the form is saved, and leaves Discord as it is. Deleting it from Discord too starts immediately.`,
      confirmLabel: 'Remove from Bloombot only',
      altLabel: 'Also delete from Discord',
    })
    if (choice === 'confirm') return { how: 'bloombot' }
    if (choice === 'cancel') return { how: 'cancel' }

    // WEB-90 — Discord hides an empty category.
    let addPlaceholder = false
    let chosen = ''
    if (emptiedCategory !== undefined) {
      const left = await choose({
        title: `Add a temp channel to “${emptiedCategory}”?`,
        description:
          'Discord hides a category with no channels. A temp channel lets people see it. A later sync with Discord adds one to an empty category anyway.',
        confirmLabel: 'Add temp channel',
        altLabel: 'Leave it empty',
        focusConfirm: true,
        guarded: true,
      })
      if (left === 'cancel') return { how: 'cancel' }
      addPlaceholder = left === 'confirm'
      chosen = addPlaceholder
        ? ' If that leaves the category empty, a “temp” channel will be added to it.'
        : ' No “temp” channel will be added.'
    }

    const confirmed = await confirm({
      title: `Delete “${stored.name}” from Discord?`,
      description: `${finalDescription(server.serverName ?? server.serverId)}${chosen}`,
      confirmLabel: 'Delete from Discord',
      destructive: true,
      focusConfirm: true,
      // With Enter deleting, the key or click that answered the question
      // before must not answer this one too.
      guarded: true,
    })
    return confirmed
      ? { how: 'discord', serverId: server.serverId, addPlaceholder }
      : { how: 'cancel' }
  }

  /**
   * SRV-13 — sends a confirmed deletion. On success the row leaves `form`
   * *and* `baseline` (`without` is applied to both), so other unsaved edits
   * stay as they were and the deletion itself leaves nothing to save.
   * `onSaved` is deliberately not called: nothing outside this screen holds
   * this course's channels, and nothing was saved.
   */
  const deleteFromDiscord = async (
    // `undefined`: a success whose body was cut off (`dispatchAction` reads
    // `result` off whatever it could parse).
    request: () => Promise<{ jobId: string } | undefined>,
    deletion: {
      target: 'category' | 'channel'
      label: string
      addPlaceholder?: boolean
    },
    without: (state: FormState) => FormState
  ) => {
    // No answer: the deletion may or may not have been accepted.
    const outcomeUnknown = () => {
      unconfirmedDeletionRef.current = true
      setUnconfirmedDeletion(deletion.label)
    }
    setDiscordDeleteError(undefined)
    deletingFromDiscordRef.current = true
    setDeletingFromDiscord(true)
    try {
      const sent = request()
      if (courseId !== undefined) {
        trackCourseWrite(organizationId, courseId, sent)
      }
      const jobId = (await sent)?.jobId
      // The screen may have moved to another course meanwhile.
      if (!isCurrentVisit()) return
      // A success whose body could not be read carries no job to follow.
      if (typeof jobId !== 'string') return outcomeUnknown()
      setForm(without)
      setBaseline(without)
      setDiscordDeletions((current) => [...current, { jobId, ...deletion }])
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (!isCurrentVisit()) return
      if (
        caught.body.error === 'network_error' ||
        caught.body.error === 'unreadable_response'
      ) {
        outcomeUnknown()
      } else {
        setDiscordDeleteError(caught)
      }
    } finally {
      if (isCurrentVisit()) {
        deletingFromDiscordRef.current = false
        setDeletingFromDiscord(false)
      }
    }
  }

  /**
   * SRV-13 — reads the course again after a deletion went unanswered, so the
   * form shows what is really stored. Asks before dropping unsaved edits.
   * Instructions, which save separately, are not touched.
   */
  const reloadCourse = async () => {
    if (courseId === undefined) return
    if (
      formDirty &&
      !(await confirm({
        title: 'Reload this course?',
        description: 'Unsaved changes on this form will be lost.',
        confirmLabel: 'Reload',
        destructive: true,
      }))
    ) {
      return
    }
    try {
      const course = await getCourse(organizationId, courseId)
      if (!isCurrentVisit()) return
      const loaded = formFromCourse(course)
      setForm(loaded)
      setBaseline(loaded)
      setRoleChanges(pendingRoleChanges(course))
      unconfirmedDeletionRef.current = false
      setUnconfirmedDeletion(undefined)
      setDiscordDeleteError(undefined)
      sync.clearOutcome()
      removals.reloaded()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (isCurrentVisit()) setDiscordDeleteError(caught)
    }
  }

  // WEB-15: removing a category (with it, every channel inside) or a
  // channel from the list below confirms first — "removing from a list"
  // is explicitly one of this panel's own destructive intents, the same
  // modal every other one shares. The ordinary removal sends nothing to the
  // server until Save; the list itself is what a person sees change.
  const removeCategory = async (category: EditableCategory) => {
    const { key, name, stored } = category
    const answer = await askRemoval({
      title: `Remove ${name || 'this category'}?`,
      note: 'Every channel inside it is removed too. ',
      stored,
      finalDescription: (serverLabel) =>
        `The category “${stored?.name}” and every channel inside it, including any not listed here, will be deleted from the Discord server “${serverLabel}”, and their messages lost permanently. This starts immediately and cannot be undone.`,
    })
    if (answer.how === 'cancel' || !isCurrentVisit()) return
    const without = (state: FormState): FormState => ({
      ...state,
      categories: state.categories.filter((entry) => entry.key !== key),
    })
    if (answer.how === 'bloombot') setForm(without)
    else if (stored) {
      const { serverId } = answer
      await deleteFromDiscord(
        () =>
          deleteDiscordCategory(organizationId, {
            categoryId: stored.id,
            categoryName: stored.name,
            serverId,
          }),
        { target: 'category', label: `the category “${stored.name}”` },
        without
      )
    }
  }
  const addChannel = (categoryKey: string) => {
    setForm((current) => ({
      ...current,
      categories: current.categories.map((category) =>
        category.key === categoryKey
          ? {
              ...category,
              channels: [
                ...category.channels,
                { key: newKey(), name: '', adminsOnly: false },
              ],
            }
          : category
      ),
    }))
  }
  const updateChannel = (
    categoryKey: string,
    channelKey: string,
    fields: Partial<Pick<EditableChannel, 'name' | 'adminsOnly'>>
  ) => {
    setForm((current) => ({
      ...current,
      categories: current.categories.map((category) =>
        category.key === categoryKey
          ? {
              ...category,
              channels: category.channels.map((channel) =>
                channel.key === channelKey ? { ...channel, ...fields } : channel
              ),
            }
          : category
      ),
    }))
  }
  const removeChannel = async (
    category: EditableCategory,
    channel: EditableChannel
  ) => {
    const { key, name, stored } = channel
    // WEB-90 — judged on the saved course, which is what Discord is deleted by.
    const savedCategory = baseline.categories.find(
      (entry) => entry.stored?.id === category.stored?.id
    )
    const emptiedCategory =
      stored !== undefined &&
      savedCategory?.channels.length === 1 &&
      savedCategory.channels[0]?.stored?.id === stored.id &&
      // SRV-4's placeholder is not replaced by itself.
      normalizeChannelName(stored.name) !== 'temp'
        ? savedCategory.stored?.name
        : undefined
    const answer = await askRemoval({
      title: `Remove ${name || 'this channel'}?`,
      note: '',
      stored,
      emptiedCategory,
      finalDescription: (serverLabel) =>
        `The channel “${stored?.name}” in the category “${category.stored?.name}” will be deleted from the Discord server “${serverLabel}”, and its messages lost permanently. This starts immediately and cannot be undone.`,
    })
    if (answer.how === 'cancel' || !isCurrentVisit()) return
    const without = (state: FormState): FormState => ({
      ...state,
      categories: state.categories.map((entry) =>
        entry.key === category.key
          ? {
              ...entry,
              channels: entry.channels.filter((other) => other.key !== key),
            }
          : entry
      ),
    })
    if (answer.how === 'bloombot') setForm(without)
    else if (stored && category.stored) {
      // A saved channel is always inside a saved category.
      const categoryName = category.stored.name
      const { serverId, addPlaceholder } = answer
      const asked = addPlaceholder ? { addPlaceholder } : {}
      await deleteFromDiscord(
        () =>
          deleteDiscordChannel(organizationId, {
            channelId: stored.id,
            channelName: stored.name,
            categoryName,
            serverId,
            ...asked,
          }),
        {
          target: 'channel',
          label: `the channel “${stored.name}” in “${categoryName}”`,
          ...asked,
        },
        without
      )
    }
  }

  /**
   * WEB-84 — syncs the *saved* course, so unsaved settings (an earlier
   * import included) are saved first, or nothing happens.
   */
  const handleSync = async () => {
    // The rows as they are when asked — after saving, the saved ones, whose
    // keys a rename made while the job runs is followed by.
    let asked = form.categories
    if (formDirty) {
      const confirmed = await confirm({
        title: 'Save your changes first',
        description:
          'Syncing with Discord uses the saved course, and this form has unsaved changes. Save them, then sync?',
        confirmLabel: 'Save and sync',
      })
      if (!confirmed) return
      const saved = await handleSave()
      if (!saved) return
      asked = saved.categories
    }
    await removals.start(asked)
  }

  // WEB-16: Cancel goes through the same unsaved-changes confirmation a
  // navigation started outside this form does (`useUnsavedChangesGuard`'s
  // own module comment) — `confirmDiscard` resolves `true` immediately
  // when the form is clean, so this never prompts over nothing.
  const handleCancel = async () => {
    if (await confirmDiscard()) onCancel()
  }

  /**
   * WEB-72/DATA-7/WEB-85 — delete this course: asks whether to delete it from
   * Discord too where that can be done, then requires its own title
   * (`form.title`) to be typed (`hooks/useDeleteCourse.ts`, shared with the
   * course rows). The course is reversible for the deployment's retention
   * window, then permanent — worded that way, not "cannot be undone". Only
   * ever reached with a `courseId` (the Danger zone renders for an existing
   * course only).
   */
  const handleDelete = async () => {
    if (courseId === undefined) return
    const name = form.title || 'this course'
    setDeleteError(undefined)
    try {
      const outcome = await deleteCourse({
        courseId,
        title: form.title,
        confirmLabel: 'Delete course',
        describe: (_preview, discordNote) =>
          `This deletes ${name}. It is reversible for a while, and permanent ` +
          `after that. ${discordNote}Type the course’s title to confirm.`,
        isCurrent: isCurrentVisit,
        // A running sync could re-create what is being deleted (as WEB-83).
        blockedReason: sync.running
          ? 'a sync with Discord is still running'
          : undefined,
        onStart: () => setDeleting(true),
      })
      // Leave a course that is, or may be, gone — to the course list, where
      // `ProjectsPanel` still shows the outcome.
      if (outcome !== 'cancelled' && isCurrentVisit()) onCancel()
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (isCurrentVisit()) setDeleteError(caught)
    } finally {
      if (isCurrentVisit()) setDeleting(false)
    }
  }

  // WEB-19: `useCallback` so `CourseInstructions`'s own `useEffect`
  // (`onDirtyChange` in its dependency array) does not re-run on every
  // render of this component for no reason — a new inline arrow function
  // here every render would still be functionally correct (the same value
  // set again is a no-op), just needlessly re-running that effect.
  const handleInstructionsDirtyChange = useCallback((dirty: boolean) => {
    setInstructionsDirty(dirty)
  }, [])

  // WEB-35 — the fields the brief's own "What this course routes on" box
  // held, split out of that box so the Discord tab (below) can reuse the
  // controls under its own intro copy instead of a second, redundant
  // bordered box; the new-course path (this component's own "no tab
  // address to invent" case, this file's module comment) keeps the
  // original box around the same controls.
  //
  // WEB-80 — split in two so the server selector can lead: it is the first
  // thing in the Discord tab (above the intro copy) and the first thing in
  // the new-course "What this course routes on" box, and every other
  // Discord setting waits for it (`serverChosen`).

  // WEB-80/WEB-69 — the same way to the organization's Discord tab the
  // scaffold button's "Connect a server" uses, routed through
  // `confirmDiscard()` because it unmounts the whole editor.
  const goToConnectDiscord = async () => {
    if (await confirmDiscard()) {
      // WEB-69 — the organization's own Discord tab lives on the settings
      // screen, not its own route.
      navigate({
        kind: 'organization-settings',
        organizationId,
        tab: 'discord',
      })
    }
  }

  // TEN-11/WEB-80 — "No Discord" is a real choice, stored explicitly
  // (`discordEnabled: false`); picking a server turns Discord on and names
  // it. The sentinel value is not a possible Discord snowflake.
  const NO_DISCORD_VALUE = 'none'
  const serverSelector = (
    <div className="flex flex-col gap-2">
      <FormField
        label="Discord server"
        {...fieldErrorProp(error, 'discordServerId')}
      >
        <select
          aria-label="Discord server"
          // WEB-80 — nothing to choose between until the list has loaded.
          disabled={bindingsStatus === 'loading'}
          value={
            !form.discordEnabled
              ? NO_DISCORD_VALUE
              : form.discordServerId !== null
                ? form.discordServerId
                : selectedServerId !== undefined &&
                    selectedServerId !== 'unknown'
                  ? selectedServerId
                  : ''
          }
          onChange={(event) => {
            const chosen = event.target.value
            setForm((current) =>
              chosen === NO_DISCORD_VALUE
                ? { ...current, discordEnabled: false, discordServerId: null }
                : { ...current, discordEnabled: true, discordServerId: chosen }
            )
          }}
          className={textInputClasses}
        >
          {/* The legacy undecidable case only (Discord on, no server
              stored, and not exactly one active binding to fall back to):
              nothing is chosen yet, and this says so. Never offered as a
              choice. */}
          {showServerPlaceholder && (
            <option value="" disabled>
              {bindingsStatus === 'loading'
                ? 'Loading servers…'
                : bindingsStatus === 'failed'
                  ? 'Servers could not be loaded'
                  : 'Choose a server…'}
            </option>
          )}
          {/* While the list loads (or if it failed) a stored id cannot be
              matched to a server, so it is shown plainly — never as "no
              longer active", which we cannot know yet. */}
          {!bindingsReady && form.discordEnabled && form.discordServerId && (
            <option value={form.discordServerId}>{form.discordServerId}</option>
          )}
          <option value={NO_DISCORD_VALUE}>
            No Discord (web and AI assistant only)
          </option>
          {/* The stale option itself, shown so a course pinned to a
              removed binding reads as exactly that in the control, rather
              than looking identical to "cleared" while the form still
              carries the old id; `disabled` steers toward picking an
              active server or "No Discord" instead. */}
          {staleServerId && (
            <option value={staleServerId} disabled>
              {staleServerId} (no longer active)
            </option>
          )}
          {/* WEB-74 — the option's visible text is the guild's own name
              (WEB-68's `serverName`), falling back to the id for a
              binding recorded before that column existed. The *value*
              stays the snowflake id either way. */}
          {activeBindings.map((binding) => (
            <option key={binding.serverId} value={binding.serverId}>
              {binding.serverName ?? binding.serverId}
            </option>
          ))}
        </select>
      </FormField>
      {/* WEB-80 — with no server connected the only choice is "No Discord";
          say how to get another one. */}
      {bindingsStatus === 'failed' && (
        <p role="alert" className="text-sm text-danger-700">
          Could not load this organization&apos;s Discord servers. Reload to try
          again.
        </p>
      )}
      {bindingsReady && activeBindings.length === 0 && (
        <p className="text-sm text-neutral-600">
          This organization has no Discord server connected yet.{' '}
          <button
            type="button"
            onClick={() => void goToConnectDiscord()}
            className="font-medium text-neutral-900 underline"
          >
            Connect a Discord server
          </button>{' '}
          to use one here.
        </p>
      )}
    </div>
  )

  const rolesFields = (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField
          label="Admins role"
          // PROJ-7: naming no role is a valid choice — this course simply
          // is not identified by role at all, the same "leave blank" help
          // text `Max requests per day` above already uses for its own
          // optional field.
          help="Leave blank if this course should not route on a role."
          {...fieldErrorProp(error, 'adminsRole')}
        >
          <input
            aria-label="Admins role"
            disabled={!serverChosen}
            value={form.adminsRole}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                adminsRole: event.target.value,
              }))
            }
            className={textInputClasses}
          />
        </FormField>
        <FormField
          label="Students role"
          help="Leave blank if this course should not route on a role."
          {...fieldErrorProp(error, 'studentsRole')}
        >
          <input
            aria-label="Students role"
            disabled={!serverChosen}
            value={form.studentsRole}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                studentsRole: event.target.value,
              }))
            }
            className={textInputClasses}
          />
        </FormField>
      </div>
      {/* WEB-87 */}
      {baseline.discordEnabled && (
        <>
          {roleChanges.some((change) => !change.cleared) && (
            <p className="text-sm text-warning-600">
              A saved role change has not reached Discord yet. Sync with Discord
              to apply it.
            </p>
          )}
          {roleChanges
            .filter((change) => change.cleared)
            .map(({ role }) => (
              <p key={role} className="text-sm text-warning-600">
                The {role} role was cleared, so the old role keeps its access in
                Discord until a new {role} role is set or it is removed there by
                hand.
              </p>
            ))}
        </>
      )}
    </>
  )

  const titleField = (
    <FormField label="Title" {...fieldErrorProp(error, 'title')}>
      <input
        aria-label="Title"
        value={form.title}
        onChange={(event) =>
          setForm((current) => ({ ...current, title: event.target.value }))
        }
        className={textInputClasses}
      />
    </FormField>
  )

  /**
   * Whether this course answers students at all — an ordinary field of
   * this form, saved by the one `Save course` button like every other
   * field on every other tab.
   *
   * There used to be a second control here: an `Enable`/`Disable` button
   * that dispatched `courses.enable`/`courses.disable` immediately, beside
   * a checkbox that only took effect on the next save. Two controls for
   * one flag, disagreeing with each other whenever the checkbox held an
   * unsaved edit, needed a whole second piece of state
   * (`confirmedEnabled`) to keep the button honest. The immediate control
   * still exists where it is actually useful — each course's own kebab
   * menu on the project page (`pages/Courses.tsx`), which is where someone
   * shutting a misbehaving course off is already looking, and which keeps
   * WEB-15's own confirmation before disabling a live course. Here, one
   * checkbox and one Save is the whole story.
   */
  const enabledControl = (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
        <input
          type="checkbox"
          aria-label="Enabled"
          checked={form.enabled}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              enabled: event.target.checked,
            }))
          }
          className={checkboxClasses}
        />
        Enabled
      </label>
      <p className="text-sm text-neutral-600">
        {/* WEB-46: maintainer-reported copy correction. */}
        Students in this course will not be able to chat with the bot unless it
        is enabled here.
      </p>
    </div>
  )

  /**
   * ENRL-13 — whether a message enrols its sender. WEB-81: always editable.
   * Without Discord it still governs web chat and the AI assistant, where it
   * enrols the organization's instructors and assistants on first ask
   * (ENRL-16), so only the wording follows the selected server.
   */
  const selfEnrolLabel = serverChosen
    ? 'Enrol people who message this course'
    : 'Enrol staff who ask this course'
  const selfEnrolControl = (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
        <input
          type="checkbox"
          aria-label={selfEnrolLabel}
          checked={form.selfEnrolFromDiscord}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              selfEnrolFromDiscord: event.target.checked,
            }))
          }
          className={checkboxClasses}
        />
        {selfEnrolLabel}
      </label>
      <p className="text-sm text-neutral-600">
        {/* WEB-46: maintainer-reported copy correction. */}
        {serverChosen
          ? 'Anyone who messages this course on Discord is added to its roster. Instructors and assistants asking through web chat or an AI assistant are added the same way.'
          : 'Without Discord this applies only to instructors and assistants: they are added to the roster the first time they ask through web chat or an AI assistant. Students join through a join link.'}
      </p>
    </div>
  )

  /** ENRL-14 — whether an unenrolled student is still answered. */
  const answerUnenrolledControl = (
    <div className="flex flex-col gap-1">
      <label className="flex items-center gap-2 text-sm font-medium text-neutral-800">
        <input
          type="checkbox"
          aria-label="Answer students who are not enrolled"
          checked={form.answerUnenrolled}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              answerUnenrolled: event.target.checked,
            }))
          }
          className={checkboxClasses}
        />
        Answer students who are not enrolled
      </label>
      <p className="text-sm text-neutral-600">
        {/* WEB-46: maintainer-reported copy correction. */}
        Respond to messages from unenrolled students.
      </p>
    </div>
  )

  // WEB-51 — recomputed every render from the live `form.categories`, the
  // same "not memoized" treatment this file gives every other small derived
  // value; a course rarely has more than a handful of categories, so this
  // costs nothing worth guarding against.
  const categoryDuplicates = findCategoryDuplicates(form.categories)
  // SRV-13 — no removal while a save or another deletion is in flight.
  const removalBlocked =
    saving ||
    switchSaving ||
    deletingFromDiscord ||
    unconfirmedDeletion !== undefined
  const categoriesFieldset = (
    // WEB-80 — `disabled` on a fieldset disables every input and button
    // inside it (the nested per-category fieldsets included) while no
    // server is selected; the stored categories stay as they are.
    // Named by its heading rather than a `<legend>`, which cannot share a
    // row with the sync button (WEB-84) without taking the button's name too.
    <fieldset
      disabled={!serverChosen}
      aria-labelledby="course-categories-heading"
      className="flex min-w-0 flex-col gap-3 rounded-md border border-neutral-200 p-4"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="course-categories-heading"
          className="text-section-title font-semibold text-neutral-900"
        >
          Categories
        </h2>
        {courseId !== undefined && (
          <DiscordSyncButton
            running={sync.running}
            disabled={
              !baseline.discordEnabled ||
              removals.busy ||
              removals.unanswered ||
              serverEditedSinceSave ||
              savedServer === undefined ||
              deleting ||
              deletionUnfinished ||
              removalBlocked
            }
            onClick={() => void handleSync()}
          />
        )}
      </div>
      <DiscordSyncStatus
        running={sync.running}
        stillQueued={sync.stillQueued}
        outcome={sync.outcome}
        course={courseReread}
        failure={sync.failure}
        error={sync.error}
      />
      {/* WEB-91 — why a sync asked for did not start. */}
      {removals.waiting && (
        <p role="status" className="text-sm text-neutral-600">
          The sync will start once the deletions have finished.
        </p>
      )}
      {removals.deletionFailed && (
        <p role="alert" className="text-sm text-danger-700">
          Not everything could be deleted from Discord, so the sync did not
          start. The reason is shown below.
        </p>
      )}
      {removals.inProgress && (
        <p role="status" className="text-sm text-neutral-600">
          The sync did not start: a deletion from Discord is still in progress.
          Sync again once it has finished.
        </p>
      )}
      {removals.stillThere !== undefined && (
        <p role="status" className="text-sm break-words text-neutral-600">
          {removals.stillThere}
        </p>
      )}
      {removals.error && (
        <div className="flex flex-col gap-1">
          <p className="text-sm text-danger-700">The sync did not start.</p>
          <ErrorMessage error={removals.error} />
        </div>
      )}
      {form.categories.map((category) => {
        // WEB-51 — a server conflict on this row takes precedence over the
        // client-side duplicate check: it is the more specific finding (it
        // names *which* other course), and the two can never both apply to
        // a save that actually reached the server — a same-course duplicate
        // is always caught client-side first, before any request is sent.
        const duplicateOfName = categoryDuplicates.get(category.key)
        const showDuplicateError =
          duplicateOfName !== undefined &&
          (touchedCategoryKeys.has(category.key) || categorySaveAttempted)
        const fieldErrorMessageText =
          categoryConflict?.key === category.key
            ? categoryConflict.message
            : showDuplicateError
              ? categoryDuplicateMessage(duplicateOfName)
              : undefined
        const hintId = `category-hint-${category.key}`
        const errorId = `category-error-${category.key}`
        const describedBy = [
          hintId,
          fieldErrorMessageText ? errorId : undefined,
        ]
          .filter(Boolean)
          .join(' ')
        return (
          <fieldset
            key={category.key}
            className="flex flex-col gap-2 rounded-md border border-neutral-200 p-3"
          >
            <legend className="sr-only">Category</legend>
            <div className="flex items-start gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <input
                  aria-label="Category name"
                  aria-describedby={describedBy}
                  aria-invalid={fieldErrorMessageText ? true : undefined}
                  ref={(element) => {
                    if (element)
                      categoryInputRefs.current.set(category.key, element)
                    else categoryInputRefs.current.delete(category.key)
                  }}
                  value={category.name}
                  onChange={(event) =>
                    updateCategory(category.key, event.target.value)
                  }
                  onBlur={() => handleCategoryNameBlur(category.key)}
                  className={textInputClasses}
                />
                {/* WEB-51: shown unconditionally, alongside the error below when
                  there is one — an instructor should know the uniqueness rule
                  before typing a name that collides, not only after. */}
                <p id={hintId} className="text-sm text-neutral-500">
                  {CATEGORY_NAME_HINT}
                </p>
                {fieldErrorMessageText && (
                  // `role="alert"` — an instructor blurring into a duplicate,
                  // or a save refusal locating one here, both need this
                  // announced, the same live-region treatment
                  // `components/ErrorMessage.tsx`'s own top-level rendering
                  // already gives a refusal (this is additive, on the row).
                  <p
                    id={errorId}
                    role="alert"
                    className="flex items-center gap-1 text-sm text-danger-700"
                  >
                    <ErrorIcon aria-hidden="true" className="size-4 shrink-0" />
                    {fieldErrorMessageText}
                  </p>
                )}
              </div>
              {/* WEB-40 — icon-only delete, matching CourseAttachments' own
                treatment of a detach button: the `aria-label` still names
                the category, so the accessible name is unchanged even
                though the visible "Remove category" text is gone. The
                confirmation inside `removeCategory` is untouched. */}
              <Button
                variant="ghost"
                aria-label={`Remove category ${category.name || ''}`.trim()}
                icon={<DeleteIcon aria-hidden="true" className="size-4" />}
                disabled={removalBlocked}
                onClick={() => void removeCategory(category)}
              />
            </div>
            {hasCustomPermissions(category.permissions, 'category') && (
              <p className="text-sm text-neutral-500">
                Custom permissions, used if Bloombot has to create this
                category.
              </p>
            )}
            {category.channels.map((channel) => (
              <div
                key={channel.key}
                className="flex flex-wrap items-center gap-2 pl-4"
              >
                {/* WEB-40 — `min-w-0` lets this input shrink below its
                  content width so `flex-1` can actually divide the row
                  with the checkbox and delete button instead of the
                  `w-full` in `textInputClasses` claiming the whole row
                  and pushing them onto a line of their own. `flex-wrap`
                  stays on the row above so a narrow viewport still wraps
                  rather than overflowing horizontally. */}
                <input
                  aria-label="Channel name"
                  value={channel.name}
                  onChange={(event) =>
                    updateChannel(category.key, channel.key, {
                      name: event.target.value,
                    })
                  }
                  className={`${textInputClasses} min-w-0 flex-1`}
                />
                {/* WEB-86 — a private channel is never created, so an
                  admins-only choice would have nothing to apply to. */}
                {!channel.private && (
                  <label className="flex items-center gap-2 text-sm text-neutral-700">
                    <input
                      type="checkbox"
                      aria-label="Admins only"
                      checked={channel.adminsOnly}
                      onChange={(event) =>
                        updateChannel(category.key, channel.key, {
                          adminsOnly: event.target.checked,
                        })
                      }
                      className={checkboxClasses}
                    />
                    Admins only
                  </label>
                )}
                <Button
                  variant="ghost"
                  aria-label={`Remove channel ${channel.name || ''}`.trim()}
                  icon={<DeleteIcon aria-hidden="true" className="size-4" />}
                  disabled={removalBlocked}
                  onClick={() => void removeChannel(category, channel)}
                />
                {!channel.private &&
                  hasCustomPermissions(
                    currentPermissions(channel),
                    channel.adminsOnly ? 'adminsOnly' : 'channel'
                  ) && (
                    <p className="basis-full text-sm text-neutral-500">
                      Custom permissions, used if Bloombot has to create this
                      channel.
                    </p>
                  )}
                {channel.private && (
                  <p className="basis-full text-sm text-neutral-500">
                    <span className="font-semibold text-neutral-700">
                      Private
                    </span>
                    : Bloombot will not create this channel on Discord.
                  </p>
                )}
              </div>
            ))}
            <Button
              variant="secondary"
              icon={<AddIcon aria-hidden="true" className="size-4" />}
              onClick={() => addChannel(category.key)}
            >
              Add channel
            </Button>
          </fieldset>
        )
      })}
      <Button
        variant="secondary"
        icon={<AddIcon aria-hidden="true" className="size-4" />}
        onClick={addCategory}
      >
        Add category
      </Button>
    </fieldset>
  )

  // WEB-35 — Model, the read-only Prompt id field and its MDL-8 warning
  // banner, then Max requests per day: the AI tab's own order, per the
  // brief. Reused unchanged by the new-course path below, where
  // `form.promptId` is always empty (this file's own module comment on
  // why no new course can acquire one) so the banner and the read-only
  // field both simply do not render there.
  const aiFields = (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Model"
          help="Leave blank to use the platform default."
          {...fieldErrorProp(error, 'model')}
        >
          <input
            aria-label="Model"
            value={form.model}
            onChange={(event) =>
              setForm((current) => ({ ...current, model: event.target.value }))
            }
            className={textInputClasses}
          />
        </FormField>

        {/* Read-only, and only ever rendered for a course that already has
            one — MDL-8's "keep reading it... no new course can acquire
            one." Shown so an instructor can still see (and copy) the id
            behind the banner below, never so it can be typed into or
            cleared here. */}
        {form.promptId && (
          <FormField
            label="Prompt id"
            help="Inherited from before this panel existed. Deprecated — see the notice below."
          >
            <input
              aria-label="Prompt id"
              value={form.promptId}
              readOnly
              className={textInputClasses}
            />
          </FormField>
        )}
      </div>

      {/* MDL-8: a course with a stored prompt id (D-3's Python-era escape
          hatch) is answered through it — `buildResponsesRequestBody`
          (`packages/openai/src/responses.ts`) sends `prompt` instead of
          `instructions` whenever one is set, so the `CourseInstructions`
          section below is inert on exactly these courses. This is the
          visibility half of MDL-8: an instructor editing instructions there
          must know that, not discover it by an answer never changing. Never
          shown for a new course — `form.promptId` only ever comes from a
          loaded course (`blankForm` carries no way to set one) — and this
          banner itself is read-only, matching the read-only "Prompt id"
          field above; see `packages/actions/src/actions/courses.ts`'s own
          `promptId` comment for the write-side half of the same refusal. */}
      {form.promptId && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md border border-warning-600 bg-warning-50 px-3 py-2 text-sm text-warning-600"
        >
          <WarningIcon aria-hidden="true" className="size-4 shrink-0" />
          This course is answered through a stored OpenAI prompt (configured
          outside this panel, before it existed). The instructions below are not
          being used.
        </p>
      )}

      {/*
        WEB-18: an instructor never sees a vector store id. The store is the
        platform's own bookkeeping — `courseAttachments.attach` creates one
        on the first upload and adopts a hand-typed one if the course already
        has it — and offering a text box for it is the vendor-dashboard
        workflow FILE-1 exists to replace. Leaving it beside a knowledge-files
        list would give an instructor two contradictory ways to say what a
        course is grounded in.

        Deprecated on the same terms as the prompt id: a course that already
        has a value keeps working and keeps being answered through it, the
        value is never cleared behind anybody's back, and no new course can
        acquire one because the field it was typed into is gone.
      */}

      <div className="grid gap-4 sm:grid-cols-2">
        <FormField
          label="Max requests per day"
          help="A whole number greater than zero, or leave blank to use the platform default."
          {...fieldErrorProp(error, 'maxRequestsPerDay')}
        >
          <input
            aria-label="Max requests per day"
            value={form.maxRequestsPerDay}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                maxRequestsPerDay: event.target.value,
              }))
            }
            className={textInputClasses}
          />
        </FormField>
      </div>
    </>
  )

  if (loading) {
    // WEB-45: a field's worth of skeleton lines — a label-height line over
    // a taller value-height one, repeated for a few fields — rather than a
    // full replica of every tab this form eventually grows (WEB-35's own
    // tabs are not known yet at this point; which ones a course even has
    // depends on `courseId`, resolved by the same read this gate is
    // covering).
    return (
      <section
        aria-label="Course"
        data-testid="course-editor"
        className="flex flex-col gap-6"
      >
        <SkeletonLine className="h-4 w-24" />
        <Skeleton className="h-8 w-64" />
        <div className="grid gap-4 sm:grid-cols-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="flex flex-col gap-2">
              <SkeletonLine className="h-3 w-32" />
              <Skeleton className="h-9 w-full" />
            </div>
          ))}
        </div>
        <LoadingStatus />
      </section>
    )
  }

  if (loadError) {
    // Finding 3 (WEB-7 rework): a failed `courses.get` renders only this —
    // never the form, which for an existing `courseId` would otherwise be
    // an *editable, saveable* blank standing in for a real course.
    return (
      <section
        aria-label="Course"
        data-testid="course-editor"
        className="flex flex-col gap-4"
      >
        <Button variant="ghost" onClick={onCancel}>
          ← {project.name}
        </Button>
        <ErrorMessage error={loadError} />
      </section>
    )
  }

  // WEB-35 — the Discord tab's join-links/roster/people/attachments/website
  // sections are all still gated on `courseId !== undefined`, unchanged;
  // inside the `courseId !== undefined` branch below that gate is always
  // true, so it is dropped from each of these — the branch itself is the
  // gate.
  return (
    <section
      aria-label="Course"
      data-testid="course-editor"
      className="flex flex-col gap-6"
    >
      <Button variant="ghost" onClick={() => void handleCancel()}>
        ← {project.name}
      </Button>
      <div className="flex items-center justify-between">
        <h1 className="text-page-title font-semibold text-neutral-900">
          {courseId === undefined ? 'New course' : form.title || 'Course'}
        </h1>
        {/* WEB-62 — the same way into this course's chat
            `components/CourseRows.tsx`'s own row already offers elsewhere,
            at this row's trailing edge. Only for a course that already
            exists (`courseId !== undefined`) — a new, unsaved course has no
            chat to open yet, the same "existing record only" gate every
            other course-scoped section on this screen already uses. */}
        {courseId !== undefined && (
          <Button
            variant="secondary"
            icon={<ChatIcon aria-hidden="true" className="size-4" />}
            aria-label={`Chat about "${form.title || 'Course'}"`}
            onClick={() => onOpenChat(courseId)}
          >
            Chat
          </Button>
        )}
      </div>

      {/* COST-8/SURF-10 — an existing course's owner sees the same pending
          state a student asking it would be told about, rather than
          discovering it only by asking (SURF-10's own text). Never shown
          for a new course (`aiApprovedAt` stays `undefined` until a real
          course loads, above) — a course this screen has not saved yet has
          no approval decision to report at all. */}
      {courseId !== undefined && aiApprovedAt === null && (
        <p
          role="status"
          className="flex items-center gap-2 rounded-md border border-warning-600 bg-warning-50 px-3 py-2 text-sm text-warning-600"
        >
          <WarningIcon aria-hidden="true" className="size-4 shrink-0" />
          Pending approval — this course won&apos;t answer questions until
          Bloombot support approves it.
          {/* COST-8/SURF-10 — the owner is exactly who a decline notice
              already tells a student to have contact support, so this
              banner names the same address when the deployment has
              configured one (`supportContact`'s own doc comment). */}
          {supportContact && <> Contact {supportContact} for help.</>}
        </p>
      )}

      {courseId === undefined ? (
        // WEB-35 — a new course cannot have join links, a roster import,
        // people, attachments, instructions or websites (all already gated
        // on `courseId !== undefined`, unchanged by this slice), so there is
        // nothing worth splitting into tabs, and no tab address for a course
        // that does not exist yet to be part of. This keeps the single-form
        // layout the whole screen always had, field for field.
        <>
          {/* WEB-46: Title leads the form — a course is named before it is
              told what it routes on. */}
          {titleField}

          {/* WEB-9: what decides routing, shown together and up front. */}
          <section
            aria-label="What this course routes on"
            className="flex flex-col gap-3 rounded-md border border-neutral-200 bg-neutral-50 p-4"
          >
            {serverSelector}
            <p className="text-sm text-neutral-600">
              A message reaches this course by the Discord category it arrived
              in, or by the author&apos;s role — these names have to match your
              Discord server exactly.
            </p>
            {rolesFields}
          </section>

          {enabledControl}
          {selfEnrolControl}
          {answerUnenrolledControl}

          {categoriesFieldset}

          {aiFields}
        </>
      ) : (
        <>
          {/* WEB-35: a real tab pattern — `role="tablist"` of `role="tab"`
              controls, each `aria-selected` against `activeTab`, each
              controlling the one `role="tabpanel"` actually rendered below.
              A tab is an address (this file's own module comment), so a
              click calls `goToTab`, which pushes the new route through
              `onNavigateTab` rather than only flipping local state — the
              same "navigate, don't just re-render" convention
              `pages/ProjectsPanel.tsx` and `pages/Shell.tsx` already hold
              every other screen in this panel to.

              Rework round 1, must-fix 6: the WAI-ARIA tabs keyboard
              interaction — roving `tabIndex` (only the selected tab is
              ever `0`, so Tab enters/leaves the whole row in one stop, the
              same as a native control) and Left/Right/Home/End moving *and
              activating* selection (`handleTabListKeyDown`, above), which
              also moves focus onto the newly active button
              (`goToTab`'s own final line) — including when a refused save
              switches tabs on its own, so that move is never silent. */}
          <div
            role="tablist"
            aria-label="Course settings"
            // WEB-48: the row itself scrolls on a narrow phone rather than
            // the page body — seven tabs at `text-sm` (WEB-63/WEB-64 added
            // two to WEB-35's original five) comfortably overflow 375px's
            // own width once padding and gaps are counted, and `overflow-x-
            // auto` here (rather than nothing) keeps that overflow local to
            // the tab bar instead of widening the whole page.
            className="flex gap-1 overflow-x-auto border-b border-neutral-200"
            onKeyDown={handleTabListKeyDown}
          >
            {COURSE_EDITOR_TABS.map((courseTab) => (
              <button
                key={courseTab.id}
                ref={(element) => {
                  if (element) tabButtonRefs.current.set(courseTab.id, element)
                  else tabButtonRefs.current.delete(courseTab.id)
                }}
                type="button"
                role="tab"
                id={`course-tab-${courseTab.id}`}
                aria-selected={activeTab === courseTab.id}
                aria-controls={`course-tabpanel-${courseTab.id}`}
                tabIndex={activeTab === courseTab.id ? 0 : -1}
                onClick={() => void goToTabGuarded(courseTab.id)}
                className={
                  activeTab === courseTab.id
                    ? 'border-b-2 border-neutral-900 px-3 py-2 text-sm font-semibold text-neutral-900'
                    : 'border-b-2 border-transparent px-3 py-2 text-sm font-medium text-neutral-500 hover:text-neutral-800'
                }
              >
                {courseTab.label}
              </button>
            ))}
          </div>

          {/* Rework round 1, must-fix 1: this wrapper — id, aria-labelledby,
              `hidden` — stays mounted for every one of these tabs, always
              (WEB-63/WEB-64's own Usage and Transcripts panels follow the
              same rule as WEB-35's original five), so a `role="tab"`'s own
              `aria-controls` never points
              at an id that does not exist in the DOM (rework round 1,
              finding 6). Only the *content* inside is gated on
              `visitedTabs`, and it is that content — not this div — whose
              mount is what a fetch or a piece of local state actually
              depends on. */}
          <div
            role="tabpanel"
            id="course-tabpanel-general"
            aria-labelledby="course-tab-general"
            hidden={activeTab !== 'general'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('general') && (
              <>
                {titleField}
                {enabledControl}
                {selfEnrolControl}
                {answerUnenrolledControl}

                {/* WEB-20: a course's join links — belongs to an existing
                    course. */}
                <section
                  aria-label="Join links"
                  className="flex flex-col gap-2"
                >
                  <h2 className="text-section-title font-semibold text-neutral-900">
                    Join links
                  </h2>
                  <p className="text-sm text-neutral-600">
                    Share a link that lets a student enrol themselves, without a
                    Discord role — each link&apos;s secret is shown only once,
                    right after you create it.
                  </p>
                  <JoinLinks
                    organizationId={organizationId}
                    courseId={courseId}
                  />
                </section>

                {/* WEB-72 — the last section on this tab, visibly
                    separated, holding this course's own delete and
                    nothing else. Owner-gated (`isOwner`, this component's
                    own prop) — the server's own check
                    (`courses.softDelete`) refuses a non-owner regardless,
                    the same "offering a control the server would always
                    refuse teaches nothing but a click that fails" reasoning
                    `components/Team.tsx`'s own Danger zone already gives. */}
                {isOwner && (
                  <DangerZoneSection title="Danger zone">
                    {deleteError && <ErrorMessage error={deleteError} />}
                    <Button
                      variant="destructive"
                      icon={
                        <DeleteIcon aria-hidden="true" className="size-4" />
                      }
                      onClick={() => void handleDelete()}
                      disabled={deleting}
                    >
                      {deleting ? 'Deleting…' : 'Delete course'}
                    </Button>
                  </DangerZoneSection>
                )}
              </>
            )}
          </div>

          <div
            role="tabpanel"
            id="course-tabpanel-ai"
            aria-labelledby="course-tab-ai"
            hidden={activeTab !== 'ai'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('ai') && (
              <>
                {aiFields}

                {/* WEB-19/FILE-4: see this file's own module comment for
                    why this section owns its own save and reports its own
                    dirtiness up. Mounted only once this tab is first
                    visited (rework round 1, must-fix 1) and never
                    unmounted after — an in-progress edit here used to be
                    silently destroyed by switching away, which also left
                    `instructionsDirty` (below) stuck `true` over a change
                    that no longer existed anywhere. */}
                <CourseInstructions
                  organizationId={organizationId}
                  courseId={courseId}
                  onDirtyChange={handleInstructionsDirtyChange}
                  onRegisterActions={handleRegisterInstructionsActions}
                />

                {/* WEB-18/FILE-1: a course's knowledge files. */}
                <section
                  aria-label="Knowledge files"
                  className="flex flex-col gap-2"
                >
                  <h2 className="text-section-title font-semibold text-neutral-900">
                    Knowledge files
                  </h2>
                  <p className="text-sm text-neutral-600">
                    The notes, syllabus and schedule this course is grounded in.
                    Detaching one stops it grounding answers immediately, and
                    reaches the provider — it cannot be undone.
                  </p>
                  <CourseAttachments
                    organizationId={organizationId}
                    courseId={courseId}
                  />
                </section>

                {/* FILE-6/MDL-9: a course's websites, alongside its
                    knowledge files. */}
                <section aria-label="Websites" className="flex flex-col gap-2">
                  <h2 className="text-section-title font-semibold text-neutral-900">
                    Websites
                  </h2>
                  <p className="text-sm text-neutral-600">
                    Sites this course is grounded in, alongside its knowledge
                    files. Bloombot searches only the domains named here — never
                    the open web. Removing one takes effect immediately.
                  </p>
                  <CourseWebSources
                    organizationId={organizationId}
                    courseId={courseId}
                  />
                </section>
              </>
            )}
          </div>

          <div
            role="tabpanel"
            id="course-tabpanel-discord"
            aria-labelledby="course-tab-discord"
            hidden={activeTab !== 'discord'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('discord') && (
              <>
                {/* WEB-35 — the intro copy from the former "What this
                    course routes on" box, kept, with the bordered box
                    itself dropped: the Discord tab is already its own
                    visually distinct region, so a second border around the
                    same fields read as redundant. See `docs/DECISIONS.md`
                    if this needs reconsidering. */}
                {/* WEB-80 — the server comes first; everything below waits
                    for it. */}
                {serverSelector}
                <p className="text-sm text-neutral-600">
                  A message reaches this course by the Discord category it
                  arrived in, or by the author&apos;s role — these names have to
                  match your Discord server exactly.
                </p>
                {rolesFields}

                {categoriesFieldset}

                {/* WEB-83 — outside the fieldset: these outlive their rows. */}
                {discordDeleteError && (
                  <ErrorMessage error={discordDeleteError} />
                )}
                {discordDeletions.map((deletion) => (
                  <DiscordDeletionStatus
                    onSettled={handleDeletionSettled}
                    key={deletion.jobId}
                    organizationId={organizationId}
                    jobId={deletion.jobId}
                    target={deletion.target}
                    label={deletion.label}
                    addPlaceholder={deletion.addPlaceholder ?? false}
                  />
                ))}

                {/* SRV-6: scaffolding needs a persisted course to name in
                    the job payload. Mounted only once this tab is first
                    visited (rework round 1, must-fix 1) — its own polling
                    used to be silently killed by switching away mid-job. */}
                <section
                  aria-label="Discord channels"
                  className="flex flex-col gap-2"
                >
                  <h2 className="text-section-title font-semibold text-neutral-900">
                    Discord channels
                  </h2>
                  <p className="text-sm text-neutral-600">
                    Create this course&apos;s declared categories and channels
                    in{' '}
                    {savedServerName !== undefined && savedServerName !== null
                      ? `the Discord server "${savedServerName}"`
                      : 'the Discord server chosen above'}
                    .
                  </p>
                  <ScaffoldButton
                    organizationId={organizationId}
                    courseId={courseId}
                    // WEB-80 — follows the *saved* server, not unsaved
                    // edits: the job runs against the stored course.
                    disabled={
                      savedServerId === undefined || serverEditedSinceSave
                    }
                    // SRV-6 — `ScaffoldButton` has no route access of
                    // its own; when its own click-time check finds no
                    // active Discord server binding, it confirms and then
                    // defers to this to take the person to the
                    // organization's Discord page, where `InstallButton`
                    // lives. Routed through `confirmDiscard()` first — the
                    // same unsaved-changes prompt `handleCancel` (above)
                    // uses for its own leave-the-editor navigation — since
                    // this, like Cancel, unmounts the whole editor: a
                    // dirty category/channel edit on this very tab would
                    // otherwise vanish with no prompt the moment "Connect
                    // a server" is clicked, unlike every other way out of
                    // this form.
                    onConnectDiscord={goToConnectDiscord}
                    onSettled={rereadCourse}
                  />
                  {serverEditedSinceSave && (
                    <p className="text-sm text-neutral-600">
                      Save to apply the server change first.
                    </p>
                  )}
                </section>
              </>
            )}
          </div>

          <div
            role="tabpanel"
            id="course-tabpanel-roster"
            aria-labelledby="course-tab-roster"
            hidden={activeTab !== 'roster'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('roster') && (
              <>
                {/* WEB-21/ROST-9..12: a course's roster import. Mounted
                    only once this tab is first visited (rework round 1,
                    must-fix 1) — an in-flight job's own poll and its
                    ROST-11/12 per-row report used to be killed outright by
                    switching away from this tab mid-import. */}
                <section
                  aria-label="Roster import"
                  className="flex flex-col gap-2"
                >
                  <h2 className="text-section-title font-semibold text-neutral-900">
                    Roster
                  </h2>
                  <p className="text-sm text-neutral-600">
                    {baseline.discordEnabled
                      ? 'Import a class roster to enrol every student and create their private Discord channel.'
                      : 'Import a class roster to add students by email address. Each student is added to the course when they sign in to Bloombot with the address on the roster. No email is sent — let your students know to sign in.'}
                  </p>
                  <RosterImport
                    organizationId={organizationId}
                    courseId={courseId}
                    courseTitle={form.title}
                    discordEnabled={baseline.discordEnabled}
                    onSettled={rereadCourse}
                    {...(viewerAccountId !== undefined
                      ? { viewerAccountId }
                      : {})}
                  />
                </section>
              </>
            )}
          </div>

          <div
            role="tabpanel"
            id="course-tabpanel-people"
            aria-labelledby="course-tab-people"
            hidden={activeTab !== 'people'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('people') && (
              <section aria-label="People" className="flex flex-col gap-2">
                <h2 className="text-section-title font-semibold text-neutral-900">
                  People
                </h2>
                <p className="text-sm text-neutral-600">
                  Everyone this course has ever enrolled, however they were
                  admitted. Ending stops someone asking this course without
                  deleting their transcript; reinstating undoes an end.
                </p>
                <CoursePeople
                  organizationId={organizationId}
                  courseId={courseId}
                  navigate={navigate}
                />
              </section>
            )}
          </div>

          {/* WEB-63 — this course's own usage: the same figures
              `pages/Usage.tsx` reports for it, laid out for a tab about one
              course rather than a list of every course in the
              organization. No spending-cap form here — that is the
              organization's own, owner-only control
              (`components/CourseUsage.tsx`'s own module comment). */}
          <div
            role="tabpanel"
            id="course-tabpanel-usage"
            aria-labelledby="course-tab-usage"
            hidden={activeTab !== 'usage'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('usage') && (
              <CourseUsage
                organizationId={organizationId}
                courseId={courseId}
              />
            )}
          </div>

          {/* WEB-64 — this course's own transcripts: the same browser
              `pages/Transcripts.tsx` shows once a project and course are
              chosen, with both already chosen here — no picker at all
              (`components/TranscriptBrowser.tsx`'s own module comment). */}
          <div
            role="tabpanel"
            id="course-tabpanel-transcripts"
            aria-labelledby="course-tab-transcripts"
            hidden={activeTab !== 'transcripts'}
            className="flex flex-col gap-6"
          >
            {visitedTabs.has('transcripts') && (
              <TranscriptBrowser
                key={courseId}
                organizationId={organizationId}
                courseId={courseId}
                isOwner={isOwner}
              />
            )}
          </div>
        </>
      )}

      {error && <ErrorMessage error={error} />}
      {halfSaved && (
        <p role="status" className="text-sm text-neutral-600">
          Your instructions were saved before this was refused, and stay saved —
          discarding now would only discard the settings above.
        </p>
      )}

      {/* SRV-13 — beside Save, so it is seen whichever tab is showing. */}
      {unconfirmedDeletion !== undefined && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-sm text-danger-700">
            No answer arrived, so it is not known whether {unconfirmedDeletion}{' '}
            is being deleted. Reload the course before saving.
          </p>
          <Button variant="secondary" onClick={() => void reloadCourse()}>
            Reload course
          </Button>
        </div>
      )}

      {/* WEB-91 — likewise for the deletions a sync asked for. */}
      {removals.unanswered && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="text-sm text-danger-700">
            No answer arrived, so it is not known whether the deletion was
            started. The sync did not start. Reload the course before trying
            again.
          </p>
          <Button variant="secondary" onClick={() => void reloadCourse()}>
            Reload course
          </Button>
        </div>
      )}

      {/* WEB-15/WEB-35: the one primary action this form offers, always
          visible regardless of which tab is showing — an edit made on one
          tab is never stranded when someone is looking at another.
          WEB-43: disabled whenever there is nothing to save (`!isDirty`), on
          top of the two in-flight guards that already covered a save
          underway (`saving`) and the tab prompt's own "Save changes"
          (`switchSaving`) — the label itself no longer doubles as the
          progress indicator (below), so it reads `Save course` in every
          state, including this one. A row, not a lone button, now that the
          progress/confirmation message sits beside it rather than inside
          it; `flex-wrap` keeps the pair readable rather than clipped on a
          narrow viewport, where the message drops to its own line under the
          button instead of overflowing. */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="primary"
          onClick={() => void saveFromButton()}
          disabled={
            saving ||
            switchSaving ||
            deletingFromDiscord ||
            unconfirmedDeletion !== undefined ||
            !isDirty
          }
        >
          Save course
        </Button>
        {/* WEB-43 (review round 1, must-fix 3): one `role="status"` node,
            always present, whose *text* changes between idle/saving/saved —
            not three separately mounted-and-unmounted paragraphs. A live
            region generally has to already be in the accessibility tree
            before its content changes for a screen reader to announce the
            change; a region inserted at the same moment as the text it
            carries is commonly missed entirely — which is why the old
            relabelled button (an existing node's accessible name changing)
            announced, and the three-paragraph version would not have.
            `justSaved && !isDirty` (must-fix 2): `justSaved` alone does not
            mean the form is actually clean — an edit on the Instructions
            tab that was never part of this save, or a `courses.save`
            response that does not exactly echo what was typed, both leave
            `isDirty` true straight through a "successful" save, and `Saved`
            beside a still-dirty, still-enabled button is exactly the lie
            the brief warned against. Reading this off a value on every
            render, rather than an effect that only fires on `isDirty`'s own
            *transition* (removed), is what covers both — `useEffect(() =>
            ..., [isDirty])` never re-runs while `isDirty` stays `true`, so
            it could never have cleared this. */}
        <p role="status" className="text-sm text-neutral-600">
          {saving || switchSaving
            ? 'Saving…'
            : justSaved && !isDirty
              ? 'Saved'
              : ''}
        </p>
      </div>
    </section>
  )
}
