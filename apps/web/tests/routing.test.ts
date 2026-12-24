/**
 * WEB-32/WEB-34: `parseRoute`/`buildPath`'s own round trip — every real
 * route variant survives `parseRoute(buildPath(route))` unchanged, and a
 * malformed or unknown path always lands on `'not-found'` rather than
 * throwing or silently guessing. `src/routing/route.ts`'s own module
 * comment has the fuller reasoning for why these two are exact inverses.
 */

import { describe, expect, it } from 'vitest'

import {
  buildPath,
  isSameCourseEditorScreen,
  isSameOrganizationSettingsScreen,
  legacyOrganizationSettingsRedirect,
  parseRoute,
  type Route,
} from '../src/routing/route.js'

// One example of every named variant — `'not-found'` is deliberately not
// here (this file's own module comment on `route.ts` explains why it is
// not really an address); it gets its own assertions below instead.
const ROUTES: Route[] = [
  { kind: 'home' },
  { kind: 'account' },
  // WEB-55 — the arrival list's own address.
  { kind: 'organizations' },
  { kind: 'privacy' },
  { kind: 'terms' },
  { kind: 'platform-admin' },
  // ADMIN-16 — the archived courses' own address.
  { kind: 'admin-courses-archived' },
  { kind: 'admin-organizations' },
  { kind: 'admin-organization', organizationId: 'org-1' },
  { kind: 'admin-deletions' },
  { kind: 'admin-courses' },
  // ADMIN-6 — one course's own read-only settings, reached from the list.
  { kind: 'admin-course', courseId: 'course-1' },
  // ADMIN-8 — a project's own console screen.
  { kind: 'admin-project', projectId: 'proj-1' },
  // ADMIN-10 — the Users list.
  { kind: 'admin-accounts' },
  // ADMIN-11 — one account's own console screen.
  { kind: 'admin-account', accountId: 'account-1' },
  { kind: 'discord-callback' },
  { kind: 'sign-in', token: 'tok_abc123' },
  { kind: 'connect', organizationId: 'org-1' },
  // LINK-11 — where a confirmed Discord connect lands.
  { kind: 'connected', organizationId: 'org-1' },
  { kind: 'connect-assistant', requestId: 'request-abc' },
  { kind: 'join-link', secret: 'secret-abc' },
  { kind: 'invitation', secret: 'secret-def' },
  { kind: 'projects', organizationId: 'org-1' },
  { kind: 'project-courses', organizationId: 'org-1', projectId: 'proj-1' },
  { kind: 'new-course', organizationId: 'org-1', projectId: 'proj-1' },
  // WEB-35 — one example per course-editor tab, so the round-trip property
  // holds for each of the five, not just whichever one happened to be
  // written down before tabs existed.
  {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'general',
  },
  {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'ai',
  },
  {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'discord',
  },
  {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'roster',
  },
  {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'people',
  },
  { kind: 'chat', organizationId: 'org-1' },
  { kind: 'chat', organizationId: 'org-1', courseId: 'course-1' },
  { kind: 'transcripts', organizationId: 'org-1' },
  // WEB-36 — a transcript link names a course, and optionally the one
  // person within it, directly in the address.
  { kind: 'transcripts', organizationId: 'org-1', courseId: 'course-1' },
  {
    kind: 'transcripts',
    organizationId: 'org-1',
    courseId: 'course-1',
    personId: 'person-1',
  },
  // WEB-69 — one example per organization settings tab, the same "every
  // named variant, not just whichever happened to be written down first"
  // reasoning `course-editor`'s own five entries above already follow.
  {
    kind: 'organization-settings',
    organizationId: 'org-1',
    tab: 'general',
  },
  { kind: 'organization-settings', organizationId: 'org-1', tab: 'discord' },
  { kind: 'organization-settings', organizationId: 'org-1', tab: 'team' },
  { kind: 'organization-settings', organizationId: 'org-1', tab: 'usage' },
  { kind: 'organization-settings', organizationId: 'org-1', tab: 'jobs' },
  // WEB-47 — the MCP tab's own landing address.
  { kind: 'mcp', organizationId: 'org-1' },
]

describe('routing/route.ts (WEB-32, WEB-34)', () => {
  it.each(ROUTES)('round-trips %o through buildPath -> parseRoute', (route) => {
    expect(parseRoute(buildPath(route))).toEqual(route)
  })

  it('buildPath(not-found) itself parses back to not-found', () => {
    expect(parseRoute(buildPath({ kind: 'not-found' }))).toEqual({
      kind: 'not-found',
    })
  })

  it.each([
    '/',
    '/o/org-1/projects',
    '/o/org-1/projects/',
    '/o/org-1/projects/proj-1',
    '/o/org-1/projects/proj-1/courses/new',
    '/o/org-1/chat',
    '/o/org-1/chat/course-1',
    '/o/org-1/settings/discord',
    '/o/org-1/mcp',
    '/account',
    '/choose-organization',
    '/platform-admin',
    '/platform-admin/organizations',
    '/platform-admin/organizations/org-1',
    '/platform-admin/deletions',
    '/platform-admin/courses',
    '/platform-admin/courses/course-1',
    '/platform-admin/projects/proj-1',
    '/platform-admin/users',
    '/platform-admin/users/account-1',
  ])('parses the exact literal path %s', (path) => {
    expect(parseRoute(path).kind).not.toBe('not-found')
  })

  // WEB-35 (rework round 1, must-fix 7) — the literal-path block above only
  // ever asserted `.kind !== 'not-found'`, which would have stayed green
  // even if every one of these five parsed to the wrong tab, or if the
  // bare form's own novel decision (no tab segment names `'general'`,
  // rather than falling through to `'not-found'`) silently broke. Asserted
  // directly, against the whole parsed route, instead.
  it('a bare course address with no tab segment parses to the General tab', () => {
    expect(parseRoute('/o/org-1/projects/proj-1/courses/course-1')).toEqual({
      kind: 'course-editor',
      organizationId: 'org-1',
      projectId: 'proj-1',
      courseId: 'course-1',
      tab: 'general',
    })
  })

  it.each([
    ['general', 'general'],
    ['ai', 'ai'],
    ['discord', 'discord'],
    ['roster', 'roster'],
    ['people', 'people'],
  ] as const)(
    'a course address naming the %s tab parses to it',
    (segment, tab) => {
      expect(
        parseRoute(`/o/org-1/projects/proj-1/courses/course-1/${segment}`)
      ).toEqual({
        kind: 'course-editor',
        organizationId: 'org-1',
        projectId: 'proj-1',
        courseId: 'course-1',
        tab,
      })
    }
  )

  // WEB-69 — a bare `/settings` (no tab segment) parses to the first tab,
  // the same "no tab named" reading `course-editor`'s own bare form gives
  // above.
  it('a bare organization settings address with no tab segment parses to the first tab', () => {
    expect(parseRoute('/o/org-1/settings')).toEqual({
      kind: 'organization-settings',
      organizationId: 'org-1',
      tab: 'general',
    })
  })

  it.each([
    ['general', 'general'],
    ['discord', 'discord'],
    ['team', 'team'],
    ['usage', 'usage'],
    ['jobs', 'jobs'],
  ] as const)(
    'an organization settings address naming the %s tab parses to it',
    (segment, tab) => {
      expect(parseRoute(`/o/org-1/settings/${segment}`)).toEqual({
        kind: 'organization-settings',
        organizationId: 'org-1',
        tab,
      })
    }
  )

  // WEB-69 — the four addresses this screen replaces still parse, each to
  // the tab it named — a bookmark or a shared link keeps working even
  // though `buildPath` no longer builds any of the four itself.
  it.each([
    ['discord', 'discord'],
    ['team', 'team'],
    ['usage', 'usage'],
    ['jobs', 'jobs'],
  ] as const)(
    'the legacy /%s address still parses to that tab',
    (segment, tab) => {
      expect(parseRoute(`/o/org-1/${segment}`)).toEqual({
        kind: 'organization-settings',
        organizationId: 'org-1',
        tab,
      })
    }
  )

  it('an unrecognised organization settings tab lands on not-found', () => {
    expect(parseRoute('/o/org-1/settings/nonsense')).toEqual({
      kind: 'not-found',
    })
  })

  // Rework round 1 gave Danger zone its own tab; the user's own final
  // decision removed it before it ever shipped to master (this branch's
  // own history, not a real address anyone could have bookmarked) — this
  // proves it is gone, not merely unlisted.
  it('danger is not an organization settings tab', () => {
    expect(parseRoute('/o/org-1/settings/danger')).toEqual({
      kind: 'not-found',
    })
  })

  it.each([
    '/nonsense',
    '/o',
    '/o/',
    '/o/org-1',
    '/o/org-1/',
    '/o//projects',
    '/o/org-1/projects/proj-1/courses',
    '/o/org-1/projects/proj-1/courses/',
    // WEB-35 — an unrecognised tab name is not a tab this scheme has, the
    // same "falls through to not-found rather than guessing" rule every
    // other unknown segment already gets.
    '/o/org-1/projects/proj-1/courses/course-1/nonsense',
    // WEB-35 (rework round 1, must-fix 4) — `new` is `new-course`'s own
    // reserved fourth segment (`parseRoute`'s own comment on why that rule
    // has to run first); a fifth, tab segment tacked onto it must not read
    // `new` as a literal course id instead — fails without the fix,
    // reaching `getCourse(org, 'new')`.
    '/o/org-1/projects/proj-1/courses/new/general',
    '/o/org-1/nope',
    // WEB-36 — a `personId` without a `courseId` names nothing meaningful
    // (`TranscriptsRoute`'s own comment on why); this scheme's segment
    // count never has a slot for one without the other, so this is really
    // just an unrecognised four-segment path, same as any other.
    '/o/org-1/transcripts/course-1/person-1/extra',
    '/sign-in',
    '/sign-in/',
    '/connect',
    '/connected',
    '/connect-assistant',
    '/join',
    '/invitations',
    '/account/extra',
    '/choose-organization/extra',
    // Code review, must-fix 1 — `/organizations` itself is reserved for
    // `vite.config.ts`'s own API proxy, not a page this router recognises
    // at all (`OrganizationsRoute`'s own doc comment has the full
    // reasoning); this proves the collision this app's own router could
    // create is one it deliberately does not, rather than merely
    // documenting the intent in a comment nothing here checks.
    '/organizations',
    '/platform-admin/sub',
    '/platform-admin/organizations/org-1/extra',
    '/platform-admin/deletions/extra',
    // ADMIN-6 — `/platform-admin/courses/:courseId` (above) takes one
    // segment; a second is one too many, the same "no slot for it" rule
    // every other over-long path here already falls through on.
    '/platform-admin/courses/course-1/extra',
    // ADMIN-8/ADMIN-10/ADMIN-11 — the same "no slot for a second/no id at
    // all" rules as their siblings above.
    '/platform-admin/projects',
    '/platform-admin/projects/proj-1/extra',
    '/platform-admin/users/account-1/extra',
  ])('malformed or unknown path %s lands on not-found', (path) => {
    expect(parseRoute(path)).toEqual({ kind: 'not-found' })
  })
})

describe('isSameCourseEditorScreen (WEB-35, WEB-16)', () => {
  const BASE: Route = {
    kind: 'course-editor',
    organizationId: 'org-1',
    projectId: 'proj-1',
    courseId: 'course-1',
    tab: 'general',
  }

  it('is true for the same course, differing only in tab', () => {
    expect(isSameCourseEditorScreen(BASE, { ...BASE, tab: 'ai' })).toBe(true)
  })

  it('is false for a different course', () => {
    expect(
      isSameCourseEditorScreen(BASE, { ...BASE, courseId: 'course-2' })
    ).toBe(false)
  })

  it('is false for a different project or organization', () => {
    expect(
      isSameCourseEditorScreen(BASE, { ...BASE, projectId: 'proj-2' })
    ).toBe(false)
    expect(
      isSameCourseEditorScreen(BASE, { ...BASE, organizationId: 'org-2' })
    ).toBe(false)
  })

  it('is false when either side is not a course-editor route at all', () => {
    expect(
      isSameCourseEditorScreen(BASE, {
        kind: 'projects',
        organizationId: 'org-1',
      })
    ).toBe(false)
    expect(
      isSameCourseEditorScreen(
        { kind: 'projects', organizationId: 'org-1' },
        BASE
      )
    ).toBe(false)
  })
})

describe('isSameOrganizationSettingsScreen (WEB-69)', () => {
  const BASE: Route = {
    kind: 'organization-settings',
    organizationId: 'org-1',
    tab: 'discord',
  }

  it('is true for the same organization, differing only in tab', () => {
    expect(
      isSameOrganizationSettingsScreen(BASE, { ...BASE, tab: 'team' })
    ).toBe(true)
  })

  it('is false for a different organization', () => {
    expect(
      isSameOrganizationSettingsScreen(BASE, {
        ...BASE,
        organizationId: 'org-2',
      })
    ).toBe(false)
  })

  it('is false when either side is not an organization-settings route at all', () => {
    expect(
      isSameOrganizationSettingsScreen(BASE, {
        kind: 'projects',
        organizationId: 'org-1',
      })
    ).toBe(false)
  })
})

describe('legacyOrganizationSettingsRedirect (WEB-69)', () => {
  it.each(['discord', 'team', 'usage', 'jobs'] as const)(
    'redirects the legacy /%s address to the canonical settings address',
    (segment) => {
      expect(legacyOrganizationSettingsRedirect(`/o/org-1/${segment}`)).toBe(
        `/o/org-1/settings/${segment}`
      )
    }
  )

  it('redirects a legacy address with a trailing slash too', () => {
    expect(legacyOrganizationSettingsRedirect('/o/org-1/team/')).toBe(
      '/o/org-1/settings/team'
    )
  })

  it('is undefined for the canonical address itself', () => {
    expect(
      legacyOrganizationSettingsRedirect('/o/org-1/settings/discord')
    ).toBeUndefined()
  })

  it('is undefined for an address it does not recognise, including not-found', () => {
    expect(legacyOrganizationSettingsRedirect('/o/org-1/nope')).toBeUndefined()
    expect(legacyOrganizationSettingsRedirect('/nonsense')).toBeUndefined()
  })
})

describe('the archived courses address (ADMIN-16)', () => {
  it('is the list, not a course whose id is "archived"', () => {
    expect(parseRoute('/platform-admin/courses/archived')).toEqual({
      kind: 'admin-courses-archived',
    })
    expect(parseRoute('/platform-admin/courses/course-1')).toEqual({
      kind: 'admin-course',
      courseId: 'course-1',
    })
  })
})
