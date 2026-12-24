/**
 * WEB-32/WEB-34: the canonical address for every signed-in screen this
 * panel renders, and the hand-rolled parser/builder pair that is the only
 * thing in `apps/web` allowed to know what one of these paths looks like —
 * `App.tsx`, `pages/Shell.tsx`, `pages/ProjectsPanel.tsx` and
 * `pages/Chat.tsx` all read and write addresses through `parseRoute`/
 * `buildPath` alone, never a hand-concatenated template string of their
 * own, the same "nothing in the app ever hand-concatenates a path" the
 * brief for this slice states directly. No router library — `App.tsx`'s
 * own former module comment already gave the reasoning for that
 * ("a shell this small does not need one"), unchanged by this slice; this
 * module is what replaces the regex-per-path checks that comment used to
 * describe.
 *
 * `Route` is a discriminated union on `kind`, one variant per address in
 * the brief's own URL scheme plus `'not-found'` — the same shape `App.tsx`'s
 * own (now retired) `SessionState` already used one level up, and the same
 * "switch on a `kind`, never on a raw string" discipline this codebase
 * already holds itself to elsewhere (`pages/ProjectsPanel.tsx`'s own
 * `View`, before this slice).
 *
 * `parseRoute`/`buildPath` are exact inverses for every named variant —
 * `tests/routing.test.ts` proves the round trip for each one — with one
 * asymmetry, by design: `buildPath({ kind: 'not-found' })` returns a path
 * that itself parses back to `'not-found'` (nothing else claims it), but
 * `'not-found'` is never a path this module *expects* to be built from a
 * real navigation — nothing in this app ever asks to go there on purpose;
 * it is what `parseRoute` returns for a pathname none of the rules below
 * recognise. It still has to build to *something* for the round-trip
 * property to hold uniformly across every variant, without a special case
 * carved out for the one kind that is not really an address.
 */

/**
 * WEB-35 — the five named panes `pages/CourseEditor.tsx` renders for an
 * existing course, one per address segment. A bare `/courses/:courseId`
 * (no tab segment at all) parses to `'general'` — see `parseRoute`'s own
 * comment on that rule — but `buildPath` never relies on that default: it
 * always emits the explicit tab segment, so every address this app itself
 * constructs is the exact one that would parse back to it.
 *
 * The single source of truth for the five ids — the type below, the
 * runtime guard (`isCourseEditorTab`) and `pages/CourseEditor.tsx`'s own
 * tab bar (which maps this same array into id/label pairs) all derive from
 * this one array, rather than each spelling the five names out separately
 * (a rework finding: a sixth tab used to mean editing three places that
 * had to agree by hand).
 */
export const COURSE_EDITOR_TABS = [
  'general',
  'ai',
  'discord',
  'roster',
  'people',
  // WEB-63/WEB-64 — this course's own usage and transcripts, laid out for a
  // screen about one course rather than the organization-wide `pages/Usage.tsx`/
  // `pages/Transcripts.tsx`. `isCourseEditorTab`'s own runtime guard and
  // `pages/CourseEditor.tsx`'s own `TAB_LABELS` both derive from this array
  // (this array's own module comment), so both new tabs need nothing edited
  // there beyond a label.
  'usage',
  'transcripts',
] as const

export type CourseEditorTab = (typeof COURSE_EDITOR_TABS)[number]

/**
 * WEB-69 — the five tabs `pages/OrganizationSettings.tsx` renders, one per
 * address segment, the same "one array the type, the parser's runtime guard
 * and the tab bar all agree with" shape `COURSE_EDITOR_TABS` above already
 * gives WEB-35. Discord, Team, Usage and Jobs are the SPEC's own four
 * (WEB-69's own text); General is a fifth, added by this slice's own
 * decision (`docs/DECISIONS.md`) — the organization's own name (WEB-57's
 * existing rename capability) and, at its own bottom, the Danger zone
 * (WEB-72/DATA-7's delete-organization control, which used to sit at the
 * bottom of `components/Team.tsx`). First in the array, so it is also the
 * default tab a bare `/settings` (or a fresh visit to the screen) opens
 * on — the organization's own name is the most orienting thing to land on,
 * the same reasoning a course's own General tab is `COURSE_EDITOR_TABS[0]`.
 */
export const ORGANIZATION_SETTINGS_TABS = [
  'general',
  'discord',
  'team',
  'usage',
  'jobs',
] as const

export type OrganizationSettingsTab =
  (typeof ORGANIZATION_SETTINGS_TABS)[number]

/** WEB-32 — an organization-scoped screen inside `pages/ProjectsPanel.tsx`; a deep link only ever carries the ids the address itself names (a `projectId`, a `courseId`), never the whole record — `pages/ProjectsPanel.tsx`'s own module comment has how those ids are resolved into the `Project`/`Course` the screens underneath actually take. */
export type ProjectsRoute =
  | { kind: 'projects'; organizationId: string }
  | { kind: 'project-courses'; organizationId: string; projectId: string }
  | { kind: 'new-course'; organizationId: string; projectId: string }
  | {
      kind: 'course-editor'
      organizationId: string
      projectId: string
      courseId: string
      /** WEB-35 — always a concrete tab, never absent: `parseRoute` fills in `'general'` for a bare URL, so nothing downstream has to know the segment is optional. */
      tab: CourseEditorTab
    }

/**
 * WEB-36 — a transcript link from `components/CoursePeople.tsx` names both
 * the course and the person it points at, so the transcripts screen can
 * open with the right one already read rather than three empty pickers.
 * `personId` without a `courseId` is not a meaningful address (there is
 * nothing for it to filter) — deliberately unrepresentable, not merely
 * refused at parse time: the second variant is the only one that carries a
 * `personId` at all, and it requires `courseId` alongside it, so a caller
 * cannot construct the invalid pairing in the first place. The bare first
 * variant is this screen's own long-standing landing address, unchanged.
 */
export type TranscriptsRoute =
  | { kind: 'transcripts'; organizationId: string }
  | {
      kind: 'transcripts'
      organizationId: string
      courseId: string
      personId?: string
    }

/** WEB-32 — every other organization-scoped drawer destination `pages/Shell.tsx` renders directly, plus Chat, whose `courseId` is optional (no course chosen yet — `pages/Chat.tsx`'s own module comment on what that renders). */
export type OrganizationRoute =
  | ProjectsRoute
  | { kind: 'chat'; organizationId: string; courseId?: string }
  | TranscriptsRoute
  // WEB-69 — Discord, Team, Usage and Jobs were each their own route kind
  // (and their own drawer entry); they are now one screen, one tab each
  // (`ORGANIZATION_SETTINGS_TABS`'s own comment on the fifth, General).
  // `buildPath` no longer has a case for any of the four old kinds —
  // `parseRoute` still recognises their old addresses, mapping each to this
  // same kind at the tab it named, so a bookmark or a shared link keeps
  // working (`legacyOrganizationSettingsRedirect`, below).
  | {
      kind: 'organization-settings'
      organizationId: string
      tab: OrganizationSettingsTab
    }
  // WEB-47 — the MCP setup/instructions tab, the same audience as Chat
  // (`pages/Shell.tsx`'s own module comment on LINK-10); no id of its own
  // beyond the organization, since the connector URL and instructions it
  // renders (`pages/Mcp.tsx`) do not vary by course.
  | { kind: 'mcp'; organizationId: string }

/** WEB-34 — `/account` is deliberately not organization-scoped (the brief's own words); `pages/Shell.tsx` is the one place this and every `OrganizationRoute` below are ever rendered. */
export type AccountRoute = { kind: 'account' }

/**
 * WEB-55 — `/choose-organization`, the arrival list a multi-organization
 * account lands on when nothing else already named a destination
 * (`App.tsx#resolveHomeRoute`'s own module comment has the full ordering).
 * Deliberately outside `ShellRoute`, the same "not organization-scoped"
 * reason `AccountRoute` is above — this address names no organization
 * either, and `App.tsx` renders it directly, wrapped in `SignedInChrome`
 * like every other standalone signed-in page, rather than through
 * `pages/Shell.tsx`.
 *
 * Not `/organizations` (code review, must-fix 1): `vite.config.ts`'s own
 * `proxy` maps that exact segment to `apps/api` — for both
 * `server.proxy`/`preview.proxy`, Vite matches a proxy context with a bare
 * `url.startsWith(context)` — and `docs/DEPLOY_DROPLET.md`'s own nginx
 * block does the identical thing in production (`location /organizations/`).
 * A page address sharing that top-level segment is exactly the collision
 * this file's own `parseRoute` module comment and `/admin`/`/platform-admin`
 * (below) already state the rule against: it would 404 at the proxy on a
 * hard reload or a bookmark, never reaching this app's own router at all —
 * invisible to a component or `useRoute` test, which never asks a real
 * proxy to resolve anything, and invisible to an e2e spec that only ever
 * reaches this address by client-side `pushState`, never a fresh
 * `page.goto`. `e2e/organizations-arrival.spec.ts` now covers a direct
 * `page.goto` for exactly this reason.
 */
export type OrganizationsRoute = { kind: 'organizations' }

/** Every address `pages/Shell.tsx` can render — an organization-scoped screen, or the one account-level exception. */
export type ShellRoute = OrganizationRoute | AccountRoute

/**
 * WEB-33 — every address `pages/Admin.tsx` renders, under its own
 * `/platform-admin` prefix (deliberately distinct from `apps/api`'s own
 * `/admin` mount — `App.tsx`'s own module comment has why). `'platform-admin'`
 * itself is kept as the console's one entry point from outside the app — it
 * resolves to `'admin-organizations'` and replaces, the same "one-time
 * landing address, not somewhere back should return into" treatment `App.tsx`'s
 * own `'home'` already gets — while every address beneath it is a real,
 * bookmarkable screen `pages/Admin.tsx` navigates between with an ordinary
 * push.
 */
export type AdminRoute =
  | { kind: 'platform-admin' }
  | { kind: 'admin-organizations' }
  | { kind: 'admin-organization'; organizationId: string }
  | { kind: 'admin-deletions' }
  // WEB-53 — the Courses screen: every pending and approved course, across
  // every organization, the same "no organization of its own" shape
  // `admin-organizations` already has.
  | { kind: 'admin-courses' }
  // ADMIN-16 — the denied courses, `/platform-admin/courses/archived`.
  | { kind: 'admin-courses-archived' }
  // ADMIN-6 — one course's own settings, read-only, reached by clicking a
  // row on `admin-courses` — the same "own address, reached from the list"
  // shape `admin-organization` already has for an organization.
  | { kind: 'admin-course'; courseId: string }
  // ADMIN-8 — a project's own console screen, reached from a link on
  // `admin-organization` (or, once a course names its own project,
  // `admin-course`) — the same "own address, reached from another screen's
  // link" shape `admin-course` already has.
  | { kind: 'admin-project'; projectId: string }
  // ADMIN-10 — the Users list, `/platform-admin/users`: every account on
  // the platform, the same "no organization of its own" shape
  // `admin-courses` already has.
  | { kind: 'admin-accounts' }
  // ADMIN-11 — one account's own console screen, reached from a row on
  // `admin-accounts` or a link naming an account anywhere else in the
  // console.
  | { kind: 'admin-account'; accountId: string }

/**
 * Every address this whole app can be asked to render, signed in or out.
 * The five below `ShellRoute` are unchanged by this slice (`App.tsx`'s own
 * module comment on why: a one-time entry point, never somewhere "back"
 * should return into) — folded into this one union anyway, so `App.tsx`
 * switches on `route.kind` throughout rather than mixing that with raw
 * `pathname` string comparisons for some paths and not others.
 */
export type Route =
  | ShellRoute
  | AdminRoute
  | OrganizationsRoute
  | { kind: 'home' }
  | { kind: 'sign-in'; token: string }
  | { kind: 'discord-callback' }
  | { kind: 'connect'; organizationId: string }
  // LINK-11 — `/connected/:organizationId`, where `DiscordCallback` lands
  // once a Discord connection is confirmed, in place of returning to the
  // `'connect'` form (`App.tsx`'s own comment on `onConnected` has why).
  | { kind: 'connected'; organizationId: string }
  // MCP-11 — `${CONFIG.PUBLIC_APP_URL}/connect-assistant/:requestId`, the
  // address `apps/mcp/src/oauth-provider.ts#authorize` redirects the browser
  // to; `requestId` names the pending authorization
  // `apps/web/src/pages/ConnectAssistant.tsx` reads and decides. A path
  // segment rather than a query parameter — this module's own module
  // comment on why nothing else here carries one, and `parseRoute`/
  // `buildPath` are exact inverses only for what a pathname alone encodes.
  | { kind: 'connect-assistant'; requestId: string }
  | { kind: 'join-link'; secret: string }
  | { kind: 'invitation'; secret: string }
  // The two published legal documents. Deliberately outside `ShellRoute` and
  // outside every signed-in tree: a privacy policy that needs an account to
  // read is not published, and Google's own OAuth review asks for one at a
  // public address.
  | { kind: 'privacy' }
  | { kind: 'terms' }
  | { kind: 'not-found' }

/**
 * `pathname.split('/')` with the empty segments a leading, trailing or
 * doubled slash produces filtered out — `/o/x/projects` and `/o/x/projects/`
 * parse identically, which costs nothing here and is one fewer way for a
 * hand-typed or bookmarked address to land on `'not-found'` for a reason
 * nobody would guess.
 */
function segmentsOf(pathname: string): string[] {
  return pathname.split('/').filter((segment) => segment.length > 0)
}

/** WEB-35 — a runtime guard for `CourseEditorTab`, since a URL segment is just a string until it is checked against the five names `pages/CourseEditor.tsx` actually renders; anything else (a typo, an old bookmark to a tab this app never had) is not a tab this scheme recognises, so `parseRoute` falls through to `'not-found'` rather than guessing. */
function isCourseEditorTab(segment: string): segment is CourseEditorTab {
  return (COURSE_EDITOR_TABS as readonly string[]).includes(segment)
}

/** WEB-69 — the same runtime guard as `isCourseEditorTab`, above, for `OrganizationSettingsTab`. */
function isOrganizationSettingsTab(
  segment: string
): segment is OrganizationSettingsTab {
  return (ORGANIZATION_SETTINGS_TABS as readonly string[]).includes(segment)
}

/**
 * WEB-32 — the parser half: a pathname to a `Route`. Every rule below reads
 * as a literal transcription of the brief's own URL scheme, matched by
 * segment count and literal segments rather than one combined regular
 * expression — `new-course`'s own `/courses/new` has to be checked before
 * `course-editor`'s `/courses/:courseId` (`new` would otherwise parse as a
 * course id), and segment-count-first makes that ordering obvious rather
 * than relying on regex alternation order to get it right silently.
 * Anything this function does not recognise — including every id segment
 * that came out empty, already filtered above — falls through to
 * `'not-found'`, never a `TypeError` or an unhandled variant.
 */
export function parseRoute(pathname: string): Route {
  const segments = segmentsOf(pathname)

  if (segments.length === 0) return { kind: 'home' }

  const [first, second, ...rest] = segments

  if (first === 'account' && segments.length === 1) return { kind: 'account' }

  // WEB-55 — the arrival list's own address, the same one-segment shape
  // `/account` above already has. `'choose-organization'`, not
  // `'organizations'` — `OrganizationsRoute`'s own doc comment has why that
  // exact segment is reserved for `vite.config.ts`'s own proxy.
  if (first === 'choose-organization' && segments.length === 1) {
    return { kind: 'organizations' }
  }

  if (first === 'privacy' && segments.length === 1) return { kind: 'privacy' }
  if (first === 'terms' && segments.length === 1) return { kind: 'terms' }

  // WEB-33 — the admin console's own sub-addresses, `/platform-admin/...`.
  // `/platform-admin` alone (no `second` at all) is the console's one entry
  // point (`AdminRoute`'s own doc comment on why); everything else here
  // reads as a literal transcription of the brief's own scheme, the same
  // segment-count-first discipline the `/o/:organizationId/...` tree below
  // already holds itself to.
  if (first === 'platform-admin') {
    if (segments.length === 1) return { kind: 'platform-admin' }
    if (second === 'organizations' && rest.length === 0) {
      return { kind: 'admin-organizations' }
    }
    if (second === 'organizations' && rest.length === 1 && rest[0]) {
      return { kind: 'admin-organization', organizationId: rest[0] }
    }
    if (second === 'deletions' && rest.length === 0) {
      return { kind: 'admin-deletions' }
    }
    if (second === 'courses' && rest.length === 0) {
      return { kind: 'admin-courses' }
    }
    // ADMIN-16 — matched before the `:courseId` rule below, so `archived` is
    // never read as a course id.
    if (second === 'courses' && rest.length === 1 && rest[0] === 'archived') {
      return { kind: 'admin-courses-archived' }
    }
    // ADMIN-6 — `/platform-admin/courses/:courseId`, matched after the
    // bare `/platform-admin/courses` above, the same "no segment, then one
    // segment" ordering `/platform-admin/organizations` and
    // `/platform-admin/organizations/:organizationId` already follow.
    if (second === 'courses' && rest.length === 1 && rest[0]) {
      return { kind: 'admin-course', courseId: rest[0] }
    }
    // ADMIN-8 — `/platform-admin/projects/:projectId`, the same one-segment
    // shape `admin-course` above already has.
    if (second === 'projects' && rest.length === 1 && rest[0]) {
      return { kind: 'admin-project', projectId: rest[0] }
    }
    // ADMIN-10/ADMIN-11 — `/platform-admin/users` and
    // `/platform-admin/users/:accountId`, the same bare-list-then-one-segment
    // pairing `organizations`/`courses` above already follow.
    if (second === 'users' && rest.length === 0) {
      return { kind: 'admin-accounts' }
    }
    if (second === 'users' && rest.length === 1 && rest[0]) {
      return { kind: 'admin-account', accountId: rest[0] }
    }
  }
  if (first === 'discord' && second === 'callback' && segments.length === 2) {
    return { kind: 'discord-callback' }
  }
  if (first === 'sign-in' && segments.length === 2 && second) {
    return { kind: 'sign-in', token: second }
  }
  if (first === 'connect' && segments.length === 2 && second) {
    return { kind: 'connect', organizationId: second }
  }
  if (first === 'connected' && segments.length === 2 && second) {
    return { kind: 'connected', organizationId: second }
  }
  if (first === 'connect-assistant' && segments.length === 2 && second) {
    return { kind: 'connect-assistant', requestId: second }
  }
  if (first === 'join' && segments.length === 2 && second) {
    return { kind: 'join-link', secret: second }
  }
  if (first === 'invitations' && segments.length === 2 && second) {
    return { kind: 'invitation', secret: second }
  }

  // WEB-32's own organization-scoped tree: `/o/:organizationId/...`.
  if (first === 'o' && second) {
    const organizationId = second
    if (rest.length === 1 && rest[0] === 'projects') {
      return { kind: 'projects', organizationId }
    }
    if (rest.length === 2 && rest[0] === 'projects' && rest[1]) {
      return { kind: 'project-courses', organizationId, projectId: rest[1] }
    }
    if (
      rest.length === 4 &&
      rest[0] === 'projects' &&
      rest[1] &&
      rest[2] === 'courses' &&
      rest[3] === 'new'
    ) {
      return { kind: 'new-course', organizationId, projectId: rest[1] }
    }
    // WEB-35 — a bare `/courses/:courseId`, with no tab segment at all,
    // parses to the General tab: the natural reading of "no tab named" for
    // a screen that used to be one long form with no tabs at all, and the
    // one choice that keeps every pre-WEB-35 bookmark or link into this
    // address (there are no others — this scheme has always required all
    // four segments here) landing on a real screen rather than
    // `'not-found'`. `buildPath` never emits this shorter form itself (its
    // own comment on `CourseEditorTab`) — this rule exists for addresses
    // this app did not build, not ones it did.
    if (
      rest.length === 4 &&
      rest[0] === 'projects' &&
      rest[1] &&
      rest[2] === 'courses' &&
      rest[3]
    ) {
      return {
        kind: 'course-editor',
        organizationId,
        projectId: rest[1],
        courseId: rest[3],
        tab: 'general',
      }
    }
    // WEB-35 — the explicit form, one segment per tab, the only one
    // `buildPath` itself ever produces. `rest[3] !== 'new'` mirrors the
    // same exclusion the `new-course` rule above states directly (must-fix
    // 4, rework round 1): without it, `/courses/new/general` read `new` as
    // a literal course id — `rest[3]` is truthy, so nothing else here would
    // catch it — and reached `getCourse(org, 'new')` instead of
    // `'not-found'`.
    if (
      rest.length === 5 &&
      rest[0] === 'projects' &&
      rest[1] &&
      rest[2] === 'courses' &&
      rest[3] &&
      rest[3] !== 'new' &&
      // `rest[4] !== undefined` looks redundant next to `rest.length === 5`
      // above, but it is not dead: `noUncheckedIndexedAccess` types
      // `rest[4]` as `string | undefined` no matter how many earlier
      // conditions already guarantee an element is there at that index —
      // TS does not narrow an index expression's type across separate
      // conditions the way it narrows a plain variable, so
      // `isCourseEditorTab(rest[4])` alone does not typecheck without
      // this. Confirmed against this repo's own compiler settings
      // (`tsc --build`, not a bare `--noEmit` on one project's own
      // solution file, which checks nothing at all) rather than assumed.
      rest[4] !== undefined &&
      isCourseEditorTab(rest[4])
    ) {
      return {
        kind: 'course-editor',
        organizationId,
        projectId: rest[1],
        courseId: rest[3],
        tab: rest[4],
      }
    }
    if (rest.length === 1 && rest[0] === 'chat') {
      return { kind: 'chat', organizationId }
    }
    if (rest.length === 2 && rest[0] === 'chat' && rest[1]) {
      return { kind: 'chat', organizationId, courseId: rest[1] }
    }
    if (rest.length === 1 && rest[0] === 'transcripts') {
      return { kind: 'transcripts', organizationId }
    }
    // WEB-36 — a course, and optionally the one person within it, named
    // directly in the address (`TranscriptsRoute`'s own comment on why a
    // `personId` never appears without a `courseId`, here or anywhere else
    // in this scheme).
    if (rest.length === 2 && rest[0] === 'transcripts' && rest[1]) {
      return { kind: 'transcripts', organizationId, courseId: rest[1] }
    }
    if (rest.length === 3 && rest[0] === 'transcripts' && rest[1] && rest[2]) {
      return {
        kind: 'transcripts',
        organizationId,
        courseId: rest[1],
        personId: rest[2],
      }
    }
    // WEB-69 — the settings screen's own canonical address, one segment per
    // tab, the same shape `course-editor` above already has for
    // `CourseEditorTab`. A bare `/settings` (no tab segment) lands on the
    // first tab, the same "no tab named" reading `course-editor`'s own bare
    // form gives — `buildPath` always emits the explicit tab, so this
    // shorter form is only ever something a caller typed or bookmarked, not
    // something this app itself constructs.
    if (
      rest.length === 2 &&
      rest[0] === 'settings' &&
      rest[1] &&
      isOrganizationSettingsTab(rest[1])
    ) {
      return { kind: 'organization-settings', organizationId, tab: rest[1] }
    }
    if (rest.length === 1 && rest[0] === 'settings') {
      return {
        kind: 'organization-settings',
        organizationId,
        tab: ORGANIZATION_SETTINGS_TABS[0],
      }
    }
    // WEB-69 — the four addresses this screen replaces, kept parsing to the
    // tab each one named: an existing bookmark or link into
    // `/o/:id/discord|team|usage|jobs` still opens the right tab, even
    // though `buildPath` no longer builds any of the four itself.
    // `legacyOrganizationSettingsRedirect`, below, is what corrects the
    // address bar to the canonical form once one of these is actually
    // visited, so the address of record does not linger on the retired one.
    if (rest.length === 1 && rest[0] === 'discord') {
      return { kind: 'organization-settings', organizationId, tab: 'discord' }
    }
    if (rest.length === 1 && rest[0] === 'team') {
      return { kind: 'organization-settings', organizationId, tab: 'team' }
    }
    if (rest.length === 1 && rest[0] === 'usage') {
      return { kind: 'organization-settings', organizationId, tab: 'usage' }
    }
    if (rest.length === 1 && rest[0] === 'jobs') {
      return { kind: 'organization-settings', organizationId, tab: 'jobs' }
    }
    // WEB-47 — the MCP tab's own landing address.
    if (rest.length === 1 && rest[0] === 'mcp') {
      return { kind: 'mcp', organizationId }
    }
  }

  return { kind: 'not-found' }
}

/**
 * WEB-32 — the builder half, `parseRoute`'s exact inverse: nothing in this
 * app hand-concatenates a path, it builds a `Route` value and calls this.
 */
// The ids interpolated below are never escaped, deliberately: every one of
// them is a server-generated UUID (`crypto.randomUUID()`, `@bloombot/db`'s
// own repos), so there is no URL-significant character for
// `encodeURIComponent` to escape, and escaping would only make the address
// bar harder to read for the ids this app actually builds. An id from
// anywhere else does not reach this function — an address a *visitor*
// typed goes through `parseRoute`, which never hands its segments back to
// `buildPath` without a matching route first.
export function buildPath(route: Route): string {
  switch (route.kind) {
    case 'home':
      return '/'
    case 'account':
      return '/account'
    case 'organizations':
      return '/choose-organization'
    case 'privacy':
      return '/privacy'
    case 'terms':
      return '/terms'
    case 'platform-admin':
      return '/platform-admin'
    case 'admin-organizations':
      return '/platform-admin/organizations'
    case 'admin-organization':
      return `/platform-admin/organizations/${route.organizationId}`
    case 'admin-deletions':
      return '/platform-admin/deletions'
    case 'admin-courses':
      return '/platform-admin/courses'
    case 'admin-courses-archived':
      return '/platform-admin/courses/archived'
    case 'admin-course':
      return `/platform-admin/courses/${route.courseId}`
    case 'admin-project':
      return `/platform-admin/projects/${route.projectId}`
    case 'admin-accounts':
      return '/platform-admin/users'
    case 'admin-account':
      return `/platform-admin/users/${route.accountId}`
    case 'discord-callback':
      return '/discord/callback'
    case 'sign-in':
      return `/sign-in/${route.token}`
    case 'connect':
      return `/connect/${route.organizationId}`
    case 'connected':
      return `/connected/${route.organizationId}`
    case 'connect-assistant':
      return `/connect-assistant/${route.requestId}`
    case 'join-link':
      return `/join/${route.secret}`
    case 'invitation':
      return `/invitations/${route.secret}`
    case 'projects':
      return `/o/${route.organizationId}/projects`
    case 'project-courses':
      return `/o/${route.organizationId}/projects/${route.projectId}`
    case 'new-course':
      return `/o/${route.organizationId}/projects/${route.projectId}/courses/new`
    case 'course-editor':
      // WEB-35 — always the explicit tab segment (`CourseEditorTab`'s own
      // comment on why): `route.tab` is never absent, so there is no
      // "default" case here to fall back to the shorter form `parseRoute`
      // also accepts.
      return `/o/${route.organizationId}/projects/${route.projectId}/courses/${route.courseId}/${route.tab}`
    case 'chat':
      return route.courseId === undefined
        ? `/o/${route.organizationId}/chat`
        : `/o/${route.organizationId}/chat/${route.courseId}`
    case 'transcripts':
      // WEB-36 — both `TranscriptsRoute` variants share `kind: 'transcripts'`
      // (`TranscriptsRoute`'s own comment on why `personId` alone is
      // unrepresentable), so a `switch` on `route.kind` alone does not
      // narrow between them — `'courseId' in route` does, the same way
      // `route.tab`'s absence is checked elsewhere in this file by testing
      // for the property rather than the (identical) `kind`.
      return 'courseId' in route
        ? route.personId === undefined
          ? `/o/${route.organizationId}/transcripts/${route.courseId}`
          : `/o/${route.organizationId}/transcripts/${route.courseId}/${route.personId}`
        : `/o/${route.organizationId}/transcripts`
    case 'organization-settings':
      // WEB-69 — always the explicit tab segment, the same `course-editor`
      // discipline just above: `route.tab` is never absent, so there is no
      // "default" case here falling back to the shorter form `parseRoute`
      // also accepts.
      return `/o/${route.organizationId}/settings/${route.tab}`
    case 'mcp':
      return `/o/${route.organizationId}/mcp`
    // Never actually navigated to on purpose (this file's own module
    // comment) — a path that itself parses back to `'not-found'`, which is
    // all the round-trip property above needs from it.
    case 'not-found':
      return '/not-found'
  }
}

/** `App.tsx`'s own guard for whether `route` is one `pages/Shell.tsx` can render at all, before it ever constructs the `<Shell>` element — the org id (or account) accessibility check that decides *between* rendering it and a not-found screen lives in `App.tsx` itself, since it needs the signed-in account's own memberships to answer. */
export function isShellRoute(route: Route): route is ShellRoute {
  switch (route.kind) {
    case 'projects':
    case 'project-courses':
    case 'new-course':
    case 'course-editor':
    case 'chat':
    case 'transcripts':
    case 'organization-settings':
    case 'mcp':
    case 'account':
      return true
    default:
      return false
  }
}

/** WEB-33 — `App.tsx`'s own guard for whether `route` is one `pages/Admin.tsx` can render, the same "narrow before constructing the element" shape `isShellRoute` already gives `pages/Shell.tsx`. */
export function isAdminRoute(route: Route): route is AdminRoute {
  switch (route.kind) {
    case 'platform-admin':
    case 'admin-organizations':
    case 'admin-organization':
    case 'admin-deletions':
    case 'admin-courses':
    case 'admin-courses-archived':
    case 'admin-course':
    case 'admin-project':
    case 'admin-accounts':
    case 'admin-account':
      return true
    default:
      return false
  }
}

/** `pages/ProjectsPanel.tsx`'s own guard for the four routes it renders, narrowing `ShellRoute` down to `ProjectsRoute` the same way `isShellRoute` narrows `Route`. */
export function isProjectsRoute(route: Route): route is ProjectsRoute {
  switch (route.kind) {
    case 'projects':
    case 'project-courses':
    case 'new-course':
    case 'course-editor':
      return true
    default:
      return false
  }
}

/**
 * WEB-35/WEB-16 — true when `a` and `b` are the same course editor screen,
 * differing at most in which tab is showing. `routing/useRoute.ts`'s own
 * `popstate` handler uses this to bypass the unsaved-changes guard for a
 * Back/Forward that only moves the tab: nothing on screen actually
 * unmounts for that move (`pages/CourseEditor.tsx` keeps every visited
 * tab's panel mounted, hidden, precisely so a tab switch is never a real
 * "leave"), so treating it as one produced a modal that lied — "Discard
 * changes" discarded nothing (there was nothing to discard), and "Keep
 * editing" stranded the reader on whichever tab the pop had already moved
 * the address to. This decision belongs here, next to the rest of what
 * this module already knows about a course editor's own address, rather
 * than inline in the hook, which has no other reason to know the shape of
 * a `course-editor` route at all.
 */
export function isSameCourseEditorScreen(a: Route, b: Route): boolean {
  return (
    a.kind === 'course-editor' &&
    b.kind === 'course-editor' &&
    a.organizationId === b.organizationId &&
    a.projectId === b.projectId &&
    a.courseId === b.courseId
  )
}

/**
 * WEB-69 — the same "only the tab moved, nothing on screen actually
 * unmounted" recognition `isSameCourseEditorScreen` above already gives the
 * course editor, for `pages/OrganizationSettings.tsx`'s own tabs: every
 * visited tab there stays mounted too (that file's own module comment), so
 * a Back/Forward that only moves between them is not a "leave" a navigation
 * guard should ask about either.
 */
export function isSameOrganizationSettingsScreen(a: Route, b: Route): boolean {
  return (
    a.kind === 'organization-settings' &&
    b.kind === 'organization-settings' &&
    a.organizationId === b.organizationId
  )
}

/**
 * WEB-69 — `/o/:id/discord|team|usage|jobs` still parse (above), but this
 * app no longer builds any of the four, and the address bar should not
 * linger on a retired one once actually visited: `routing/useRoute.ts` calls
 * this on every mount and `popstate`, and replaces the address with what it
 * returns whenever it is not `undefined`. Narrow on purpose — a `RegExp`
 * naming exactly these four legacy segments, rather than "the pathname does
 * not equal `buildPath(parseRoute(pathname))`" for every route — that
 * broader check would also rewrite an address `parseRoute` sends to
 * `'not-found'`, which this app deliberately leaves in the address bar
 * unchanged (this file's own module comment on why `'not-found'` is never
 * actually navigated to on purpose).
 */
// A trailing slash (`/o/x/team/`) still names the legacy address — `rest`
// (`parseRoute`'s own path split, above) already ignores a trailing empty
// segment, so this regex would otherwise miss exactly the address it
// parses, and never correct the address bar for it.
const LEGACY_ORGANIZATION_SETTINGS_PATH =
  /^\/o\/[^/]+\/(discord|team|usage|jobs)\/?$/

export function legacyOrganizationSettingsRedirect(
  pathname: string
): string | undefined {
  if (!LEGACY_ORGANIZATION_SETTINGS_PATH.test(pathname)) return undefined
  return buildPath(parseRoute(pathname))
}

/** The drawer tab a `ShellRoute` belongs under (`pages/Shell.tsx`'s own `navGroups`) — every `ProjectsRoute` variant collapses to `'projects'`, matching `pages/ProjectsPanel.tsx`'s own single entry in that drawer. */
export type Tab =
  | 'projects'
  | 'chat'
  | 'transcripts'
  // WEB-69 — one tab in place of the four (`OrganizationRoute`'s own module
  // comment on why); the drawer's own "Organization settings" entry is
  // current on any of `ORGANIZATION_SETTINGS_TABS`, not only one of them.
  | 'organization-settings'
  | 'mcp'
  | 'account'

export function tabForRoute(route: ShellRoute): Tab {
  if (isProjectsRoute(route)) return 'projects'
  return route.kind
}

/**
 * The inverse of `tabForRoute` for the tabs that are exactly one address
 * each — every `ProjectsRoute` variant besides plain `'projects'` carries an
 * id nothing outside `pages/ProjectsPanel.tsx` itself has a reason to name,
 * so this only ever builds the tab's own landing address. `pages/Shell.tsx`
 * uses this everywhere a click or an organization switch needs to land on
 * "this tab, this organization" with no further id in mind — a nav item,
 * the home control, switching organizations away from a screen with no
 * counterpart in the new one (`pages/Shell.tsx`'s own module comment on that
 * rule).
 */
export function routeForTab(tab: Tab, organizationId: string): ShellRoute {
  if (tab === 'account') return { kind: 'account' }
  // WEB-36 — `'transcripts'` is spelled out on its own, same as
  // `'account'` above: `TranscriptsRoute`'s own two variants no longer
  // share one shape (the second carries a required `courseId`), so the
  // generic `{ kind: tab, organizationId }` below no longer has a single
  // type it can be for every `Tab` — this is always the bare landing
  // address, never one naming a course.
  if (tab === 'transcripts') return { kind: 'transcripts', organizationId }
  // WEB-69 — switching to the settings screen with no tab already in mind
  // (an organization switch made while sitting on it — `landingForOrganizationSwitch`,
  // `components/SignedInChrome.tsx`) lands on the first tab, the same
  // "no tab named" default `parseRoute`'s own bare `/settings` gives.
  if (tab === 'organization-settings') {
    return {
      kind: 'organization-settings',
      organizationId,
      tab: ORGANIZATION_SETTINGS_TABS[0],
    }
  }
  return { kind: tab, organizationId }
}
