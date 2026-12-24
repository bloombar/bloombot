/**
 * The whole panel, routed by `routing/route.ts` (WEB-32/WEB-34) — this file
 * parses `window.location.pathname` into a `Route` exactly once, through
 * `routing/useRoute.ts`'s own hook, and switches on `route.kind` throughout
 * rather than the raw pathname string comparisons this file used to hold
 * (the `routing/` module's own doc comments carry the "why no router
 * library" reasoning this file's module comment used to state itself).
 *
 *  - `route.kind === 'sign-in'` — an emailed link lands here
 *    (`pages/RedeemLink.tsx`).
 *  - `route.kind === 'discord-callback'` — Discord's own OAuth redirect
 *    lands here (`pages/DiscordCallback.tsx`), for either the install flow
 *    or LINK-7's connect flow (that page's own module comment on how it
 *    tells the two apart).
 *  - `route.kind === 'connect'` — LINK-1/LINK-2's own invitation address
 *    (`pages/Connect.tsx`); reachable signed in *or* signed out, unlike
 *    every other route below, since a Discord invitation cannot know which
 *    it will be.
 *  - `route.kind === 'connected'` — LINK-11's own confirmation, where a
 *    confirmed Discord connect lands (`pages/Connected.tsx`); reachable
 *    signed in or signed out, the identical reason `'connect'` is above.
 *  - `route.kind === 'connect-assistant'` — MCP-11's own assistant
 *    connection address (`pages/ConnectAssistant.tsx`), reachable signed in
 *    or signed out for the identical reason `'connect'` is above.
 *  - `route.kind === 'join-link'` — ENRL-8's own course join link
 *    (`pages/JoinLink.tsx`); reachable signed in or signed out, for the
 *    identical reason `'connect'` is above — a course join link is shared
 *    with a whole class, most of whom have never signed in before.
 *  - `route.kind === 'invitation'` — ENRL-10's own membership invitation
 *    (`pages/Invitation.tsx`); reachable signed in or signed out, the same
 *    reason `'join-link'` is above — the account an invitation is addressed
 *    to may never have signed in before.
 *  - an `AdminRoute` (`routing/route.ts`) — ADMIN-4's console
 *    (`pages/Admin.tsx`), with WEB-33's own sub-addresses now real screens
 *    inside it (that page's own module comment has the breakdown);
 *    reachable by any signed-in account (deliberately *not* `/admin`,
 *    `apps/api`'s own mount for this screen's reads and writes — see
 *    `vite.config.ts`'s own comment on that path), with `routes/admin.ts`
 *    the one place AUTH-4 is actually enforced.
 *  - a `ShellRoute` (`routing/route.ts`) naming an organization or the
 *    account screen — the signed-in shell (`pages/Shell.tsx`), once this
 *    account's own accessibility to it is checked (below). WEB-44: a
 *    `ShellRoute` carried on a sign-in redemption (`returnToShell`, below)
 *    is checked before it is ever rendered, not after — an unreachable
 *    destination there resolves to the account's own default organization
 *    instead, since the reason is a stale delivery, not a person's own
 *    typed address.
 *  - `route.kind === 'organizations'` — WEB-55's own arrival list
 *    (`pages/Organizations.tsx`), reached at its own address and rendered
 *    wrapped in `SignedInChrome` (`renderOrganizationsList`, below), acting
 *    in the account's own default organization for the header's sake, since
 *    this address itself names none. `resolveHomeRoute` (below) is what
 *    lands `/` here for an account with more than one organization and no
 *    other destination in play.
 *  - `route.kind === 'home'` — resolved, once the session is known, to the
 *    account's own canonical landing address and replaced (WEB-34) rather
 *    than rendered directly.
 *  - a `ShellRoute` naming an organization this account cannot see at all,
 *    or an address this panel does not recognise (`route.kind ===
 *    'not-found'`) — WEB-67: taken home the same way `'home'` itself is,
 *    replacing the history entry so Back does not return to the unusable
 *    address, rather than shown `pages/NotFound.tsx`. The console
 *    (`pages/Admin.tsx`'s own `isAdminRoute` branch, above) is deliberately
 *    excluded — an id the API reports as absent there is a fact an
 *    administrator needs told, not navigated away from — and so are
 *    `ProjectsPanel.tsx`/`Chat.tsx`, which still render `NotFound` for a
 *    project or course missing *inside* an organization this account can
 *    reach; this branch only ever sees the organization itself unreachable,
 *    or an address naming nothing this app parses at all.
 *  - none of the above, while the session itself is still being decided —
 *    the loading/unreachable screens, unchanged by this slice, decided by
 *    `GET /auth/me` (WEB-2: the session itself, never anything this app
 *    stored).
 *
 * WEB-34: every entry point above `ShellRoute`/`'home'` still replaces the
 * current history entry rather than pushing a new one — none of them are
 * places a visitor should be able to navigate back into (a redeemed,
 * single-use sign-in link; a completed OAuth callback; the one-time
 * resolution of `/` itself). Every navigation `pages/Shell.tsx` and the
 * screens beneath it make is an ordinary push, reachable by the browser's
 * own back and forward buttons — `routing/useRoute.ts`'s own `navigate`
 * pushes by default and only replaces when told to.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { resolveDefaultOrganization } from './account-default-organization.js'
import { ApiError, fetchMe } from './api/client.js'
import type { AccountSummary } from './api/types.js'
import { Button } from './components/Button.js'
import { SignedInChrome } from './components/SignedInChrome.js'
import { SignInHeader } from './components/SignInHeader.js'
import { LoadingStatus, Skeleton } from './components/Skeleton.js'
import { Admin } from './pages/Admin.js'
import { Connect } from './pages/Connect.js'
import { ConnectAssistant } from './pages/ConnectAssistant.js'
import { Connected } from './pages/Connected.js'
import { DiscordCallback } from './pages/DiscordCallback.js'
import { Invitation } from './pages/Invitation.js'
import { JoinLink } from './pages/JoinLink.js'
import { Organizations } from './pages/Organizations.js'
import { RedeemLink } from './pages/RedeemLink.js'
import { forgetCourseDeletions } from './hooks/course-deletion-outcomes.js'
import { Shell } from './pages/Shell.js'
import { SignIn } from './pages/SignIn.js'
import { Home } from './pages/Home.js'
import { StaticDocument } from './pages/StaticDocument.js'
import { privacyDocument } from './content/privacy.js'
import { termsDocument } from './content/terms.js'
import {
  buildPath,
  isAdminRoute,
  isShellRoute,
  parseRoute,
  type Route,
  type ShellRoute,
} from './routing/route.js'
import { useRoute } from './routing/useRoute.js'

// AUTH-6: the same-origin check every destination this app is ever handed —
// whether from a redeemed sign-in token (`returnToShell`, below) or, in
// principle, anywhere else — must pass before this app navigates to it.
// `@bloombot/auth` exports the identical `isSameOriginPath` this mirrors
// (`tokens.ts`'s own doc comment has the full reasoning, including why a
// char-code loop stands in for embedding a literal control character in the
// regex below); duplicated rather than imported, since `apps/web` may only
// ever import `@bloombot/schemas` from the workspace (PLAT-2, this app's own
// boundary rule — `api/types.ts`'s own module comment states it). A small,
// deliberately duplicated pure function, the same trade `docs/DECISIONS.md`'s
// D-34 already chose for `repos/course-join-links.ts`'s own `hashSecret`.
function isSameOriginPath(value: string): boolean {
  if (!/^\/(?!\/|\\)/.test(value)) return false
  for (let index = 0; index < value.length; index += 1) {
    if (value.charCodeAt(index) <= 0x20) return false
  }
  return true
}

type SessionState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'signed-in'; account: AccountSummary }
  // `fetchMe()` rejected outright — `apps/api` was unreachable
  // (`api/client.ts`'s own `network_error`) or answered with something this
  // app cannot make sense of. Distinct from `signed-out`: that is an answer
  // ("no session"), this is the absence of one (finding 3 of the WEB-1..6
  // rework — without this state, a rejected `fetchMe()` left `session` at
  // `loading` forever, an unhandled rejection and a permanent spinner).
  | { kind: 'unreachable' }

/**
 * WEB-34's own home resolution: `/` replaced, once the session is known,
 * with the account's canonical landing address — `/o/<active org>/projects`
 * for a member, `/o/<active org>/chat` for a connected-only person
 * (LINK-10's carve-out), mirroring `pages/Shell.tsx`'s own former
 * `effectiveTab` restriction one level up, at the address itself rather
 * than only at what renders under it.
 *
 * `joinedCourse`/`justInstalled` are consulted first, exactly as
 * `pages/Shell.tsx`'s own `activeOrganizationId` initializer did before
 * this slice — a just-redeemed join link picks its own organization *and*
 * course directly (WEB-25); a just-completed Discord install picks its own
 * organization (TEN-8), though never its own tab — an install still lands
 * on Projects, the ordinary default, exactly as it did before this slice.
 *
 * WEB-55 — checked next, once neither of those already named a
 * destination: an account belonging to (a member of, or connected to) more
 * than one organization lands on the arrival list (`pages/Organizations.tsx`)
 * instead of guessing which one it meant — before this slice, this function
 * fell straight through to the fallback below, which always picked
 * `account.memberships[0]`, insertion order, almost always the empty
 * personal organization TEN-1 creates on first sign-in rather than the one
 * the account actually joined a course through. An account with exactly one
 * relationship is unaffected — the count below is never greater than one for
 * it, so it still falls through to the fallback exactly as before this
 * slice.
 *
 * Falling back to `account.connectedOrganizations[0]` when there is no
 * membership at all is new since the LINK-11 slice, not carried over: the
 * code before it defaulted straight to
 * `account.memberships[0]?.organizationId ?? ''`, which named no real
 * organization at all for a connected-only account with no membership
 * anywhere — survivable there only because `activeTab` was component state
 * nothing depended on being a real address. A canonical URL cannot name
 * `''`, so that slice's own judgement call (recorded in `docs/DECISIONS.md`)
 * is to fall back one step further for that one case; only ever reached now
 * with at most one relationship in play (WEB-55, above), so it can no
 * longer disagree with the arrival list about which organization "the
 * fallback" means.
 */
// WEB-44 — the one reachability rule both call sites below need: whether a
// signed-in account has *any* relationship (a membership or a connected
// identity) to the organization a `ShellRoute` names, `'account'` always
// included since it names no organization to check. Shared rather than
// duplicated so the sign-in destination check (`App`'s own pending-sign-in
// effect, below) and the WEB-32 no-leak check (`isShellRoute` branch,
// below) agree on exactly the same definition of "cannot reach" — the
// no-leak guarantee this app makes for `NotFound` is only as good as the
// two checks staying identical.
function isReachableShellRoute(
  route: ShellRoute,
  account: AccountSummary
): boolean {
  if (route.kind === 'account') return true
  return (
    account.memberships.some(
      (membership) => membership.organizationId === route.organizationId
    ) ||
    account.connectedOrganizations.some(
      (connection) => connection.organizationId === route.organizationId
    )
  )
}

function resolveHomeRoute(
  account: AccountSummary,
  joinedCourse: { organizationId: string; courseId: string } | undefined,
  justInstalled: { organizationId: string } | undefined
): Route {
  const isMemberOf = (organizationId: string) =>
    account.memberships.some(
      (membership) => membership.organizationId === organizationId
    )
  const isConnectedTo = (organizationId: string) =>
    account.connectedOrganizations.some(
      (connection) => connection.organizationId === organizationId
    )

  if (
    joinedCourse &&
    (isMemberOf(joinedCourse.organizationId) ||
      isConnectedTo(joinedCourse.organizationId))
  ) {
    return {
      kind: 'chat',
      organizationId: joinedCourse.organizationId,
      courseId: joinedCourse.courseId,
    }
  }

  // TEN-8 — a just-completed Discord install picks its own organization,
  // still ahead of WEB-55's own arrival list below: an instructor who just
  // finished the OAuth round trip for a specific organization lands there
  // directly, never shown a list to choose from a moment later. Projects,
  // never its own tab — an install still lands on the ordinary default,
  // exactly as it did before this slice.
  if (justInstalled && isMemberOf(justInstalled.organizationId)) {
    return { kind: 'projects', organizationId: justInstalled.organizationId }
  }

  // WEB-55 — more than one organization, and nothing above already named a
  // destination: the arrival list (`pages/Organizations.tsx`'s own module
  // comment has the full reasoning), not a guess at which one this account
  // meant.
  if (account.memberships.length + account.connectedOrganizations.length > 1) {
    return { kind: 'organizations' }
  }

  // LINK-11 — the fallback below is now `resolveDefaultOrganization`
  // (`account-default-organization.ts`), pulled out of this function so
  // `components/SignedInChrome.tsx`'s own standalone-page header can reuse
  // the identical rule rather than a second copy invented for it; this is
  // the same "a membership, then a connected organization" fallback this
  // function always computed inline.
  const fallback = resolveDefaultOrganization(account)
  const organizationId = fallback?.organizationId ?? ''

  // No membership and no connected organization at all — should not happen
  // (TEN-1 gives every account its own personal organization on first sign
  // in), but this app is written to defend against, not assume, that
  // (`pages/Chat.tsx`'s own `describeDeclineNotice` is the same discipline).
  // `/account` names no organization at all, so it is the one address this
  // account can always reach regardless.
  if (organizationId === '') return { kind: 'account' }

  return isMemberOf(organizationId)
    ? { kind: 'projects', organizationId }
    : { kind: 'chat', organizationId }
}

/**
 * WEB-67 — the one-frame skeleton rendered while a signed-in account is
 * carried home from an address it cannot use, identical to the skeleton the
 * `route.kind === 'home'` branch (below) already renders while its own
 * redirect effect runs, so nothing flashes: an unreachable `ShellRoute` and
 * an unrecognised address are both resolved by the same effect (below) that
 * resolves `'home'` itself, so all three render the same placeholder.
 */
function renderHomeRedirectSkeleton() {
  return (
    <div className="flex flex-col gap-3 p-6">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-4 w-24" />
      <LoadingStatus />
    </div>
  )
}

/**
 * WEB-55 — `pages/Organizations.tsx`'s own arrival list, wrapped in
 * `SignedInChrome` the same way every other signed-in page is, but with
 * **no** active organization — unlike every other caller of
 * `SignedInChrome`, this one deliberately does not resolve
 * `resolveDefaultOrganization` and pass its result through.
 *
 * Code review, must-fix 2: it used to. Passing a guessed default organization
 * here contradicted the one screen whose whole purpose is choosing one — the
 * header's own switcher (and the drawer's copy) showed that guess as
 * `aria-current`/active, `OrganizationSwitcher.tsx`'s own `!isActive` guard
 * made clicking it a no-op, and the drawer's nav navigated into it — the
 * guessed organization was the one entry you could not actually pick from
 * the header. `activeOrganizationId={undefined}` is `SignedInChrome`'s own
 * existing "no organization at all" case (its own module comment: no
 * organization switcher and no organization-scoped nav) — the identical
 * treatment a genuinely relationship-less account already gets on every
 * other standalone page, applied here on purpose rather than only by
 * accident of having none: nothing in the header claims to already be
 * acting anywhere, and the page body's own `OrganizationList` (which never
 * received an `activeOrganizationId` either) is the one place to choose, in
 * this render, exactly as intended.
 */
function renderOrganizationsList(
  account: AccountSummary,
  navigate: (route: Route, options?: { replace?: boolean }) => void,
  onSignedOut: () => void,
  // WEB-57/WEB-58 — the `refreshAccount` adapter (this file's own module
  // comment, above `App`), this time for `Organizations`'s own
  // `OrganizationList` (`pages/Organizations.tsx`'s own doc comment on why
  // a leave from this screen never needs to navigate itself away). Passed
  // separately from `onSignedOut` above, even though this render's own call
  // site hands both a function built from the same `refreshSession`: the
  // two exist for unrelated reasons (one signs a reader out on the header's
  // own control, the other re-reads `/auth/me` after a rename or a leave),
  // and a future change to either must not silently change the other.
  refreshAccount: () => Promise<AccountSummary | undefined>
) {
  return (
    <SignedInChrome
      account={account}
      activeOrganizationId={undefined}
      isMember={false}
      navigate={navigate}
      onSignedOut={onSignedOut}
    >
      <Organizations
        account={account}
        navigate={navigate}
        refreshAccount={refreshAccount}
      />
    </SignedInChrome>
  )
}

export function App() {
  const [session, setSession] = useState<SessionState>({ kind: 'loading' })
  // COST-8/SURF-10 — `GET /auth/me`'s own `supportContact` (deployment-wide,
  // not account-specific — carried alongside `account` rather than inside
  // it), threaded down to `Shell` so `pages/CourseEditor.tsx`'s own
  // pending-approval banner can name it, the same contact every decline
  // notice already names. `''` (the unset default `SUPPORT_CONTACT` itself
  // takes) until the first `/auth/me` response lands.
  const [supportContact, setSupportContact] = useState('')
  const { route, navigate } = useRoute()
  const [justInstalled, setJustInstalled] = useState<
    { organizationId: string; serverId: string } | undefined
  >(undefined)
  // WEB-25 — set once `pages/JoinLink.tsx` reports a redeemed course join
  // link, the same "carried across this one remount" shape `justInstalled`
  // (above) already uses for the Discord install round trip. `pages/Shell.tsx`
  // reads this to open directly on this organization and course, rather than
  // stranding a redeemer on whichever tab or screen this account happens to
  // default to.
  const [joinedCourse, setJoinedCourse] = useState<
    | { organizationId: string; courseId: string; alreadyEnrolled: boolean }
    | undefined
  >(undefined)

  // Returns the *resolved* `SessionState` (WEB-25's own need for sequencing,
  // and WEB-44's own need below), not merely the underlying promise —
  // `onSignedIn` handed straight to a child as a prop, and `useEffect`'s own
  // call just below, both still ignore whatever this resolves to, so
  // widening what settles here changes nothing about how those callers
  // behave. What it *does* let a new caller do is act on the session this
  // exact call produced, rather than on `session` state, which may already
  // hold a different answer (a stale one, or another account's, still
  // sitting in this component from before the call was ever made) that has
  // nothing to do with the fetch this call started.
  const refreshSession = useCallback((): Promise<SessionState> => {
    return fetchMe().then(
      (response): SessionState => {
        const next: SessionState = response.account
          ? { kind: 'signed-in', account: response.account }
          : { kind: 'signed-out' }
        setSession(next)
        setSupportContact(response.supportContact)
        return next
      },
      (caught: unknown): SessionState => {
        // A missing rejection handler here (finding 3 of the WEB-1..6
        // rework) meant an unreachable apps/api left `session` at `loading`
        // forever, with no message and no way to retry, and an unhandled
        // rejection besides — `api/client.ts`'s own `request` now always
        // rejects with an `ApiError` (never a bare `TypeError`), so this
        // narrows on it the same way every other screen does rather than
        // re-throwing.
        if (caught instanceof ApiError) {
          const next: SessionState = { kind: 'unreachable' }
          setSession(next)
          return next
        }
        throw caught
      }
    )
  }, [])

  // WEB-57/WEB-58 — `components/OrganizationList.tsx`'s own Rename/Leave
  // need to re-read `GET /auth/me` after either write, and `handleLeave`
  // specifically needs the *fresh* account to pick where to send a reader
  // who just left the organization currently active — not the whole
  // `SessionState` `refreshSession` resolves, which is this file's own
  // local type (`'loading'`/`'signed-out'`/`'unreachable'` besides
  // `'signed-in'`) that `OrganizationList.tsx` has no reason to know the
  // shape of. Code review (round 2), must-fix 1 — the first version of this
  // slice threw the resolved value away (`refreshAccount: () =>
  // Promise<unknown>`), so a caller computing a fallback destination had
  // only the *stale* `rows` it was already holding, closed over at the
  // moment its own row's kebab was opened: two Leaves confirmed back to
  // back, the second still in flight when the first's refresh lands, picked
  // its fallback from an account that no longer includes the first
  // organization either, landing on `NotFound`. `undefined` here means
  // exactly what it means to every other reader of `SessionState` — signed
  // out, or `apps/api` unreachable — not "nothing changed."
  const refreshAccount = useCallback(async (): Promise<
    AccountSummary | undefined
  > => {
    const session = await refreshSession()
    return session.kind === 'signed-in' ? session.account : undefined
  }, [refreshSession])

  useEffect(() => {
    refreshSession()
  }, [refreshSession])

  // WEB-85: what one person deleted is not shown to the next. Cleared on
  // sign-out, and when a different account turns out to be signed in.
  const signedInAccountRef = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (session.kind === 'signed-out') {
      signedInAccountRef.current = undefined
      forgetCourseDeletions()
    } else if (session.kind === 'signed-in') {
      const previous = signedInAccountRef.current
      if (previous !== undefined && previous !== session.account.id) {
        forgetCourseDeletions()
      }
      signedInAccountRef.current = session.account.id
    }
  }, [session])

  // WEB-34: `/` itself is never rendered — once the session resolves, this
  // replaces it with the account's own canonical landing address
  // (`resolveHomeRoute`, above).
  //
  // WEB-67 generalises the same redirect to an address a signed-in account
  // cannot use: a `ShellRoute` naming an organization it has no membership
  // in and no connected identity to (`isReachableShellRoute`, above — the
  // identical check `returnToShell`'s own WEB-44 fallback already uses, so
  // the two stay in agreement about what "cannot reach" means), or an
  // address this panel does not recognise at all (`route.kind ===
  // 'not-found'`). `isShellRoute`'s own narrowing keeps this from ever
  // matching a signed-out-only route (`'connect'`, `'join-link'`, etc.)
  // reached while signed in — none of those share a `route.kind` with
  // `ShellRoute` or `'not-found'`, so this stays a no-op for them, handled
  // by their own branches below instead. The console (`isAdminRoute`) and
  // `'organizations'` are excluded the same way: neither is a `ShellRoute`
  // or `'not-found'`, so this effect was never going to touch them, but see
  // this file's own module comment for why they must not be — an id the API
  // reports as absent in the console is a fact an administrator needs told,
  // not navigated away from.
  //
  // A `navigate()` call from render itself (rather than this effect) is a
  // React state update during render — the render bodies below (the
  // `'home'` branch, the unreachable-`ShellRoute` branch, and the
  // `'not-found'` fallthrough) render the identical one-frame skeleton
  // (`renderHomeRedirectSkeleton`, above) while this effect runs, instead.
  useEffect(() => {
    if (session.kind !== 'signed-in') return
    const isUnusable =
      route.kind === 'home' ||
      route.kind === 'not-found' ||
      (isShellRoute(route) && !isReachableShellRoute(route, session.account))
    if (!isUnusable) return
    navigate(resolveHomeRoute(session.account, joinedCourse, justInstalled), {
      replace: true,
    })
  }, [session, route, joinedCourse, justInstalled, navigate])

  // AUTH-6: a sign-in redemption (an emailed link, `RedeemLink`'s own
  // `onRedeemed`) used to always return to the shell unless a visitor who
  // arrived signed out at `/connect/:organizationId`, `/join/:secret` or
  // `/invitations/:secret` had stashed a `sessionStorage` marker for this
  // function to read back (`PENDING_CONNECT_ORG_KEY`/`PENDING_JOIN_LINK_KEY`/
  // `PENDING_INVITATION_KEY`) — which only ever worked while the whole round
  // trip stayed in the one browsing context that set it, and a sign-in link
  // arrives by email, which a mail client typically opens in a fresh one.
  // All three pages now carry their own destination on the sign-in token
  // itself instead (`pages/SignIn.tsx`'s own `destination` prop), so
  // `RedeemLink`'s `onRedeemed` hands it to this function directly — the
  // token's own answer, valid in whichever tab actually redeems it.
  // Re-validated here regardless of the server's own check: `apps/api`
  // already refuses a non-same-origin `destination` at request time
  // (`routes/auth.ts`), but "before anything navigates" is this app's own
  // last checkpoint before it does (`docs/DECISIONS.md` has this slice's
  // own record of the choice).
  //
  // WEB-32/WEB-34 rework: `destination` is a raw path string, exactly as it
  // always was (`pages/Connect.tsx`/`pages/JoinLink.tsx`/`pages/Invitation.tsx`
  // still hand-write their own `/connect/:id`/`/join/:secret`/
  // `/invitations/:secret` — the brief for this slice leaves those three
  // unchanged) — `parseRoute` is what turns it into a `Route` this app's own
  // router can navigate to, rather than a second, parallel `window.history`
  // call living here.
  //
  // WEB-44: a same-origin destination is *awaited*, not navigated to first
  // and corrected after — `refreshSession()`'s own resolved value (never
  // the ambient `session` this closure could otherwise read, which may
  // already hold a different account's session, or a stale one, sitting in
  // this component from before this redemption ever started) is what
  // decides where this lands. Two things went wrong before this shape, both
  // found in review against an earlier version of this fix, reproduced with
  // probe tests rather than reasoned about:
  //
  //  1. Navigating immediately and validating in a *separate* effect gated
  //     on `session.kind === 'signed-in'` fired on whatever session was
  //     already loaded — including one for a different account, live in
  //     this same tab, whose memberships have nothing to do with the
  //     destination a just-redeemed token for a *different* account
  //     carried. That reintroduced this slice's own bug: a legitimate
  //     destination for account B, redeemed while account A's session was
  //     still the one in state, briefly rendered `NotFound` before B's own
  //     session ever arrived to correct it.
  //  2. That same effect only ever fired for `session.kind === 'signed-in'`
  //     — so a `refreshSession()` that resolved `unreachable` or
  //     `signed-out` (an API restart, a dropped cookie) left the address at
  //     `/sign-in/:token` forever, `RedeemLink` still rendering "Signing you
  //     in…" over a token already spent by the redemption that got here,
  //     with no error and no retry.
  //
  // Awaiting `refreshSession()` here and branching on exactly what it
  // resolved to fixes both: every outcome navigates away from `'sign-in'`
  // (never signed-in: straight to the destination itself, which is exactly
  // what the ordinary render logic below already knows how to answer —
  // `unreachable`'s retry screen, or `SignIn` reoffered with that same
  // destination for `signed-out`, both regardless of route); and only a
  // `signed-in` outcome is ever checked against `isReachableShellRoute`,
  // using the account *this* resolution produced.
  const returnToShell = useCallback(
    (destination?: string) => {
      if (destination && isSameOriginPath(destination)) {
        const parsedDestination = parseRoute(destination)
        refreshSession().then((next) => {
          const target =
            next.kind === 'signed-in' &&
            isShellRoute(parsedDestination) &&
            !isReachableShellRoute(parsedDestination, next.account)
              ? resolveHomeRoute(next.account, joinedCourse, justInstalled)
              : parsedDestination
          navigate(target, { replace: true })
        })
        return
      }
      navigate({ kind: 'home' }, { replace: true })
      refreshSession()
    },
    [navigate, refreshSession, joinedCourse, justInstalled]
  )

  // Before every other session-dependent branch: a published document
  // renders immediately, even before `session` resolves (`false` until
  // then). `signedIn` only changes which one drawer item shows.
  if (route.kind === 'privacy') {
    return (
      <StaticDocument
        document={privacyDocument}
        testId="privacy-page"
        signedIn={session.kind === 'signed-in'}
        navigate={navigate}
      />
    )
  }
  if (route.kind === 'terms') {
    return (
      <StaticDocument
        document={termsDocument}
        testId="terms-page"
        signedIn={session.kind === 'signed-in'}
        navigate={navigate}
      />
    )
  }

  if (route.kind === 'sign-in') {
    return <RedeemLink token={route.token} onRedeemed={returnToShell} />
  }

  // LINK-6/7 rework, finding 8 — `onConnected` used to be `returnToShell`
  // itself, which reads `PENDING_CONNECT_ORG_KEY` from `sessionStorage` —
  // already removed by `DiscordCallback.tsx`'s own preview step, well
  // before confirm (and this callback) ever runs. That silently sent a
  // freshly connected student to the ordinary shell instead of back to
  // this same organization's own connect screen, exactly the outcome that
  // page's own doc comment used to say must not happen — and every existing
  // test stayed green, because none of them checked *where* a confirmed
  // connect actually landed. Fixed by navigating on the argument this
  // callback already receives, not a sessionStorage key that is gone by the
  // time it fires.
  //
  // LINK-11 — that landing has since moved again, from `'connect'` to
  // `'connected'`: returning to this organization's own connect *form*
  // re-offered connecting Discord (already just done) and the "Connect an
  // assistant" section beside it, neither of which belongs on a screen that
  // exists only to confirm what just happened. `pages/Connected.tsx` is the
  // confirmation that replaces it — still reached by navigating on this
  // callback's own argument, the fix above's reasoning unchanged, only the
  // destination is different.
  if (route.kind === 'discord-callback') {
    return (
      <DiscordCallback
        search={window.location.search}
        account={session.kind === 'signed-in' ? session.account : undefined}
        onInstalled={(organizationId, serverId) => {
          setJustInstalled({ organizationId, serverId })
          returnToShell()
        }}
        onConnected={(organizationId) => {
          navigate({ kind: 'connected', organizationId }, { replace: true })
          refreshSession()
        }}
        onDone={returnToShell}
      />
    )
  }

  if (session.kind === 'loading') {
    // WEB-45: a simple centred skeleton, not a fake replica of a page
    // nobody has seen yet — this gate covers every route in the app,
    // signed in or out, before `session` is known at all.
    return (
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-24" />
        <LoadingStatus />
      </div>
    )
  }

  if (session.kind === 'unreachable') {
    return (
      <div className="flex flex-col items-start gap-3 p-6">
        <p role="alert" className="text-sm text-danger-700">
          Could not reach Bloombot. Check your connection and try again.
        </p>
        <Button variant="primary" onClick={refreshSession}>
          Try again
        </Button>
      </div>
    )
  }

  // LINK-1/LINK-2 — the invitation address, reachable whether or not this
  // browser already has a session: `Connect.tsx` itself renders `SignIn`
  // when `account` is `null`, so this app does not have to decide that here
  // the way it does for every other route below.
  if (route.kind === 'connect') {
    return (
      <Connect
        organizationId={route.organizationId}
        account={session.kind === 'signed-in' ? session.account : null}
        onSignedIn={refreshSession}
        navigate={navigate}
      />
    )
  }

  // LINK-11 — where a confirmed Discord connect lands (`onConnected`,
  // above); reachable whether or not this browser already has a session,
  // the identical reason `'connect'` is above.
  if (route.kind === 'connected') {
    return (
      <Connected
        organizationId={route.organizationId}
        account={session.kind === 'signed-in' ? session.account : null}
        onSignedIn={refreshSession}
        navigate={navigate}
      />
    )
  }

  // MCP-11 — the assistant connection address `apps/mcp`'s own OAuth
  // provider redirects the browser to. Reachable whether or not this
  // browser already has a session, the identical reason `'connect'` is
  // above: `ConnectAssistant.tsx` renders its own sign-in surface when
  // `account` is `null`, naming the connecting client in its own headline
  // rather than being short-circuited into the generic bare `SignIn` below.
  if (route.kind === 'connect-assistant') {
    return (
      <ConnectAssistant
        requestId={route.requestId}
        account={session.kind === 'signed-in' ? session.account : null}
        onSignedIn={refreshSession}
        navigate={navigate}
      />
    )
  }

  // ENRL-8 — a course join link, reachable whether or not this browser
  // already has a session: `JoinLink.tsx` itself renders `SignIn` when
  // `account` is `null`, the same split `Connect.tsx` already draws above.
  //
  // WEB-25 — `onRedeemed` is not `returnToShell` directly (`Invitation`'s
  // own, below, now matches this shape too, for the identical reason WEB-55
  // exposed there): a redemption resolves which organization and course to
  // open, not merely "go back to where this page was" — recorded
  // in `joinedCourse` (this file's own module comment on why that mirrors
  // `justInstalled`) and then handed to the shell the same way an install
  // does, navigating to the root path rather than staying on `/join/:secret`
  // (`RedeemLink`'s own single-use secret and `JoinLink`'s own
  // `redeemedSecretRef` guard mean nothing left here to redeem twice anyway
  // if this page were somehow revisited).
  //
  // `refreshSession()` runs — and is awaited — *before* the navigation to
  // `/`, not after: `resolveHomeRoute` (above) reads whatever
  // `account.connectedOrganizations` this render already has. The join-link
  // redemption that just produced `joinedCourse` is the very thing that adds
  // this organization to that list — reachable only once a *fresh*
  // `/auth/me` read reflects it. Firing both at once (this function's own
  // former shape) let a stale `session` resolve `/` before a fresh one
  // arrived, opening the panel on the account's own personal organization
  // regardless of what `joinedCourse` said. Reproduced end to end
  // (`e2e/join-link.spec.ts`) before this fix, not merely reasoned about —
  // the switcher showed the joined institution as an option but never
  // selected it.
  if (route.kind === 'join-link') {
    return (
      <JoinLink
        secret={route.secret}
        account={session.kind === 'signed-in' ? session.account : null}
        onSignedIn={refreshSession}
        onRedeemed={(result) => {
          setJoinedCourse(result)
          refreshSession().then(() => {
            navigate({ kind: 'home' }, { replace: true })
          })
        }}
        navigate={navigate}
      />
    )
  }

  // ENRL-10 — a membership invitation, reachable whether or not this
  // browser already has a session, the identical reason `'join-link'` is
  // above: `Invitation.tsx` itself renders `SignIn` when `account` is
  // `null`.
  //
  // WEB-55 — `onRedeemed` is no longer bare `returnToShell`: the identical
  // race `'join-link'`'s own module comment (above) already describes and
  // fixes — `refreshSession()` awaited *before* navigating to `/`, so
  // `resolveHomeRoute` reads the membership this invitation just granted,
  // not a stale `session` still holding only the account's own personal
  // organization. Invisible before this slice (`resolveHomeRoute`'s own
  // fallback always picked `memberships[0]` regardless of which session it
  // read), and reproduced end to end
  // (`e2e/membership-invitation-panel.spec.ts`) once WEB-55 made the two
  // outcomes actually differ: a stale session landed the just-invited
  // colleague straight on their own empty personal organization instead of
  // WEB-55's own arrival list, exactly where two real relationships belong.
  if (route.kind === 'invitation') {
    return (
      <Invitation
        secret={route.secret}
        account={session.kind === 'signed-in' ? session.account : null}
        onSignedIn={refreshSession}
        onRedeemed={() => {
          refreshSession().then(() => {
            navigate({ kind: 'home' }, { replace: true })
          })
        }}
        navigate={navigate}
      />
    )
  }

  if (session.kind === 'signed-in') {
    // ADMIN-4 — reached under `/platform-admin`, deliberately outside `Shell`'s
    // own organization-scoped nav (`Admin.tsx`'s own module comment has
    // why) and deliberately *not* `/admin`: `apps/api`'s own
    // `routes/admin.ts` is mounted at `/admin` (`vite.config.ts`'s own
    // proxy list), and a page path and a proxied API path can never share
    // one top-level segment — the same reason `/sign-in/:token` (a page)
    // and `/auth/redeem` (the API it posts to) already do not. Any
    // signed-in account may navigate here; `routes/admin.ts` is what
    // actually enforces AUTH-4 on every request this screen makes, so a
    // non-administrator who types the URL sees the same
    // `not_platform_administrator` refusal `ErrorMessage` already knows
    // how to say in words, not a client-side guess at who is allowed to
    // even try.
    //
    // WEB-33 — every screen inside the console (`pages/Admin.tsx`'s own
    // `route` prop) is now real, so this passes `route`/`navigate` straight
    // through rather than only `onBack`; `isAdminRoute` narrows the same
    // way `isShellRoute` does for `Shell`, just below.
    if (isAdminRoute(route)) {
      return <Admin route={route} navigate={navigate} onBack={returnToShell} />
    }

    // WEB-55 — the arrival list's own address, reached either directly
    // (a bookmark, Back) or by `resolveHomeRoute` landing `/` here.
    if (route.kind === 'organizations') {
      return renderOrganizationsList(
        session.account,
        navigate,
        refreshSession,
        refreshAccount
      )
    }

    // WEB-34: `/` resolves and replaces before this ever renders anything
    // (the effect above) — this is only the one render in between.
    if (route.kind === 'home') {
      return renderHomeRedirectSkeleton()
    }

    if (isShellRoute(route)) {
      // WEB-67 — an address naming an organization this account has no
      // relationship to at all (neither a membership nor a connected
      // identity) is redirected home by the effect above, never a leak of
      // whether the organization even exists (TEN-5 — a mistyped id and a
      // real organization somebody else owns stay indistinguishable, since
      // the fallback discloses no more than the not-found screen it
      // replaces). This is for an address the person actually navigated to
      // or typed — WEB-44's own pending-sign-in effect (above) is what
      // keeps a stale sign-in destination from ever reaching this branch
      // unresolved, so this check's only job stays "was this address
      // reachable", the same `isReachableShellRoute` that effect already
      // used.
      if (!isReachableShellRoute(route, session.account)) {
        return renderHomeRedirectSkeleton()
      }
      return (
        <Shell
          account={session.account}
          supportContact={supportContact}
          route={route}
          navigate={navigate}
          {...(justInstalled ? { justInstalled } : {})}
          {...(joinedCourse ? { joinedCourse } : {})}
          onSignedOut={() => {
            setJustInstalled(undefined)
            setJoinedCourse(undefined)
            refreshSession()
          }}
          refreshAccount={refreshAccount}
        />
      )
    }

    // WEB-67 — a truly unrecognised address (`routing/route.ts#parseRoute`'s
    // own `'not-found'`), or one of the signed-out-only kinds above reached
    // while signed in with no matching branch left to take (defended, not
    // assumed — `pages/Chat.tsx`'s own `describeDeclineNotice` holds itself
    // to the same discipline): redirected home by the effect above, the
    // same skeleton as every other branch it drives.
    return renderHomeRedirectSkeleton()
  }

  // WEB-34/AUTH-6 — a signed-out visitor who followed a bookmark or a
  // shared link is asked to sign in, and the address they came for rides
  // along on the issued token (`SignIn`'s own `destination` prop, exactly
  // as `Connect`/`JoinLink`/`Invitation` already use it), so redeeming the
  // emailed link lands them on that screen rather than on whatever
  // `resolveHomeRoute` would have picked.
  //
  // Built from the *parsed* route rather than from `window.location`
  // (review finding): `returnToShell` runs whatever it is handed back
  // through `parseRoute`, which does not strip a query string, so a link
  // carrying a `?utm_...` tail would have signed the visitor in onto
  // `/not-found` — worse than not carrying a destination at all. Building
  // it with `buildPath` guarantees the value is one this app can parse
  // back, and an unrecognised address carries nothing at all rather than a
  // destination that is certain to fail. Re-checked against
  // `isSameOriginPath` regardless, the same "this app's own last checkpoint
  // before it navigates" rule the sign-in redemption path above follows.
  const signedOutDestination =
    route.kind === 'home' || route.kind === 'not-found'
      ? undefined
      : buildPath(route)

  // A signed-out visitor to `/` gets the home page, which describes the
  // service and summarises the privacy terms before offering the same sign-in
  // form. Google's OAuth verification refuses a homepage that is only a login
  // screen (`pages/Home.tsx`'s own module comment) — and a visitor who has
  // never heard of this service deserves better than a bare email field too.
  // Every *other* signed-out address still goes straight to `SignIn`, since
  // those visitors followed a link to somewhere specific and carry a
  // destination with them.
  if (route.kind === 'home') {
    return <Home onSignedIn={refreshSession} />
  }

  // MCP-11 — the header every sign-in surface shows, exactly once; `Home`
  // (above) renders its own via `SignInHeader`, and this is every other
  // signed-out deep link's own copy of the same wrapper `Connect.tsx`/
  // `JoinLink.tsx`/`Invitation.tsx` already use.
  return (
    <div className="mx-auto mt-16 flex max-w-sm flex-col gap-8">
      <SignInHeader />
      <SignIn
        onSignedIn={refreshSession}
        {...(signedOutDestination !== undefined &&
        isSameOriginPath(signedOutDestination)
          ? { destination: signedOutDestination }
          : {})}
      />
    </div>
  )
}
