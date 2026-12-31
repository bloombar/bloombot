/**
 * TEN-2 is a convention ("the first parameter is the organization id"), and a
 * convention nobody checks is one the twentieth repo function quietly breaks.
 * This test reads the actual source of `src/repos/**` and enforces it
 * structurally, rather than trusting every future PR to remember the rule —
 * with an explicit allowlist for the two functions the brief documents as
 * legitimately unscoped.
 */

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

const REPOS_DIR = fileURLToPath(new URL('../src/repos', import.meta.url))

// TEN-2's two documented exceptions, and why each is safe:
//  - accounts.ts#getAccountByEmail: an account exists before any organization
//    does, so sign-in has to find it by email alone.
//  - accounts.ts#getAccountById: the same class, one level up (LINK-6) —
//    `GET /auth/me` already knows exactly which account a valid,
//    already-authenticated session proved, before any organization is in
//    play, so scoping this lookup to one would ask the caller to supply
//    something the session itself does not carry. Also what
//    `routes/admin.ts`'s own `isRequestFromPlatformAdministrator` (ADMIN-4)
//    resolves a session's account through: a platform administrator is not
//    necessarily a member of the organization an admin-console read or an
//    ADMIN-5 tenant deletion targets, so `getAccountInOrganization` cannot
//    serve that caller either.
//  - accounts.ts#disableAccount: `disabled_at` lives on `accounts`, not
//    `memberships` — disabling is account-wide, not scoped to one
//    organization (AUTH-1..4 rework, finding 3).
//  - accounts.ts#setAccountNames: the same class — `first_name`/`last_name`
//    live on `accounts`, not `people`, so a Google sign-in's own name fill
//    (AUTH-7) is account-wide too, not scoped to one organization.
//  - organizations.ts#listTenantDeletions: ADMIN-5's own audit trail, read
//    by the platform-administrator console — spans every (former)
//    organization by definition, the same class `cost-ledger.ts`'s own
//    `listOrganizationTotals` already is for COST-4's platform-wide read.
//  - discord-servers.ts#resolveDiscordServerBinding: this *is* the lookup
//    that establishes which organization an incoming Discord message
//    belongs to, so it cannot itself take an organization id as input.
//  - discord-servers.ts#pickCourseServerId: TEN-9. A pure function, not a
//    query — it takes the organization's *already-fetched* active bindings
//    (the caller, `resolveCourseDiscordServer` or `repos/courses.ts`'s own
//    PROJ-3 check, is the one that ran the organization-scoped query) and
//    only picks which one `discordServerId` resolves to. There is nothing
//    left for an `organizationId` parameter to scope here — the tenant
//    boundary was already enforced by whoever built `activeBindings` — so
//    requiring one on this function specifically would be decorative, not
//    load-bearing.
//  - discord-servers.ts#listActiveDiscordServerBindings: SURF-9, the same
//    class as `resolveDiscordServerBinding` above — the catch-up scan's own
//    `Events.ClientReady` handler has no organization to start from, only
//    every server the bot is currently bound to, so this lists across every
//    organization on purpose.
//  - memberships.ts#listMembershipsForAccount: the same class as
//    accounts.ts#getAccountByEmail — an account can hold a membership in
//    more than one organization, so this is how a caller (apps/api's
//    `GET /auth/me`, API-1..6 rework must-fix 9) discovers which
//    organization ids it may act within, before any one of them is known.
//  - people.ts#listConnectedOrganizationsForAccount: the same class one
//    level up again, for a *connected* person rather than a membership
//    (LINK-10) — an account's connected identity is not scoped to one
//    organization until this call names it, the same reason
//    `listMembershipsForAccount` is unscoped for the membership side of
//    the identical question.
//  - sign-in-tokens.ts / sessions.ts: AUTH-1/AUTH-3. A sign-in token exists
//    to find or create an account, and a session authenticates an account
//    across every organization it belongs to — both sit one level above
//    organization scoping, the same way `accounts.ts` itself does, so every
//    exported function in these two files is keyed on an email or an
//    account id rather than an `organizationId`. `hasActiveSignInToken` is
//    the same "existing/outstanding" check `getAccountByEmail` is, one
//    level up — a cheap mailbox-flooding guard (API-1..6 rework, "also
//    worth doing"): refuse to issue a second link while an unexpired,
//    unused one for the same address already exists.
//  - discord-install-states.ts: TEN-4, the same class as `sign-in-tokens.ts`
//    one level up. A callback carries only the state value Discord echoed
//    back — not an organization id — so `createInstallState`/
//    `consumeInstallState` are keyed on that state's hash instead;
//    `organizationId` lives *in* the row (what the callback claims the
//    eventual binding for), it is just not how the row is found.
//    `deleteExpiredInstallStates` (cheap-fix 8 of the TEN-4..6 rework) is
//    one level up again: it sweeps every organization's already-expired
//    rows on every `beginDiscordInstall` call, deliberately not scoped to
//    the one organization that call is for — an abandoned attempt from a
//    different organization is just as much a dead row worth clearing.
//  - jobs.ts: JOB-1's queue, the same class one level up again.
//    `claimNextJob` is a worker claiming *the next* job to run — it has not
//    resolved an organization yet, the job it happens to claim decides
//    that, so there is nothing to scope the claim itself by (the same
//    reasoning `resolveDiscordServerBinding` already gets). `countQueuedJobs`
//    is `apps/worker`'s own health endpoint's "how deep is the queue"
//    (JOB-5) — an operational metric about the queue as a whole, the same
//    class `deleteExpiredInstallStates` already is. `hasQueuedJobOfKind`
//    (DATA-8) is the same class again — the retention sweep is platform-wide
//    (`accounts`/`people` are not scoped to one organization either, TEN-1),
//    so its own "is one already queued" duplicate guard has to look across
//    every organization too.
//  - cost-ledger.ts: `listOrganizationTotals` is COST-4's platform
//    administrator read — "usage per organization", spanning every
//    organization by definition, the same class `countQueuedJobs` already
//    is one level up from every other function in this file.
//  - course-join-links.ts#redeemJoinLink/#redeemJoinLinkForWebAccount:
//    ENRL-3/ENRL-4/ENRL-8, the same class as `sign-in-tokens.ts` — a
//    redeemer presents only the secret, not an organization id, so there is
//    nothing to scope the lookup by until the hash itself resolves one
//    (this file's own module comment). `redeemJoinLinkForWebAccount` is the
//    identical shape for a signed-in web account rather than an
//    already-resolved person id; the two share the module-private
//    `findLiveJoinLinkByHash`, which this test does not see at all (it
//    scans exported functions only).
//  - membership-invitations.ts#redeemMembershipInvitation: ENRL-10, the
//    same class as `course-join-links.ts`'s own redemption functions,
//    immediately above — a redeemer presents only the secret, not an
//    organization id, so there is nothing to scope the lookup by until the
//    hash itself resolves one (this file's own module comment). The
//    organization the granted role belongs to comes out of the invitation
//    the hash resolves, never in through a parameter a caller could pick.
//  - person-link-challenges.ts: LINK-3, the same class as
//    `discord-install-states.ts` one level up — a callback (Discord's own
//    OAuth) or a token redemption (MCP) carries only the secret value, not
//    an organization id, so `createChallenge`/`consumeChallenge`/`peekChallenge`
//    are keyed on that secret's hash instead; `deleteExpiredChallenges` is
//    the same sweep-on-write device `deleteExpiredInstallStates` already
//    is, deliberately not scoped to one organization either.
//    `repointOutstandingChallenges` is not listed here — it *is*
//    organization-scoped, first parameter and all (`mergePeople`'s own
//    caller already knows the organization; nothing about a merge needs to
//    find a challenge by secret alone).
//  - mcp-oauth.ts: MCP-7, the same class as `person-link-challenges.ts` one
//    level up — every table this file reads and writes is scoped to an
//    account, a client, or a hash, never to an organization (`schema.ts`'s
//    own module comment on why an OAuth connection is account-wide by
//    design). Every exported function in this file is listed here for that
//    one reason, not checked case by case.
//  - discord-handled-messages.ts: SURF-9, the same class as
//    `discord-install-states.ts` one level up — a Discord message snowflake
//    is already globally unique on Discord's own side, so the only question
//    this table ever answers ("has this exact message been handled before")
//    never needs an organization id to disambiguate it. Every exported
//    function in this file is keyed on the message id (or, for the prune
//    sweep, a timestamp) instead.
//  - discord-gateway-status.ts: SURF-9 rework round 2, MF-B — the same class
//    one level up again: this table's one row is not scoped to any tenant at
//    all, it names the whole process's own last-known-connected moment,
//    which is a property of the gateway connection `apps/bot` holds, not of
//    any one organization.
//  - course-approval.ts#listCoursesForApproval: COST-8/WEB-53, the same
//    class `cost-ledger.ts#listOrganizationTotals` already is — a platform
//    administrator's own read, spanning every organization by definition.
//  - course-approval.ts#findCourseOrganizationId: ADMIN-6, second review
//    round — the one function whose whole job is answering "which
//    organization does this course id belong to" before a caller has an
//    organization id to scope anything else by (that function's own doc
//    comment); there is no `organizationId` to take as a first parameter
//    without it being the very thing this function exists to produce.
//  - accounts.ts#listAccounts: ADMIN-10 — the console's Users screen, every
//    account on the platform, the same class `organizations.ts#listTenantDeletions`
//    already is.
//  - cost-ledger.ts#listAccountTotals/#getAccountUsageSummary: ADMIN-10/
//    ADMIN-11, one level up from `listOrganizationTotals` — an account's own
//    usage, resolved through `person_identities` rather than an
//    organization id, since an account can hold a distinct `web` person in
//    more than one organization.
//  - projects.ts#findProjectOrganizationId: ADMIN-8, the same class
//    `course-approval.ts#findCourseOrganizationId` already is, one table up
//    — the admin console's own project screen reaches a project directly by
//    id, with no organization already in hand.
//  - memberships.ts#listMembershipsForAccountWithOrganizations: ADMIN-11,
//    the same class `listMembershipsForAccount` already is — an account's
//    own memberships are not scoped to one organization.
//  - people.ts#listConnectedOrganizationsWithNamesForAccount/#listPeopleForAccount:
//    ADMIN-11, the same class `listConnectedOrganizationsForAccount` already
//    is — an account's connected organizations and people are not scoped to
//    one organization until either call names them.
//  - enrolments.ts#listEnrolmentsForPeople: ADMIN-11, the same "account, not
//    organization" class one level up from this file's own organization-
//    scoped functions.
//  - roster-import-acknowledgements.ts#listAcknowledgementsForAccount:
//    ROST-20/ADMIN-11, the same class `enrolments.ts#listEnrolmentsForPeople`
//    already is — an account's own acknowledgements are not scoped to one
//    organization until this call names them.
//  - accounts.ts#softDeleteAccount/#restoreAccount: DATA-7, the same class
//    `disableAccount` already is — `deleted_at`/`deleted_by_account_id`
//    live on `accounts`, not `memberships`, so deleting (or restoring) an
//    account is account-wide, not scoped to one organization, the identical
//    reasoning `disableAccount`'s own comment gives for `disabled_at`.
//  - course-invitations.ts#claimInvitationsForAccount: ROST-21, keyed on a
//    proven account like `accounts.ts#getAccountById`. An account can be
//    invited to courses in several organizations, so the claim finds every
//    open invitation for its address; each is then handled strictly inside
//    its own invitation's organization, never one the caller names.
const ALLOWLIST: Record<string, string[]> = {
  'course-invitations.ts': ['claimInvitationsForAccount'],
  'accounts.ts': [
    'getAccountByEmail',
    'getAccountById',
    'disableAccount',
    'setAccountNames',
    'listAccounts',
    'softDeleteAccount',
    'restoreAccount',
    // DATA-8 — the same class `organizations.ts#listTenantDeletions` already
    // is: the sweep's own candidate list spans every account, and an
    // account is not scoped to one organization to begin with (this file's
    // own module comment).
    'listAccountsDeletedBefore',
    // DATA-8 — scoped by `accountId`, the same "not organization-scoped"
    // reason every other function in this list is, not by `organizationId`
    // (there is none to scope by — an account can belong to several).
    'permanentlyDeleteAccount',
  ],
  'cost-ledger.ts': [
    'listOrganizationTotals',
    'listAccountTotals',
    'getAccountUsageSummary',
  ],
  'course-approval.ts': ['listCoursesForApproval', 'findCourseOrganizationId'],
  'discord-handled-messages.ts': [
    'recordHandledMessage',
    'listHandledMessageIds',
    'isMessageHandled',
    'pruneHandledMessagesOlderThan',
  ],
  'discord-gateway-status.ts': [
    'recordLastKnownConnected',
    'getLastKnownConnectedAt',
  ],
  'organizations.ts': [
    'listTenantDeletions',
    // DATA-8 — the sweep's own candidate list and its own "which
    // organization does a platform-wide job belong to" pick; neither is
    // about one already-known organization (this function's own doc
    // comment on each).
    'listOrganizationsDeletedBefore',
    'pickReferenceOrganizationId',
  ],
  // DATA-8 — the same "the sweep is platform-wide" class
  // `accounts.ts#listAccountsDeletedBefore`/`people.ts#listPeopleDeletedBefore`
  // already are; `conversations.ts`'s own module comment used to say this
  // file had no exception at all.
  'conversations.ts': ['listConversationsDeletedBefore'],
  'course-join-links.ts': ['redeemJoinLink', 'redeemJoinLinkForWebAccount'],
  'discord-servers.ts': [
    'resolveDiscordServerBinding',
    'pickCourseServerId',
    'listActiveDiscordServerBindings',
  ],
  'discord-install-states.ts': [
    'createInstallState',
    'consumeInstallState',
    'deleteExpiredInstallStates',
  ],
  'jobs.ts': ['claimNextJob', 'countQueuedJobs', 'hasQueuedJobOfKind'],
  'mcp-oauth.ts': [
    'createClient',
    'getClient',
    'createPendingAuthorization',
    'getPendingAuthorization',
    'claimPendingAuthorization',
    'deletePendingAuthorization',
    'deleteExpiredPendingAuthorizations',
    'createAuthorizationCode',
    'peekAuthorizationCode',
    'consumeAuthorizationCode',
    'deleteExpiredAuthorizationCodes',
    'createRefreshToken',
    'findRefreshTokenByHash',
    'consumeRefreshToken',
    'revokeRefreshToken',
    'deleteExpiredRefreshTokens',
    'createAccessToken',
    'findAccessTokenByHash',
    'revokeAccessToken',
    'revokeAccessTokensForRefreshToken',
    'deleteExpiredAccessTokens',
  ],
  'membership-invitations.ts': ['redeemMembershipInvitation'],
  'memberships.ts': [
    'listMembershipsForAccount',
    'listMembershipsForAccountWithOrganizations',
  ],
  'people.ts': [
    'listConnectedOrganizationsForAccount',
    'listConnectedOrganizationsWithNamesForAccount',
    'listPeopleForAccount',
    // DATA-8 — the same class `accounts.ts#listAccountsDeletedBefore` just
    // above already is: the sweep's own candidate list spans every
    // organization on purpose.
    'listPeopleDeletedBefore',
  ],
  'projects.ts': [
    'findProjectOrganizationId',
    // DATA-8 — the sweep's own candidate list, the same class
    // `organizations.ts#listOrganizationsDeletedBefore` already is.
    'listProjectsDeletedBefore',
  ],
  // DATA-8 — the sweep's own candidate list, the same class
  // `projects.ts#listProjectsDeletedBefore` already is.
  'courses.ts': ['listCoursesDeletedBefore'],
  'enrolments.ts': ['listEnrolmentsForPeople'],
  'roster-import-acknowledgements.ts': ['listAcknowledgementsForAccount'],
  'person-link-challenges.ts': [
    'createChallenge',
    'consumeChallenge',
    'peekChallenge',
    'deleteExpiredChallenges',
  ],
  'sign-in-tokens.ts': [
    'createSignInToken',
    'consumeSignInToken',
    'hasActiveSignInToken',
    'deleteSignInToken',
    'updateSignInTokenDestination',
  ],
  'sessions.ts': [
    'createSession',
    'validateSession',
    'revokeSessionByHash',
    'revokeAllSessionsForAccount',
  ],
}

interface ExportedFunction {
  name: string
  firstParamName: string | undefined
  /** Index in `source` where this function's `export` keyword starts — used
   *  to find where the *next* export begins, so a function's body can be
   *  sliced out without a full parser. */
  index: number
  /** Index in `source` right after the matched signature — where the
   *  function body (or, for an arrow function, the expression after `=>`)
   *  begins. */
  bodyStart: number
}

/** The first parameter's name, or `undefined` for a no-argument function. */
function firstParamName(rawParams: string): string | undefined {
  const params = rawParams.trim()
  return params.length === 0
    ? undefined
    : (params.split(',')[0] ?? '')
        .trim()
        .split(':')[0]
        ?.trim()
        .replace(/\?$/, '')
}

/**
 * Every top-level exported function in a TS source file, in both the
 * `export function foo(...)` and `export const foo = (...) => ...` shapes —
 * a repo function can legitimately be written either way, and a check that
 * only recognised the first shape would silently skip every arrow-const
 * export while still reporting `fns.length > 0` from whatever it *did* find.
 */
function exportedFunctions(source: string): ExportedFunction[] {
  const found: ExportedFunction[] = []
  // `[^)]*` deliberately spans newlines (it excludes only `)`, not `\n`), so
  // each pattern matches a parameter list formatted across multiple lines
  // just as well as one written on a single line. The arrow-const pattern
  // also tolerates an optional return type between the parameter list and
  // `=>` (e.g. `(organizationId: string): number =>`), since that is common
  // enough in this codebase that not matching it would reopen the same gap
  // this widening is meant to close.
  const patterns = [
    /export (?:async )?function (\w+)\(([^)]*)\)/g,
    /export const (\w+) = (?:async )?\(([^)]*)\)(?:\s*:\s*[^=]+)?\s*=>/g,
  ]

  for (const pattern of patterns) {
    let match: RegExpExecArray | null
    while ((match = pattern.exec(source))) {
      // Both groups always capture when the pattern matches at all — the
      // `?? ''` fallbacks are here only to satisfy `noUncheckedIndexedAccess`.
      const name = match[1] ?? ''
      found.push({
        name,
        firstParamName: firstParamName(match[2] ?? ''),
        index: match.index,
        bodyStart: match.index + match[0].length,
      })
    }
  }

  // Both patterns are run over the same source independently; sort by
  // position so `bodyStart`/`index` pairs line up in file order regardless
  // of which pattern found which function.
  return found.sort((a, b) => a.index - b.index)
}

describe('TEN-2 — repo functions are scoped by organization id, structurally', () => {
  const files = readdirSync(REPOS_DIR).filter((name) => name.endsWith('.ts'))

  it('found the thirty-six repo files this test is written against', () => {
    // A guard on the guard: if a new repo file appears and this list is not
    // updated, the loop below silently would not check it either.
    expect(files.sort()).toEqual(
      [
        'accounts.ts',
        'conversations.ts',
        'cost-ledger.ts',
        'course-approval.ts',
        'course-attachments.ts',
        'course-discord-removals.ts',
        'course-instruction-revisions.ts',
        'course-invitations.ts',
        'course-join-links.ts',
        'course-permissions.ts',
        'course-web-sources.ts',
        'courses.ts',
        'deletions.ts',
        'discord-declarations.ts',
        'discord-gateway-status.ts',
        'discord-handled-messages.ts',
        'discord-install-states.ts',
        'discord-servers.ts',
        'enrolments.ts',
        'jobs.ts',
        'mcp-oauth.ts',
        'membership-invitations.ts',
        'memberships.ts',
        'organizations.ts',
        'people.ts',
        'person-link-challenges.ts',
        'projects.ts',
        'roster-channel-assignments.ts',
        'roster-import-acknowledgements.ts',
        'self-enrolment.ts',
        'sessions.ts',
        'sign-in-tokens.ts',
        'transcript-access.ts',
        'transcript-exports.ts',
        'usage.ts',
        'web-person.ts',
      ].sort()
    )
  })

  for (const file of files) {
    it(`${file}: every exported function's first parameter is organizationId, except the allowlisted exceptions`, () => {
      const source = readFileSync(`${REPOS_DIR}/${file}`, 'utf8')
      const fns = exportedFunctions(source)

      // A file with no exported functions at all would make this test
      // vacuously true and hide a broken import path — assert it actually
      // found something to check.
      expect(fns.length).toBeGreaterThan(0)

      const allowedInThisFile = ALLOWLIST[file] ?? []
      for (const fn of fns) {
        if (allowedInThisFile.includes(fn.name)) continue
        expect(fn.firstParamName, `${file}#${fn.name}`).toBe('organizationId')
      }
    })
  }

  // The check above only looks at a parameter *name* in the signature, not
  // at what the function actually does with it — a function that takes
  // `organizationId` and never mentions it again would still pass. That gap
  // is exactly how `disableAccountInOrganization` slipped through: it took
  // `organizationId` as its first parameter (satisfying the check above),
  // used it only to look up a membership as a pre-check, and then issued its
  // `UPDATE` with no organization id in the `WHERE` clause at all — a global
  // write reachable from any organization. This second assertion is a
  // heuristic, not a proof (it cannot tell "used to scope a query" from
  // "used for something unrelated"), but it does fail a function that takes
  // the parameter and never uses it at all.
  for (const file of files) {
    it(`${file}: every scoped exported function's body references organizationId after its signature`, () => {
      const source = readFileSync(`${REPOS_DIR}/${file}`, 'utf8')
      const fns = exportedFunctions(source)
      const allowedInThisFile = ALLOWLIST[file] ?? []

      for (const [i, fn] of fns.entries()) {
        if (allowedInThisFile.includes(fn.name)) continue
        const nextExportStart = fns[i + 1]?.index ?? source.length
        const body = source.slice(fn.bodyStart, nextExportStart)
        expect(body, `${file}#${fn.name}`).toContain('organizationId')
      }
    })
  }

  it('the allowlist names only functions that actually exist', () => {
    for (const [file, names] of Object.entries(ALLOWLIST)) {
      const source = readFileSync(`${REPOS_DIR}/${file}`, 'utf8')
      const exported = exportedFunctions(source).map((fn) => fn.name)
      for (const name of names) {
        expect(exported).toContain(name)
      }
    }
  })
})
