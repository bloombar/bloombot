/**
 * Shared configuration for the project-board scripts (derive.mjs, sync.mjs).
 * Field/option IDs are intentionally NOT hard-coded here — sync.mjs discovers
 * them from the live project at runtime so option-id changes don't break it.
 *
 * The board is the USER-level GitHub Project
 * https://github.com/users/bloombar/projects/2 — `gh project …` accepts a user
 * login for --owner, so no owner-type special-casing is needed here.
 */

// The GitHub Project and the repo its issues live in.
export const OWNER = 'bloombar'
export const PROJECT_NUMBER = 2
export const REPO = 'bloombar/bloombot'

// Phases are carried by repo Milestones; the project's built-in Milestone
// field is what each phase tab filters on. Titles must match the milestones.
// Phase 0 is the shipped baseline — the functionality documented in docs/SPEC.md
// that already works today. Later phases are work not yet built; a requirement
// lands in one by being claimed on that phase's "**In scope:**" line in
// docs/ROADMAP.md. Adding a phase to the roadmap means adding it here too, so
// sync.mjs creates its milestone.
export const PHASES = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21,
  22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39,
]
export const MILESTONE_TITLE = {
  0: 'Phase 0 — Shipped baseline',
  // Corrected: this read 'Future work', which never matched the ROADMAP heading.
  1: 'Phase 1 — Defect fixes & test coverage',
  2: 'Phase 2 — Continuous deployment',
  3: 'Phase 3 — Monorepo & data layer',
  4: 'Phase 4 — Conversation core & Discord surface',
  5: 'Phase 5 — API, action layer & authentication',
  6: 'Phase 6 — Web shell & server registration',
  7: 'Phase 7 — Projects & course configuration',
  8: 'Phase 8 — Job runner, throttling & server scaffolding',
  9: 'Phase 9 — Roster import & student channels',
  10: 'Phase 10 — Knowledge files & instructions',
  11: 'Phase 11 — Cost ledger, usage caps & monitoring',
  12: 'Phase 12 — Web student chat surface',
  13: 'Phase 13 — MCP server & agent access',
  14: 'Phase 14 — Admin console, transcripts, audit & export',
  15: 'Phase 15 — Production hardening',
  16: 'Phase 16 — Course admission surfaces',
  17: 'Phase 17 — Retention, reliability and the last admission gap',
  18: 'Phase 18 — Inviting a colleague',
  19: 'Phase 19 — The panel a person actually navigates',
  20: 'Phase 20 — Websites as course knowledge',
  21: 'Phase 21 — Addressable screens',
  22: 'Phase 22 — Course settings, organised',
  23: 'Phase 23 — A roster import that finishes the job',
  24: 'Phase 24 — Courses that can leave the instance',
  25: 'Phase 25 — A course decides who it enrols and who it answers',
  26: 'Phase 26 — A course that answers nothing says so',
  27: "Phase 27 — Asking a course's assistant from an MCP client",
  28: 'Phase 28 — A message the bot never received',
  29: 'Phase 29 — What each surface actually costs',
  30: 'Phase 30 — Course administration from an assistant',
  31: 'Phase 31 — One sign-in, and a connection that survives its own email',
  32: 'Phase 32 — Landing somewhere useful after connecting',
  33: 'Phase 33 — Deleting a project or a course',
  34: 'Phase 34 — A category that routes however it is typed',
  35: 'Phase 35 — Knowing who is enrolled',
  36: 'Phase 36 — Approving a course before it answers',
  37: 'Phase 37 — Choosing and managing an organization',
  38: 'Phase 38 — Reaching things where they already are',
  39: 'Phase 39 — Reading a conversation across surfaces',
  40: 'Phase 40 — The console as a map of the platform',
  41: 'Phase 41 — Landing somewhere usable',
  42: "Phase 42 — One place for an organization's settings",
  43: 'Phase 43 — Acknowledging what a roster upload is',
  44: 'Phase 44 — Deleting, reversibly, then permanently',
  45: 'Phase 45 — Reading usage, and finding your way around it',
  46: 'Phase 46 — Analysis on the combined database',
  47: 'Phase 47 — Staff usage and topic sets that fit',
  48: 'Phase 48 — Importing a later legacy snapshot',
  49: 'Phase 49 — Courses without Discord',
  50: 'Phase 50 — Rosters for courses without Discord',
  51: 'Phase 51 — Deleting categories and channels from Discord',
  52: "Phase 52 — Denying a course's approval",
  53: 'Phase 53 — Syncing categories and channels with Discord',
  54: 'Phase 54 — Deleting a course from Discord too',
  55: 'Phase 55 — Syncing private team channels',
  56: 'Phase 56 — Syncing role changes',
  57: 'Phase 57 — Carrying channel permissions between courses',
  58: 'Phase 58 — Recognizing roles renamed in Discord',
  59: 'Phase 59 — Offering to sync when saving',
  60: 'Phase 60 — Keeping an emptied category visible',
  61: 'Phase 61 — Deleting from Discord what a course no longer lists',
}
// Optional due dates (none set yet — add as the schedule firms up).
export const MILESTONE_DUE = {}

// The Status single-select drives the board columns. These names must match
// the existing option names on the project's Status field exactly.
export const STATUSES = ['Backlog', 'In progress', 'In review', 'Done']

// Per-family labels so the different types of task are distinguishable in the
// repo and on the board. Keyed by requirement family (BOT, AI, DSC, …) — the
// families used by the `#### <FAMILY>-<N>` headings in docs/SPEC.md.
export const FAMILY_LABEL = {
  CFG: {
    name: 'area:config',
    color: '1d76db',
    description: 'Course config, environment & secrets',
  },
  DSC: {
    name: 'area:discord-client',
    color: '5865f2',
    description: 'DiscordManager client library',
  },
  SRV: {
    name: 'area:server-setup',
    color: '0e8a16',
    description: 'Server scaffolding: categories, channels, permissions',
  },
  ROST: {
    name: 'area:rosters',
    color: 'c5def5',
    description: 'Roster ingestion & per-student channels',
  },
  BOT: {
    name: 'area:chatbot',
    color: '5319e7',
    description: 'Discord chatbot behavior',
  },
  AI: {
    name: 'area:ai',
    color: 'b60205',
    description: 'OpenAI integration',
  },
  DATA: {
    name: 'area:data',
    color: 'fbca04',
    description: 'Database, models & migrations',
  },
  CLI: {
    name: 'area:cli',
    color: '555555',
    description: 'Command-line administration',
  },
  ANLY: {
    name: 'area:analytics',
    color: '006b75',
    description: 'Conversation analytics notebook',
  },
  OPS: {
    name: 'area:ops',
    color: 'd93f0b',
    description: 'Deployment, logging & environment',
  },
  BOARD: {
    name: 'area:tooling',
    color: 'ededed',
    description: 'Spec & project-board tooling',
  },
  // Families added by the JavaScript migration (docs/ROADMAP.md phases 3-15).
  PLAT: {
    name: 'area:platform',
    color: '0052cc',
    description: 'Monorepo, packages & shared contracts',
  },
  ACT: {
    name: 'area:actions',
    color: '5319e7',
    description: 'Action registry & declared authorization',
  },
  AUTH: {
    name: 'area:auth',
    color: '6f42c1',
    description: 'Accounts, sessions & OAuth',
  },
  TEN: {
    name: 'area:tenancy',
    color: '116329',
    description: 'Organizations & Discord server registration',
  },
  PROJ: {
    name: 'area:projects',
    color: '1a7f37',
    description: 'Projects: the per-term grouping of courses',
  },
  PPL: {
    name: 'area:people',
    color: 'c2e0c6',
    description: 'People, identities & roster fields',
  },
  CONV: {
    name: 'area:conversations',
    color: '0075ca',
    description: 'Conversations, transcripts & daily usage counters',
  },
  CORE: {
    name: 'area:conversation-core',
    color: '0e8a16',
    description: 'The surface-agnostic answering pipeline',
  },
  MDL: {
    name: 'area:model-adapter',
    color: 'b60205',
    description: 'The OpenAI Responses API adapter behind the model port',
  },
  MIG: {
    name: 'area:legacy-import',
    color: '8250df',
    description: 'One-shot import of the legacy config and database',
  },
  SURF: {
    name: 'area:surfaces',
    color: 'd93f0b',
    description: 'Conversation surfaces: Discord, web chat, MCP',
  },
  WEB: {
    name: 'area:web',
    color: '0aa2c0',
    description: 'React control panel',
  },
  API: {
    name: 'area:api',
    color: 'a2eeef',
    description: 'Express control-plane API',
  },
  JOB: {
    name: 'area:jobs',
    color: 'e4b429',
    description: 'Background jobs, queueing & throttling',
  },
  FILE: {
    name: 'area:files',
    color: '7057ff',
    description: 'Vector stores & course knowledge files',
  },
  COST: {
    name: 'area:cost',
    color: 'b60205',
    description: 'Usage metering, plan caps & the cost ledger',
  },
  MCP: {
    name: 'area:mcp',
    color: '004b6b',
    description: 'MCP server & agent access',
  },
  ADMIN: {
    name: 'area:admin',
    color: '8b0000',
    description: 'Platform administration, audit & export',
  },
  ENRL: {
    name: 'area:enrolment',
    color: '0052cc',
    description: 'Course enrolment, eligibility and staff roles',
  },
  LINK: {
    name: 'area:account-linking',
    color: 'fbca04',
    description: 'Connecting a person across Discord, web and MCP',
  },
  QA: {
    name: 'area:quality',
    color: '2ea043',
    description: 'Tests, types & developer tooling',
  },
  PORT: {
    name: 'area:portability',
    color: '8a63d2',
    description: 'Exporting and importing course & project configuration',
  },
}
export const familyLabel = (family) =>
  FAMILY_LABEL[family] || {
    name: `area:${family.toLowerCase()}`,
    color: 'ededed',
    description: '',
  }

// Hidden marker that keys an issue to a requirement id — the idempotency
// anchor. Kept as `sm-req` (the marker string documented in PROJECT_BOARD.md);
// the literal is opaque, and changing it would orphan every synced issue.
export const marker = (id) => `<!-- sm-req: ${id} -->`
export const MARKER_RE = /<!--\s*sm-req:\s*([A-Za-z0-9.-]+)\s*-->/

/** GitHub heading-anchor slug (matches GitHub's own algorithm closely enough). */
export const anchorSlug = (text) =>
  text
    .toLowerCase()
    .replace(/[^\w\s-]/g, '')
    .trim()
    .replace(/\s+/g, '-')

/** Deep link to a requirement's section in the SPEC on the given branch. */
export const specLink = (id, title, branch) =>
  `https://github.com/${REPO}/blob/${branch}/docs/SPEC.md#${anchorSlug(`${id} ${title}`)}`
