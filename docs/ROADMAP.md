# Bloombot — Roadmap

This file assigns each requirement in [docs/SPEC.md](SPEC.md) to a delivery phase, and
records its current status. `scripts/board/derive.mjs` reads it alongside the SPEC to
build `scripts/board/manifest.yaml`, which `scripts/board/sync.mjs` pushes to the
[project board](https://github.com/users/bloombar/projects/2).

## How this file is read

A requirement id is claimed by a phase when it appears on that phase's
`**In scope:**` line. Ranges (`BOT-1..10`) and slash-lists (`BOT-1/2/3`) both expand.

A requirement claimed by **no** phase is treated as the **shipped baseline**: phase 0,
status Done. The first eleven SPEC sections describe the retired Python system; those
requirements remain for board history and stable issue links, not as a description of the
current product. New platform work must be added to a phase's `**In scope:**` line in the
same pull request that adds it to the SPEC; the manifest diff makes a miss visible.

The `### Current status` snapshot below can override a claimed requirement's status.

## Phase 0 — Legacy Python baseline (retired)

The original Python bot, Discord setup utilities, roster notebook, analytics notebook,
and related operations. These tools are deprecated. The current TypeScript platform is
described by the SPEC from section 12 onward and by the later phases below.

**In scope:** claimed implicitly — every SPEC id not listed under a later phase.

## Phase 1 — Defect fixes & test coverage

Six defects found while writing the initial SPEC, plus the automated test suite and CI
that would have caught them. Each defect is specified as the behavior that must hold, in
the section of the SPEC that owns it, rather than in a separate "bugs" section that would
rot as the fixes land.

**In scope:** BOT-11/12, DSC-7, ROST-7/8, DATA-6, OPS-6

### Current status

- Historical: Phase 0 and its defect fixes describe the deprecated Python system; they
  shipped before the platform migration.
- Done: Phase 2 shipped. The TypeScript platform replaced the Python system and is on
  `master`, the branch where current work lands. Further platform work is tracked in the
  phases below.

## Phase 2 — Continuous deployment

CI proves a commit is good; nothing yet ships it. This phase closes the loop so a merge to
`master` updates the droplet automatically, with the deployed commit visible on both ends
and an automatic rollback when the bot fails to come back up.

**In scope:** OPS-7

## Phase 3 — Monorepo & data layer

The JavaScript migration starts by building the ground everything else stands on: npm
workspaces, the shared zod contract, the tenant-scoped data layer, and a real migration
tool. Production is untouched — it keeps running the Python bot, and the legacy import
runs against a copy of the live database rather than the database itself.

**In scope:** PLAT-1/2/5, QA-1..6, TEN-1..3, PROJ-1..3, BOARD-4, PPL-1..3, CONV-1..3, MIG-1..4

## Phase 4 — Conversation core & Discord surface

The bot is rewritten in TypeScript and cut over. This is the highest-risk work in the
programme and the only component already serving real students, so it happens before any
web work rather than after: the behaviour it must preserve is easiest to verify while it
is still the only thing running. Requirement ids land with this phase's SPEC sections.

PLAT-3/4 move here from phase 3: a single gateway connection and the four-process
topology are properties this phase's own `apps/bot` is what actually satisfies them, not
the monorepo scaffold phase 3 built before any process existed to connect at all.

**In scope:** CORE-1..6, MDL-1..7, SURF-1..7, PLAT-3/4

## Phase 5 — API, action layer & authentication

The action layer lands with the API rather than after it. Retrofitting declared
authorization underneath routes that already exist means rewriting every route twice.

**In scope:** ACT-1..6, AUTH-1..4, API-1..6

## Phase 6 — Web shell & server registration

Sign-in, the control panel shell, and the Discord installation flow end to end.

**In scope:** TEN-4..6, WEB-1..6, QA-7

## Phase 7 — Projects & course configuration

The point at which the product exists: a second tenant creates a project, defines a course
in it, and the bot answers in their server without anyone editing a file in this
repository.

**In scope:** PROJ-4, PROJ-5, TEN-7, TEN-8, WEB-7, WEB-8, WEB-9, QA-8

## Phase 8 — Job runner, throttling & server scaffolding

Background jobs, and the foreground admission layer that stops thirty students at the
start of a lecture becoming thirty concurrent model calls.

**In scope:** JOB-1..5, SRV-6..9

SRV-9 was found in use, not in review: scaffolding grants itself access to the categories it
creates and to categories it adopts, but an instructor's own channels inside those categories
keep whatever overwrites they had, so the bot stays locked out of exactly the channels a course
was already using.

## Phase 9 — Roster import & student channels

**In scope:** ROST-9..12

## Phase 10 — Knowledge files & instructions

**In scope:** FILE-1..5, FILE-7, FILE-8, FILE-10, WEB-18, MDL-8, WEB-19

WEB-19 is the third instance of the same shape in this phase, found while building the second:
the versioned-instruction actions were built and reviewed, and the panel never called them.

WEB-18 and MDL-8 were found in use, after the phase closed. FILE-1..5's backend, actions and
provider round trip were all built and reviewed, and no screen was ever scoped to reach them — the
same capability-without-a-surface shape as LINK-10. MDL-8 came out of the same look: a course with
a stored prompt id silently ignores its own instructions, so FILE-4's versioning is dead there and
nothing tells the instructor.

## Phase 11 — Cost ledger, usage caps & monitoring

**In scope:** COST-1..6

## Phase 12 — Web student chat surface

The surface that makes the platform more than a Discord bot: a student asks in a browser
and gets the same course, the same conversation and the same allowance they would in
Discord. That is why the identity rules land here rather than being invented per surface.

Connecting is part of this phase, not a follow-up: LINK-1 declines anybody the platform
cannot attribute to a connected account, so the gate and the way through it have to ship
together. A build that has the gate and no connect surface answers nobody.

**In scope:** PPL-4/5, WEB-10..17, LINK-1..10, ENRL-1..6, ENRL-15/16, CONV-4

ENRL-15/16 were found once Phase 25's own two course settings existed to disagree about: this
router authorized strictly on an active enrolment, so a course's own creator could not chat in it
and a course that answers or admits an unenrolled Discord message refused the identical web one.
Claimed here rather than on Phase 25 — the settings are Phase 25's, but the surface disagreeing
about them is this phase's own router, `routes/chat.ts`.

CONV-4 was found by a reviewer chasing an end-to-end test flake to its cause rather than
retrying it away: `answerQuestion` catches a failed `appendMessage` and continues, so under the
write contention four processes sharing one SQLite file actually produce, a student can be
answered while the record of it is dropped.

LINK-10 was found by reviewing LINK-6..9 rather than planned: connecting creates a *person*, and
the panel's switcher is built from *memberships*, so the browser half of the payoff does not
land until the two are reconciled. It is scoped separately because it is a read-surface change —
a new "organizations I am connected into" concept — rather than anything to do with proving an
identity.

## Phase 13 — MCP server & agent access

**In scope:** MCP-1..5, MCP-7

## Phase 14 — Admin console, transcripts, audit & export

**In scope:** ADMIN-1..5

## Phase 15 — Production hardening

**In scope:** OPS-8..19, AUTH-5

AUTH-5 lands here rather than with the rest of authentication because it was found here:
production hardening is what surfaced that `apps/api` cannot start under `NODE_ENV=production`
at all, since the only mail transport is a development stand-in that is refused there. A
deployment nobody can sign in to is not a deployment.

## Phase 16 — Course admission surfaces

Every way into a course exists in the action layer and nowhere else: a join link can be
created and revoked but never redeemed, a roster can be imported only by dispatching an
action by hand, and the enrolment relation admits students while quietly leaving the
instructors and assistants who ask the same course through the same channels out of it. This
phase makes admission something a person can actually do — issue a link, hand it out, redeem
it as yourself, upload a roster with its format stated on the screen — and makes asking a
course you are taught through enough to be enrolled in it, whichever role carried you there.

**In scope:** ENRL-7/8/9, WEB-20/21/22

## Phase 17 — Retention, reliability and the last admission gap

Three things Phase 16 surfaced without fixing. A roster import leaves the whole class list —
names, emails, Discord handles — sitting in the `jobs` table for the life of the database, and
readable back over the API; that is the data the protected-paths rule exists to guard, kept in the
one place nothing guards. The end-to-end suite fails intermittently under its own parallelism, so
it has to be re-run until it passes, which is not a gate. And a join link's expiry can be set by
the action but by no screen, leaving WEB-20's "when each expires" column permanently reading "No
expiry".

**In scope:** JOB-6, QA-9, WEB-23, MCP-6

## Audit — surfaces that were never built

Dated 2026-09-03. An audit traced every registered action and every exported repo function to the
surfaces that reach them. It found five capabilities complete in the action layer, marked Done, and
reachable by no user — the same failure LINK-10, WEB-18 and WEB-19 each turned out to be, one layer
further out. The board said 233 of 233 and was wrong.

These requirements are **reopened, not re-specified**: each one's existing SPEC text already
promises what was never built, so they keep their original phase and their status returns to
outstanding until the surface exists.

- **TEN-8, WEB-4** — the panel derives Discord install state from a prop set only by an OAuth
  callback in the same browser session, so a reload offers "Install" for a server already bound.
  That is the sentence TEN-8 was written to make true, and `discordServers.list` exists to serve it.
- **COST-3** — `setSpendingCap` has no caller, so every organization's cap is `NULL` forever and
  `hasReachedSpendingCap` can never fire. The enforcement half is real. (`spendingCapMicros`'s own
  `NULL` default is correct, not part of this defect — a rework review agreed it is the tri-state "no
  cap at all" `hasReachedSpendingCap` already documents, and inventing a nonzero default would change
  behaviour for every existing organization; see `docs/DECISIONS.md` D-66. An earlier version of this
  entry named the missing default as outstanding alongside the missing caller, which was not correct.)
- **COST-4** — the platform-administrator view exists; the instructor's own view of their courses'
  spend and the students near their limits does not.
- **ENRL-5** — an owner has no way to add a second instructor or a teaching assistant. The MCP
  surface omits `memberships.grant` deliberately and correctly; the web omission is unreasoned.
  Building the surface exposed a second layer: `memberships.grant` only ever changes an *existing*
  membership, and nothing in production creates the first one, so ENRL-10 was written to carry the
  invitation the requirement actually needs.
- **ADMIN-2** — the transcript-access audit trail is written and has no read path.
- **JOB-2** — a job that exhausted its attempts in an earlier session is visible to nobody, because
  nothing lists jobs at all.

## Phase 18 — Inviting a colleague

Building ENRL-5's surface exposed the layer beneath it. `memberships.grant` changes the role of
someone who already holds a membership, and nothing in production ever creates that first one — so
an owner can reassign among people already present and still cannot add anybody. The restriction is
deliberate: refusing an address it cannot find is what stops the action becoming an oracle for which
email addresses have accounts here. An invitation keeps that closed while making the requirement
true.

**In scope:** ENRL-10, ENRL-11, CORE-7, CORE-8, WEB-24, WEB-25, AUTH-6, ENRL-12

## Phase 19 — The panel a person actually navigates

A pass over the control panel's own navigation and list screens, plus the one data-model gap
that pass turned up.

The list screens grew an action per row per feature until a project row carried an Archive
button, a Restore button, a free-text field and a Duplicate button, and the project's own
name was the least prominent thing in it. Creating a project meant a form permanently
parked above the list for something done twice a year. The navigation existed twice — a
header row at `md` and above, a drawer below it — so the two had to agree, and the drawer
was unreachable on the desktop screens instructors actually use. The header's trailing edge
spent its width on the sentence "Acting in Foo Barstein (owner)", which is inert whenever
there is one organization and, worse, means an account that later joins a second has no way
to discover the choice exists at all.

The data-model gap: `discord_server_bindings` has been many-servers-to-one-organization
since TEN-3, and TEN-8 lists them in the plural, but every consumer resolves "the
organization's binding" and refuses when there is more than one
(`getActiveDiscordServerBindingForOrganization`'s own comment concedes this). A second
install was recorded and then ignored. TEN-9 closes it by having a course name the server it
routes in — which is what PROJ-3 already assumed when it scoped course-name uniqueness "in
that server".

**In scope:** WEB-26, WEB-27, WEB-28, WEB-29, WEB-30, WEB-41, PROJ-6, TEN-9, WEB-42, WEB-44

## Phase 20 — Websites as course knowledge

FILE-1 made a course's knowledge the files an instructor uploads, and MDL-3 grounds every
answer in them. Plenty of a course's material is never a file, though: the department's
syllabus page, the library guide, the documentation the course is taught against. Today an
instructor's only option is to save a page as a PDF and upload it, which goes stale the
moment the site changes.

The provider's Responses API can restrict web search to a list of domains, which is exactly
the shape of "the sites this course is taught from". A course keeps a list of them beside its
files, the adapter turns that list into a domain-restricted `web_search` tool, and a course
that names none is answered exactly as it is today — no tool, no unrestricted search.

**In scope:** FILE-6, MDL-9, WEB-31

## Phase 21 — Addressable screens

The panel has never had URLs. `App.tsx` reads `window.location.pathname` once for the handful of
entry points a browser can land on cold — a sign-in token, an OAuth callback, a join link — and
every other screen is component state: which tab the shell is on, which view `ProjectsPanel` is
showing, which course `Chat` has selected. The address bar says `/` throughout.

That was a defensible call while the panel was two screens. It is not now: an instructor cannot
bookmark a course, cannot send a colleague a link to the one they are asking about, and loses their
place on every reload. Back and forward do nothing, or worse, leave the panel entirely.

This phase gives every screen a canonical, organization-scoped address, drives the shell from the
address rather than from component state, and makes history, reload and a pasted link all agree.

**In scope:** WEB-32, WEB-33, WEB-34

## Phase 22 — Course settings, organised

The course settings screen has accumulated every surface a course owns — roles, model, instructions,
knowledge files, websites, categories, roster, people — as one form scrolled top to bottom. Phase 21
gave every screen an address; this phase gives the biggest screen an internal structure worth
addressing, and closes the gap between seeing a person’s name and reading what they asked.

**In scope:** WEB-35, WEB-36, ROST-13, WEB-37, WEB-38, WEB-40, WEB-43, WEB-45, WEB-46, WEB-47

## Phase 23 — A roster import that finishes the job

Importing a roster does most of the work and then stops short of the parts that need a Discord server
prepared by hand: categories that must already exist, roles that must already be named, and a channel
name collision that leaves one student with nothing. This phase makes an import self-sufficient — it
creates the categories and roles it needs, gives every student a channel, and proves the permissions
on those channels are what a private channel actually requires.

**In scope:** ROST-14, ROST-15, ROST-16, ROST-17, SRV-10, SRV-11

## Phase 24 — Courses that can leave the instance

A course's configuration is trapped in the database that holds it. It can be copied when its whole
project is duplicated (PROJ-4) and it can be imported from the legacy YAML (MIG-2), but there is no
way to hand a course to a colleague, move it to another organization, or keep its shape in version
control beside the materials it teaches. This phase gives a course's configuration a file format, an
export that writes it, and an import that reads it back into a chosen project — carrying settings and
structure, never students.

**In scope:** PORT-1, PORT-2, PORT-3, PORT-4, PORT-5, PORT-6, PORT-7, PORT-8, WEB-39

## Phase 25 — A course decides who it enrols and who it answers

A course taught through Discord categories rather than per-course roles has no self-enrolment path at
all: its students are answered but never appear on its roll, and an enrolment an instructor ended
does not actually stop a category-routed student from asking. This phase gives a course two
independent settings — whether asking it enrols the asker, and whether it answers a student it has
not enrolled — and the intent record that lets "message the bot, then connect" admit somebody.

**In scope:** ENRL-13, ENRL-14, PROJ-7

## Phase 26 — A course that answers nothing says so

An instructor who creates a course and asks it a question before configuring a prompt gets silence:
the message is dropped with a log line nobody outside the server can read, indistinguishable from a
bot that is down, a mention that did not register, or a message that routed somewhere else. This
phase gives that one outcome a reply.

**In scope:** SURF-8

## Phase 27 — Asking a course's assistant from an MCP client

Phase 13's own tool surface is entirely instructor-side course administration; nothing on it lets
the person the whole platform answers questions for — a student, reachable only through a
connected identity and an enrolment, never a membership — actually ask one. This phase adds the two
tools that let a linked MCP client do that, under the identical admission rules ENRL-15/16 already
gave the web and Discord surfaces. Neither tool is authorized by `call-tool.ts`'s own membership
gate at all — both are registered directly, the same way the existing `bloombot_connectAssistant`
tool already is, and authorize solely through `resolveChatAdmission`, per course, at call time — so
adding them does not also hand a student every administrative tool that gate exists to keep from
them, and that gate itself needed no change.

**In scope:** MCP-8

## Phase 28 — A message the bot never received

A message sent while the bot process is not connected to the gateway is never delivered, never logged and
never answered: Discord does not replay it, and the platform has no record that it existed. Two were lost
in production during class hours, inside restart windows of seventeen seconds each. This phase makes the
bot look for what it missed when it reconnects, answer what is still worth answering, and apologise for
what is not.

**In scope:** SURF-9

## Phase 29 — What each surface actually costs

The cost ledger attributes every model call to an organization, a course and a person, but not to the
surface it arrived on — so "what is MCP costing us against Discord" is a question the platform cannot
answer, even though `answerQuestion` already knows the surface and hands it to every other writer. This
phase records it, and breaks the instructor's and the platform administrator's own usage reads down by
surface rather than only in total.

**In scope:** COST-7

## Phase 30 — Course administration from an assistant

A course owner should be able to run the everyday administration of a course from an MCP client —
list the courses they administer, issue a join link that expires, change enrolment and answering
settings, edit the Discord structure the course declares, and build that structure in the server.
Most of what stands in the way is not the MCP surface but the action layer behind it: the only way
to change a course's settings today is `courses.save`, which replaces every category and channel on
every call, and the only account-wide list an assistant can read is the one for courses a person may
*ask* in. This phase splits the settings write from the structure write, makes the structure editable
one piece at a time, gives the join-link expiry the same named durations the panel offers, and puts
the resulting tools — plus the scaffold — on the assistant's surface. Every part of it except the
surface entries themselves is surface-agnostic action work the panel and the HTTP API get too.

**In scope:** ACT-7, SRV-12, ENRL-17, MCP-9, MCP-10

## Phase 31 — One sign-in, and a connection that survives its own email

Connecting an assistant currently drops a person out of the panel and into a second, unstyled
sign-in that the API renders itself: no logo, no Google, no mobile viewport, and a separate copy of
the agreement gate to keep in step with the real one. It also cannot survive its own email — the
pending connection request expires in ten minutes, measured from before the sign-in message was even
queued, so an ordinary delivery delay is enough to make the emailed link land on "invalid or
expired". This phase folds that surface into the panel's own sign-in, so there is one sign-in to
maintain, gives the connection request a lifetime that accommodates real mail, and holds every page
this platform serves — the panel's and the API's alike — to a viewport and a field size that no
mobile browser feels the need to zoom.

**In scope:** MCP-11, MCP-12, WEB-48

## Phase 32 — Landing somewhere useful after connecting

A student who follows the bot's invitation out of Discord, signs in and confirms the connection is
currently returned to the very form they started on — now asking them for an assistant token, which
is not what they came for and not something they have. They are told nothing about whether the
thing they actually wanted worked. This phase lands them on a plain confirmation instead, with the
two onward routes that are worth offering, and gives every signed-in page outside the shell the
panel's own header so nobody is left on a page with no way back into the rest of it.

**In scope:** LINK-11, WEB-49

## Phase 33 — Deleting a project or a course

Projects and courses can be archived, disabled and renamed, but never removed, so a mistaken or
throwaway one stays in the list forever. This phase adds a real delete for both — permanent, counted
up front, confirmed by typing the name, and audited — offered from the row menus that already hold
every other action on them.

**In scope:** PROJ-8, PROJ-9, WEB-50

## Phase 34 — A category that routes however it is typed

A course is found by the name of the Discord category a question is asked in, and that comparison is
exact today, so a category renamed to different capitalisation or spacing quietly stops answering.
This phase compares category names ignoring case and all whitespace — when routing, when refusing a
colliding name, and when scaffolding — and has the course editor tell an instructor, at the field,
that category names must be unique on the server.

**In scope:** BOT-13, PROJ-10, WEB-51

## Phase 35 — Knowing who is enrolled

A course's People tab names each person by a single display name that only a Discord message ever
fills in, so a student who joined by link, signed in with Google, or arrived by roster import and
has not yet spoken on Discord is listed by an internal id. This phase keeps the first and last name
Google already sends at sign-in, and has the People tab show a person's name, email, Discord name
and how and when they joined, rather than one field or an id.

**In scope:** AUTH-7, WEB-52, ROST-18

## Phase 36 — Approving a course before it answers

Anyone can sign up, create a course and start spending on the model. This phase adds a manual gate: a
course answers only after a platform administrator approves it from the console, which can also revoke
approval and read a course's settings read-only. Every surface tells a student in an unapproved course
that its owner should contact Bloombot support.

**In scope:** COST-8, SURF-10, WEB-53, ADMIN-6, WEB-54

## Phase 37 — Choosing and managing an organization

Every account owns a personal organization from its first sign-in, so a student who joins a course by
link belongs to two — and lands in the empty personal one, on a Projects screen they have no use for.
This phase makes the choice explicit on arrival, makes the organization on screen switchable from the
header and the drawer alike, and lets an owner rename an organization or a member leave one.

**In scope:** WEB-55, WEB-56, WEB-57, WEB-58

## Phase 38 — Reaching things where they already are

A project's own screen could not do what its row on the organization screen could; a course's screen offered
no chat, no usage and no transcripts, so reading either meant leaving for an organization-wide screen and
filtering back down to the course already on screen. This phase closes those gaps, adds the platform
administrator's own way into the console, and makes the drawer close on an outside click.

**In scope:** WEB-59, WEB-60, WEB-61, WEB-62, WEB-63, WEB-64

## Phase 39 — Reading a conversation across surfaces

A conversation can span Discord, the web panel and an assistant, and the messages table has recorded which
surface each message came from — and its Discord category and channel — since CONV-1. None of it ever
reached a screen: a transcript showed "<name> — asked" and "<name> — answered" with no time, no surface and
no way to filter by one. This phase puts that on the message and adds the filter.

**In scope:** WEB-65, WEB-66

## Phase 40 — The console as a map of the platform

The administrator console could list organizations and courses and little else: an organization's "detail"
was its own row, a course had no people, an account had no screen at all, and nothing linked to anything. An
administrator asking "who is in this course, and what has this account cost us" had no way to find out. This
phase gives organizations, projects, courses and accounts each a full screen, links them to one another,
adds a Users screen and a search field to every list, and puts a confirmation in front of an approval
decision.

**In scope:** ADMIN-7, ADMIN-8, ADMIN-9, ADMIN-10, ADMIN-11, ADMIN-12, ADMIN-13, ADMIN-14

## Phase 41 — Landing somewhere usable

A signed-in account that pasted a stale link, or typed an address slightly wrong, hit the not-found screen
and had to click its way home — a dead end the app already knew how to avoid, since WEB-44 does exactly that
for a sign-in's own destination. This phase extends that fallback to every arrival, and fills in the Discord
screen, which showed an install button and no indication of what was already installed.

**In scope:** WEB-67, WEB-68

## Phase 42 — One place for an organization's settings

An organization's Discord, Team, Usage and Jobs screens were four drawer entries and four destinations, while
a course's settings had been one tabbed screen since WEB-35. This phase consolidates them the same way, gives
each tab its own unsaved-changes guard, explains in ordinary words what each job actually did, stops a row's
controls wrapping below it on a phone, and drops a row of buttons the console's own navigation made redundant.

**In scope:** WEB-69, WEB-70, WEB-71, ADMIN-15

## Phase 43 — Acknowledging what a roster upload is

A roster import hands an institution's own record of its students to a third party, and the screen offering it
said nothing about that. This phase puts an acknowledgement in front of it, ticked afresh each time, naming
FERPA, state student-data law, whose determination it is, and the fact that this service cannot forget one
student's part of what it is given.

**In scope:** ROST-19, ROST-20

## Phase 44 — Deleting, reversibly, then permanently

Nothing in this platform could be deleted except a whole tenant, a project and a course — and each of those
removed rows the instant it was asked, with no way back from a mis-click. There was no way to delete an
account, a person, or one student's conversation history at all, which is the gap the roster acknowledgement
has to warn instructors about. This phase makes deletion a reversible mark with a stated retention window, adds
a scheduled sweep that permanently removes what the window releases, puts a Danger zone on every screen about
a single entity, and lets a person delete their own history in a course.

**In scope:** DATA-7, DATA-8, DATA-9, TEN-10, WEB-72, WEB-73, WEB-74, PROJ-11

## Phase 45 — Reading usage, and finding your way around it

Usage could only be read as one organization-wide lump for all time, its per-surface breakdown was a single
run-on sentence, and nothing on the organization's usage led to a course's own. This phase adds person,
surface and date filters to both usage screens, lists surfaces one per line, links each course to its own
usage, and tidies two pieces of navigation: the MCP drawer entry's name, and the legal pages' missing chrome.

**In scope:** WEB-75, WEB-76, WEB-77, WEB-78, WEB-79

## Phase 46 — Analysis on the combined database

The legacy Python bot's history has been merged into the platform database, so the analysis can read one file
instead of two. This phase makes the usage-report pipeline and `analytics.ipynb` read `data/data.db` by default,
read-only, labelling imported messages the way the legacy analysis did so no legacy-period result changes, keeps
the two-file input as an option, and stops the analytics notebook applying its position-keyed topic cache to
data it no longer describes.

**In scope:** ANLY-8

## Phase 47 — Staff usage and topic sets that fit

The analysis counted the teacher's own demonstrations, tests and announcements as student usage, and over a
third of real sessions fell outside the nine topic labels. This phase tags every message with its sender's
role in the course, reports staff usage separately so student figures are students only, and replaces the
nine labels with a student topic set and a staff purpose set drawn from what people actually ask.

**In scope:** ANLY-9, ANLY-10, ANLY-11

## Phase 48 — Importing a later legacy snapshot

A later copy of the legacy database restarts its row ids at 1, so the importer's id-based re-run check either
skips its new messages as already imported or, if the ids are namespaced, imports the overlap twice. This phase
adds an optional `--source` label that keeps the numberings apart and a content check that recognises a message
already imported under another id, so only the new messages are added.

**In scope:** MIG-5

## Phase 49 — Courses without Discord

An instructor who teaches only through web chat or an AI assistant still had to have a Discord server behind
every course, because an unset server meant "the organization's only one". This phase lets a course say it
uses no Discord at all, and puts the server choice at the top of the course's Discord settings, with every
Discord-specific setting disabled until a server is chosen.

**In scope:** TEN-11, WEB-80, WEB-81

## Phase 50 — Rosters for courses without Discord

A roster identified each student by Discord handle, so for a course without Discord it admitted nobody: the
student who later signed in on the web was a different person from the one the roster created. This phase turns
each row of such a roster into an email invitation that the student accepts by signing in with that address, and
shows invitations not yet accepted on the course's People list.

**In scope:** ROST-21, WEB-82

## Phase 51 — Deleting categories and channels from Discord

Removing a category or channel in the course editor only ever changed Bloombot's own record, leaving the
instructor to delete it in Discord by hand. This phase offers to delete it from the Discord server too, behind
a second confirmation.

**In scope:** SRV-13, WEB-83

## Phase 52 — Denying a course's approval

A platform administrator could only approve a pending course, so a course they would not approve sat in the
pending list for good. This phase adds a Deny beside Approve that archives the approval request, and an
archived list from which the course can still be approved.

**In scope:** ADMIN-16

## Phase 53 — Syncing categories and channels with Discord

Scaffolding only ever wrote to Discord, so a category or channel made there by hand had to be typed into the
course editor again. This phase adds one button that creates in Discord what the course lacks there and brings
into the form, for review, what only Discord has.

**In scope:** SRV-14, WEB-84

## Phase 54 — Deleting a course from Discord too

Deleting a course left its categories and channels in Discord, to be removed there by hand. This phase asks
whether to delete them too, wherever one course is deleted.

**In scope:** SRV-15, WEB-85

## Phase 55 — Syncing private team channels

A sync of a course listing student and team categories brought in none of their channels and said nothing about
it. This phase imports team channels as private, so Bloombot never creates them on Discord, and reports how many
channels it left unlisted in each category.

**In scope:** SRV-16, WEB-86

## Phase 56 — Syncing role changes

Saving a new admins or students role used it for new channels only; existing categories and channels kept the old
role's permissions. This phase has the next sync move them to the new role.

**In scope:** SRV-17, WEB-87

## Phase 57 — Carrying channel permissions between courses

A course exported and imported for a new term kept its channels but not who could read or post in them, apart
from admins-only. This phase has a sync record those permissions, the course file carry them, and creation apply
them.

**In scope:** SRV-18, PORT-9

## Phase 58 — Recognizing roles renamed in Discord

The app knew a course's roles only by name, so one renamed in Discord was taken for missing and a second, empty
one was created. This phase stores each role's Discord id and has a sync take the new name.

**In scope:** SRV-19, WEB-88

## Phase 59 — Offering to sync when saving

A saved category, channel or role reached Discord only if someone then remembered to sync. This phase asks at the
moment of saving.

**In scope:** WEB-89

## Phase 60 — Keeping an emptied category visible

Deleting a category's last channel from Discord hid the category from everyone until a later sync. This phase asks
whether to leave a placeholder channel in it.

**In scope:** SRV-20, WEB-90

## Phase 61 — Deleting from Discord what a course no longer lists

A category or channel removed from Bloombot only stayed in Discord, and the next sync listed it again. This phase
remembers such removals and asks at the next sync whether to delete them from Discord too.

**In scope:** SRV-21, WEB-91
