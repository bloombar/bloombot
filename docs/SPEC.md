# Bloombot — Specification

Bloombot is a web platform for university course assistants. Instructors manage courses,
student access, Discord connections, course materials, and conversation records. Students
can ask course questions through Discord or the web chat.

This document keeps both the original Python system's requirements and the current
platform's requirements. Sections 1–11 describe deprecated Python tools and are retained
for history and project-board links; they are not a guide to the current product. The
platform requirements begin in section 12. Requirement IDs are stable and key the GitHub
issues generated from this file — never renumber or rename one.

### 1. Configuration

#### CFG-1 Single YAML course configuration

All course-specific behavior is driven by `bot_config.yml`, read at startup by the bot
and by every management script. The file declares one Discord server (`server.name`)
and a list of `server.courses`. Every course entry carries a human-readable `title`, a
short `file_prefix` used to locate its roster and questionnaire CSV files, an
`openai_assistant` block, a `roles` block, and a `categories` list. Nothing about a
course is hard-coded in Python: adding a course means adding a YAML entry, and a course
is deactivated by commenting its entry out.

#### CFG-2 Per-course OpenAI settings

Each course's `openai_assistant` block specifies the OpenAI resources that answer its
students' questions: a display `name`, a stored `prompt_id` (Responses API prompt), a
`vector_store_id` holding the uploaded course notes, syllabus and schedule, free-form
`instructions` describing the assistant's persona, a `tools` list, a `model`, and a
`limits.max_requests_per_day` cap applied per user. A legacy Assistants API `id` field
may still be present but is not used by the running bot.

#### CFG-3 Per-course roles

Each course declares two Discord role names under `roles`: `admins` (instructors and
course assistants) and `students`. Role names are semester-scoped by convention, e.g.
`admins-wd-su26` and `students-wd-su26`, so that a new semester's roles can be created
without disturbing the previous one. These names are the only link between the config
and the server's permission model; scripts resolve them to Discord role ids at runtime.

#### CFG-4 Per-course category and channel declarations

A course's `categories` list declares the Discord categories that belong to it. An
entry may be a plain string (the category name) or a mapping with a `name` and an
optional `channels` list. Each channel entry has a `name` and an optional
`admins_only: true` flag. Categories declared as plain strings receive a placeholder
channel instead of named channels. A course typically declares one `… - GLOBAL`
category holding shared channels and several numbered `… - STUDENTS NN` categories that
hold per-student private channels, since Discord caps a category at 50 channels.

#### CFG-5 Environment variables and secrets

Credentials live only in a `.env` file loaded by `python-dotenv` in every entry point,
never in the YAML config or in source. `env.example` documents the required variables:
`BOT_APP_ID`, `BOT_PUBLIC_KEY`, `BOT_TOKEN`, `BOT_PERMISSIONS` and `OPENAI_API_KEY`.
Three optional variables tune runtime behavior: `LOGS_DIR` (default `./logs`),
`LOG_LEVEL` (default `INFO`) and `SQL_LITE_DB_PATH` (default `./data/data.db`). The bot
token must belong to a Discord application with at least `MANAGE_CHANNELS` permission
and with the Server Members and Message Content privileged intents enabled.

### 2. Discord Client Library

#### DSC-1 DiscordManager client

`DiscordManager` (in `discord_manager.py`) subclasses `discord.Client` and is the single
Discord abstraction used by every script in the project. It requests the default intents
plus `guilds`, `members` and `message_content`, the last two of which are privileged and
must be enabled in the Discord Developer Portal. Its constructor takes a declarative
description of the work to do — which server, category, channel, user or role to act on,
and which of show/create/delete to perform — and its `on_ready` handler executes that
work in a fixed order once the connection is cached and ready.

#### DSC-2 Name-or-id resolution

Every lookup accepts either a numeric Discord id or a human-readable name, so scripts
and CLI users can refer to servers, categories, channels, users and roles by the names
they see in the Discord UI. `get_server_id`, `get_category_id`, `get_channel_id`,
`get_user_id` and `get_role_id` each perform this resolution and return `None` when no
match exists; `get_user_id` optionally matches display names as well as usernames, which
is what makes roster-supplied Discord handles usable. `fix_ids()` normalizes all
constructor arguments from names to ids before any action runs.

#### DSC-3 Create and delete operations

The client can create a category, create a channel (optionally inside a category), and
delete either. `add_category` is a no-op when a category of that name already exists
unless duplicates are explicitly requested, so scripts built on it are safe to re-run.
`remove_category` deletes the category's child channels before the category itself.

#### DSC-4 Membership and permission operations

The client can grant a user access to a category or to an individual channel by writing
a permission overwrite, and can assign a Discord role to a user.
`DiscordManager.create_permissions` builds an overwrite from the four flags the project
uses — `view_channel`, `read_messages`, `send_messages` and `manage_messages`.

#### DSC-5 Inspection output

`print_guilds`, `print_categories`, `print_channels` and `print_users` render the
server's structure to standard output, scoped by an optional category or channel. These
are what back the CLI's `--show-*` flags and are the primary way an instructor inspects
a server without opening the Discord UI.

#### DSC-6 One-shot and long-running modes

The `event_loop` constructor flag selects between the two ways the project uses Discord.
With `event_loop=False` the client performs its constructor-described actions on
`on_ready` and then closes the connection cleanly, which is how the CLI and the
management scripts behave. With `event_loop=True` the client stays connected and keeps
dispatching events, which is how the chatbot runs. Scripts in the long-running mode call
`client.stop()` themselves once their work is finished.

#### DSC-7 Server lookup by numeric id

`get_server_id` must return the server whose id actually equals the id it was given, and
`None` when no server matches. Its integer branch currently short-circuits before the id
comparison — operator precedence groups the condition as "is an int, OR (is a numeric
string AND the ids match)" — so passing an integer id returns whichever server happens to
be first in the bot's guild list. Every other lookup in the class (`get_category_id` and
its siblings) groups the same condition correctly and is the model to follow. The defect
is latent today because every caller in the project passes a server name, but it makes
the id form of `--server` silently wrong.

### 3. Server Scaffolding

#### SRV-1 Whole-server hydration from config

`hydrate_server.py` builds the entire category and channel structure for every course in
`bot_config.yml` in a single run. For each course it walks the declared categories, and
for each category it creates the category, applies the course's role permissions, and
then creates that category's channels. It is the first script an instructor runs against
a fresh server, before any students are added.

#### SRV-2 Category permissions from course roles

Every category created by hydration is made private by default: `@everyone` is denied
`read_messages`, and the course's admins and students roles are each granted
`read_messages` and `send_messages`. Because Discord channels inherit their category's
overwrites, this single permission write governs everything created beneath it. A role
named in the config but absent from the server is skipped rather than treated as fatal.
On the platform, a category with recorded permissions (SRV-18) is created with those instead.

#### SRV-3 Named channels with admin-only overrides

When a category declares a `channels` list, each named channel is created inside it after
the category permissions are in place, so the channel inherits them. A channel marked
`admins_only: true` instead receives its own overwrite denying `@everyone` and granting
only the course's admins role, which is how private instructor channels such as `admins`
are produced alongside student-visible channels such as `general`, `grading`, `tutoring`,
`quizzes` and `exams`. On the platform, a channel with recorded permissions (SRV-18) is created
with those, and an admins-only one stays hidden from students and `@everyone` whatever they say.

#### SRV-4 Placeholder channel for bare categories

A category declared as a plain string, with no channels of its own, receives a single
placeholder channel named `temp`. Discord hides a category that contains no channels, so
the placeholder is what makes the category visible and available to receive per-student
channels later. The placeholder's permissions are explicitly synced with its category,
and a one-time notice is posted in it when it is first created. On the platform, a category that already holds
any channel in Discord is given no placeholder: it is visible without one, and may be full. A category whose listed
channels are all private (SRV-16) counts as declaring none of its own.

#### SRV-5 Idempotent re-runs

Hydration is safe to re-run after the config changes. Categories and channels that
already exist are not recreated; their permissions are recomputed and reapplied so that
config edits — a new admin-only channel, a renamed role, a new semester's roles — take
effect on the existing server. When permissions are updated on a pre-existing channel a
short notice is posted to that channel so members can see why access changed.

### 4. Roster Ingestion & Student Channels

#### ROST-1 Roster and questionnaire inputs

Two CSV inputs describe a course's students. A roster exported from the university's
registration system lands in `rosters/PREFIX-roster.csv` and carries the authoritative
names and email addresses. An intake questionnaire exported from a survey tool lands in
`questionnaires/PREFIX-intake.csv` and carries the students' self-reported Discord and
GitHub usernames along with background questions. The `PREFIX` matches the course's
`file_prefix` in the config.

#### ROST-2 Roster merge

`roster_setup.ipynb` joins the roster with the questionnaire on email address and writes
a merged file to `results/PREFIX-result.csv` with five normalized columns: `Last`,
`First`, `Email`, `GitHub` and `Discord`. The notebook normalizes the questionnaire's
verbose column headings to those short names, drops rows without an email address, and
skips the leading non-data rows the registration export includes. Sample inputs and
outputs under the `xx` prefix are committed as a worked example.

#### ROST-3 Per-student private channels

`roster_create_channels.py` reads a merged results CSV and creates one private channel
per student inside a configured students category. A channel is named after the local
part of the student's email address, giving a stable, recognizable name that does not
depend on the student's Discord handle. The script is run once per students category,
after hydration has created the categories.

#### ROST-4 Row-range batching around Discord's category limit

Discord permits at most 50 channels in a category, so a course with more students needs
several numbered students categories. The script exposes `ROSTER_START_ROW` and
`ROSTER_END_ROW` bounds alongside the target category name; the instructor runs it once
per 50-student block, pointing each run at the next category.

#### ROST-5 Student channel permissions

Each student channel denies `@everyone`, grants the individual student `read_messages`
and `send_messages`, and grants the course's admins role the same, producing a private
space between one student and the course staff. The student's Discord member is resolved
from the roster's `Discord` column, matching display names as well as usernames. If the
member cannot be found, the channel is still created with admin access and the missing
student permission is reported rather than aborting the run.

#### ROST-6 Pinned welcome message and bad-handle reporting

On first creation, each student channel receives a pinned welcome message stating that
the channel is for conversation between the student and the course admins, followed by
the student's first name, last name, email, Discord handle and GitHub handle. When the
Discord handle from the intake questionnaire could not be resolved to a server member,
the message instead says so explicitly, so staff can correct the handle by hand. Re-runs
update permissions on existing channels without re-posting the welcome message.

#### ROST-7 Roster path resolved from the results directory

`roster_create_channels.py` must read its merged roster from the `results/` directory,
the same location `roster_setup.ipynb` writes to and `hydrate_server.py` reads from. It
currently builds the bare filename without the directory, so the path resolves against
the repository root and the script fails to find a roster that is present.

#### ROST-8 Welcome message mentions the student

The pinned welcome message in a per-student channel must mention the student so they are
notified when the channel appears. It currently interpolates the member's *username* into
Discord's *role*-mention syntax, which Discord cannot resolve, so the mention renders as
literal text and the student is never pinged. A user mention takes the member's numeric
id, and the admins-role mention alongside it is already correct and shows the right form.

### 5. AI Chatbot

#### BOT-1 Mention-gated responses

`response_bot.py` connects to Discord and stays running. It replies only when the bot is
directly mentioned in a message or when a message replies to it; every other message in
every channel is ignored. Messages authored by the bot itself are ignored, which prevents
self-triggered loops. This keeps the bot usable in busy shared channels without it
answering conversations between students.

#### BOT-2 Course routing by category

Each incoming mention is attributed to exactly one course before it is answered. The
primary signal is the Discord category containing the message's channel: if that category
name appears in a course's configured `categories` list, the message belongs to that
course. Course attribution determines which OpenAI prompt, vector store, model and rate
limit apply, so a student asking in the Web Design categories gets Web Design course
material and never another course's.

#### BOT-3 Course routing fallback by role

When a message's category matches no course — for example in a direct message or an
uncategorized channel — the bot falls back to the author's Discord roles, matching them
against each course's configured student and admin role names. The first course whose
role the author holds wins.

#### BOT-4 Unattributable messages are ignored

A mention that cannot be attributed to any course by either signal is logged and
discarded with no reply. The bot therefore stays silent outside the course spaces it has
been configured for, rather than answering with generic model knowledge.

#### BOT-5 Per-user daily request limits

Each course sets `limits.max_requests_per_day`, defaulting to 10, and the bot counts
requests per user per calendar day. On the request that reaches the limit the answer is
still given but is prefixed with a notice telling the student they have reached the
day's maximum and should see the course admins for help. Requests beyond the limit are
silently ignored. The counter resets when the date changes, and is held in memory, so it
restarts at zero when the process restarts.

#### BOT-6 Bot mention rewriting

Before a message is sent to the model, the raw Discord mention token for the bot is
replaced with the readable name `@Bloombot`, so the model sees a sentence addressed to a
named assistant rather than an opaque numeric id.

#### BOT-7 Citation marker stripping

File-search answers may carry inline source markers of the form `【…】`. These are
stripped from the reply before it is posted, since they are noise to a student reading in
Discord.

#### BOT-8 Reply in place

The answer is posted back into the same channel the question was asked in, so a student's
conversation with the bot stays in their own private channel or in the shared course
channel where it started, and remains visible to course staff who have access there.

#### BOT-9 Graceful degradation on API failure

If the OpenAI call raises, the error is logged with its detail and the student receives a
plain-language apology stating that the bot cannot respond intelligently right now and
directing them to that course's admins. The bot does not crash, and continues serving
other messages.

#### BOT-10 Structured operational logging

The bot logs, at INFO level, each attributed message with its author, author id, category
and channel; the prompt text; the resolved OpenAI prompt id and conversation id; the
generated answer; and the user's running request count against their limit. OpenAI errors
and database failures are logged at ERROR level. Logs are written to
`response_bot.log` inside the directory named by `LOGS_DIR`, which is created at startup if
it does not exist.

#### BOT-11 Daily request limit resets at the day boundary

A user who exceeds their course's daily request limit must be able to ask again the
following day. The limit is specified as requests *per day* (CFG-2, BOT-5), but the
counter is only reset as part of recording a successful response, and the over-limit
check returns before ever reaching that point. A user who goes over is therefore locked
out permanently rather than until midnight, and only a process restart — which clears the
in-memory counters — releases them. The day boundary must be evaluated when the limit is
checked, not only when it is incremented.

#### BOT-12 Role fallback matches the configured student role

The role-based course routing fallback (BOT-3) must match the author's Discord roles
against both role names a course declares under `roles` — `admins` and `students`. It
currently reads a `student` key, which no course configuration defines, so the student
half of the fallback can never match and only course admins are routed by role. Students
messaging the bot outside a recognized course category go unanswered.

### 6. OpenAI Integration

#### AI-1 Responses API with stored prompts

Answers are generated through the OpenAI Responses API using a stored prompt referenced
by the course's `prompt_id`. The prompt itself — the assistant's persona and answering
rules — is maintained in the OpenAI dashboard rather than in this repository, so an
instructor can revise the assistant's behavior without a code change or a redeploy. A
course with no `prompt_id` configured is logged as a misconfiguration and its messages go
unanswered.

#### AI-2 File search over course materials

Every request enables the `file_search` tool against the course's `vector_store_id`,
which holds that course's uploaded notes, syllabus and schedule. This is what grounds
answers in the actual course material; the configured instructions direct the assistant
to answer from the uploaded files and to keep replies to at most one paragraph.

#### AI-3 Per-user conversation continuity

Each user gets an OpenAI conversation created on their first message and reused for every
message afterward, so follow-up questions carry the earlier context. The conversation is
seeded with an opening item that states the user's Discord name, their Discord user id
and the course they are in, and carries the user id in its metadata. Conversations are
held in memory keyed by Discord member, so a process restart begins fresh conversations.

#### AI-4 Model and output bounds

The model is taken from the course's configuration, defaulting to `gpt-4o` when unset;
courses currently pin `gpt-4.1`. Every request bounds output at 2048 tokens and is stored
on OpenAI's side (`store=True`) so that conversation state persists between turns.

#### AI-5 Analytics topic classification model

The analytics notebook makes its own OpenAI calls, classifying each conversation with
`gpt-4o-mini`. This is deliberately a cheaper model than the one serving students, since
classification runs over the full history rather than per message.

### 7. Persistence & Data Model

#### DATA-1 SQLite store via peewee

All persisted state lives in a single SQLite database, by default `data/data.db` and
overridable with `SQL_LITE_DB_PATH`, accessed through the peewee ORM. The connection is
established and verified at import time by `models/base.py`, which every model shares.
SQLite keeps the deployment to a single process with no database server to operate.

#### DATA-2 Base model conventions

All models inherit from `Base`, which supplies `created_at` and `updated_at` timestamps
and two shared behaviors. Its `get_or_create` override matches on any one of the supplied
fields rather than requiring all of them, so a user can be found by Discord id or by
email or by username, whichever is known at the call site. Its `merge` fills in empty
fields and updates changed ones from a supplied record, reporting each change, so roster
data can be folded into an existing user without clobbering what is already there.

#### DATA-3 User model

A `User` row records a student's `discord_id` (unique), `discord_username`, `email`,
`first_name`, `last_name` and `github_username`, with unique indexes on Discord id and
email. Users are created on demand the first time the bot sees a message from someone, so
the table fills itself without an import step, and the roster fields are available to be
merged in later.

#### DATA-4 Message log

Every message in both directions is logged as a `Message` row: the `content`, the Discord
`category` and `channel` it occurred in, a `direction` of `from` (student to bot) or `to`
(bot to student), and a foreign key to the user, cascading on delete. Rows are indexed by
user and by creation time, the two axes the analytics notebook queries on. Logging is
wrapped so that a database failure is recorded but never blocks the student's reply.

#### DATA-5 Migration script

`migrate.py` manages the schema from the command line, dropping, creating and optionally
seeding the `users` and `messages` tables. Its default run drops and recreates; `--no-drop`
and `--no-create` suppress either step and `--populate` seeds mock data. It is the
documented first step of local setup.

#### DATA-6 Migration seed data matches the models

`migrate.py --populate` must seed rows that the current `User` and `Message` models
accept. Its mock data is left over from an earlier SMS project and sets `phone`,
`from_phone`, `to_phone` and `body` — none of which exist on either model — so the flag
raises rather than seeding. Seed data must use the Discord fields the models actually
declare, and must stay in step with them.

### 8. Command-Line Administration

#### CLI-1 Server inspection commands

`main.py` exposes `DiscordManager`'s inspection over a command line. `--show-servers`
lists every server the bot can see; with a `--server`, the `--show-categories`,
`--show-channels` and `--show-users` flags list that server's structure, optionally
narrowed by `--category` or `--channel`. This is the fastest way to obtain the ids the
other commands take.

#### CLI-2 Create and delete commands

The same CLI creates a category (`--create-category`), creates a channel
(`--create-channel`, optionally within `--category`), and deletes either
(`--delete-category`, `--delete-channel`). These are the manual escape hatch for
one-off corrections that the config-driven scripts do not cover.

#### CLI-3 Name or id arguments

Every selector argument — `--server`, `--category`, `--channel`, `--user`, `--role` and
the delete targets — accepts either a numeric Discord id or a name, converting digit
strings to integers automatically. An instructor can therefore work entirely from the
names visible in the Discord UI.

#### CLI-4 Argument validation and token resolution

The CLI refuses to run without either `--show-servers` or a `--server`, and refuses
category, channel or user operations that were given no server, reporting the missing
argument rather than failing against Discord. The bot token comes from `--token` when
given and otherwise from `BOT_TOKEN` in the environment or `.env`.

### 9. Analytics

#### ANLY-1 Derived course, channel type and semester

`analytics.ipynb` loads the message log joined to its users and derives three analysis
dimensions from the raw Discord category string on each message: the course it belongs
to, the type of channel (a shared global channel versus a private student channel), and
the semester. This derivation is what lets a single database serve cross-course and
cross-semester comparisons.

#### ANLY-2 Message volume reporting

The notebook charts total message volume by course, by course and semester, and by
channel type, plus a weekly activity line chart. Together these answer how much the bot
is used, whether use is growing, and whether it is used more in private or shared spaces.

#### ANLY-3 Per-user engagement reporting

The notebook charts the fifteen most active users and the distribution of messages per
user, showing whether use is broad across a cohort or concentrated in a few students.

#### ANLY-4 Conversation grouping

Consecutive messages from a user are grouped into conversations using a configurable
silence gap, 30 minutes by default. The notebook then reports conversations per course,
the distribution of conversation lengths, and conversations per user — the unit that
matters for "how many distinct questions were asked", as opposed to raw message count.

#### ANLY-5 Topic classification

Each conversation is classified into a topic such as "Assignments & homework" or
"Technical setup & tools" by an OpenAI model. Results are reported as an overall topic
bar chart, a per-course stacked bar, a per-course-per-semester grouped bar, a heatmap of
unique users per topic per course, and a box plot of conversation length by topic. This
section is the only part of the notebook that requires an API key; every other section
runs without one.

#### ANLY-6 Classification cache

Topic labels are cached in `data/topic_classifications.json` and re-used on later runs,
so re-running the notebook classifies only conversations it has not seen before. This
keeps repeat runs fast and keeps the classification cost proportional to new activity
rather than to total history.

#### ANLY-7 Summary table

The notebook closes with a pivot table of conversation count, unique users, average
messages per conversation and average conversation duration, broken down by course,
semester and topic — the single table an instructor can read to compare semesters.

#### ANLY-8 Analysis reads the combined platform database

Both analysis entry points — the usage-report pipeline under `analysis/` and
`analytics.ipynb` — read the single combined platform database `data/data.db` by default,
strictly read-only: the file is opened read-only and copied into memory, with no temporary files, so nothing in it is written or left behind. That database holds the platform's own
messages together with the old Discord bot's history imported into it, so the analysis no longer
needs the two separate files. Imported messages are labelled by their original Discord category,
exactly as the legacy-schema analysis labelled them, so every ANLY-1 to ANLY-7 result for the
legacy period is unchanged and a course lines up across terms. The older two-file input (a legacy
database plus a platform database, deduplicated) remains available as an explicit option. The
topic cache of ANLY-6 now lives under `tmp/analysis/` and is keyed by a conversation's own text,
because the position-keyed `data/topic_classifications.json` is invalid for the combined data and
is never applied to it. `analytics.ipynb` loads through the shared loader rather than querying the
database itself, and ships without outputs.

#### ANLY-9 Staff usage reported separately from student usage

Every message is tagged with the sender's role in its course, `staff` or `student`. Staff are
course owners, instructors and assistants: anyone whose person record is linked to an active
(not revoked) membership in the course's organization, plus anyone whose handle matches the
configured list, which stays as a manual override. Staff use the bot for different reasons
(demonstrations in class, testing it, announcements, quick lookups while teaching), so their
messages are no longer mixed into student figures. Student-facing measures (adoption, sessions,
session shape, topics, quotes) count students only. Staff usage is reported in its own section,
which states how many staff messages and sessions there were and what share of all traffic they
make up. A session belongs to one role, because a person has one role in a course.

#### ANLY-10 Topic sets that fit the questions people actually ask

The original nine topic labels left over a third of real sessions as "Other", so they are
replaced by two label sets. Student sessions use: Project & assignment requirements; Deadlines &
schedule; Grades & grading; Course policies (extensions, late work, attendance, AI use); Course
concepts; Quiz & exam questions; Code & debugging; Git & GitHub workflow; Tools, setup &
deployment; Team coordination; Discord & platform help; Greetings & bot questions; Other. Staff
sessions use a set of purposes: Testing the bot; Demonstrating to class; Announcements;
Directing students; Course content & policy lookup; Course setup; Other. Both the keyword
classifier and the model classifier use the set that matches the session's role. Cache keys
include the label set's version, so a label made under the old set is never reused. The topic
audit records the role of each sampled session, so agreement can be reported for each set.

#### ANLY-11 Enrolled students and registered users are reported separately

The platform's `enrolments` table is not a class roster. A Discord-role enrolment is created only
when a role holder messages the bot, and no roster is ever imported, so it lists the students who
have registered with the bot, not everyone taking the course. The analysis therefore uses two
terms consistently. **Enrolled students** are the official class sizes per course and term,
entered by hand in the analysis configuration as headcounts only (no names, no roster). **Users**
(registered users) are the students the platform knows about through an enrolment. The report
states, per course and in total, how many enrolled students are registered users and how many
were active, both as shares of enrolled students. Where no class size is configured for a
course, those shares are shown as unavailable rather than computed against registered users.

### 10. Operations & Deployment

#### OPS-1 Python environment

The project targets Python 3.12 and pins its dependencies with pipenv (`Pipfile`,
`Pipfile.lock`); `requirements.txt` is maintained as a flat alternative for environments
without pipenv. Runtime dependencies are `discord.py`, `openai`, `python-dotenv`,
`pyyaml` and `peewee`; the analytics stack adds `pandas`, `matplotlib` and `seaborn`, and
the dev extras add `ipykernel` for the notebooks.

#### OPS-2 Process supervision with pm2

The bot runs under pm2 in production, configured by `ecosystem.config.cjs`, which names
the process `bloombot`, runs `response_bot.py` through `pipenv` so it executes inside the
project's virtualenv, and directs pm2's own stdout and stderr to timestamped files in
`logs/`. pm2 restarts the bot on crash, and `pm2 save` plus `pm2 startup` make it survive
a host reboot. No secrets are placed in the pm2 config; the bot loads `.env` itself. The
config file carries the `.cjs` extension because `package.json` declares `type: module`,
under which a `.js` config would be parsed as an ES module and expose no apps to pm2.

#### OPS-3 Configurable logging

Log destination and verbosity are environment-controlled through `LOGS_DIR` and
`LOG_LEVEL`, defaulting to `./logs` at `INFO`. Every log line carries a timestamp and
level. The log file is named after the running script, so each entry point writes its own
file.

#### OPS-4 Documented setup and operation

`README.md` documents the full path from a clean checkout to a running bot: prerequisites,
dependency install, `.env` creation, database migration, course configuration, each
script's purpose and invocation, notebook usage, and the pm2 lifecycle commands. It is the
single onboarding document for a new instructor or maintainer.

#### OPS-5 Secrets and generated data stay out of version control

`.env`, the SQLite database, logs and real student data are excluded from version control;
only `env.example`, empty-directory readmes and the anonymized `xx`-prefixed sample CSVs
are committed. Student names, emails and Discord handles are personal data and must never
be committed.

#### OPS-6 Automated tests and continuous integration

The project's testable logic must be covered by an automated test suite that runs on
every push and pull request. The units worth testing are the ones that are pure or can be
exercised against fakes: the name-or-id resolution helpers, the daily rate-limit
accounting, course routing by category and by role, roster path construction and welcome
message formatting, and the board scripts' SPEC parser. Network calls to Discord and
OpenAI are stubbed rather than exercised. A GitHub Actions workflow runs the suite on the
project's supported Python version so a pull request cannot be merged on unverified
changes.

#### OPS-7 Continuous deployment

A commit merged to the default branch is deployed to the production droplet automatically,
and only after the full test suite has passed. Deployment updates the droplet's existing
git checkout to that exact commit over SSH, so the running version is always identifiable
on both ends; it installs dependencies only when the pinned dependency files changed, and
reloads the pm2 process. It must never disturb untracked files — the `.env`, the SQLite
message log and the logs directory — and must never run the destructive `migrate.py`.

The deploy refuses to overwrite hand edits: if a tracked file has been modified directly on
the server it aborts and reports the diff rather than discarding the change. It verifies
before restarting that the interpreter pm2 uses can import the bot's dependencies, and
after restarting that the process is online and has not been restarted again by pm2 —
a crash-looping deploy is rolled back to the previous commit automatically. A manual run
can deploy any earlier commit, which is the rollback path.

The deploy key and host fingerprint are held as environment-scoped repository secrets, the
host key is pinned, and no pull request event can reach the deployment job.

### 11. Specification & Project Board Tooling

#### BOARD-1 Spec-derived board manifest

`scripts/board/derive.mjs` parses this document — the four-hash requirement subheadings
and the numbered three-hash section headings they sit under — together with `docs/ROADMAP.md`, and
writes `scripts/board/manifest.yaml`, the curated source of truth for the project board.
Re-running it refreshes titles, sections and families from the spec while preserving any
phase, status and review values a human has set, adds newly-introduced ids, and reports
ids that have disappeared from the spec as stale rather than deleting them.

#### BOARD-2 Idempotent board sync

`scripts/board/sync.mjs` pushes the manifest to GitHub, upserting one issue per
requirement. Each issue carries a hidden marker keying it to its requirement id, which is
what makes re-runs idempotent rather than duplicative. Title, body, milestone and the
`spec` label are re-enforced from the manifest on every run; an issue's board status and
open/closed state are seeded once at creation and thereafter owned by the board and its
automation unless `--reconcile` is passed. The script supports `--dry-run`, `--limit`,
`--reconcile` and an opt-in `--prune`, and requires an authenticated `gh` CLI.

#### BOARD-3 Spec format contract

Because the board is generated from this file, its structure is load-bearing.
Requirements must be four-hash subheadings whose text is a family-and-number id followed
by a title, with the requirement's description in the prose beneath the heading up to the
next heading; sections must be three-hash headings whose text is a number, a period and a
title; and an existing id must never be changed, since renaming or
renumbering orphans the issue it keys and creates a duplicate. The contract is restated
in `.claude/CLAUDE.md` so it survives contributor turnover.

#### BOARD-4 Card status follows the slice

A requirement's card shows where its work actually is: `In progress` when a slice starts,
`In review` when its pull request opens, and `Done` when that pull request merges. GitHub's
own closing keywords cannot do this here: `Closes #N` fires only for a pull request merged
into the repository's default branch, and every branch in the platform build targets the
long-lived integration branch instead, so nothing would ever close and every card would sit
in Backlog while the work happened. `scripts/board/status.mjs` is the explicit substitute —
it writes the status into `manifest.yaml`, which is the board's source of truth, and
reconciles the board with it. Pull requests still carry `Closes #N`, so the link between a
change and the requirement it satisfies survives in the history and fires automatically on
the eventual merge to the default branch.

### 12. Platform Architecture

#### PLAT-1 Monorepo layout

The system is one npm-workspaces monorepo on Node 22, TypeScript throughout, ESM
throughout. `packages/` holds libraries with no process of their own — configuration,
logging, shared zod schemas, data access, the answering core, the action layer, the
Discord and OpenAI clients, provisioning, background jobs, the MCP server, and the OAuth
authorization server. `apps/` holds the four processes: the Express API, the Discord bot,
the background worker, and the React control panel. `e2e/` holds Playwright specs and the
fake upstreams they run against. Nothing in `packages/` imports from `apps/`.

#### PLAT-2 Package boundaries

Dependencies between packages are acyclic and enforced by lint rule rather than
convention. `packages/schemas` depends on nothing but zod, because it is the contract
shared by web forms, API validation and bot runtime, and a dependency there would pull the
server into the browser bundle. `apps/web` may import `packages/schemas` and nothing else
from the workspace: importing the data, configuration, Discord or OpenAI packages into a
browser bundle would ship secrets to every visitor, so that specific import is blocked by
an ESLint `no-restricted-imports` rule rather than left to review.

#### PLAT-3 One gateway connection

`apps/bot` holds the only Discord gateway connection. The API and the worker reach Discord
over REST with the same token, so there is no inter-process coordination to get wrong;
Discord enforces the shared rate-limit buckets server-side. Each REST client is
configured below the global request ceiling so the two processes together stay under it.

#### PLAT-4 Process topology

Four processes, each single-instance: API, bot, worker, and a static build served by
nginx. Never clustered — multiple API workers would multiply writers against a
single-writer database for no gain, and two gateway connections on one token is an error
rather than redundancy.

#### PLAT-5 No import-time side effects

Modules do not open connections, read configuration files, construct API clients or write
to stdout when they are imported. The current system does all four, which is why its
configuration cannot be reloaded, scoped per tenant, or tested without a live database.
Connections and clients are created lazily and explicitly.

### 13. Action & Authorization Layer

#### ACT-1 Every operation is an action

Everything the platform can do on a user's behalf is an action: a dotted name, a zod input
schema, a declared access policy, an optional metering hook, and an execute function.
Actions are the single write path. The web control panel and the MCP server both reach
them through the same dispatcher, so an assistant's call is an ordinary call by the
account that authorized it rather than a parallel implementation with its own rules.

#### ACT-2 Declared authorization

An action declares how it is authorized rather than checking inside its body, and an
action with no declaration does not compile. A policy pairs a machine-readable descriptor
— the resource it protects and the level of access required — with a function that
resolves and returns the entity it authorized. Because the policy hands the resolved,
tenant-scoped entity to the execute function, an action cannot reach a record without
having been given one that was already checked.

Policies read the database and nothing else. Authorization runs outside the usage
attribution context, so a policy that called a paid provider would spend money nobody is
attributed for.

#### ACT-3 Refusals reveal nothing

Every refusal is the same error whether the record does not exist or the caller has no
access to it, so an identifier cannot be probed to learn which. The error carries no
detail about the record it protected.

#### ACT-4 Dispatch pipeline

Dispatch validates the input against the action's schema, authorizes, meters, then
executes — in that order, in one place. Authorization precedes metering so an unauthorized
call never consumes an allowance. Typed errors are mapped to HTTP statuses by one
middleware; no route maps its own, so the same failure looks the same everywhere.

#### ACT-5 Access audit index

A test table pins every registered action to its declared access descriptor. Weakening a
guard still type-checks, so the table is what makes the change visible: it appears as a
one-line diff in a file a reviewer reads. An action may authorize itself by an explicit
exception only if its reason is recorded in the same test.

#### ACT-6 Machine-readable catalog

The registry derives a JSON-Schema catalog of every action — name, description, input
schema and access descriptor — for AI channels to consume. The catalog is machinery, not
itself a tool list: what an assistant may reach is decided by the MCP tool surface, not by
what the catalog contains.

### 14. Accounts & Authentication

#### AUTH-1 Passwordless email sign-in

An account is created and accessed by a link sent to an email address. Tokens are stored
as hashes, expire within minutes, and are single-use — consumed in the same transaction
that creates the session, so a link cannot be replayed.

#### AUTH-2 Google sign-in

Google OAuth 2.0 with PKCE is offered alongside email. A Google identity links to an
existing account only when the provider asserts the email is verified and it matches; when
it is verified but matches no account, a new one is created. An identity the provider does
not assert is verified neither links nor creates an account, regardless of whether the
address matches one — it is refused outright. Linking on an unverified email is account
takeover, and so is creating an account from one: an attacker who asserts a victim's real,
unverified address before the victim has ever signed in themselves must not get to hold
that account first.

#### AUTH-3 Sessions

Sessions are opaque random tokens stored as hashes, carried in an HttpOnly, Secure,
SameSite cookie, and rotated on sign-in. Storing hashes rather than the tokens themselves
is what makes administrative session revocation possible. Non-GET requests are checked
against their origin.

#### AUTH-4 Platform administrators

Administrators are identified by an email allowlist in the environment, read on every
check rather than captured at startup, so adding or removing one takes effect without a
deployment. It is never a self-granted role or a database flag.

#### AUTH-5 A sign-in link actually reaches the person

The platform sends mail in production through a real transport, configured by environment
like every other credential. This is what makes AUTH-1 usable at all: a sign-in link is the
primary way anybody reaches the panel, so a deployment that cannot send one is a deployment
nobody can log into. The development stand-in that writes to a file stays refused in
production, and a process that is configured to send mail and cannot must fail where an
operator sees it rather than accepting a sign-in it will silently drop.

#### AUTH-6 Signing in returns you to what you were doing, in whatever tab you land in

A visitor who follows a course join link or a connect link while signed out is asked to sign in
first, and the app remembers where they were going in `sessionStorage` so the returning session lands
back on it. That works only while the whole round trip stays in one browsing context, and it usually
does not: a sign-in link arrives by email, and a mail client opens it in a new tab. That tab has no
marker to read, so the visitor lands on the ordinary shell — enrolled in nothing, connected to
nothing, with no explanation and no way back except the original link, which they may no longer have
to hand.

Where a visitor was going survives the sign-in round trip regardless of which tab completes it. The
intent belongs to the sign-in that was issued, not to the tab that requested it, which is the same
reasoning that puts a join link's own binding on the account rather than on the browser. Two
mechanisms exist for this today (`PENDING_JOIN_LINK_KEY`, `PENDING_CONNECT_ORG_KEY`) and both have
this defect; one mechanism replaces both rather than a third being added beside them.

A returning destination is a place inside this application and is treated as untrusted input: it is
validated as a same-origin path before anything navigates to it, so a sign-in link can never be made
to carry someone to another origin. Redemption itself is unchanged — it still binds to the account
that signed in, never to anything the link or the destination names.

### 15. Tenancy & Server Registration

#### TEN-1 The tenant is an organization

Every scoped record carries an organization id. An account gets a personal organization on
sign-up; membership is a separate record so a second instructor or a teaching assistant
can be added without restructuring anything.

#### TEN-2 Repository-level scoping

Every data-access function takes the organization id as its first parameter and includes
it in the query. There is no function that fetches a scoped record by id alone, and route
handlers do not reach the database directly. Tenant isolation is therefore a property of
the data layer rather than a rule each handler must remember.

#### TEN-3 One organization per Discord server

A Discord server is bound to exactly one organization, structurally: the server's
snowflake is the primary key of the binding record, so a second claim cannot be inserted.
An attempt to register a server already registered elsewhere is refused, and a server
whose bot was removed may be re-claimed.

#### TEN-4 Installation

The bot is installed through Discord's OAuth flow, initiated from a signed-in session.
The platform verifies that the installing account actually administers the server before
binding it, and discards the user access token afterwards: nothing needs it, and storing
it is a liability.

#### TEN-5 Cross-tenant access is indistinguishable from absence

A request for another organization's record is refused as not-found rather than
forbidden, so the existence of a record is never disclosed. This is verified by a test
matrix covering every route against another organization's session, an absent session, and
a disabled account.

#### TEN-6 Removal preserves data

Removing the bot from a server marks the binding inactive; it never deletes the
organization's courses, rosters or transcripts. A re-installation restores a working
setup, and transcripts are records an instructor may be required to retain. Deleting that
data is a separate, explicitly confirmed, audited action.

#### TEN-7 An organization has a name a person recognizes

An organization carries a display name, shown wherever a person has to choose which one
they are acting in. A personal organization created at sign-up is named after the account
that owns it, so the choice is never between two identifiers.

#### TEN-8 A server binding is visible to the organization that holds it

An organization can list the Discord servers bound to it, so the panel can show what is
already installed rather than only what this browser session happened to install. The
listing is scoped like every other read: a server bound to another organization is not in
it, and its existence is not disclosed.

#### TEN-9 An organization may hold several Discord servers, and a course names the one it belongs to

TEN-8 already lets an organization list the Discord servers bound to it, and TEN-3's
binding is many-servers-to-one-organization by construction, so an institution running two
servers — a department's and a single large course's, say — is a shape the data model
always allowed. Nothing above it supported that shape: every consumer resolved "the
organization's binding" and refused when there was more than one, so a second install was
recorded and then ignored.

A course therefore names the Discord server it routes in. The reference is nullable, and an
organization holding exactly one active binding keeps working unchanged — the single server
is what an unset course resolves to, so no existing course has to be edited. When an
organization holds more than one, a course must name one before it can be enabled: a course
that could route in either server is a course whose scaffolding target and category-name
uniqueness are both undecidable, and guessing is worse than refusing.

PROJ-3's uniqueness check is scoped to the server the course routes in, which is what that
requirement already says ("unique across every enabled course in that server"), and the
panel offers the choice wherever a course is defined. A server that no longer has an active
binding cannot be chosen, and a course pointing at a removed binding is refused enablement
rather than silently routed elsewhere.

### 16. Projects

#### PROJ-1 Courses are grouped into projects

Course configurations belong to a project — typically a term, such as "Fall 2026". An
organization may have any number of projects and a project any number of courses. This
replaces the convention of encoding the term in Discord role names.

#### PROJ-2 Archiving a project

Archiving a project stops its courses routing without deleting anything. This is the
first-class form of the existing practice of commenting a course out of the configuration
file, and it is reversible.

#### PROJ-3 Names must not collide within a server

A course is matched to an incoming message by the name of the Discord category it arrived
in, and secondarily by the author's roles. One server may host several projects at once,
so category and role names must be unique across every enabled course in that server,
regardless of project. A save that would collide is refused, naming the project and course
it conflicts with. Archived projects are excluded, so a term may reuse the previous term's
names once that term is archived.

#### PROJ-4 Duplicating a project

A project can be copied into a new one, bringing its courses, categories, channels,
instructions and knowledge-file attachments, and leaving rosters empty. Rolling a course
forward to the next term is the largest piece of recurring manual work in the current
system.

#### PROJ-5 The panel reads through the same layer it writes through

Everything the control panel displays about projects and courses is read through the
action layer, not through a route that reaches the database on its own. A read is an
action with a policy like any other, so a screen cannot show a record the caller would not
have been allowed to open, and the audit index covers reading as well as writing.

#### PROJ-6 A project can be renamed

A term is named before its courses exist and is frequently named wrong — "Fall 26" for
"Fall 2026", a course code where a term belongs. Renaming is the same write PROJ-2's
archive already is: reversible, non-destructive, and subject to PROJ-1's own
one-active-name-per-organization uniqueness, so a rename onto a live project's name is
refused by naming the project it collides with rather than by a constraint error.

#### PROJ-7 A course may name no Discord role at all

A course's two Discord role names (admins, students) are optional. A course that names neither is
not identified by role at all — it can still be reached by Discord category, or by a join link or
self-enrolment — the platform simply does not attempt role-based routing for it. An absent role is
not a role literally named the empty string: PROJ-3's collision check treats two courses that both
name no role as not colliding with each other (absent is not a value to collide over), and
`routeMessage`'s role fallback never treats an absent role as a match for any author. A course
export carries `null` for an absent role and imports it back unchanged; an export written before
this existed still names both roles and still imports.

### 17. Quality, Types & Tooling

#### QA-1 Tests fail before they pass

New behaviour is covered by a test that fails without the change. A test that passes
before the code is written proves nothing about the code.

#### QA-2 No live services in tests

Unit and integration tests never reach a real network. External services are replaced by
adapters pinned in the test configuration, each with a comment naming the leak it
prevents. End-to-end tests run the real API, the real production web build and the real
worker against fake upstreams and a throwaway database.

#### QA-3 Test data is synthetic

No test, fixture or continuous-integration job reads the live database. It holds real
students' names, email addresses and conversations.

#### QA-4 Coverage floor where it matters

Coverage is enforced as a floor on the answering core, the action layer and the data
access layer, rather than as a blanket percentage across the whole tree. A uniform target
across a user interface buys assertions about markup at the cost of attention to logic.

#### QA-5 Agent guardrails are executable

The constraints that protect student data and credentials from automated tooling are
implemented as blocking hooks with their own regression tests, not as prose instructions.
A prose rule competes for attention; a hook does not need anyone to be watching. A silent
regression in such a hook simply stops blocking, which is why it is tested like production
code.

#### QA-6 Environment template cannot drift

Every environment variable the configuration schema requires appears in the tracked
example file, verified by a test. A missing variable otherwise surfaces as a failure hours
into a deployment.

#### QA-7 The signed-in path is tested end to end

At least one test drives a real browser against a real front end, a real API and a real
database: sign in, land in an organization, and see what a signed-in instructor sees. Unit
tests on either side of a contract can both pass while the contract itself is broken, and
this is the test that would notice.

#### QA-8 The product's central claim is tested end to end

One test drives a browser to create a project and define a course in it, and then a message
arriving in that course's Discord category is answered using that course's own
configuration — with no file edited and no process restarted between the two. This is the
sentence the whole migration exists to make true, and it is worth a test that would notice
if it stopped being true.

#### QA-9 The end-to-end suite is a gate, not a coin flip

The Playwright suite fails intermittently under its own parallelism — `SQLITE_BUSY` and `database
is locked`, raised from inside transactions in specs that have nothing to do with one another. It
predates any one feature and reproduces on commits well before the branches that noticed it. A
suite that has to be re-run until it passes is not a gate: it trains everyone reading it to
discount a red result, which is precisely the habit that lets a real regression through. Every
spec gets a database no other spec is writing to, or the runner stops sharing one — whichever the
diagnosis supports. The fix is judged by running the suite repeatedly and getting the same answer,
not by one green run.

### 18. People, Conversations & Transcripts

#### PPL-1 People are the platform's end users

A person is the human a course serves — usually a student — and is distinct from the
account that signs in to administer a tenant. Every person belongs to exactly one
organization, and nothing about a person is visible outside it. Conversations,
transcripts and usage all key on the person, so a student who reaches a course from
Discord today and from the web chat tomorrow is one person with one history.

#### PPL-2 Identities link a person to a surface

A person is reached through identities: one per surface, each holding that surface's own
identifier — a Discord snowflake, an email address, a web account id. An identity is
unique per organization, surface and external id, so one Discord account cannot resolve to
two people in the same organization. Resolving an incoming message means resolving its
identity to a person.

#### PPL-3 People are created on demand

The first time a course sees a message from someone it has no identity for, the person and
the identity are created together. No import step stands between a student and their first
answer, and roster fields — name, email, GitHub handle — are merged onto the person later
when a roster is imported.

#### PPL-4 A surface is linked by proving it, never by matching an address

A person gains an identity on a second surface by proving control of the account that
surface knows — signing in with Discord to link a Discord identity, and so on — never by an
address matching one already on file. A roster's email is an instructor's assertion about
somebody else and is corroboration at best; a self-asserted one is worth nothing. Matching
on an address is how one person inherits another's conversations and allowance.

#### PPL-5 Seeing or exporting a person's history requires a verified address

Answering a question needs no address at all — the bot already knows who asked. Reading a
transcript back, exporting one, or carrying a conversation onto a second surface is a
disclosure, and disclosure requires an address the platform verified itself. The two
controls are separate on purpose: one proves which account is speaking, the other decides
what may be shown.

#### CONV-1 Conversations key on course and person

A conversation is the continuity of one person's exchange with one course, keyed on the
course and the person rather than on the surface account it arrived through. A course
declares its conversation scope: `course`, the default, is one conversation per person per
course across every surface; `course_surface` keeps a web session distinct from a Discord
thread, for instructors who want that. A conversation records the upstream model thread it
corresponds to, so the model's own context can be resumed.

#### CONV-2 The transcript records both directions

Every message is recorded: its text, its direction — from the person, or to them — the
surface and channel context it occurred in, and the person, course and conversation it
belongs to. A transcript is a record an instructor may be required to retain, so removing
a bot from a server never deletes one.

#### CONV-4 A message is never silently lost from the record

Writing a message to the conversation is part of answering, not a side effect of it. If the
record cannot be written, that is a failure worth surfacing and retrying — not something to log
and continue past, leaving a student who was answered and a transcript that says they were not.
CONV-2's retention guarantee and ADMIN-1's transcript are only as good as this: a record with
holes in it cannot be audited, exported, or trusted, and the holes appear precisely under load,
when several processes are writing at once.

#### CONV-3 Daily usage counters key on course, person and day

A person's daily allowance is counted per course per calendar day, never pooled across a
course and never resettable by switching surface. The day the counter belongs to is stored
on the row rather than derived when it is read, which is the defect BOT-11 fixed in the
Python bot.

### 19. Enrolment & Course Access

#### ENRL-1 A person's courses are a record, not a guess

Which courses a person may ask is a stored relation rather than something inferred per message.
On Discord the category a question arrived in decides the course; the web chat has no category,
so the question would otherwise be answered by whichever course the asker names. An enrolment
says plainly which courses are theirs, and every surface consults the same relation.

#### ENRL-2 A student chooses among the courses they are already eligible for

The web surface lets a person pick the course they are asking, from the courses they are
enrolled in and no others. Naming a course they are not enrolled in is refused the way every
other unauthorized read is — as not found. Otherwise anyone inside a tenant could ask any
course, spend that course's budget and appear in its transcripts, where the instructor would
see a stranger's questions.

#### ENRL-3 Enrolment comes from something the instructor controls

An enrolment is created by one of three things, each an admission decision the instructor
already makes: redeeming a course join link they issued and can revoke, holding that course's
student role in the server bound to the organization, or appearing on an imported roster. A
person never enrols themselves out of nothing, and the platform records which of the three
admitted them.

#### ENRL-4 A join link is revocable, and revoking it does not un-enrol anybody

A join link can be disabled or given an expiry, so a link shared beyond its intended audience
can be closed off. Revoking a link stops it admitting anyone new; it does not remove the people
it already admitted, because taking a student's access away is a separate decision an
instructor makes deliberately.

#### ENRL-5 Staff roles are never self-selected

Membership roles — owner, instructor, assistant — carry authority over a tenant's courses,
transcripts and spending, and are granted only by an existing owner through an action that is
recorded. No surface offers them as a choice. A Discord role is a routing signal and confers
none of them: administering a Discord server is not instructing a course, and the two are
deliberately not the same fact.

#### ENRL-6 Ending an enrolment keeps what was said

Removing an enrolment stops a person asking that course; it deletes neither their transcript
nor the course's record of what was asked. A term ending is not a reason to lose what a student
asked during it, and TEN-6's rule about removal applies here for the same reason.

#### ENRL-7 Anyone a course is taught through is enrolled by asking it

CORE-2 routes a message to a course when its author holds either of that course's two Discord
roles — its admins role or its students role — but only a students-role holder is ever admitted to
the enrolment relation. An instructor or teaching assistant therefore holds a conversation on
Discord that the platform has no enrolment record of, and the web surface, which authorizes on an
active enrolment rather than a membership (WEB-10), refuses the same person the Discord surface
just answered. Asking a course through a channel it is taught in enrols the asker, whichever of
the two roles carried them there, so that one person's access does not depend on which surface
they happened to use first. ENRL-6 is untouched: an enrolment an instructor ended stays ended, and
holding a role does not revive it.

#### ENRL-8 A join link enrols whoever redeems it, and only them

ENRL-3 gives an instructor a shareable course join link and `redeemJoinLink` to spend it, but
nothing calls that function: there is no route, no screen, and no way for a student to redeem one.
The function takes the person to enrol as an argument it cannot verify, and its own documentation
names the trap — a link is deliberately shared with a whole class, so presenting the secret proves
nothing about who is presenting it, and a route that took a person id from the request body would
let anyone holding the link enrol anybody in the tenant. Redemption binds to the caller's own
authenticated identity and never to a name they supply. A visitor who is not signed in is asked to
sign in first and returns to the link they were given. A signed-in account with no person in the
link's organization gets one, connected the same way LINK-3 connects every other identity, so the
enrolment it gains is one the web chat can actually find. A link that never existed, one that was
revoked and one that expired are refused identically, because a redemption endpoint that
distinguishes them is an oracle for guessing links.

Redemption never revives an enrolment ENRL-6 already ended. A join link is deliberately shared
with an entire class, so a person an instructor has removed still holds the same secret everybody
else does; redeeming it again is that removed person acting alone, not an instructor's decision,
and must not be able to undo one. This holds even when the removed person's only prior identity in
the organization used a different surface than the one redeeming now — a verified email the
redeeming account shares with a person already holding an ended enrolment for the course refuses
the redemption rather than admitting a second, freshly-created person for the same human. Whoever
actually means to re-admit a removed person does so through a caller that says so, the same way
ROST-9's roster import already does; redeeming a link is never that caller.

#### ENRL-9 An enrolment an instructor ended can be reinstated by an instructor

ENRL-6 lets an instructor stop a person asking a course, and closing ENRL-8's self-service bypass
made that decision genuinely stick: no admission path revives an ended enrolment any more — not a
join link, not a roster row, not a Discord role. That is correct, and it leaves an instructor who
ended the wrong enrolment, or ended one a student has since appealed, with no way to undo it. A
decision that can be made and never unmade is not an access control, it is a trap. Reinstating is
an instructor-initiated act, recorded the way granting a membership already is (ENRL-5): who did
it and when. It is deliberately not something the reinstated person can trigger, which is the
whole distinction ENRL-8's rework turns on — the person who was removed is exactly who must not be
able to reverse it. Reinstating a person who is not currently ended changes nothing, the same
idempotent no-op ending an already-ended enrolment gives.

#### ENRL-10 An owner invites a colleague who is not yet in the organization

ENRL-5 says a second instructor or a teaching assistant can be added to an organization, and
`memberships.grant` plus the panel's team screen now change a role — but only for someone who
already holds a membership in that organization, which nothing in production ever creates. The
first membership any account gets is the `owner` row written at sign-up for its own personal
organization. So the one thing ENRL-5 exists to make possible, adding a colleague, still cannot be
done. That restriction is deliberate and should not simply be removed: `memberships.grant` refuses
an address it cannot find so that it never becomes an oracle for which email addresses have
accounts on this platform.

An invitation resolves both. An owner invites an address to a role; the invitation is a bearer
secret, returned once and stored only as a hash, revocable and optionally expiring — the shape
`sign_in_tokens` and `course_join_links` already use, for the same reason. Redeeming it binds to
the redeemer's own authenticated account, never to an address they supply, so it admits exactly the
person who received it. Inviting an address that has no account is indistinguishable from inviting
one that does, which is what keeps the oracle closed. An invitation grants a role and nothing else:
it is not a sign-in, and redeeming one never creates an account or a session.

#### ENRL-11 A membership can be revoked, and an organization always has an owner

ENRL-5 grants a role and ENRL-10 invites a colleague who did not have one; neither takes anything
away, and each deferred removal deliberately and said so. Together they create the gap: ENRL-10 is
what first makes an outside account reachable as an owner, and once redeemed that owner can grant
the original owner a lesser role with no recourse, because nothing revokes a membership and nothing
distinguishes the account that created an organization from one invited into it. An owner who
invites a colleague by mistake, or a colleague who leaves, cannot be removed at all — the only way
out today is to have never let them in.

A membership can be revoked by an owner, recorded the way granting already is. An organization
never ends up with no owner: the last one cannot be revoked or demoted, and that is enforced where
the write happens rather than trusted to the screen offering it. Revoking a membership removes
staff authority and nothing else — it deletes no transcript and ends no enrolment, the same rule
TEN-6 and ENRL-6 already hold to for the same reason. Whether an owner may be demoted by a peer at
all, or only step down themselves, is the decision this requirement has to settle rather than leave
to whichever screen is written first.

#### ENRL-12 A live join link can be shown again to the instructor who owns it

A course join link's secret is stored only as a SHA-256 hash, so the panel can show it once at
creation and never again. That rule is right for `sign_in_tokens`, which prove one person's email
address and are spent once. It fits a join link poorly: a join link is deliberately broadcast to a
whole class, so the secrecy being protected has already been handed to everyone in it, while the
cost falls entirely on the instructor — close the tab, or come back in week three to re-send the
link, and the only way forward is to revoke and reissue, which breaks the link for every student who
still holds the old one.

A live link's secret is recoverable by the instructors of its own organization. It is stored
encrypted at rest rather than in plaintext, so reading the database is not enough to enrol anybody:
the key lives in the environment beside every other credential (CFG-5), never in the database, and
the stored hash remains what redemption looks up — encryption is not searchable and must not become
the lookup path.

Showing a secret again is its own deliberate act, not a field that rides along on every listing: the
links list continues to carry no secret at all, and revealing one is a separate, owner-or-instructor
request for a single link. A revoked or expired link reveals nothing — there is no reason to hand
back a secret that admits nobody. A deployment with no key configured keeps today's behaviour
exactly: the secret is shown once at creation and the reveal is refused, rather than the platform
failing to start or silently storing a secret it cannot protect.

#### ENRL-13 A course decides whether asking it enrols the asker

Today a student becomes enrolled in exactly one way that does not involve an instructor: holding one
of the course's two Discord roles (ENRL-7). A course taught through Discord *categories* rather than
per-course roles has no such path — its students are answered, because answering is gated on a
connected account (LINK-1) and not on an enrolment, but they never appear on the course's own roll.
The instructor sees an empty People list for a course full of students who have been asking it
questions all term.

A course carries a setting deciding whether asking it is itself a request to enrol. When it is on, a
student who messages the course and then connects their account becomes enrolled in it, and a student
who is already connected becomes enrolled on the message itself — the two orderings a real class
produces, admitted by the same rule. When it is off, nothing about enrolment changes: the course is
taught through roles, a roster, or a join link, and messaging it grants nothing.

The intent a student's message records is not itself an enrolment and never becomes one on its own.
It names the course they asked in and waits, so that connecting — the deliberate act LINK-6 already
requires, on a screen the student reaches themselves — is what admits them. It is redeemed once, and
a course whose setting has since been turned off admits nobody with it.

ENRL-6 is untouched, exactly as it is for every other admission path: an enrolment an instructor
ended stays ended, and neither messaging a course nor connecting afterwards revives it. Reinstating
remains ENRL-9's own instructor-initiated act.

#### ENRL-14 A course decides whether it answers a student it has not enrolled

Answering has never required an enrolment. A message routes to a course by its category or by the
author's role (CORE-2), and a connected person whose message routes is answered whether or not the
course has ever admitted them. For a course taught through categories that is the only thing that
works — but it also means an instructor who ends a student's enrolment (ENRL-6) has not necessarily
stopped them asking: the refusal that enforces ENRL-6 today only fires for a student who holds one of
the course's own roles, so a category-routed student walks past it.

A course carries a second setting deciding whether an unenrolled student is answered at all. When it
is on, the course behaves as it always has — anyone whose message routes and who has connected an
account gets an answer. When it is off, only an enrolled student is answered, and everybody else is
told plainly that they are not enrolled and who to ask, the same way an ended enrolment is already
refused. No model call is made and no allowance is spent on a refusal, whichever setting produced it.

The two settings are independent and both are honest about what they do. A course may admit its
askers automatically and answer everyone (ENRL-13 on, this on); admit them automatically but answer
only the admitted (both on, with this one gating anyone the admission has not yet reached); admit
nobody and answer everyone, which is today's behaviour and the default every existing course keeps;
or admit nobody and answer only those an instructor, a roster or a role already enrolled, which is
what closes ENRL-6's own gap for a course that wants it closed.

#### ENRL-15 A course's owner may chat in it, whether or not they ever enrolled

The web chat surface authorizes on an active enrolment and nothing else. That refuses the one person
guaranteed to have a real reason to ask a course a question: whoever created it. An organization's
owner defines a course, saves it, and then asks it what it will say to a student — and is told they
are not enrolled and should ask their instructor, which is nonsensical advice to give the instructor.

Courses have no owner of their own; write access to one is a fact about the organization's own
membership, not about the course. This closes the gap at the same level: an organization's `owner`
membership — the role every other organization-wide authority in this platform is already gated on —
may chat in any of that organization's own courses, enrolled or not, regardless of what a course's own
settings carry. ENRL-16 closes the identical gap for every other membership role, gated on a course's
own settings rather than granted unconditionally.

An enrolment an instructor has ended (ENRL-6) still stops the person asking on the web, unconditionally
— the same priority the Discord surface's own `enrolmentEnded` refusal already holds ahead of every
other admission path, and ahead of ENRL-16's own settings-based admission too: a membership does not
readmit someone an instructor has explicitly ended.

#### ENRL-16 The web surface admits whoever Discord would admit, for a caller a membership already discloses to

A course carrying `selfEnrolFromDiscord` or `answerUnenrolled` (ENRL-13, ENRL-14) admits or answers an
unenrolled person on Discord — but only *after* a message has already reached that specific course by
routing to it (a category, or a role, inside a specific Discord server). That routing is what actually
keeps `answerUnenrolled`'s own default (on, for every existing course) from admitting a stranger to
every course an institution owns: a person still has to be in the right channel. The web chat surface
has no channel of its own for a message to reach — so it needs a different precondition doing the
identical job: proving this caller already has a real, disclosed relationship to the organization's own
courses before either setting is read for them at all.

An organization's own membership — `owner`, `instructor` or `assistant` — is that precondition. A
member can already enumerate every course in their organization through the panel's own projects and
courses screens; offering the identical course here, on the strength of its own settings, discloses
nothing a member could not already see. A connected person who holds no membership at all is a
different caller entirely — connecting requires only a session and an organization id that exists, not
a membership or an enrolment (LINK-6/7's own "a real identity may be legitimate here before its account
ever connects") — and is exactly who this requirement must not admit on the strength of a course's own
settings: doing so once already meant any signed-in account that merely named an organization id could
read every enabled course's title in it and chat in each one, on the strength of `answerUnenrolled`'s
own default alone.

A person is offered a course, and its messages are readable and writable, when they hold an active
enrolment; when they are the organization's own owner (ENRL-15); or when they hold any membership in
the organization and the course's own `selfEnrolFromDiscord` or `answerUnenrolled` setting would have
admitted them on Discord. `GET /courses` and the per-course read and write are authorized by the same
decision, so a course this account is offered is never one its own next message is then refused in. A
connected person with no membership at all is refused regardless of either setting, on every path — the
rule that keeps this from becoming an organization-wide directory.

A message under `selfEnrolFromDiscord`, from a member with no active enrolment, enrols the caller on
that very message — the identical admission an already-connected Discord message produces
(`enrolViaSelfEnrolment`, the same `source` either surface writes). `answerUnenrolled` only ever
answers, on either surface; asking under it does not enrol anybody.

### 20. Background Jobs & Admission

#### JOB-1 Work that outlives a request runs as a job

Anything that cannot finish inside a request — provisioning a server's channels, importing a
roster, attaching a knowledge file, duplicating a term — is queued as a job rather than held
open on an HTTP connection. A job carries the organization it belongs to, so a queue is never
a way around the scoping every other read and write obeys.

#### JOB-2 A job that fails is retried, and a job that keeps failing is visible

A failure is retried with a backoff and a bounded number of attempts; a job that exhausts them
stops and stays visible with the reason it stopped, rather than disappearing. Silent
disappearance is what makes a queue impossible to operate.

#### JOB-3 A job runs once, even with a worker restart in the middle

Claiming a job is atomic, so two workers cannot run one twice, and a worker that dies mid-job
releases its claim rather than stranding it. Where the work itself cannot be made idempotent,
the job records enough to resume rather than repeat.

#### JOB-4 Admission bounds concurrent model calls

Thirty students asking at the start of a lecture must not become thirty concurrent model calls.
Requests wait for a slot rather than failing, up to a bound, and a student who waits is told
they are waiting rather than left with silence. The bound is configuration, not a constant
compiled into a client.

#### JOB-5 The worker is one process, and its health says whether it is working

The background worker is single-instance like every other process, reports whether it can reach
the database and the queue, and shuts down by finishing or releasing what it holds rather than
abandoning it.

#### JOB-6 A finished job stops carrying the personal data it was given

A job's payload is opaque JSON the enqueuer chooses, and `roster.import`'s payload is the whole
roster CSV — every student's name, email and Discord handle. The row is never cleared, and
`jobs.get` returns the parsed payload to any member of the organization, so one roster import
leaves a queryable copy of a class list in the `jobs` table for the life of the database, long
after the work it described has finished. That is the same data `data/*.db`, `results/*.csv` and
`rosters/*.csv` are protected for, kept in the one place nothing protects. A job that has
succeeded or failed permanently no longer needs what it was given: its payload is cleared once it
reaches a terminal state, and what a caller may still read back is the job's own outcome — its
status, its attempts, its error and its report — not its input. Nothing about the queue's own
mechanics depends on re-reading a payload after the work is done; a retry re-reads it, so clearing
waits for a state from which no retry follows.

### 21. Server Scaffolding on the Platform

#### SRV-6 A course's Discord structure is created from its configuration

The categories and channels a course declares are created in its bound server on request, with
the permissions its roles imply. This is the operation the Python `hydrate_server` script
performs today, moved behind an action so an instructor can run it from the panel rather than a
terminal.

#### SRV-7 Scaffolding is idempotent and reports what it did

Running it twice creates nothing twice: what exists is left alone, what is missing is created,
and the result names what changed. An instructor who is unsure whether it ran can run it again
safely, which is the only way a provisioning tool is usable.

#### SRV-9 Scaffolding repairs the bot's own access, wherever it is missing

A course category denies `@everyone`, and Discord applies that denial to the bot as well — so the
platform has to grant itself an overwrite on the structure it manages, or it cannot answer in it.
That grant belongs on every category and channel a course declares, not only on the ones this run
happens to create: a channel an instructor made by hand, or one that predates the platform
granting itself anything, is exactly where a student will ask a question and get silence.

This is the one exception scaffolding makes to leaving an existing channel's permissions alone (SRV-8's own
discipline; a sync makes another after a role change, SRV-17), and it is deliberately the narrowest possible one: a single overwrite for the bot's
own id, replacing nothing else. Every role grant, every per-member permission an instructor added,
and the `@everyone` denial that makes the course private all survive it.

#### SRV-8 Scaffolding never deletes

Recorded permissions (SRV-18) are applied only to what is being created, never to what exists.

Creating structure is not the same operation as removing it. A category or channel the
configuration no longer mentions is reported, never deleted — a student's messages live in those
channels, and DATA-4's transcript is not a substitute for them. One that may be private to a person is not named
in that report, only counted (SRV-16).

This governs scaffolding, which never infers a deletion from what a configuration leaves out. A person
explicitly asking for one named category or channel to be deleted is a different operation (SRV-13).

#### SRV-13 A category or channel can be deleted from Discord, when a person explicitly asks

Removing a category or channel from a course leaves Discord alone (SRV-12). Deleting it from the course's
Discord server too is a separate action, requiring the same access as editing the course. It removes the
stored declaration and queues the Discord deletion together, so neither happens without the other being
requested, and the deletion runs as a job (JOB-1) whose outcome is reported.

Deleting a category deletes every channel inside it in Discord, including channels the course does not declare, and
then the category. Deleting a channel deletes only that channel, found inside its own category. The request states
the names and the server the person confirmed, and is refused if any of them is no longer what is stored, or while
an earlier deletion of the same target, or of a channel's whole category, is unfinished. Finding nothing by that
name succeeds, so a retry is safe, and is reported as not found rather than as deleted: a channel renamed in Discord
is still there. Nothing is deleted when the target is uncertain: when more than one category or channel in the
server matches the name, when the server is no longer connected, or when a course using that server, including the
one being edited, still declares the same category, or the same channel in it (a category with no channels, or only
private ones, declares `temp`). A course whose server cannot be told counts as using it. Nor is anything deleted
when a channel about to go is recorded by roster import as a student's own in another course that is not deleted
(that import need not list the category it uses); the failure names the category and that course, never the channel.
The job asks these again immediately before each deletion, on every attempt, and fails without retrying if any now
holds; what an earlier attempt deleted stays deleted. A category or channel job records the Discord id it is about
to delete, and a retry deletes only that one, under the same name, never a namesake made since. A rate limit is
waited out as Discord asks, within a bound, or left to a later attempt. The job keeps a count of deleted channels,
not their names. The action is not offered to assistants over MCP.

#### SRV-14 A course's categories and channels can be synced with Discord

A person with the same access as editing a course can ask for its saved categories and channels and its
Discord server to be brought into agreement, as a job (JOB-1). The request is refused on the same terms as
scaffolding, and also while a deletion (SRV-13) asked for by the course, or aimed at its server, is
unfinished. The job checks that again before it creates anything and before it reports, and then fails without
retrying. Nothing is deleted, renamed or reordered on either side, and a listed category or channel with no
counterpart in Discord is kept without comment. A channel the bot cannot view is not listed by Discord, so it
is not returned. A sync only adds, with one exception: when the course's admins or
students role has changed, it also moves that role's channel permissions (SRV-17).

What the course lists and the server lacks is created, exactly as scaffolding does (SRV-1..10). The permissions
of what is already listed are stored (SRV-18). What the server
has and the course lacks is returned, not stored: new categories with their channels, and new channels in
listed categories, each admins-only or not according to its real permissions. Names are matched as
scaffolding matches them. Only text and announcement channels inside a category are returned; the `temp`
placeholder never is; of two categories whose names match, only the first is. A new category holding only
other kinds of channel is left out. A category the course does not list is left out when another course using
the same server, or one whose server cannot be told, declares it.

Which channels are returned, which are returned as private and which are left out and only counted is SRV-16.
A student's record can be gone while the channel remains, so an unlisted category holding a recorded channel,
or named as roster import names student categories (`… STUDENTS NN`), returns nothing, and so does an unlisted
category holding any channel that names an individual member other than the bot. The action is not offered to
assistants over MCP.

#### SRV-15 Deleting a course can also delete its categories and channels from Discord

An owner deleting one course (DATA-7) can, in the same request, delete from the course's Discord server every
category the course lists, with every channel inside each, including channels the course does not list and
students' channels, and every student channel roster import has on record for the course. The course is
soft-deleted and its deletions are queued in one transaction, so either everything is requested or nothing
changes: one category deletion (SRV-13) per listed category, two names Discord would match as the same queueing
one, and, if any student channel is on record, one job for those. Discord roles are not touched.

The student channel job deletes the recorded channels found in that server, wherever they are, and nothing it
has no record for. It then deletes any category that held one of them, only if a fresh listing shows it empty,
no course that is not deleted declares it, and the course did not list it (that has its own job). A retry still
knows which categories those were. A channel already gone counts as done. Its result holds counts only.

The request states the server and the category names the person confirmed, and is refused if any differs from
what is stored, including a category added or removed since. It is also refused when no single connected server
can be told, when the course has neither a listed category nor a student channel on record, or when another
course that counts under SRV-13 declares any of the categories; that refusal names the course and category.
Each job runs under SRV-13's rules. Every job belongs to the one deletion that queued it: once the course has
been restored, the job deletes nothing more, whatever happens to the course afterwards. Restoring does not
bring back what Discord has deleted. The action is not offered to assistants over MCP.

#### SRV-16 A Discord sync imports team channels as private, and counts student channels

A course channel can be **private**: it belongs to particular people, and neither scaffolding nor a sync ever
creates or recreates it on Discord, since a new one would take its category's access and be open to the class.
One missing from Discord is skipped without error. One that exists gets SRV-9's repair of the bot's access and
nothing else.

A sync (SRV-14) judges the channels of a category the course lists, naming a person meaning that the channel's
effective permissions (its own, else its category's) name an individual member other than the bot:

- **Student category** (named `… STUDENTS NN`, or holding a channel recorded as a person's own and not named as
  a team category): nothing is returned.
- **Team category** (named `… TEAMS NN`, matched as tolerantly): a recorded channel is left out. Every other
  channel is returned, as private when it names a person, or is admins-only while another channel there does.
- **Any other**: a channel naming a person, however many it names, and admins-only ones beside it, may be a
  student's own (a tutor may have been added) and are left out. Nothing here is returned as private.

For each listed category the result carries only the number of channels left out, never their names, which
appear nowhere in the result or the logs.

A sync's result lists private channels apart from the others, so a panel loaded before this shows and saves none
of them. A scaffold's list of channels and categories no course declares (SRV-8) leaves out by name whatever the
rules above would not return as ordinary, and any undeclared category that holds a recorded channel, or whose
permissions or channels name a person, and reports only how many.

The flag is stored with the channel. A whole-course save (`courses.save`) carries no channel ids, so only a
channel saved under the category name and channel name it is already stored under is taken to be the same one.
For each channel saved:

1. Already stored under that category and name: private stays private, whatever the save says; ordinary becomes
   private only if the save says so.
2. Otherwise, if the save states the flag, it is taken at its word. A client that says `false` for a private
   channel it moved or renamed is believed.
3. Otherwise, if the course stores a private channel of that name anywhere, or any stored private channel is
   missing from the save under its own category and name, the whole save is refused before anything is written.
   The refusal names the channel sent and its category, and asks for the flag or a reload.
4. Otherwise the channel is ordinary.

Within one category, channels of one name always share the flag, private winning. Adding one channel
(`courseChannels.addChannel`) without stating the flag is refused when another category has a private channel
of its name and this one does not. Renaming one (`courseChannels.updateChannel`) keeps its flag. The editor
states the flag for every channel. To drop it, remove the channel, save, and add it again. Duplicating a course
or project (PROJ-4) and exporting a course (PORT-1) leave private channels out.

#### SRV-17 A sync carries a changed admins or students role to Discord

When a save changes a course's admins or students role, by any route, the name the role had is remembered, if it
was used (below), until a sync has applied the change. Names that differ only by case or surrounding space are the same. A new,
duplicated or imported course has none.

A job **uses** a role when it is about to give the role's current name access on Discord for the course: a
scaffold or a sync uses both roles, and roster import the admins role, whether or not a permission then needs
writing (a role already set up by hand counts). It is recorded before the first write that could grant the role,
only if the name and the course's server are still the ones the job read; otherwise the job fails and is retried.
A name that is saved anew, or a change of server, starts unused. So does a new, duplicated or imported course.
A role a course already named when this shipped counts as used.

A save remembers the name it replaces only if it was used, so a name saved by mistake and corrected before any
job ran is forgotten. Changing back to a remembered name stops it being an old one, and it counts as used. So
after a change from A to B that a sync only partly applied, the next sync moves both A and B to C, or moves B
back to A; with no job between, A to B to C moves only A, and A to B to A leaves nothing to do. A sync that
applies everything, or a change of the course's Discord server, forgets the old names.

The next sync (SRV-14) then, for each category the course lists and every channel in it (unlisted, private and
students' channels included), and for the course's recorded student channels elsewhere in the server: where an
old role has its own permissions, gives the new role the same allow and deny (those of the earliest remembered
old role that has any there), and only once that has succeeded removes every old role's. Where the new role
already has its own, those are left and only the old roles' are removed. Nothing else changes: not `@everyone`,
a member, the bot or any other role, and no role is deleted, renamed or given to anyone. Scaffolding alone does
none of this. The sync reads the server afterwards.

An old students role may be a staff role, named by mistake when a job ran. So where the course lists a channel
as admins-only and an old students role's overwrite there allows viewing it, nothing is changed for the students
role: neither grant nor removal. The same holds for a category whose overwrite allows viewing and which holds
such a listed channel with no overwrites of its own, or with the same ones as the category's when the admins
roles' and the bot's are set aside (Discord changes a synced channel with its category, and those may come to
match during the move). An overwrite that only denies is moved as usual, and so is the admins role. What is left is reported (a number of channels, the
categories by name) and does not keep the change remembered.

A listed category that another course using the same server, or one whose server cannot be told, also lists is
left alone and named in the result, as is a channel recorded as another course's student channel (counted, not
named). Deleted courses do not count.

A sync, a scaffold and roster import fail without retrying, before they create anything, while one role's
current name is an old name of the other. The message names the role and says to give it a name neither role has
had, for now, sync, and then set the wanted name. Where the other role has been cleared, it says instead that the
name can be used only after that role has a new name and a sync has run, or after Discord is turned off for the
course and on again. A sync also fails that way when more than one role in the
server has an old or the new name of a changed role, naming it and saying to keep the one the course's channels
use. While a students role change is pending, a channel an old students role can still read is not reported as
admins-only by a scaffold or a sync. A skipped category's old role is forgotten with the rest, so later syncs no
longer count it. If no old role is in the server there is nothing to move, and the change is
forgotten. If there is no new role, or it cannot be created, nothing is removed and the change stays
remembered. A place where Discord refuses the change for good is counted and the others are still done; the
change stays remembered. Discord does not list a channel the bot cannot view, so such a channel is neither
changed nor counted, and does not keep the change remembered. The course's recorded student channels are known,
so those missing from the listing (deleted or hidden, which look the same) are reported by number only, and do
not keep it remembered either. A rate limit is waited out within a bound, and any other failure is left to the job's
retry, which carries on where it stopped. A role or server saved while the job runs stops it. The result and
errors carry counts and category names, never a channel's.

#### SRV-18 A sync records channel permissions, and creation applies them

For each listed category and each listed channel that is not private (SRV-16), a course records the permissions
allowed and denied to three subjects only: `@everyone`, the course's admins role and its students role. Never a
member's, the bot's or another role's. Permissions are recorded by Discord's names, not bit numbers. A channel
synced with its category (its overwrites equal the category's) records nothing of its own.

A recreated category or channel is never more open to students or `@everyone` than the original was; where that
cannot be shown, it is created more closed and reported. So a record states what each subject could view and
send there, counting the server-wide permissions of `@everyone` and of the role as well as the channel's own.
Other server-wide permissions are not carried.

Every sync (SRV-14), after moving a changed role's access (SRV-17) and from the server as read again, replaces
what is stored with what it sees, with counts of the other roles' and members' permissions and of those it
dropped. Something listed but absent from Discord keeps its stored value, as does a place where an old role of a
pending change still has permissions. While a subject's role cannot be found, a place with a stored entry for it (and a channel that looks synced under
a category with one) keeps its stored value, taking on only the denies just seen, and the sync counts it. New rows
the sync returns carry their permissions and are stored when saved.

They are applied only when scaffolding or a sync creates a category or channel, along with the bot's own access.
With nothing recorded, creation is as before. A role the course names that cannot be found or made, where a place
to be created records something for it, fails the job before any category or channel is created, naming it. For a
role the course does not name, its recorded denies are applied to `@everyone` instead, the other role and the bot
keeping their access, and the places are counted. A channel with nothing of its own recorded, created in a
category already in Discord that is more open than the category's record (as the roles stand now, or as they will
once a waiting role change is applied), is given that record as its own; this is counted too. That never applies to an admins-only
channel or the `temp` placeholder, and the admins role can always view an admins-only channel. A channel's record
that says nothing of `@everyone` is completed from its category's when imported or saved. An unknown name, and an allow of
a management power (such as managing channels, roles, webhooks, messages, threads or events, or mentioning
everyone) for `@everyone` or students, is never recorded or applied; denies are always kept. An admins-only
channel is never created visible to students or `@everyone`, and changing its admins-only flag clears its record.
Before creating anything that has a record, the bot's own permissions in the server are checked (all of them
for an administrator; `manage_roles` for nobody else). An allow it lacks is left out and the job reports it by
name and number of places. A deny it lacks fails the job before anything is created, naming the permission and
saying to give it to the bot's role and sync again. A run creating nothing is never failed for this. A channel
Discord does not list to the bot is never treated as observed.

Recorded permissions belong to the row stored under that category and channel name. A save keeps them for that
row, whether or not it sends them, and never moves them to another; only a new row takes what the save carries.
Renaming by row id keeps them, and duplicating a course or project copies them. The course editor says which
rows have permissions, other than the usual ones, that will be used if Bloombot has to create them. It offers
no way to edit them.

#### SRV-19 A sync recognizes a role renamed in Discord

A course stores the Discord id of its admins and students roles beside their names, recorded when a job uses the
role (SRV-17) and has found or made it in the server. The id belongs to the saved name and server: a save that
changes the name (other than by case or surrounding space), or a change of server, forgets it. A new, duplicated
or imported course has none, nor has a course until a job has run after this shipped.

Before it resolves or creates any role, a sync, a scaffold and roster import look up each stored id. If that role
is still in the server under another name, and no role there has the saved name, the role was renamed: the course
takes the new name, and no role is created. This is not a change of role: nothing is moved, the replaced name is
not remembered as an old one, and changes already waiting (SRV-17) go on waiting. It is stored only if the name, id
and server are still those the job read; otherwise the job fails and is retried.

The course also remembers every id each role has been used with, which a change of name does not forget. When a
change of that role is applied, an earlier id is forgotten only if that role is gone from the server, or the change
found it, moved its access and left it none: no access on any channel the bot can see, and no recorded student
channel unreachable. A role renamed before the change was applied, or left with access (a category skipped, an
admins-only place, a channel outside the course), stays remembered. All are forgotten when the server changes or
Discord is turned off.

No job may resolve or take as one role a Discord role remembered for the other. If such a role is called by the
other role's saved name, one of its old names still waiting, or a new name about to be taken for it (the two names
exchanged, say, whichever id is still stored), the job fails without retrying and changes no access. The message
names each role to rename in Discord, and putting the names back is one way to lift it. Where a save entered such a
role's name for the other role, meaning it, renaming would only have an empty role made instead; the message also
says that turning Discord off for the course and saving, then on again, lets the role be used, with the access it
has in Discord, and forgets any change still waiting.

Otherwise, if another role in the server has the saved name, the saved name is kept and that role is used, as
before, and the result says so. If the new name cannot be the course's, because a save of it would be refused (its
other role or another course has it), because the other role had it before a change still waiting (SRV-17), or
because another role in the server also has it, the job fails without retrying, before it creates anything, and
says which name and why. A role whose id is no longer in the server was deleted, and is found or created by name
as before.

The result names each role renamed, with its earlier and new name. Nothing changes until a job runs: until then
the bot goes by the saved name. An old role of a waiting change (SRV-17) is still found only by name. A role no
job has recorded cannot be told apart from any other.

#### SRV-20 Deleting a category's last channel from Discord can leave a `temp` channel in its place

Discord hides a category with no channels. A request to delete a channel from Discord (SRV-13) can also ask for a
channel named `temp` to be left in its category. The same job creates it after the deletion, as scaffolding creates
that placeholder (SRV-4): only when the category then holds no channel the bot can see, with the category's own
permissions, and not listed in the course. It is created also when the channel to delete was not found, and by a
retry whose earlier attempt had already deleted the channel. It is not created when the deletion is refused, when
the course no longer lists the category or is deleted, or when the server is no longer connected. If Discord refuses
it for good, or it still fails on the job's last attempt, the deletion succeeds and the result says so. Before the
channel is deleted, a retry deletes only the channel first found; afterwards, a retry only adds `temp`. The result
says whether it was added, not needed, or refused. Where it was not created for one of the reasons above, or Discord
has no category by that name, it says none of these.

#### SRV-21 What was removed from a course is remembered until it is deleted from Discord or kept

Removing a category or channel from a course leaves it in Discord (SRV-12). For a course that uses Discord, each
such removal is remembered with the server, the category name and, for a channel, its name: when a save says a
stored row was removed, and when a row is removed by its id. A save that lists a changed name for a row is a
rename, not a removal, and only the client can tell, so a save that does not say so records nothing. A row removed
together with its category is covered by the category. What is said to be removed counts only if the course stored
it until then and does not list it afterwards.

A removal is forgotten when the course lists that name again, when it has been deleted from Discord or was not
found there, when a person chooses to keep it, and when the course's server changes or Discord is turned off. A new,
duplicated or imported course has none, and an export carries none. Nothing removed before this shipped is known.

A person with the same access as editing the course can read what is remembered, ask for some or all of it to be
deleted from Discord, or have it forgotten. The request names each one and the server, as the person confirmed them,
and is refused if any is no longer remembered. Neither can be asked while a deletion asked for by the course, or
from its server, is unfinished; one that has finally failed is finished. A deletion asked for at once (WEB-83)
removes the course's row as it is asked, and is not remembered if it then fails. Each deletion follows SRV-13 in
full, with its checks when asked and again before each deletion, and runs as its own job. One that could not be
deleted now, because another course lists it, say, is reported with the reason and not offered. None of this is
offered to assistants over MCP.


### 22. Roster Import on the Platform

#### ROST-9 A roster is imported as a file, into a job

An instructor uploads the roster the registrar gave them and the import runs as a job (JOB-1),
because a large roster outlives a request. The file is parsed against a schema, and a row that
does not parse is reported with its line rather than skipped in silence.

#### ROST-10 A roster row becomes a person, and matching is by handle

A row's Discord handle identifies the person it describes; the roster's name and email are merged
onto that person without overwriting anything a surface already proved (PPL-4's rule, and the
reason a roster is corroboration rather than authority). A row whose handle matches nobody yet is
kept, so the person is recognized when they first appear.

#### ROST-11 Per-student channels are created without exceeding Discord's limits

Private per-student channels are created in batches that respect Discord's cap on channels per
category, spilling into the next numbered category as the current one fills — the behavior
ROST-4 describes for the Python tool, on the platform's own job runner.

#### ROST-12 An import says what it could not do

Handles that do not resolve, students already present, channels that could not be created: each
is reported at the end of the run, with enough detail for an instructor to fix the roster and run
it again. An import that silently half-worked is worse than one that refused.

### 23. Knowledge Files & Instructions

#### FILE-1 A course's knowledge is files an instructor uploads

An instructor attaches the course's notes, syllabus and schedule to the course in the panel. The
platform stores the file, tracks which course it belongs to, and makes it available to that
course's answering — replacing a vector store id typed in from a vendor dashboard.

#### FILE-2 An attachment's lifecycle is visible

An attachment is pending, ready, or failed, and the panel says which. Uploading a file that the
provider then rejects must not leave a course looking configured while its answers are ungrounded.

#### FILE-3 Removing a file removes it from answering

Detaching a file stops it grounding answers, and the removal reaches the provider rather than only
the platform's own record. A course's material is what the instructor last said it was.

#### FILE-4 Instructions are versioned

A course's instructions are edited in the panel and each save is a revision with an author and a
time, so an instructor can see what the assistant was told last week and restore it. This is
D-3's `course_instruction_revisions`, and it is what makes instructions safe to edit on a live
course.

#### FILE-5 A file is scoped like every other record

An attachment belongs to an organization and is reachable only through it, and the stored bytes are
not addressable by anybody who guesses an id. Course material is not public.

#### FILE-6 A course's knowledge also includes websites an instructor names

Some of a course's material never becomes a file: a department's syllabus page, a library guide, the
documentation a course is taught against. An instructor names those websites on the course, one entry
per site, and the platform keeps them as part of that course's knowledge alongside its uploaded files.
An entry is a bare domain — no scheme, no path — because that is what grounding a search against a site
actually needs, and a course with no entries answers exactly as it does today. A website belongs to an
organization and is reachable only through it, the same scoping FILE-5 gives a file.

#### FILE-7 A course's files are uploaded together, within one budget

An instructor chooses, or drops, several files at once — a semester of readings, not one upload per
file — and the panel queues all of them and uploads the lot in one action. There is no longer a limit
on any single file's own size; instead, a course's attachments are capped at 100 MB in total, enforced
where the platform can see every file a course already has, not in the browser guessing at what the
server would allow. Removing a file is a single click, with no confirmation first — the undo is that
the instructor re-uploads.

#### FILE-8 Attaching a file to the provider's vector store is asynchronous, and a retry resumes

The provider's own attach call is accepted, then processed in the background — an immediate
`in_progress` is success, not a failure to retry. The platform polls until the file settles, bounded
by an explicit budget, and only a retry that outlives that budget is treated as worth another attempt.
A retry never re-uploads a file the provider already has: the id it was given the first time is reused.

#### FILE-10 A file that cannot be read at upload time says so, per file

Files are queued as browser references and their bytes are read only when the instructor clicks
Attach — not at drop time, since a full 100 MB queue held as base64 in tab memory the whole time
is worse than a clear error. A file's reference can go stale in that gap (moved, deleted, or
modified on disk since it was dropped); reading it then fails, and the panel says which file and
what to do about it, rather than a silent, unhandled failure. One unreadable file does not strand
the rest of the batch: the others are still attached, and the panel says how many went through and
which did not. Choosing a file already queued under the same name and size replaces the queued
reference rather than keeping the older, more likely stale one.

### 24. Cost Ledger, Caps & Monitoring

#### COST-1 Every model call is recorded with what it cost

A call records the course, the person, the model, the token counts the provider reported and the
cost in integer micros. Money as a floating-point number is how a ledger stops adding up.

#### COST-2 A cost is attributed to whoever caused it

Every recorded call names the organization, the course and the person it was made for, so an
instructor sees what their course spent and an administrator sees what a tenant spent. A call that
cannot be attributed is a defect, not a row with a null.

#### COST-3 An organization has a spending cap, and the cap is enforced before the call

A cap is checked in the same place the daily allowance is (ACT-4's metering step), before the model
is asked, so exceeding it costs nothing. A tenant at their cap is refused with a message that says
so, not a generic failure.

#### COST-4 Usage is visible to the people it concerns

An instructor sees their courses' usage and the students approaching their limits; a platform
administrator sees usage per organization. Neither has to read a log file or run a query to find
out what is being spent.

#### COST-5 The bot's own health is monitored, not inferred

Whether each process is running, connected and answering is observable — the gateway connection,
the queue depth, the model provider's error rate — so a failure is noticed before a student
reports it.

#### COST-6 An estimate is never presented as a measurement

Where a provider does not report usage, the ledger records that the number is an estimate rather
than quietly storing a guess in the same column as a fact.

#### COST-7 Spend is attributed to the surface that caused it

Every recorded model call names the surface it was asked through, alongside the course and person
it is already attributed to. Where usage is shown or exported, it can be read per surface as well
as in total, so an owner can tell what Discord, the web panel and connected assistant clients each
cost rather than only what the organization spent altogether. A call the platform cannot attribute
to a surface is a defect, not a row with a blank.

### 25. MCP Server & Agent Access

#### MCP-1 An assistant reaches the platform through the action layer

The MCP server exposes actions as tools and dispatches them through the same pipeline the API
uses. An assistant's call is an ordinary call by the account that authorized it — same policies,
same refusals, same audit — not a parallel implementation.

#### MCP-2 The tool surface is chosen, not derived

What an assistant may reach is an explicit list, not everything in the catalog. A new action does
not silently become an agent-callable tool; adding one to the surface is a deliberate edit that a
reviewer sees.

#### MCP-3 An agent acts as an account, with that account's authority

A connection authenticates as an account and carries that account's memberships and nothing more.
There is no service identity that transcends tenancy, because an assistant with more authority than
the person who ran it is a privilege escalation with a friendly interface.

#### MCP-4 A destructive tool asks first

A tool that deletes, exports, or spends money is marked as such and requires an explicit
confirmation the assistant cannot supply on the person's behalf.

#### MCP-5 Agent usage is metered and attributed like any other

Calls made through MCP draw on the same allowances and the same cost ledger, attributed to the
account that authorized the connection. An assistant is not a way around a cap.

#### MCP-6 A session is found when it exists, under load as well as at rest

`apps/mcp`'s own test suite fails intermittently: a request against a session that was just
initialized comes back `404 session not found` where a specific status was expected. It is not one
assertion — a different one fails each time — and it appears only when the whole test suite runs,
never when the MCP project runs alone. Measured at roughly one failure in twenty-four full runs,
and it reproduces on commits that predate the branch that noticed it, so it is neither new nor
caused by any one feature.

The cause is not known. Two hypotheses have been offered and neither survives inspection: the idle
sweep cannot be reaping these sessions, because its timeout is thirty minutes and a full run takes
about twenty seconds; and the per-account session ceiling cannot be evicting them, because each
test builds its own session map and no single test opens twenty sessions. Something else about how
a session is registered, looked up or closed is timing-dependent, and the first job is to find out
what — not to make the symptom go away.

This matters beyond a flaky test. The same lookup decides whether a request carrying a bearer token
belongs to the session it names, so a session that goes missing under load is an availability
problem at best and, if the lookup can also mis-resolve rather than merely miss, an authorization
one. A `404` where a `401` was expected is exactly the shape that would hide the difference. The
requirement is that the cause is identified and stated, that the fix follows from it, and that the
suite gives the same answer over repeated runs.

#### MCP-7 An assistant connects itself, over standard OAuth 2.1

ChatGPT and Claude connectors perform OAuth discovery automatically and expect an OAuth 2.1
protected resource, not a bespoke pairing flow — a connector that cannot authenticate against a
server this way may never even offer to connect it. The MCP server is therefore its own
authorization server: it publishes the standard metadata documents, issues a code through the
existing web sign-in (never a second login), and exchanges it for an access token that authorizes
exactly like MCP-3's own bearer session token does — an account and nothing more. PKCE is
mandatory, a redirect URI is matched exactly against the one a client registered, and every
credential is single-use where the protocol calls for it and hashed at rest. Connecting grants no
course access by itself; every course-level decision still runs through the same admission
predicate every other surface uses.

#### MCP-8 A linked account can ask a course's assistant, under the same admission rules as any other surface

An MCP client can list, across every organization the account can reach, only the courses the
account is currently admitted to chat in — the same predicate that decides admission for the web
and Discord surfaces, called directly rather than reimplemented — and ask one of them a question,
getting the same answer, through the same metered, attributed pipeline. A course id the caller
supplies is resolved against that same predicate before anything is answered; when none is given
and more than one course is admitted, or the id given is not one the account may ask in, the tool
refuses and names the admitted courses instead of guessing, by project and course, never by
organization. Every answer names the course it came from. An account with no membership at all —
reachable only through a connected identity and an enrolment — can use these two tools while
remaining unable to reach anything else on the tool surface, which is administrative and stays
gated on membership as before.

### 26. Admin Console, Transcripts & Export

#### ADMIN-1 An instructor can read their course's transcripts

The conversations a course has had are readable in the panel, filtered by student and by date, so
an instructor can see what was asked and what was answered. This is the record CONV-2 exists to
keep, made usable.

#### ADMIN-2 Reading a transcript is itself recorded

Who read whose conversation, and when, is written to an audit trail. Transcripts are student
speech, and access to them is the kind of thing an institution has to be able to account for.

#### ADMIN-3 Export produces a file, as a job

An instructor exports a course's transcripts and usage as a job (JOB-1), and collects the file
when it is ready. The export carries only that organization's data, and the same audit entry as a
read.

#### ADMIN-4 A platform administrator sees tenants, not conversations

The platform-administrator console shows organizations, their usage and their health. It does not
grant a route into a tenant's transcripts: administering the platform is not the same as reading
a student's questions, and AUTH-4's allowlist is not a master key. What it may show is the platform's
structure and what it costs — organizations, projects, courses, the accounts and people on them, who
belongs to what, and the usage each has run up (ADMIN-6 to ADMIN-11) — because an administrator cannot
run the platform without knowing who is on it. The line is conversation content: no message a student
sent or a course answered is reachable from the console, on any screen, however the administrator
arrives at it.

#### ADMIN-5 Deleting a tenant's data is explicit, confirmed and audited

TEN-6 keeps data when a bot is removed; this is the separate, deliberate operation that removes
it. It names exactly what will be deleted, requires confirmation, and is recorded.

### 27. Production Hardening & Cutover

#### OPS-8 The platform deploys as the processes it actually is

The deployment runs the API, the bot, the worker and the static panel as supervised processes,
each restarted independently, with the migration applied once before they start rather than by
whichever process wins the race.

#### OPS-9 Cutover is rehearsed against a copy before it is real

The legacy import runs against a copy of the production database, and the platform answers
alongside the Python bot in a test server, before anything is switched. MIG-1's rule holds:
the rehearsal never touches the live file.

#### OPS-10 The old system is retired deliberately, and can be returned to

Cutover stops the Python bot and starts the platform's, in that order, with a documented way back
that does not depend on anything the cutover deleted. The two systems share a database file
during the migration (D-9), which is what makes returning possible.

#### OPS-11 Secrets are rotated at cutover

Every credential the Python system used is rotated when the platform takes over, because a
credential that has been in two systems' environments is a credential with two chances of having
leaked.

#### OPS-14 The whole stack runs locally from documentation alone

A developer can bring up the API, the panel and the bot on their own machine and reach the product in a
browser, following one document: what to install, which configuration values carry over from the system
being replaced and which are new, how to sign in when no mail transport exists, and what each way of
failing to start looks like. Signing in locally needs a development-only mail file, because a sign-in link
is a bearer credential that is never logged and never recoverable from a database that stores it hashed —
that file is refused outright in production.

#### OPS-15 Every process this platform owns is identifiable as its own on a shared droplet

The droplet is shared with unrelated projects, so a supervised process's name says which
platform it belongs to rather than a bare, generic word another project on the same box could
plausibly claim too. Renaming a supervised process is itself a deliberate, one-time migration,
not merely a config edit: an ordinary deploy reloads a name it already knows and otherwise
starts a new one from scratch, so deploying a rename without migrating first would leave both
the old and the new process running at once, which is worse than the problem the rename fixes.

#### OPS-16 A pm2 rename migrates itself, from CI, with no hands on the droplet

Renaming a supervised process (OPS-15) is a deliberate, one-time migration, but it does not
require an operator to run anything by hand on the droplet: dispatching the deploy workflow
with a migration flag set updates the checkout, builds it, and only then — never before —
deletes the old-named processes and starts their replacements, in the one run. A build failure
leaves the old-named processes untouched. The rename does not roll back with the code: a
deploy that migrates and then fails its health check restores the previous commit, but the
renamed pm2 processes stay renamed.

#### OPS-17 The orphan-file prune runs on the droplet from CI, dry run by default

`scripts/prune-orphan-openai-files.mjs` (FILE-8's own follow-up cleanup) needs the production
database and `OPENAI_API_KEY`, both of which exist only on the droplet, and nobody has shell
access to it in this workflow. A dedicated `workflow_dispatch` — narrower than the deploy job,
exposing exactly one operation and no general-purpose escape hatch — runs it there over the same
SSH channel OPS-16 already proved sufficient. It defaults to a dry run: an `apply` input, gated
by an exact-string comparison, is what actually deletes anything, because GitHub renders an unset
boolean input as the string `false`, which is truthy in shell if compared carelessly.

#### OPS-18 The deploy backs up the database before migrating it

This repository has no down migrations, so a migration that fails partway through, or is simply
wrong, is otherwise unrecoverable — and one that drops and recreates a table other tables hold
foreign keys into is exactly the kind of migration this matters for. `scripts/deploy.sh` takes a
SQLite-consistent backup (`.backup`, not a file copy, which is not safe against the live
processes writing to the database at deploy time) immediately before running the platform
migration, and aborts the deploy — before the migration and before any process is reloaded — if
the backup itself cannot be taken. A first-ever deploy with no database yet skips the backup
rather than failing over nothing to back up. Restoring from a backup stays a deliberate,
by-hand act; this only ensures a good one exists.

#### OPS-19 The pre-migration backup reaches SQLite without a system binary the droplet may not have

OPS-18's backup shelled out to the `sqlite3` CLI, and the production droplet does not have it —
installing one needs a `sudo` the deploy user does not have, so every deploy that reaches a
migration failed the same way, blocking anything already merged behind it. `scripts/deploy.sh`
reaches the same SQLite online backup API through `better-sqlite3` instead — the driver
`packages/db` already depends on, and `npm ci` already installs into the checkout being deployed
— so nothing new has to be installed on the droplet at all. Every guarantee OPS-18 established
still holds: a failed backup aborts before the migration and before any process is reloaded, a
first-ever deploy with no database yet still skips cleanly, and a configured-but-missing
`DATABASE_PATH` still aborts rather than being read as a fresh droplet. `Database#backup()`
returns a Promise, and it is awaited rather than fired-and-forgotten — the one outcome this
change must never introduce is a rejected backup reporting success — and the produced file is
verified (`pragma integrity_check`, plus a sanity check that it actually contains a table) before
this counts as a good backup at all.

#### OPS-13 A server administrator can set the platform up from documentation alone

The path from an empty Discord application to a bot answering a student's question is written down,
in order, with what each step is for and how to tell it worked — including which privileged intents
must be enabled, which single value is both the application id and the OAuth client id, what the
platform verifies before it binds a server, and what each way of failing to answer looks like from
the channel. An instructor who has never seen this repository should not need to read its source to
install it.

#### OPS-12 A student-facing failure pages somebody

When the bot stops answering — gateway lost, provider failing, database unreachable — an operator
is notified rather than finding out from an instructor. COST-5 makes it observable; this makes it
noticed.

### 28. Account Linking Across Surfaces

#### LINK-1 An unrecognized person is invited to connect, not answered

The first message from an identity the platform cannot attribute to a connected account is
answered with an invitation to connect, and nothing else. No model call is made and no
allowance is spent. Attribution is therefore complete from the first message rather than
reconstructed later, which is what makes usage across surfaces countable at all.

#### LINK-2 The invitation carries no secret

The reply is the control panel's own address and nothing more. A course channel is public,
so a link carrying a claim token is a token anybody can spend: whoever opens it first binds
their account to that student's identity, and inherits their conversations, their transcript
and their allowance. What travels in public is an address; what proves anything happens
after signing in.

#### LINK-3 Proof is the surface's own sign-in, or a token that never left a private channel

A surface with a sign-in of its own is proven with it — connecting Discord means signing in
with Discord, which proves the account the bot already saw. A surface without one is proven
with a single-use, expiring token delivered where only that caller can read it: the MCP tool
result, or a direct message. A token is never posted where a third party can read it, and an
identity is never bound on a visit alone — the page names the account being connected and
waits to be told to proceed.

#### LINK-4 Connecting merges, and merging never resets

A person exists before they connect, because one is created the first time a course sees
them. Connecting therefore merges two records: identities move to the surviving person,
conversations and transcripts are preserved rather than dropped, and the day's usage is
combined rather than restarted. A merge that handed back a fresh allowance would make
connecting the cheapest way to double it. The operation is idempotent and recorded, because
it rewrites who owns a transcript.

#### LINK-5 One person, one allowance, across every surface

After connecting, a person's daily allowance and conversation follow the person, not the
surface they arrived on. Asking in Discord, in the web chat and through an assistant draws
on one count and continues one conversation, so a cap cannot be evaded by changing surface
and an instructor sees one student rather than three.

#### LINK-6 The connect page names the account and waits to be told to proceed

Arriving at the connect address shows who is about to be connected to what — the account
signed in, the identity being attached, and whether anything will be merged into it — and
does nothing until the person says to. A visit is not consent. The page can describe the
outcome without spending the proof, so a person who followed a link by mistake, or who is
signed in as somebody else on a shared machine, can leave without having changed anything.

#### LINK-7 Connecting Discord is signing in with Discord

The panel's connect flow sends the person to Discord's own authorization screen and
completes on the way back, binding the account that Discord itself asserts — never one the
request claims. The exchange is tied to the browser session that began it, so a link
prepared by one person cannot be finished by another.

#### LINK-8 An assistant is handed its token where only it can read it

A person connects an assistant from the panel, and the token reaches the assistant through
the tool result or a direct message — never a channel, a page, or a log. It is single-use
and short-lived, and the account it will attach to is fixed when it is issued, so a token
that leaks anyway attaches nothing to whoever found it.

#### LINK-10 A connected person can reach the course they connected to, in the browser

Connecting proves who somebody is; it does not make them a member of the institution running
the course. The panel's organization switcher is built from memberships, so a student who has
connected — and who Discord now answers — still opens the web app and sees only their own
personal organization, with no way to reach the course their enrolment lives in. The browser has
to know about the organizations a person is connected into, not only the ones their account
administers, or LINK-6's payoff never arrives on the web surface at all.

#### LINK-9 Nobody who could already ask is locked out by connecting

Introducing the connect requirement must not silently stop answering every student who
already had a working conversation. Whatever the platform does for people who existed
before connecting was required — connect them on their next proven sign-in, admit them
until a deadline, or ask them once — it is a decision made deliberately and written down,
not a consequence of a migration that left a column null.

### 29. Legacy Import

#### MIG-1 The import reads a copy, never the live database

The importer takes the path of a **copy** of the production SQLite file and refuses to
open the live one. The running bot is still serving students while an import is being
rehearsed, the file holds their names, emails and transcripts, and an import that can only
ever be run against a snapshot can be run as many times as it takes to get right.

#### MIG-2 Course configuration is imported from the YAML

`bot_config.yml` becomes an organization, one project holding the term's courses, and for
each course its Discord role names, categories and channels — the same records the control
panel writes, through the same repositories, so imported courses obey the same collision
and scoping rules as courses created by hand.

#### MIG-3 Students and transcripts are imported with their history intact

Each legacy user becomes a person with a Discord identity, keeping the roster fields the
row carries. Each message becomes a message on the conversation for that person and course,
preserving its direction and its original timestamp — a transcript whose times were
rewritten to the moment of import would be useless as the record it exists to be.

#### MIG-4 Importing twice changes nothing the second time

An import is idempotent: re-running it against the same snapshot neither duplicates a
person nor appends a transcript twice, so a failed run can be fixed and repeated. The
importer reports what it created, what it matched to something already there, and what it
could not place, and a message whose course cannot be identified is reported rather than
dropped silently.

#### MIG-5 Importing a later snapshot whose row ids restart

A later copy of the legacy database comes from a different database lineage: its row ids
start again at 1, so row 7 of the new copy is not row 7 of the one already imported. The
importer takes an optional source label, and with one it keeps the two numberings apart; a
message already present — the same person, second, direction and text — is matched to it
rather than imported again, and only the genuinely new messages are added, to the person,
course and conversation they belong to. Without a label it behaves exactly as before, so
the first import can still be re-run unchanged. The report separates messages created,
matched by id, matched by content and unplaced, and a message that cannot be placed is
reported rather than dropped. The import
can also target an organization that already exists — one whose courses were created by
hand or by an earlier import — placing messages by the categories those courses declare
(ignoring case) or by explicit rules naming a course, and creating only people,
conversations and messages, never an organization, project or course.

### 30. Conversation Core

#### CORE-1 One answering pipeline for every surface

Answering a question is one function no matter where the question arrived from — a
Discord mention, the web chat, or an agent through the MCP server. It takes the
organization, course, person, surface and text; it enforces the daily allowance, records
the inbound message, asks the model, records the reply and returns it. A surface adapter
translates its own events into that call and renders the result, and holds no answering
logic of its own, so a change to how the bot answers cannot apply to one surface and not
another.

#### CORE-2 Routing attributes a message to exactly one course

A message is attributed by the Discord category it arrived in, and failing that by the
author's roles, matching the behaviour the running bot already has. A message that
matches no enabled course is ignored rather than answered from general knowledge, and a
message that matches two is a configuration error the platform reports rather than a
choice it makes quietly.

#### CORE-3 The daily allowance is enforced before the model is called

A person's count for that course and day is checked first, so an over-limit request costs
nothing. The request that reaches the allowance is answered with a notice that it is the
day's last; requests past it are declined without a model call. The day is supplied by
the caller, never read from a clock inside the core, so the boundary is testable and does
not drift with a process's timezone.

#### CORE-4 The model is a port, not an import

The core depends on an interface — a question and its context in, an answer out — and
never on a vendor's SDK. The whole pipeline therefore runs in tests against a fake model
with no network, and a second model provider is an adapter rather than a rewrite.

#### CORE-5 A model failure degrades to an apology, never to silence or a stack trace

When the model call fails, the failure is logged with its cause and the person is told
plainly that the assistant cannot answer right now and pointed at the course's staff. The
inbound message is still recorded, because a question the system failed to answer is
exactly the one an instructor needs to see.

#### CORE-6 Both directions are recorded, and recording never blocks the reply

The question and the answer are both written to the transcript against the same
conversation. A failure to record is logged and does not prevent the person receiving
their answer: losing a transcript row is bad, and withholding a student's answer because
of it is worse.

#### CORE-7 How a person is addressed belongs to the surface, not to the core

`answer.ts` builds `personRef` as `` `<@${identity.externalId}>` `` — Discord's own mention syntax,
constructed in the one package that is meant to know nothing about any surface. The port's own
documentation calls it "an opaque reference to the person", which it is not. On Discord this
happens to be right. Everywhere else it is wrong, and visibly so: the web surface's identity is the
account's own id, so a student asking a question through the panel is answered as
`<@68690a1b-2ac2-4745-9f0a-ed680d9e7a58>- Hello` — a raw UUID wrapped in a syntax that renders as a
mention on exactly one surface and as noise on every other.

The core passes what it knows about the person — their display name, their first name, and the
identity they hold on the surface the question arrived on — and each adapter decides how, or
whether, to address them. That is the same split every other vendor concern in this repo already
follows, and it is what stops the next surface inheriting the bug by default.

#### CORE-8 A reply addresses the reader the way that surface expects

Discord is a room with many people in it, so a reply names who it answers: the mention token, as
the Python bot did and as the platform does today. That is unchanged, and it is not decoration —
without it a student cannot tell which of several answers is theirs.

The web chat is one person's own conversation, so a reply addresses nobody: naming the reader in a
one-to-one thread is noise, and the panel already knows who is reading. A surface that needs a name
and has no mention of its own uses the person's first name, falling back to what it actually has
rather than inventing something — a display name, then nothing at all, never an internal id. No
surface ever shows a person a raw account, person, or provider id: those are the platform's own
bookkeeping, the same rule WEB-18 already applies to a course's vector store.

### 31. Model Adapter

#### MDL-1 One package knows the vendor

The Responses API, the shapes it accepts and the errors it raises live in a single adapter
behind the answering core's model port. Nothing else in the platform imports a vendor SDK,
so a second provider — or a self-hosted model for an institution that requires one — is a
new adapter rather than a change to how the bot answers.

#### MDL-2 A stored prompt when the course has one, its own instructions otherwise

A course with a `prompt_id` is answered through that stored prompt, so the two courses
running today behave exactly as they do now. A course without one is answered with the
instructions held in its own record, which is what lets an instructor who has never seen
the OpenAI dashboard write the assistant's persona in the control panel.

#### MDL-8 Instructions are how a course is configured; a stored prompt id is only inherited

MDL-2's stored prompt was a migration affordance for a tenant who already had one in a vendor
dashboard, and it silently wins over everything an instructor types: a course with a `prompt_id`
ignores its own instructions entirely, so FILE-4's versioning, authorship and restore are dead on
exactly those courses and nothing says so. The platform stops offering it. A course that has one
keeps working and keeps being answered through it — nothing is migrated behind an instructor's
back — but the panel says plainly that the stored prompt is in force and that the instructions
below it are not being used, and no new course can acquire one.

#### MDL-3 Answers are grounded in the course's own material

When a course has a vector store, every request enables file search against it, so answers
come from that course's uploaded notes, syllabus and schedule rather than from the model's
general knowledge. A course without one is answered without the tool rather than refused.

#### MDL-9 Answers can be grounded in the websites a course names

When a course names websites (FILE-6), a request enables the provider's web search restricted to exactly
those sites, so an answer can quote the course's own reading rather than the open web. A course that
names none is answered without the tool at all rather than with an unrestricted search: an instructor
who has not chosen sources has not asked for the whole internet. Web search and file search are not
exclusive — a course with both files and websites is grounded in both on the same request.

#### MDL-4 Continuity is an upstream conversation the platform remembers

The adapter creates the upstream conversation on a person's first turn in a course, seeded
with who they are and which course they are in, and reuses the identifier the platform
stored for every turn after that. Unlike the in-memory map it replaces, this survives a
restart. An identifier the provider no longer recognizes starts a new conversation instead
of failing the turn.

#### MDL-5 Every request is bounded, and a transient failure is retried once

Output is capped, the model comes from the course or a platform default, and a request that
does not return within a timeout is abandoned rather than holding a student's reply open.
A transient failure — a timeout, a rate limit, a 5xx — is retried once; a refusal or an
invalid request is not, because repeating it only spends money to fail again. The token
counts the provider reports are returned for the cost ledger to record.

#### MDL-6 Citation markers never reach a student

The provider's inline source markers are stripped from an answer before it leaves the
adapter, exactly as the running bot strips them today.

#### MDL-7 No test ever calls OpenAI

The provider's base URL is configuration, never a literal in a client, and the test suite
runs against a fake upstream in-process. No test needs an API key, and a test run costs
nothing and reaches no network.

### 32. Discord Surface

#### SURF-1 The bot process holds the only gateway connection

One process connects to the Discord gateway. The API and the background worker reach
Discord over REST with the same token, so there is no inter-process coordination to get
wrong and no second connection competing for the same session. The process is
single-instance by design: two gateway connections on one token is an error rather than
redundancy.

#### SURF-2 Only a direct mention is answered

The bot answers a message that mentions it, ignores its own messages and those of other
bots, and rewrites the mention into a readable name before the question reaches the
model, so the model sees a sentence rather than a numeric reference. What the student
actually typed is what the transcript records.

#### SURF-3 A server that is not bound to an organization is ignored

An incoming message is answered only when its Discord server resolves to an organization
through the binding record. A message from an unbound server is logged and dropped
rather than answered, so a bot added to a server by someone who has not installed it
through the platform does nothing at all.

#### SURF-4 A person is recognized by their Discord account

The author's snowflake resolves to a person in that organization, and to a new person and
identity the first time they are seen. The bot therefore fills its own roster as students
arrive, and a student who later reaches the same course from the web is the same person
with the same history.

#### SURF-5 The answer is a reply, and a long answer is split rather than lost

The bot replies to the message it is answering, so a busy channel stays legible. An answer
longer than Discord's message limit is split on a boundary that keeps it readable and sent
in order, rather than truncated or dropped by the platform.

#### SURF-6 Every outcome reaches the student or the log, and none reaches neither

Each outcome the answering core can return has a rendering: an answer, an answer carrying
the day's-last notice, a refusal when the allowance is spent, an apology when the model
fails, and — for a course configured to answer nothing, or a message that matches no
course — a log line naming the cause rather than a silent drop the instructor cannot see. SURF-8
qualifies this for the not-configured outcome: that one also gets a reply in the channel, not just the
log line.

#### SURF-7 The process starts, reports its health, and stops cleanly

The bot exposes a health endpoint that reports whether the gateway is connected, so a
supervisor can tell "running" from "connected". On shutdown it closes the gateway and the
database rather than leaving the socket to time out, and it refuses to start on an
environment that does not validate.

#### SURF-8 A course that answers nothing says so, rather than saying nothing

SURF-6 settled that every outcome reaches the student *or* the log. For one outcome that split has
turned out to be wrong in practice: a course with neither a prompt nor instructions configured drops
the message with a log line and no reply at all. The reasoning was that a course configured to answer
nothing is an instructor's problem rather than a student's, and a public channel is the wrong place to
discuss it — sound as far as it goes, but it makes the failure invisible to the one person who can fix
it. An instructor testing their own newly created course sees the bot ignore them, with nothing to
distinguish "not configured" from "not running", "not mentioned properly", "not routed to this
course", or "not bound to this server". The only way to tell them apart is to read the process log on
the server, which is not a diagnostic step the platform can ask of anybody.

A message that routes to a course the platform cannot answer for gets one plain line saying so, in the
channel it was asked in. It names the situation and nothing else: no configuration detail, no course
internals, no instruction to a student who cannot act on it — the same discipline LINK-2 already
applies to what may be said in a public course channel. The log line SURF-6 requires stays exactly as
it is; this adds a reply beside it rather than replacing it.

Nothing else changes. No model call is made and no allowance is spent, the same as every other refusal
that reaches a student (ENRL-6's own, ENRL-14's own, LINK-1's own invitation). A message matching *no*
course still says nothing at all — there is no course whose instructor could be addressed, and a bot
that answers every unrouted mention in a busy server is noise. A disabled course also stays silent: it
has been deliberately turned off, and announcing itself in the channel it was turned off in is the
opposite of what disabling it asked for.

#### SURF-9 A message missed while the bot was disconnected is answered late, or apologised for

The gateway delivers a message once, to a session that is connected at that moment. A message sent while
the bot process is not connected — a deploy restart, a crash, a network drop — is never delivered at all,
and Discord does not replay it when the process comes back. Nothing in the platform records that it
happened: there is no log line, no transcript row, and no reply. The student sees the bot ignore them, and
the only evidence the message existed is in Discord itself. Two such losses have been confirmed in
production, both during class hours, both inside a seventeen-second restart window, and both took a
cross-reference of two separate log files to identify. SURF-6's guarantee that every outcome reaches the
student or the log does not hold across a restart, because the outcome never becomes an outcome.

On establishing a fresh gateway session, the bot looks for messages it should have handled while it was
away and handles them. It considers only servers with an active binding, only channels it can currently
read, and only messages that address it — the same test SURF-2 applies live, mention or reply. A message
it has already handled is never handled twice, which the platform knows because it records the id of every
Discord message it has handled, whatever the outcome was.

How late an answer is still worth sending is configuration, not a constant: a message caught up seconds
after a deploy restart should simply be answered, and one from hours ago should not suddenly receive an
answer to a question its author has long since resolved, resent, or forgotten. A missed message younger
than the configured age is answered exactly as it would have been live — same routing, same enrolment
gates, same allowance, same refusals. An older one, within the bounded window the catch-up scans at all,
gets a short apology in its own channel instead: the bot was not running when it was asked, no answer is
coming, and asking again will work. No model call is made and no allowance is spent on an apology.

The catch-up is bounded work with a bounded blast radius. It scans one page of recent messages per eligible
channel and no further back than its own window, so a bot returning from a long outage does not spend
minutes replaying a backlog or wake a quiet server with a burst of apologies. A failure to scan one channel
— a permission removed, a rate limit, a channel deleted — is logged and skipped, never fatal: catching up
is a courtesy the process performs after it is already running, and it must not be able to stop the bot
from serving the messages arriving now.

### 33. HTTP API

#### API-1 Routes carry, they do not decide

A route validates nothing, authorizes nothing and writes nothing itself: it turns a request
into an action dispatch and the result into a response. Every rule about who may do what
therefore lives in one place, and a second surface — the MCP server, a future mobile
client — reaches the same rules without a route to copy.

#### API-2 The session is a cookie the browser cannot read

A session token travels in an HttpOnly, Secure, SameSite cookie, scoped to the site, and is
rotated when a sign-in succeeds. Nothing hands the token to JavaScript, so a cross-site
script cannot read it, and signing out revokes the session rather than only clearing the
cookie.

#### API-3 A state-changing request must come from the site

Every non-GET request is checked against its origin before it reaches an action, and one
that does not match is refused without being dispatched. Cookies are sent by the browser
whatever page asked for the request, so the origin check is what stands between a student's
authenticated session and a form on somebody else's site.

#### API-4 One place turns a failure into a status

Typed errors from the action layer are mapped to HTTP statuses by a single middleware, and
no route maps its own. A refusal is the same status and the same body whether the record is
missing or belongs to another organization, so the API discloses no more than the action
layer does.

#### API-5 The API reaches Discord over REST, never the gateway

The API process opens no gateway connection: that is the bot's alone. Anything the API needs
from Discord it does over REST with the same token, so there is no second connection to
coordinate and no session to lose.

#### API-6 The process reports readiness honestly

The API answers a health check with whether it can actually serve — that its configuration
validated and its database is reachable — rather than merely that the process is running,
and it shuts down by closing the server and the database rather than exiting under load.

### 34. Web Control Panel

#### WEB-1 The panel is a static build

The control panel is a static bundle served by nginx, talking to the API over the same
origin. It runs no server of its own, so there is no third process to deploy, and the API
is the only thing that ever touches the database.

#### WEB-2 Signing in happens in the browser, and the session never does

A visitor signs in with an emailed link or with Google, and the session cookie is set by
the API and never read by JavaScript. Nothing in the bundle stores a token, so there is
nothing for a cross-site script to steal, and signing out ends the session on the server
rather than only in the tab.

#### WEB-3 The panel always knows which organization it is acting in

A signed-in account may belong to several organizations. The panel shows which one it is
acting in and carries that organization in every request, so a person who teaches in two
places cannot act in one while believing they are in the other.

#### WEB-4 Installing the bot is one button, and its outcomes are honest

Installing starts the platform's own OAuth flow and reports what actually happened: bound,
refused because the account does not administer that server, or refused because the server
belongs to somebody else — without saying who. A server already installed shows as
installed, with the option to remove it.

#### WEB-5 A failure reads the way the API reported it

A refusal reads as not found, a validation failure names the field that was wrong, and
nothing renders a stack trace, an internal message or an identifier the caller has no use
for. The panel adds no interpretation the API did not give it.

#### WEB-6 The bundle contains no server code and no secret

The browser bundle imports only the shared schema package from the workspace. The data,
configuration, Discord and model packages are unreachable from it by lint rule, because
bundling any of them would ship credentials to every visitor.

#### WEB-7 Projects are managed in the panel

An instructor lists their projects, creates one, archives and restores one, and duplicates
one into the next term — each through the same action the API exposes to anything else. A
duplicated project's courses arrive disabled, and the panel says so rather than leaving the
instructor to discover it when nothing routes.

#### WEB-8 A course is defined in the panel, not in a file

A course's title, its Discord role names, its categories and channels, its instructions and
its model settings are all editable in the panel, and saving writes them through the
platform's own action. Nothing about a course requires editing a file in this repository or
restarting a process, which is the whole point of the migration.

#### WEB-9 The panel shows what will route, and why a save was refused

A course screen shows the category and role names that decide which questions reach it, so
an instructor can see what a save will claim before making it. A save refused because those
names collide with another course names that course and its project, because that refusal is
about a record in the instructor's own organization and is theirs to resolve.

#### WEB-10 Chat renders Markdown, and renders it safely

Messages in the web chat render standard Markdown — headings, emphasis, lists, links, and
fenced code blocks with their formatting intact, which is what makes a programming course's
answers readable. The text being rendered is model output and student input, so raw HTML in
it is never passed through, links carry no script scheme, and nothing reaches the page
through an unsanitized HTML sink. A chat surface that renders assistant output as HTML is
the shortest path to a student's session, and WEB-6 exists to keep that path closed.


#### WEB-11 One styling system, not several

The panel is styled with Tailwind CSS and nothing else: no parallel stylesheet, no
component library with its own opinions, no hand-rolled utility classes competing with the
framework's. A second system is how a two-screen app becomes one that looks like two
applications, and the divergence is invisible until somebody sees two pages side by side.

#### WEB-12 One icon set, used to mean something

Icons come from Lucide React, and each recurring intent keeps the same icon everywhere it
appears — editing, deleting, disabling, adding, removing from a list. An icon never carries
meaning alone: every icon-only control has an accessible name, because an icon is a
reminder for people who already know what it does and nothing at all for a screen reader.

#### WEB-13 The panel works on the screen a person actually has

The layout is responsive from a phone to a desktop. Nothing requires horizontal scrolling
to reach a control, no table becomes unusable by narrowing, and the navigation collapses
rather than overflowing. Instructors do this work on a laptop and check it on a phone, and
a course that cannot be enabled from a phone is a course that waits until Monday.

#### WEB-14 A conventional application shell

A fixed header carries the main navigation — a menu control that opens it on narrow
screens, with a home control beside it — and a fixed footer carries the standard links and
the information a person expects to find there. Content lives between them and scrolls
independently. This is the shape people already know; a control panel is not the place to
teach somebody a new one.

#### WEB-15 A primary action looks different from a secondary one

Each screen makes plain which action it expects — one primary call to action, visually
distinct from the secondary ones — and destructive actions are distinguishable from both.
Archiving a term and deleting one must never look alike.

#### WEB-16 Forms say what they want and what went wrong

Every field has a visible label, related fields are grouped, and a refusal names the field
it concerns and appears next to it rather than only at the top. A form that reports "invalid
input" for a course with fourteen fields has told the instructor nothing.

#### WEB-19 A course's instructions are edited as revisions, and their history is visible

FILE-4 says each save of a course's instructions is a revision with an author and a time, so an
instructor can see what the assistant was told last week and restore it — and
`courseInstructions.save` and `.restore` exist and do exactly that. The panel calls neither: the
course form writes `instructions` as a plain field through `courses.save`, so every edit
overwrites the last with no revision, no author and nothing to restore. Editing instructions on a
live course is the operation FILE-4 was written to make safe, and it is the one the panel makes
unsafe. The instructions editor saves through the versioned action, shows who changed what and
when, and restores a previous revision — which is itself a new revision, because history that can
be rewritten is not history.

#### WEB-20 A course's join links are issued and copied from the panel

ENRL-3 and ENRL-4 give a course shareable join links that are revocable and optionally expiring,
and the actions to create and revoke them exist, but no screen ever offered either — so the one
way to admit a student who is not already carrying a Discord role does not exist in practice. The
course screen issues a join link, shows its full URL once at creation with a control that copies
it, and lists the links a course currently has with when each expires and whether it is revoked.
The secret is shown once and never again, because it is stored only as a hash and the panel cannot
recover what it did not keep. Revoking is behind a confirmation and says plainly what it does and
does not do: it stops the link admitting anyone new, and it un-enrols nobody who already redeemed
it.

#### WEB-21 A roster is imported from the panel, with its format stated on the screen

ROST-9 through ROST-12 parse an instructor's roster CSV, enrol each row and report what could not
be done, and `roster.import` enqueues that job — but no screen ever offered it, so the capability
was reachable only by dispatching an action by hand. The course screen takes a roster through a
large drop zone that also accepts a click, and states the file's required format on the screen
rather than in documentation the instructor does not have open: the five columns it reads, which
are required and which may be blank, and a worked example row. The screen shows the import's
progress while it runs and its report when it finishes, including every row that could not be
parsed with the line number it was on, so a spreadsheet can be corrected and re-uploaded. Re-
importing the same roster admits nobody twice.

#### WEB-23 A join link's expiry is chosen when it is issued

ENRL-3 gives a join link an optional expiry and `courseJoinLinks.create` accepts one, but no screen
offers it, so every link the panel issues never expires. WEB-20 requires the links list to show
"when each expires" — a column that can only ever read "No expiry", which is not information. A
link handed to a class at the start of term should be able to stop admitting people at the end of
it without an instructor having to remember to revoke it. The creation screen offers an expiry,
defaulting to none so the existing behaviour is what an instructor gets by not choosing, and the
list shows what was chosen.

#### WEB-22 A course's people are visible in the panel, and admission is reversible there

ENRL-2's enrolment relation decides who may ask a course, ENRL-6 ends an enrolment and ENRL-9
reinstates one — and no screen shows any of it. `enrolments.end` has existed as an action with no
surface, so removing a student has only ever been possible by dispatching an action by hand, and
the repo cannot even list the people an instructor would be choosing between: `listPeopleForCourse`
returns active enrolments only, so a person who was ended is invisible to every query the panel
could make. The course screen lists the people enrolled in that course and the ones whose enrolment
has ended, says how each was admitted — a join link, a roster row, or a Discord role — and lets an
instructor end an active enrolment or reinstate an ended one. Ending is behind a confirmation that
says what it does and does not do: it stops that person asking this course, and it deletes neither
their transcript nor the course's record of what was asked (ENRL-6).

#### WEB-24 The chat composer stays put, and the thread follows the conversation

The chat screen lays the thread and the composer out in ordinary flow: the thread has a minimum
height and no maximum, so it grows with the conversation and the page scrolls, carrying the message
box off the bottom of the window. A student partway through a long thread has to scroll back down
to type, and the `scrollIntoView` that runs when messages change moves the whole page rather than
the thread.

The composer holds a fixed position above the footer, always reachable without scrolling. The
thread occupies the main content area, scrolls within itself, and follows the conversation — moving
to the newest message when the student sends one and when a reply arrives. Following the
conversation means the newest message, not a jump that steals a reader's place: a student who has
scrolled up to re-read something is not yanked back down, and is told there is something new
instead. The page itself does not scroll horizontally at any width, and the composer never covers
the last message.

#### WEB-25 Redeeming a join link says it worked, and lands the student in the course

A student who follows an instructor's join link is enrolled correctly and then dropped on the panel's
home screen with nothing said. Nothing confirms the link worked, nothing names the course they just
joined, and the one thing they came to do — ask that course a question — is several clicks away
behind a course picker they have no reason to understand. `JoinLink.tsx` calls
`redeemCourseJoinLink(secret).then(onRedeemed)` and discards the result, so the course id the server
already resolved is thrown away in the browser.

Redemption confirms itself, names the course by title, and takes the student straight to the web
chat for that course with it already selected. A student who was already enrolled is told so plainly
rather than shown an error — redeeming twice is a thing people do with a link they were sent, and it
is not a failure. Confirmation is announced to a screen reader as well as shown, and it does not
depend on the student noticing something that disappears on its own.

The refusals ENRL-8 defines are untouched: a link that never existed, one that was revoked, and one
that expired stay identical to each other, and none of them is allowed to become a message that says
which it was.

#### WEB-18 A course's knowledge files are managed in the panel

FILE-1 says an instructor attaches a course's notes, syllabus and schedule in the panel, and the
action layer, the upload job and the provider round trip all exist — but no screen ever offered
it, so the capability was reachable only by dispatching an action by hand. The course screen lists
what a course is grounded in, takes an upload, shows each file as pending, ready or failed, and
detaches one behind a confirmation, because detaching reaches the provider and cannot be undone.
An instructor never sees a vector store id: the store is the platform's own bookkeeping, and
showing it would be the vendor-dashboard workflow FILE-1 exists to replace.

#### WEB-17 The panel is usable from the keyboard

Every control is reachable and operable by keyboard, focus is always visible, and the
contrast of text and controls meets WCAG AA. The panel is administrative software used
daily by people whose institutions require this, and retrofitting it costs more than
building it in.

#### WEB-26 A row's actions are collected into one menu

A list row carries several actions — archive, duplicate, rename for a project; disable for a
course — and rendering each as its own button turns a list into a wall of controls where the
row's own name is the least prominent thing in it. Every secondary action on a row lives in
a single per-row menu, opened from one control, leaving the row itself to show what the row
is and at most one action worth its own button. The menu is a real menu: reachable by
keyboard, closed by `Escape`, labelled with the row it acts on, so "Archive" in a list of
six projects is never ambiguous about which project it archives.

#### WEB-27 A project is created from beside its heading, and named in a modal

Creating a project is offered as one primary button beside the "Projects" heading — the same
position and the same treatment "New course" already has beside a project's heading — not as
a text field and a button occupying the top of the list. The name is asked for in a modal
when the button is pressed, so the list is not permanently carrying a form for something
done a few times a term.

#### WEB-28 A course row opens a chat for that course

A project's course list offers, on each row, a way straight into a chat session for that
course. Verifying that a course actually answers is the thing an instructor does immediately
after configuring one, and today it costs a tab change and a course re-selection to reach a
screen that was one click away.

#### WEB-29 The primary navigation is a drawer, not a header row

The primary navigation lives in a full-height panel opened by a hamburger control placed
left of the home control, at every screen width. It slides in from the leading edge when
opened and slides back out when closed rather than appearing and disappearing, so it is
visible where it came from and where it went. The header does not also repeat the
navigation: one place to find it, at every size, rather than two that must agree.

Sign-out is in that panel, with the navigation it belongs beside. The panel separates the
links every signed-in person has from those only an organization's administrators have, with
a visible divider between the two groups, so the shape of what this account can do is
legible without reading every label.

#### WEB-30 The header carries a profile control, and account settings is where organizations are seen and switched

The header's trailing edge carries a profile control, not a sentence naming the organization
being acted in. Activating it opens the account's own settings screen: who this account is,
the organizations it belongs to and the relationship it holds in each, and the other metadata
the platform holds about it.

That screen is also where the acting organization is chosen. TEN-7 requires the choice to be
between names a person recognizes, and WEB-3 required it to be visible — but a control that
renders as plain text whenever there is exactly one organization means an account that later
joins a second has no way to discover the choice exists. The organizations screen always
lists every organization this account can act in, marks the active one, and switches to
another when it is chosen — whether there is one of them or five.

The header states the acting organization by name, immediately right of the home control,
where the navigation row used to be: the answer to "where am I acting" is on screen at all
times and never requires opening a screen to get. When the account can act in more than one,
that name is itself the control that switches between them — a dropdown listing every
organization available to it — so switching stays one interaction from anywhere in the panel
and the account settings screen is the fuller view rather than the only way in. When there is
exactly one, the name is stated plainly, with no control to operate.

#### WEB-31 A course's websites are added and removed in the panel

FILE-6 makes websites part of a course's knowledge, and the course screen manages them the way it
already manages join links: a list of what the course is grounded in, one field and one button to add
a site, and a per-entry removal behind a confirmation, since removing one changes what the course
answers from. A site typed with a scheme or a trailing path is accepted and reduced to its domain
rather than refused, because pasting a URL from a browser's address bar is what an instructor will
actually do. A duplicate is reported as already present, not added twice.

#### WEB-32 Every screen in the panel has a canonical URL

The panel is a single page whose address never changes: every screen — a project, a course, a chat
with a course, account settings — is component state, so the address bar says `/` no matter where
somebody is. Nothing in the panel can be linked to, bookmarked, or reopened; a reload always lands
back on Projects, and "send me that course" is not a thing an instructor can do.

Every screen gets one canonical address, organization-scoped where the screen itself is:
`/o/<organizationId>/projects`, `/o/<organizationId>/projects/<projectId>`,
`/o/<organizationId>/projects/<projectId>/courses/<courseId>`, `/o/<organizationId>/chat` and
`/o/<organizationId>/chat/<courseId>`, and the same shape for transcripts, Discord, team, usage and
jobs. The account's own screens are not organization-scoped and do not pretend to be: `/account`.
Opening one of these addresses directly renders that screen, on that organization, without a detour
through Projects — and the organization in the address is what the panel acts in, so switching
organizations changes the address rather than silently re-pointing the screen the address names.

#### WEB-33 The admin console's screens are addressable too

ADMIN-4's console is reached at one address and everything inside it is state, exactly as the rest
of the panel was. Each of its screens gets its own address under the console's own prefix, so an
operator can link a colleague to the organization they are looking at rather than describing how to
click to it. The console keeps a prefix distinct from `apps/api`'s own `/admin` mount, as it already
does.

#### WEB-34 Back, forward, reload and a pasted link all agree

Navigation inside the panel pushes history entries, so the browser's own back and forward buttons
move between screens the way they do on any other site, and the screen they land on is the one the
address names. Reloading holds the current screen rather than resetting to Projects, and an address
pasted into a fresh tab opens the same screen it did for whoever copied it. One-time entry points —
a redeemed sign-in link, a completed OAuth callback — keep replacing their history entry rather than
pushing one, since they must not be reachable by pressing back. An address naming something this
account cannot see, or nothing at all, takes a signed-in account to its own home screen instead of a
dead end — WEB-67 replaces the not-found screen this requirement originally described for that case.
WEB-16's unsaved-changes guard still runs before any of it.

#### WEB-35 A course's settings are organised into tabs, not one long form

A course's settings screen is one continuous form that has grown to hold everything a course has:
routing roles, title and enable state, the model and its instructions, knowledge files and websites,
Discord categories and channels, the roster import, and everyone the course has ever enrolled. An
instructor looking for one of those scrolls past all of the others, and the Save button sits at the
bottom of the whole thing, far from most of what it saves.

The screen is divided into named tabs, each holding the settings that belong together: **General**
(title, enable/disable, join links), **AI** (model, prompt id, requests-per-day cap, instructions,
knowledge files, websites), **Discord** (admins and students roles, the server it is bound to, the
categories and channels to create, and the control that creates them), **Roster** (the roster
import, and the channels it creates) and **People** (everyone the course has ever enrolled). A tab
is part of the course's own address (WEB-32), so a tab can be linked to and survives a reload; a
course that does not exist yet offers only the tabs whose contents it can have. Editing on one tab
and switching to another does not lose the edit, the unsaved-changes guard (WEB-16) still runs on
leaving the screen, and a save refused for a field on another tab shows that tab rather than
leaving the refusal pointing at something nobody can see.

#### WEB-36 A person in a course links to their transcript

A course's People tab lists everyone it has ever enrolled, active and ended alike, but a name there
is inert text. Reading what one of those people actually asked means going to Transcripts and
re-choosing the project, the course and the person from three separate pickers — for somebody whose
name is already on screen.

Every name in both lists links to that person's transcript for the course being looked at. The link
carries the course and the person in its address, so it can be sent to a colleague, and the
transcript screen opens with that course and that person already chosen and their conversation
already read, rather than with empty pickers. An ended enrolment links the same way as an active
one: ending an enrolment never deleted the transcript (ENRL-6), and reading it is exactly what an
instructor needs after somebody leaves.

#### ROST-13 A course no longer carries a file prefix

Every course carries a short `file_prefix` — `wd`, `py` — and the panel asks an instructor to type
one. It exists for the era this platform replaced: rosters and questionnaires were CSV files a person
dropped into `results/` by hand, and the prefix was the only thing that said which file belonged to
which course. A course now has its own upload area and its own imports, and the platform tracks what
belongs to it; nothing in the platform reads the prefix for any purpose. It is a required field that
asks an instructor to solve a problem the product already solved.

A course no longer has a file prefix: the field goes from the panel, from what a course can be saved
with, and from the stored record, and duplicating a project no longer copies one. The legacy import
still accepts a legacy config that names a prefix — those files exist and must keep importing — it
simply no longer carries the value forward. The Python scripts of the pre-platform workflow keep
reading their own config as they always have; they are not what this requirement is about.
#### WEB-37 One control per flag: the course editor's Enabled checkbox

The course editor's General tab offered two controls for one flag. An `Enabled` checkbox, which was
a pending edit that only took effect on the next save, sat beside an `Enable`/`Disable` button that
dispatched `courses.enable`/`courses.disable` the moment it was clicked. The two disagreed whenever
the checkbox held an unsaved edit, and keeping the button honest about that took a whole second
piece of state tracking what the server had last confirmed — a course that had never been enabled
could otherwise show a ticked checkbox beside a button offering to disable it.

The editor keeps the checkbox and loses the button. Whether a course is enabled becomes an ordinary
field of the form, saved by the one Save button along with the title, the roles and everything else:
untick it, save, and the course stops answering. The place to switch a course on or off without
opening the editor is each course's own kebab menu on the project page, which is already where
somebody shutting a misbehaving course off is looking.

Disabling from the editor is deliberately unconfirmed, while the kebab menu keeps the warning
WEB-15 gives it — "students stop being answered here until it is enabled again." That is not a
contradiction: the checkbox is a pending edit a person reviews and then commits with an explicit
save, so the save *is* the confirmation, and a tick made by accident is undone by unticking it rather
than by an undo. The kebab menu acts immediately on a live course, with no review step between the
click and the students, which is exactly the case a confirmation exists for.

#### WEB-38 Leaving a settings tab with unsaved changes asks first

The five settings tabs (WEB-35) share one form and one Save button, so an edit made on one tab is
never lost by looking at another. It is still how an edit gets abandoned: change something on
General, wander off to People to check a name, and the change is left behind unsaved with nothing
on screen saying so.

Leaving a tab with unsaved settings asks first, and offers three answers rather than the usual two:
save the changes and carry on to the tab that was clicked, discard them and carry on, or stay on
this tab with the edit intact. Cancel and `Escape` both mean stay.

A save the server refuses lands wherever the refusal can actually be read, and never as a consequence
of the click. A refusal naming a field goes to that field's own tab, so the inline message is in front
of them (WEB-16) — sometimes the tab they were already on, sometimes, where two fields share a tab,
the very tab they had clicked — and a refusal naming no field this form renders leaves them exactly
where they were. Either way the edit is still unsaved and still theirs, and the prompt itself never
carries them onward. Carrying on to the requested tab regardless would leave the message somewhere
nobody is looking.

An unsaved edit to a course's instructions counts as unsaved settings too, even though that section
keeps its own text and its own save. Saving it is its own request, so a save accepted there and then
refused for the form leaves the instructions written: the refusal says so, since a later discard
cannot take back what is already stored.

Neither half is ever sent twice. While a save is in flight — the form's own, or one this prompt
started — a tab click is ignored rather than opening a second prompt against a record that has not
come back yet, and the save control is unavailable for all of it, including the stretch where the
prompt is saving the instructions half.

Two moves deliberately pass straight through without asking. A refused save that switches tabs by
itself, to show a field-level error on the tab that field lives on (WEB-16), must not stop to ask
about the very edit it is reporting on. A browser Back or Forward between tabs is a navigation the
panel already handles on its own terms (WEB-34), and nothing is lost by it, since every tab stays
mounted.

This asks the modal layer for something a two-button confirm cannot express: "discard" and "stay
here" are different answers, and folding them together loses the edit for the people who meant the
other one. The shared modal grows a three-way choice, one more mode of the single dialog component
this panel already uses rather than a second dialog implementation.

#### WEB-40 Three maintainer-reported corrections to the course settings screen

The Categories fieldset removed a category or a channel with a `RemoveFromListIcon` plus visible
"Remove category"/"Remove channel" text — the only remove controls in this panel still spelling
themselves out rather than using the same icon-only `DeleteIcon` treatment `CourseAttachments.tsx`
already gives a detach button. A channel row's name input carried `textInputClasses`'s own `w-full`,
so on any width it claimed the whole row and pushed the "Admins only" checkbox and the remove button
onto a line of their own, even though the row's own layout (`flex flex-wrap items-center gap-2`) was
built to hold all three. And the AI tab's History section rendered its full revision list, and the
confirmation-gated restore control for each entry, unconditionally — a course with any history at all
showed it whether or not anyone asked to see it.

All three are now: the category and channel remove controls are icon-only, `aria-label` retained, no
visible label text; the channel-name input takes only the row's own leftover space (`flex-1` plus
`min-w-0`), so the checkbox and the remove button stay beside it rather than wrapping below; and
History is collapsed by default behind a real button carrying `aria-expanded`/`aria-controls`
(WEB-17), labelled with how many revisions there are once that count is known, expanding to the same
list, restore control and confirmation as before.

#### WEB-41 Navigation targets are real links, and a nav control shows a pointer cursor

Every place the panel names a destination a person might reasonably want to open in a new tab — an
organization's name on `/account` and in the fixed header — renders a real anchor with a real `href`
(built the same way every other address in this app is built, never a hand-concatenated string), not a
`<button onClick={...}>`. An ordinary click still navigates client-side, with no full-page reload; a
modified click (cmd/ctrl, shift, alt) or a non-primary mouse button (middle-click) falls through to the
browser untouched, so "open in a new tab" and "copy link" both work the way they do for any other link on
the web. Every button-based navigation control in the panel shows a pointer cursor on hover, fixed once as
a base-layer rule rather than a `cursor-pointer` utility repeated at each call site; a disabled control
keeps its `cursor: not-allowed` treatment.

#### ROST-14 Two students whose emails share a local part both get a channel

A per-student channel is named after the local part of the student's email address (ROST-3), which
means two students on the same roster can claim the same name: `ada@school.edu` and `ada@gmail.com`
both slug to `ada`. Today the second is refused a channel entirely and reported, on the grounds that
sharing one channel between two students is worse than having none — but the student left without a
channel is a real person who cannot be answered privately, and the instructor's only remedy is to go
and edit somebody's email address.

Every row gets a channel, and the name it gets depends only on the addresses the roster contains —
never on where the row happened to sit in the file. Two rows never receive the same name: distinct
addresses produce distinct names, and only a letter-case difference in one address counts as the same
student. What a name does *not* promise is permanence across imports: a second `ada` joining the class
disambiguates the first, and until a student's channel is remembered rather than re-derived (ROST-17),
that is a name the next import will look for and not find. A numbered suffix assigned in row order would be
stable only for a roster that never changes: add a student ahead of a colliding pair, or export the
same class in a different order, and `ada-2` and `ada-3` swap owners, so the next import hands each
student the other's channel. Instead, a slug claimed by more than one row disambiguates on the part
of the address that actually differs — the domain. `ada@school.edu` and `ada@gmail.com` become
`ada-school` and `ada-gmail`; where the first domain label is shared too, enough of the remaining
domain is added to tell them apart. The result depends only on the two addresses, so any ordering of
any roster containing them produces the same two names.

A row whose slug nothing else claims keeps the bare local part, as it always has. The import's report
says which rows were disambiguated and what they were named, so an instructor can still correct the
underlying address if they would rather. A disambiguated name is matched, created and permissioned
exactly like any other channel.

#### ROST-15 An import creates the student categories it needs

Per-student channels are placed into the numbered `… STUDENTS <n>` categories a course declares, and
only into ones that already exist in the Discord server: an import that runs before those categories
have been scaffolded creates no channels at all and reports every student as unplaced. A roster
larger than the categories that happen to exist is refused the same way, one student at a time,
because Discord allows only fifty channels in a category.

An import creates the student categories it needs. The panel offers this when importing a roster,
turned on by default, alongside the base name to use — defaulting to the course's own title followed
by ` - STUDENTS`. With it on, the import works out how many categories the roster requires at fifty
channels each, counts what already exists, and creates the rest, numbered in sequence from the base
name — `<base name> <n>`, so `Python - STUDENTS 01`, `Python - STUDENTS 02`, matching the naming
convention ROST-11 already discovers categories by. Existing categories are used before new
ones are made, and a category is never created to hold students who are already placed. With it off,
the import behaves exactly as it does today, reporting what it could not place rather than creating
anything.

A category that already exists under the name being created is never duplicated. The existing one is
used, and its permissions are checked against what the course asks for and repaired where they differ,
rather than left as whatever a person set by hand. Matching is by the same case- and separator-tolerant
comparison the import already uses to discover student categories, so a category an earlier run created
is recognised by a later one.

#### SRV-10 Scaffolding creates the roles a course names, if they are missing

A course names an admins role and a students role, and both scaffolding and roster import resolve
those names against the roles that exist in the Discord server. A name that matches nothing is
skipped: channels are still created, but the permission overwrites that would have granted the
admins role access, and denied the students role, are simply absent — so a course whose roles were
never created by hand produces channels whose permissions do not say what the instructor asked for,
and nothing in the product creates the roles for them.

A role a course names and the server lacks is created rather than skipped. Both roles are created
without any Discord permissions of their own — they exist to be named in channel overwrites, not to
grant server-wide powers — and a role that already exists is used as it is, never modified. What was
created is reported alongside everything else the run did.

#### ROST-16 A student's channel is private to them, their instructors, and nobody else

A per-student channel exists so one student can ask questions nobody else can read. Its permissions
have to say exactly that, and today nothing verifies end to end that they do — the overwrites are
built correctly in code, but no test drives a real import against a real server and reads back what
the channel actually permits.

A channel created by a roster import denies `@everyone`, grants the course's admins role, grants the
individual student, and does not grant the course's students role — so a student reaches their own
channel and no other student's, while every instructor reaches all of them. A row whose Discord
handle could not be resolved still gets a channel with the admin grant, reported as such, rather than
a channel that quietly grants nobody. This holds for a channel created fresh, for one an earlier
import already created, and for a suffixed name (ROST-14).

A channel is never handed to a student it does not belong to. Before an existing channel is adopted
for somebody — granted to them, or reported as already theirs — the platform checks that it is not
already somebody else's: a channel remembered as another person's (ROST-17), or one whose permissions
already grant an individual who is *another student on this roster*, belongs to that other student and
must never be granted to a second one. The test is deliberately that narrow. A member grant the
platform cannot account for — a teaching assistant an instructor added by hand — is not evidence the
channel belongs to somebody else, and must not evict the student whose channel it is. Nor may a row
whose own Discord handle failed to resolve be refused its own existing channel: nothing about that
row identifies a rival owner, so it keeps what it has. Until ROST-17 remembers ownership outright,
this check is a floor and not a proof, and the cases it cannot see are the reason ROST-17 exists. Names can legitimately drift — a student leaves and frees a bare
name, an address is corrected, a second `ada` joins and disambiguates the first (ROST-14) — and a
name-based match alone would then walk one student straight into another's private channel and their
transcript. Where a match is refused for this reason the import creates the student their own channel
and reports the refusal, rather than granting or silently skipping.

A channel that already exists under the name being created, and passes that ownership check, is never
duplicated. The existing one is used and its permissions are verified against the four rules above,
repaired where they fall short —
a student who could not be resolved on an earlier run and can be now is granted their own channel, an
absent admins grant or `@everyone` deny is restored — and reported as repaired rather than as created.
Verification never removes an overwrite the platform did not put there: an instructor who granted a
teaching assistant access to one student's channel keeps that grant.

#### ROST-17 A student's channel is remembered, not re-derived

An import finds a student's existing channel by recomputing the name it would create and looking for
that name in the server. This works only while the name a student's address produces never changes —
and it can change for reasons outside anybody's control: a second student with the same email local
part joins the class, so the first student's bare `ada` becomes the disambiguated `ada-school`
(ROST-14); an instructor renames a channel by hand; a roster is exported with a corrected address.
Each of those makes the next import look for a name nothing has, and create a second channel for a
student who already has one — in whichever student category has room, so the duplicate need not even
sit beside the original.

The platform remembers which Discord channel belongs to which person in which course, recorded when
the channel is created and read back on every later import. A student who already has a channel is
never given another, whatever their channel is called now, whatever their row's position, and
whichever category it lives in. An import that finds a remembered channel verifies its permissions
(ROST-16) and reports it as already present, rather than creating anything.

A channel created before this record existed is adopted the first time an import matches it by name —
but only if it is not already remembered as another person's, and only if its permissions do not
already grant a different individual student (ROST-16). Adoption is how a course scaffolded by an
earlier version avoids acquiring duplicates; it must never become how one student inherits another's
conversations. A remembered channel that has since been deleted from the server is recognised as gone
and recreated, rather than leaving the student with no channel and the platform insisting they have
one.

#### SRV-11 Two courses cannot claim the same Discord role under different spellings

A course's admins and students role names are compared against each other under Discord's own
case- and whitespace-insensitive matching, so one course can no longer name `Staff` and `staff` and
have both resolve to a single role (SRV-10). The comparison that keeps two *different* courses from
claiming the same role is still exact. So course A naming `Staff` as its admins role and course B
naming `staff` as its students role are both accepted, in one organization and one Discord server —
and at scaffold time both resolve to the same role, granting course B's students every one of course
A's admins-only channels. It is the same privilege escalation SRV-10 closes, split across two courses
instead of hidden inside one.

Two courses in the same organization and server cannot claim the same role name under any spelling
that Discord would treat as one role. A pair already stored that way keeps working and can still be
edited, the same grandfathering SRV-10's own check applies, and the refusal names the other course
and the role, so an instructor knows which two things collide.

#### WEB-42 The projects page shows each project's courses

The organization's main page (`/o/:organizationId/projects`) lists each project's own courses beneath
it, indented to show the hierarchy through real nested markup, not padding alone. Each course row offers
the same controls it has on the project's own page (`/o/:organizationId/projects/:projectId`): the title
opens the course editor, **Chat** opens a chat session for it, and its kebab offers **Export** and
**Disable**/Enable — the one row implementation shared between both pages, not a second one grown here.
`courses.list` is fetched per project, in parallel, since it takes one project at a time; one project's
failed fetch renders that failure without blanking the others, and a project with no courses shows the
same empty state its own page already uses.

#### WEB-43 "Save course" reflects whether there is anything to save

The course editor's **Save course** button (WEB-8) is enabled whenever there is unsaved work — either
half of the shared `isDirty` (WEB-16/WEB-19: the form itself, or an edit on the Instructions tab) — and
disabled otherwise, including immediately after a save lands and the form once again agrees with the
server. Progress and confirmation are shown beside the button, not inside its label: `Save course` is
what the button says in every state, and a `Saving…` status appears next to it while a save (the
button's own, or the tab prompt's own "Save changes," which is a save too) is in flight. Once a save
succeeds, `Saved` appears beside the button and then clears itself, on a short timer or immediately if
the form is edited again first — whichever comes first, since a `Saved` message beside a form someone
has since changed would be a lie. `Saved` never appears after a refusal, and never alongside the
half-saved notice (WEB-38): a save that did not fully land does not also claim it did.

#### WEB-44 A sign-in destination that names an unreachable organization falls back, rather than showing Not found

A reported bug: signing in landed on `/o/<organizationId>/projects` and rendered the not-found screen,
for an organization id the reporter believed did not exist. The actual cause is a sign-in redemption
navigating to the destination carried on its token before the account's own memberships and connected
identities are known — a stale or captured destination then names an organization the account cannot
reach, and WEB-32's own no-leak check (correct for a genuinely mistyped address) answers with the
not-found screen for a delivery this app made itself.

A sign-in destination naming an organization the account cannot reach now resolves to the account's own
default organization instead — the same address `resolveHomeRoute` already picks for `/` — checked once
the session is actually known, not before. A destination the account can reach still lands on exactly
that address, unchanged. WEB-67 later extended the same fallback to every arrival, not only a sign-in's
own delivery, so the scope limit this requirement originally drew — that typing such an address still
showed the not-found screen — no longer holds; the no-leak guarantee it protected does, because the
fallback discloses no more than the not-found screen it replaces.

#### WEB-45 Skeleton loaders for the panel's dynamic content

Every place the panel waits on an async read showed the same plain `Loading…` text. A skeleton
that pulses in the loaded content's own rough shape — a card-per-row list, a form's fields, or a
whole-screen gate before anything about the destination is known — reads better than a line of
grey text, and is the conventional way to do this: Tailwind's own `animate-pulse` utility, already
in this app's one styling system (WEB-11), needs no new dependency.

A purely visual skeleton says nothing to a screen reader, which the `role="status"` paragraph it
replaces did — so every skeleton pairs its decorative shapes (`aria-hidden="true"`) with a
visually-hidden `role="status"` element still announcing the same "Loading…" text. A screen whose
own error guard already refused to show the old placeholder alongside a refusal (a past bug on the
admin console) keeps refusing to show a skeleton there either — a skeleton is never an error state
wearing a different shape. `prefers-reduced-motion: reduce` suppresses the pulse everywhere it
appears, once, in the stylesheet's own global rules.

#### WEB-46 The course form's copy, field order, and optional Discord roles

Three maintainer-reported corrections to the course form's own copy: the Enabled checkbox's
description now reads "Students in this course will not be able to chat with the bot unless it is
enabled here"; the self-enrolment checkbox's description now reads "Students who message the bot
will be added to the course roster"; and the answer-unenrolled checkbox's description now reads
"Respond to messages from unenrolled students." Only the description text changed — every label,
`aria-label`, field name and behaviour is unchanged.

The course's Title field now leads the new-course form, above the Admins role and Students role
fields — a course is named before it is told what it routes on.

The Admins role and Students role fields are now optional (PROJ-7 describes what an absent role
means to routing and collision checking); the form marks both optional the same way it already
marks `Max requests per day` optional, and an instructor clearing either field saves successfully,
storing `null` rather than an empty string.

#### WEB-47 An MCP tab tells a person how to reach their courses from ChatGPT or Claude

Beside Chat, a tab named MCP explains, in plain language, what connecting an AI chat app (ChatGPT,
Claude, or another connector-capable client) grants: the client acts as the connected account, asks
a course's assistant the same questions a student could ask on the web or in Discord, and reaches
only the courses that account could already reach — connecting itself grants nothing new. It then
gives the connector URL, a copy control, and one setup step per client — since MCP-7, that step ends
at the client's own sign-in and consent screen, with no token to copy or paste. The same accounts who
can reach Chat can reach this tab — a membership, or a person connected to the organization with no
membership at all (LINK-10) — since a connected-only person is exactly who most needs an
out-of-browser way to reach their course's assistant. It is reachable at its own address, the same
discipline every other tab in this panel already holds itself to (WEB-32/WEB-34): linkable,
bookmarkable, and selected from the address on load.

The connector URL is never a literal domain, and never guessed from another setting that does not
actually prove the MCP server is exposed — it renders only once a deployment's own configuration
names it explicitly (matching the server's own `PUBLIC_MCP_URL`, MCP-7), so a fork or a second
deployment shows its own URL rather than this project's, or says plainly that none is configured.
The tab also links to the session-token flow MCP-7 kept alongside OAuth (`pages/Connect.tsx`), as a
clearly-labelled fallback for a client that cannot open a sign-in redirect — that flow was already
real and working, but reachable only by typing its address; this tab is what makes it findable.

### 35. Course Portability

#### PORT-1 A course exports to a single portable file

A course's configuration is trapped in the database that holds it. It can be copied inside its own
organization when its whole project is duplicated (PROJ-4), and it can be imported from the legacy
YAML (MIG-2), which reads a file format nothing writes. There is no way to hand one course to a
colleague, move it to another organization, or keep its shape in version control beside the materials
it teaches.

A course exports to one text file: its title, the admins and students role names, the answering
settings (model, instructions, conversation scope, daily request limit), the Discord categories and
channels in their declared order with their recorded permissions (PORT-9), and the course's websites. The file is YAML and carries a format
version as its first field. It is written from the same nested shape the course repository already
reads and writes, so a course exported and re-imported unchanged produces the course it came from
rather than an approximation of it.

#### PORT-2 An export carries configuration, never people

An export file is a configuration document and must be safe to email, commit, or attach to a support
ticket. It therefore carries nothing about a person: no roster, no enrolment, no conversation, no
transcript, no join link, no member of the organization that produced it, and no private channel
(SRV-16), whose name can identify the people in it. The same rule excludes
the organization's own audit and cost records.

This is not a filter applied on the way out (private channels aside); the exporter reads only the course's own
configuration.
A future column holding anything about a person is excluded by that boundary rather than by being
remembered.

#### PORT-3 An export names what it could not carry

Three of a course's settings are references to state living outside the platform or outside the
organization: its OpenAI vector store and stored prompt, its knowledge-file attachments, and the
Discord server it routes in. None of them survives a move to another organization — the vector store
and prompt belong to the exporting account's provider, the attachments are uploaded objects this
platform has no business re-uploading on a course's behalf (the reasoning PROJ-4 already applies to
duplication), and a server binding names a row the destination organization does not have.

The export records that each of these existed without pretending to carry it: it states which of the
three the course had, and how many attachments, without the identifiers. It also states how many private
channels were left out (SRV-16), never their names, when there were any, and gives PORT-9's counts. An import surfaces that list
as work still to do, so a course arriving without its knowledge files says so on the screen rather
than answering students from an empty vector store.

#### PORT-4 A course is imported into a project the caller chooses

An import reads a PORT-1 file and writes the course through the same repository the control panel
writes through, as MIG-2's importer does — an imported course obeys PROJ-3's collision rules and
TEN-2's scoping exactly as a course created by hand. The destination project is named by the caller,
in an organization the caller is allowed to write to. Nothing in the file chooses the destination:
the ids it came from are not read and new ones are generated, so a file exported from one
organization is not privileged over a file typed by hand.

#### PORT-5 An imported course's title never collides with one already there

Importing a course into a project that already has a course of that title is the ordinary case, not
an error — it is how an instructor keeps a copy beside the original. A title already used by another
course in the destination project is given the lowest numeric suffix that is free: `Intro to CS`
imported beside itself becomes `Intro to CS 2`, and again `Intro to CS 3`. The suffix counts what is
in the project, so a gap left by a deleted or renamed course is filled rather than skipped, and the
import reports the title it actually used.

Only the title is adjusted. Role and category names are carried verbatim, which PROJ-3 permits
because an imported course arrives disabled (PORT-6) — inventing new role names would produce a
course that routes nothing and matches no role in the server.

#### PORT-6 An imported course arrives disabled

Every imported course is created disabled, whatever the file says its source was, for the reason
PROJ-4's duplicate is: an import into the organization it came from carries the same category and
role names as the original, which is the collision PROJ-3 exists to refuse. Arriving disabled means
an import can never leave an organization in a state a save would have been refused for, and the
import says so rather than leaving an instructor to discover it when nothing routes.

#### PORT-7 An import is reported, not assumed

An import reports the course it created, the title it was given (PORT-5), that it is disabled
(PORT-6), and what could not be carried (PORT-3). For a course using Discord it says to rename the categories
before syncing if it will use the same server as the original, since a sync matches categories by name. A file that does not parse, does not match the
format, or carries a version this build does not read is refused whole — before anything is written —
naming what was wrong with it rather than half-importing. A refusal the repository raises, such as a
PROJ-3 collision, is reported the way `courses.save` already reports one.

#### PORT-8 Export and import are actions like any other

Both run through the action layer with a policy, as PROJ-5 requires of everything the panel does, so
a caller cannot export a course they would not have been allowed to open, and the audit index covers
an export the same way it covers a write. An export's contents are the organization's configuration;
reading it is a read of that organization.

#### PORT-9 A course file carries channel permissions

A category or channel in the file may have `permissions`: allow and deny lists of permission names for
`everyone`, `admins` and `students` (SRV-18), written only when some are recorded. A file without them is as
before, and older files still import. The export states, as counts only and only above zero, the permissions of
other roles and of individual people that were left out, the permissions dropped, and, for a course using
Discord, the categories and channels never recorded, which a sync followed by a new export would fill. The
export also returns that last count beside the file, and the panel says so after the download.

A file is hand-editable and untrusted. An import refuses an unknown subject or permission name, saying which,
and applies SRV-18's limits again, counting what it drops; applying them to Discord checks once more. The import
report gives each count in a sentence, including how many categories and channels would be visible to everyone
in the server.

#### WEB-39 A course is exported and imported from the panel

A course's settings offer **Export**, downloading the PORT-1 file named after the course. A project's
row menu (WEB-26) offers **Import**, which opens a modal holding one large drop zone: a file can be
dropped onto it or the zone can be clicked to choose one. The modal names the project being imported
into and says that imported courses arrive disabled before the import runs, not after. On success it
shows the PORT-7 report — the title the course was given, and anything the file could not carry — and
the course appears in that project's list. A refused file leaves the modal open with the reason.

### 36. Course Administration Through an Assistant

#### ACT-7 A course's settings change without replacing its structure

Changing what a course *is* — its title, whether it is enabled, its Discord role names, whether
students may enrol themselves, whether it answers people who are not enrolled, and its model,
daily cap and conversation scope — is its own action, separate from the one that writes its
categories and channels. `courses.save` replaces a course's whole structure on every call, so a
caller that wants to flip one switch has to read the course first and resupply every category and
channel it already had; a caller that resupplies a stale or partial list silently destroys the
rest. That is a trap for a person and a certainty for an assistant, which has no reason to know
the whole record exists.

An omitted field keeps whatever is stored, and an explicit `null` clears one — the same
"absent is not empty" distinction `courses.save` already draws. The action touches no category
and no channel, ever, so it is not destructive and needs no confirmation. `courses.save` keeps
its existing meaning for the panel's whole-form save.

#### SRV-12 A course's Discord structure is edited one piece at a time

A category is added, a channel is added to one, a channel's name or its admins-only flag is
changed, and a category or channel is removed — each on its own, naming the one thing it acts on,
without restating the rest of the course. Only removal discards anything, so only removal is
destructive; the rest are ordinary writes. Removing a category removes the channels declared
inside it, and says how many, because a caller that meant to remove one channel must not discover
it removed six.

Editing the declaration is not the same operation as changing Discord: nothing here creates,
renames or deletes anything in a live server. SRV-6's scaffold remains the one thing that does,
except for the explicit deletions of SRV-13 (a named category or channel) and SRV-15 (a deleted course's
categories), and SRV-8's "scaffolding never deletes" is unchanged — a channel dropped from the declaration is
reported by the next scaffold, never removed from the server.

#### ENRL-17 A join link's expiry is chosen from named durations

An expiry is picked from a small set of durations — never, a day, a week, a month, a term — rather
than supplied as an absolute timestamp, and the chosen duration is resolved against the clock at
the moment the link is issued. A caller thinking in weeks should not have to do date arithmetic to
be refused for a value that fell into the past between choosing it and sending it.

The set of durations is defined once, in the shared schema package, and both the panel and the
action read it from there; the panel stops computing timestamps of its own. An absolute
`expiresAt` is still accepted for a caller that genuinely has one, but supplying both it and a
named duration in the same call is refused rather than silently resolved in favour of either.

#### MCP-9 An assistant lists the courses its account administers

An assistant asks which courses the connected account administers and is told, across every
organization that account can reach — the organization, the project and the course for each, with
the ids every other tool needs. Every other tool on the surface acts within one organization named
in the call (MCP-3), so without this an assistant has no way to learn an organization id at all
and must be handed one by the person it is helping.

Authority comes from the account's own membership in each organization, checked per organization
at call time — the same rule the panel enforces, not a weaker one. An account with no
administrative membership anywhere is told exactly that, and never that the organizations it
cannot reach exist. This is the administrative counterpart to MCP-8's account-wide list of courses
a person may *ask* in, and the two are separate: being enrolled in a course is not authority to
configure it.

#### MCP-10 An assistant can create a course's Discord structure

The scaffold SRV-6 already performs on request is reachable from an assistant, enqueued as the same
job the panel's own button enqueues (JOB-1) and reported by the job id it returns. Because the run
acts on a live Discord server rather than on this platform's own records, the confirmation a
destructive tool must raise (MCP-4) is raised for it too, naming the course and the server it is
about to build in — a scaffold creates nothing twice (SRV-7) and deletes nothing (SRV-8), but it is
still the one tool here whose effects are visible to every member of a server the moment it runs.

#### MCP-11 Connecting an assistant uses the same sign-in as everything else

The sign-in a person meets when they connect an assistant is the panel's own sign-in, not a second
one. It shows the app's logo, name and one-line description at the top, offers the same two ways in
— Google, and an emailed link — behind the same agreement to the published documents, and differs
only in the sentence explaining why it is being asked for: this visitor arrived from an assistant
asking to connect, and the page says so.

The agreement checkbox gates both ways in, and the Google control is *shown* while it is ungated
rather than replaced by an explanation of its absence: a disabled Google button that the checkbox
enables reads as a precondition, where a missing button reads as a fault. Every other sign-in
surface in the panel — the home page, a join link, an invitation, a signed-out deep link — shows the
same header and the same controls, so there is one sign-in to maintain and one for a person to learn.

#### MCP-12 A connection survives the time an email takes to arrive

Connecting an assistant sends a sign-in link by email, and email is not instant. A connection
request must therefore stay live long enough for a message to be queued, delivered, noticed and
opened — not merely long enough for someone already sitting at the browser to click through. A
request that expired while its own email was still in flight is the platform's fault, not the
person's, and it must not happen for any ordinary delivery delay.

When a request genuinely has expired, the page saying so is a page of this app like any other — the
same logo, name and layout as every other screen, readable on a phone — and it offers a way forward
rather than only an apology: the person is told to start the connection again from their assistant,
and a sign-in link that expired on its own can be asked for again without leaving the page.

#### WEB-48 The panel is readable on a phone without pinching

Every page this platform serves declares a mobile viewport and lays out at a phone's width. Nothing
a person taps zooms the page in on its own — a form field is never small enough for a mobile browser
to decide it must magnify the page to make it usable — and nothing scrolls sideways. Pages the panel
does not render itself, including any page served directly by the API, are held to the same standard
rather than exempted for being small.

### 37. Landing After Connecting

#### LINK-11 A confirmed Discord connection lands on a confirmation, not the connect form

A person who followed the bot's invitation from Discord and confirmed the connection is told plainly
that their Discord account is connected and that they can go back and message the bot in Discord
now. That page is not the connect form they arrived on: it does not ask them for an assistant token,
and it does not re-offer the Discord connection they have just made. It offers the two places worth
going next — the panel's own chat, and the page that explains connecting ChatGPT, Claude or another
assistant — as links they can follow or ignore.

The connect form itself is unchanged and stays reachable at its own address, since the MCP page links
to it for anyone who cannot use a sign-in redirect and has to paste a token by hand.

#### WEB-49 Every signed-in page carries the panel's own header

Once a person is signed in, every page the panel renders carries the same header and footer the rest
of the panel does — the hamburger that opens the navigation drawer on the leading edge, the profile
control on the trailing edge — including the pages that stand outside the organization-scoped shell:
connecting an account, the confirmation that follows it, redeeming a course join link, accepting a
membership invitation, authorizing an assistant, and the not-found page. A signed-in person is never
stranded on a page with no way to reach the rest of the panel.

Pages a signed-out visitor sees are unaffected: there is no account to offer navigation for, and they
keep the sign-in header they already show.

### 38. Deleting Projects and Courses

#### PROJ-8 A course can be deleted, and deleting it names what goes with it

Archiving (PROJ-2) and disabling are reversible and remove nothing; a course created by mistake, or a
test course nobody needs, can still never be got rid of. Deleting a course is the separate,
deliberate operation that does. It removes the course and everything that exists only because of
it — its categories and channels, instructions and their revisions, knowledge files (the stored
bytes as well as the rows), websites, join links, enrolments and self-enrolment intents, remembered
roster channels, and its conversations and their messages, transcripts included — in one
transaction, so a failure part-way deletes nothing.

Before anything is removed, the same action layer reports what the delete would remove as counts a
person recognises (conversations, messages, enrolments, knowledge files), the way ADMIN-5's tenant
deletion does. Spending already incurred is not undone: cost ledger entries survive the course they
were charged to, so deleting a course never lowers an organization's recorded spend against its cap.
Nothing in Discord is touched unless the person deleting asks for it (SRV-15) — SRV-8's "scaffolding never
deletes" still holds.
Each deletion is recorded with the course's name, who deleted it, when, and the counts removed.
Deletion requires the same access as disabling a course.

#### PROJ-9 A project can be deleted, taking its courses with it

Deleting a project deletes every course in it exactly as PROJ-8 describes, then the project itself,
in one transaction. The preview totals the same counts across its courses and names how many courses
will go. An archived project can be deleted as readily as a live one. It is recorded the same way a
course deletion is, and requires the same access as archiving the project.

#### WEB-50 Delete is offered from a row's menu, and confirmed in a modal that says what is lost

A project's row menu and a course's row menu (WEB-26) each offer **Delete**, styled as destructive and
placed last. Choosing it fetches the preview and opens a modal that states plainly that the deletion
is permanent and cannot be undone, lists what will be removed with its counts — for a project, the
number of courses as well — says that Discord channels and roles are left untouched (for a course, unless
WEB-85's deletion from Discord was chosen), and asks the
person to type the project's or course's name before the destructive button is enabled. Cancelling
or `Escape` deletes nothing. Once it succeeds the row disappears from the list; a failure is reported
the way the API reported it (WEB-5) and the row stays.

### 39. Category Name Matching

#### BOT-13 A category routes its course regardless of case and whitespace

When a message is routed by its Discord category (BOT-2), the category's name is compared with each
course's configured category names ignoring letter case and every whitespace character — leading,
trailing and inside the name. A course configured with `Web Design` therefore answers messages in a
category named `web design`, `WEB  DESIGN`, ` Web Design ` or `WebDesign`. Nothing else is loosened:
punctuation, symbols and letters still have to match, and two courses whose names compare equal this
way are still reported as ambiguous rather than one being chosen quietly (CORE-2).

#### PROJ-10 Category names are unique under the same comparison routing uses

PROJ-3's refusal to save a category name that collides with another enabled course in the same
server, and its refusal of a course that lists the same category twice, compare names exactly as
BOT-13 routes them — ignoring case and all whitespace. A save naming `Web Design` is refused when
another course in that server already uses `webdesign`, and the refusal names the other course and
project and shows both spellings, saying they count as the same category. Every path that adds or
renames a category — the course editor, the category actions and the MCP tools — applies the same
check. Server scaffolding recognises an existing Discord category by the same comparison.

#### WEB-51 The course editor says a category name must be unique before and after saving

Where an instructor adds or renames a category in the course editor, the field states under it that
category names must be unique on the Discord server, ignoring capitalisation and spaces. A name that
repeats another category in the same course is flagged inline as soon as the instructor leaves the
field, and saving is held back until it is fixed. A save the server refuses because another course
in the server already uses the name is shown on the offending category field itself — marked
invalid, with the message naming the other course and project, announced to assistive technology,
and the field focused — rather than only as a generic error, and the error clears once the name is
edited.

### 40. Knowing Who Is Enrolled

#### AUTH-7 Google sign-in supplies a person's first and last name where nothing else has

Google's ID token carries the signed-in person's `given_name` and `family_name`, and until now both
were discarded — so a student who signed in with Google and joined a course by link was listed by an
internal id. Each Google sign-in, for a new account or an existing one, records the token's
`given_name` and `family_name` against the account whenever they are present, and fills
`firstName` and `lastName` from them on every person that account's web identity is connected to —
but only where that field is still empty. A person later created or connected for the account,
including by redeeming a join link after signing in with Google, is filled the same way. A name a
roster import supplied is never overwritten, and a roster import that arrives afterwards still
fills whatever remains empty, as PPL-3 already describes. A claim Google omits changes nothing.

#### WEB-52 A course's People list shows who each person is, not an id

Each row in a course's People tab — active and ended alike — shows every one of the following that
is known for that person, and omits any that is not: their full name (first and last name, joined by
a space, or whichever of the two exists), their email address, their Discord display name, and how
they joined the course (join link, Discord role, roster import or self-enrolment) with the date and
time. The details are laid out compactly, so a row stays a row rather than a card, but each is
labelled and legible at a glance. The person's internal id is shown only when none of the name,
email or Discord name is known. The row's link to the person's transcript (WEB-36) stays on
whatever identifies them first.

#### ROST-18 A roster's first and last name are authoritative for a student already on file

ROST-10 merges a roster's fields onto a person without overwriting anything already there, so a
student who signed in with Google, joined by link or was imported before keeps whatever name was
recorded first, even when the instructor's roster says otherwise. A name is the one field an
instructor is better placed to state than any surface: when a roster row matches a person who
already existed before the import, a non-empty first name or last name in the row replaces the
person's own. An empty cell changes nothing and never clears a name. Email and GitHub handle keep
ROST-10's fill-only rule, and a later Google sign-in (AUTH-7) only fills a name that is still empty,
so it never undoes the roster's.

### 41. Course Approval

#### COST-8 A course answers only once a platform administrator has approved it

Anyone may create an account, an organization, projects and courses and configure every setting a
course has, but no course asks the model until a platform administrator (AUTH-4) has approved it for
AI use. Approval is recorded on the course with who approved it and when, and is checked before
admission, the spending cap and the daily allowance, so a refused request costs nothing and counts
against nothing. A course belonging to an administrator — one created by a platform administrator, or
one in an organization an administrator owns — is approved automatically, whether it is new or
already existed when this requirement shipped; every other course starts pending. No course owner can
set approval through any action, import, export or assistant tool. A platform administrator may
revoke an approval, after which the course is pending again and is not re-approved automatically. An
administrator asking a question in an unapproved course is refused like anyone else.

#### SURF-10 An unapproved course says so on every surface

A question asked in a course that is not approved is answered, on the web, in Discord and through MCP
alike, with a notice that the course must be approved before it can respond and that the course owner
should contact Bloombot support for approval, naming the support contact the deployment configures
(`SUPPORT_CONTACT`). The course editor shows its owner the same pending state, so it is not discovered
only by asking.

#### WEB-53 The administrator console lists courses pending approval and approves or revokes them

The platform-administrator console has a Courses screen listing pending courses — title, project,
organization, owner and when created — each with an Approve button, and approved courses with an
Unapprove button. Approving and revoking are recorded with who acted and when.

#### ADMIN-6 A platform administrator can read a course's settings, read-only

Clicking a course on the approval screen shows its settings as the owner sees them — general, AI and
knowledge (instructions, files and web sources) — with nothing editable. Transcripts and join links stay
out of reach, as ADMIN-4 requires; ADMIN-9 adds the people enrolled in the course to the same screen,
naming who is in it without reaching what they said.

#### WEB-54 The administrator console carries its own navigation, and process health sits at the foot of every screen

Every screen of the platform-administrator console opens with the same secondary navigation — Organizations,
Courses, Deletion history — with the current screen marked as such, so moving between them never requires the
browser's Back button or a typed address. The health of the platform's processes, until now shown only on the
organizations screen, moves to a footer fixed to the bottom of every console screen, so an operator sees at a
glance whether the platform is up no matter which screen they are on.

### 42. Choosing and Managing an Organization

#### WEB-55 An account in several organizations chooses one on arrival

Signing in lands an account that belongs to more than one organization on a list of them — the same
presentation the account screen already uses — rather than in whichever one happened to be recorded
first. Each entry names the organization and the account's relationship to it (its role, or that it is
connected rather than a member), and choosing one opens that organization's own screens. An account
with exactly one organization is unaffected and lands in it directly, as today; an account that has
just redeemed a join link still lands in the course it joined.

#### WEB-56 The organization on screen is a menu that switches organizations

The organization's name in the header is a menu: opening it lists every organization the account
belongs to or is connected to, marks the one currently on screen, and choosing another switches to it
from wherever the account happens to be. The navigation drawer carries the same control above its
links, so the links are never ambiguous about which organization they act in. An account with only one
organization sees its name, not a menu.

#### WEB-57 An owner renames their organization

An organization an account owns can be renamed from its entry in either list — the arrival list
(WEB-55) or the account screen — through a menu on that entry, which opens a dialog holding the
current name. The new name must not be blank, the change is saved through an action only an owner of
that organization may call, and every place the name is shown reflects it once saved. An account that
does not own an organization is offered no rename for it, and the server refuses one regardless.

#### WEB-58 A member leaves an organization that is not their own

An account that holds a non-owner membership can leave that organization from the same menu, confirming
in a dialog that names the organization before anything happens. Leaving revokes only that membership:
it deletes no transcript, ends no enrolment, and touches nothing the account owns. An owner is offered
no Leave — stepping down is ENRL-11's own revoke, a separate operation — and the account's own personal
organization can never be left.

### 43. Reaching Things Where They Already Are

#### WEB-59 A platform administrator reaches the console from the navigation drawer

The drawer offers a platform administrator an **Admin** link to the console (`/platform-admin`), in its own
section below the existing groups and divided from them the way the organization group already is. The link
is shown only to an account the platform-administrator allowlist actually names (AUTH-4), never to anyone
else, and the console's own routes refuse a non-administrator regardless.

#### WEB-60 Clicking away from the drawer closes it

A click anywhere outside the navigation drawer closes it, the same as `Escape` already does. Nothing else
about the drawer changes: a click on one of its own links still navigates and closes, and the closing
animation is unaffected.

#### WEB-61 A project's own screen carries the same menu its row does

The project screen (`/o/:organizationId/projects/:projectId`) shows the same kebab menu the project's row
shows on the organization screen — Archive or Restore, Duplicate, Import, Rename and Delete — with the same
behaviour and the same confirmations. It sits in the row that holds **New course**, immediately to its left.

#### WEB-62 A course's own screen offers a way into its chat

The course screen carries a **Chat** button in the row holding the course title, at its trailing edge,
styled as the Chat buttons on the project and organization screens are and opening the same chat for that
course.

#### WEB-63 A course's own screen shows what it has spent

The course screen has a **Usage** tab showing that one course's usage — the same figures the organization's
Usage screen reports for it, including spend and the students approaching their daily limit — laid out for a
tab rather than for a list of every course in the organization.

#### WEB-64 A course's own screen shows its transcripts

The course screen has a **Transcripts** tab showing what the organization's Transcripts screen shows for this
course, with the project and course already chosen: no project or course selector, since the screen the tab
sits on names both, but the student and date-range filters and the export are all present and work as they
do there.

### 44. Reading a Conversation Across Surfaces

#### WEB-65 A message says where it came from and who said it

Wherever the web app shows conversation messages — the Transcripts screen, the course screen's Transcripts
tab, and chat — each message names the surface it arrived on (Discord, the web panel, or an assistant
through MCP) and, for a Discord message, the category and channel it was posted in. Each message also
carries its own timestamp, in the readable form the Transcripts screen already uses. A message whose surface
was never recorded says nothing rather than guessing.

The labelling changes with it: a student's message is headed by their own name alone, and the bot's reply is
headed "Bloombot to <name>", replacing the "<name> — asked" and "<name> — answered" pairing. The name shown
is whatever identifies the person (WEB-52's own rule), not an internal id.

#### WEB-66 A transcript can be filtered by surface

The Transcripts screen and the course screen's Transcripts tab both offer a surface filter, between the
student filter and the date range, listing the surfaces a message can arrive on. Choosing one narrows the
transcript to messages from that surface; the filter combines with the student and date filters rather than
replacing them, is applied by the server rather than by hiding rows in the browser, and an export reflects
whatever filter is in force, as it already does for the others.

### 45. The Administrator Console as a Map of the Platform

#### ADMIN-7 An organization has its own console screen, laid out to be read

Clicking an organization in the console opens a full screen about that organization rather than expanding its
row in the list. It names the organization, when it was created, whether it is a personal organization, its
spending cap, and the accounts that own it; it reports its usage — total cost, call count, and the breakdown
by surface ADMIN-4 already shows. Below that it lists the organization's projects, and within each project
its courses, each course naming its approval state and how many people are enrolled in it. It lists the
organization's members with their roles. Every project, course and account named on this screen is a link to
that entity's own console screen (ADMIN-8, ADMIN-9, ADMIN-11), so an administrator moves through the platform
by following what is on screen rather than by going back to a list. The layout is a page, not a dense row:
sections with headings, generous spacing, and values that can be read at a glance.

#### ADMIN-8 A project has its own console screen

A project named anywhere in the console opens a screen of its own: its name, its organization, when it was
created, whether it is archived, and its courses — each with its approval state, its enrolment count, its
usage, and a link to the course's own screen. The organization is a link back to ADMIN-7's screen.

#### ADMIN-9 A course's console screen shows the course and the people in it

ADMIN-6's read-only settings screen becomes a full course overview in the same relaxed layout: the course's
general, AI and knowledge settings as before, plus its organization and project as links, its approval
history, its usage, and the people enrolled in it — each named as WEB-52 names them, with when they enrolled
and their own usage in the course, and each a link to that account's console screen when the person is
connected to one. Transcripts stay out of reach: this screen names who is in a course, never what they said.

#### ADMIN-10 The console lists the platform's accounts

The console's navigation carries a Users screen listing every account on the platform — name, email, when it
joined, whether it is disabled, how many organizations it belongs to, and its total cost — newest first, with
a search field at the top that filters the list by name or email as the administrator types. Each row opens
that account's own screen.

#### ADMIN-11 An account has its own console screen

An account's screen names the account: its display name, first and last name, email, when it joined, whether
and when it was disabled, and whether it is a platform administrator. It lists the organizations the account
belongs to, with its role in each, and the organizations it is merely connected to; the courses it is enrolled
in, with when it enrolled; and the people records (PPL-1) associated with it, each with the organization it
belongs to, the identities it has been proven on (PPL-2), and when it was connected. It reports the account's
activity: its total cost and call count, broken down by surface and by course, and when it was last active.
Every organization, project and course named on it links to that entity's own screen. As ADMIN-4 requires,
none of this reaches a transcript.

#### ADMIN-12 Every console list can be searched

Each list screen in the console carries a search field at the top that filters the rows on screen as the
administrator types: organizations by name, courses by title, project, organization or owner email, accounts
by name or email, and deletion history by organization name. The field says what it searches, reports how many
rows matched, and offers a way to clear it. A search that matches nothing says so rather than showing an empty
list.

#### ADMIN-13 Approving or revoking a course is confirmed first

Approving a course and revoking its approval both ask for confirmation in a dialog naming the course before
anything is sent, wherever the decision is offered — the Courses screen and the course's own screen alike.
Revoking is presented as the destructive action it is. Cancelling leaves the course exactly as it was.

#### ADMIN-14 A course awaiting approval sends word to the support address

When a course becomes pending approval — it is created without qualifying for COST-8's automatic approval, or
an administrator revokes an approval it already had — an email goes to the support address the deployment
configures (`SUPPORT_CONTACT`), naming the course, its project, its organization and its owner, and carrying a
link to that course's own console screen (ADMIN-9) so the decision is one click from the message. The link is
built from `PUBLIC_APP_URL` (TEN-4), never hard-coded. A deployment with no support address configured, or no
mail transport, sends nothing and records why rather than failing the operation that triggered it: a course is
still created, and an approval is still revoked, when the mail cannot go out.

#### ADMIN-16 A pending course can be denied, which archives its approval request

A platform administrator can deny a course that is awaiting approval, from the pending list and from the
course's own screen, beside Approve. Denying is confirmed first, naming the course and saying that it moves to
the archived courses and can still be approved later (ADMIN-13). A denied course leaves the pending list and
appears on an archived list with its own address, reached from a link at the foot of the pending list, showing
when it was denied and by whom; that list can be searched and each course approved from it.

Denying archives the approval request, not the course: it is not deleted, disabled or hidden from its owner, it
stays unapproved, and its owner sees what they saw before (SURF-10). It is never approved automatically
afterwards (COST-8). Only a pending course can be denied; denying an approved one is refused and changes
nothing, and denying twice records one decision. Approving a denied course, or revoking it, ends the denial.
Each denial is recorded in the course's approval history with who and when. No email is sent for a denial, and
a pending-course notification (ADMIN-14) still waiting when a course is denied is not sent. Only a platform
administrator can deny, and no owner action, import, export, duplication or assistant tool can set, copy or
read a denial.

### 46. Landing Somewhere Usable

#### WEB-67 An address a signed-in account cannot use takes them home, not to a dead end

A signed-in account that arrives at an address naming an organization it has no membership in and no
connected identity to — or at an address this panel does not recognise at all — is taken to its own home
screen, the same address `/` resolves to, rather than being shown the not-found screen. The redirect
replaces the history entry rather than pushing one, so the browser's Back button does not return to the
unusable address. WEB-44 already did this for a destination a sign-in delivered; this is the same
fallback for every other way of arriving, including a typed or pasted address and a stale bookmark.

Nothing is disclosed by it that the not-found screen did not disclose: the check is made against the
account's own memberships and connected identities, which the panel already holds, and it asks no
question of the server about an organization the account cannot reach, so a mistyped id and a real
organization somebody else owns are still indistinguishable — TEN-5's guarantee, unchanged.

The not-found screen stays for the places where it is the honest answer rather than a dead end: the
platform-administrator console, where an id the API reports as absent is a fact an administrator needs
told rather than navigated away from, and any screen reached inside an organization the account *can*
reach where the thing named within it does not exist.

#### WEB-68 An organization's Discord screen names the servers it is connected to

The Discord screen for an organization lists the Discord servers already connected to it by name, so an
owner can see at a glance where the bot is installed rather than inferring it from the presence of a
button. A server whose name was never recorded is named by whatever the deployment does know about it
rather than left blank. When at least one server is already connected, the install button reads "Install
to another Discord server", because installing again adds a server rather than replacing the one already
there; with none connected it reads as it does today.

### 47. One Place for an Organization's Settings

#### WEB-69 An organization's settings are one tabbed screen, not four drawer entries

Discord, Team, Usage and Jobs each had their own entry in the navigation drawer and their own screen, so the
drawer's Organization group was a list of four things an owner had to already know the names of. They become
one **Organization settings** screen with a tab each, built the way a course's settings already are (WEB-35):
the tab is part of the address, so a tab can be linked to and survives a reload; the tab bar is a real
tablist reachable by arrow keys; and a panel's contents load when the tab is first opened. Every capability
each screen had — installing and removing Discord servers, granting and revoking memberships, inviting a
colleague, setting and clearing a spending cap, reading the job list — works exactly as it did. The drawer
carries one Organization settings entry in place of the four, and the old addresses continue to open the
screen at the tab they named.

Each tab keeps its own record of whether it has unsaved changes, rather than the screen sharing one. Moving
to another tab, or leaving the screen, while a tab holds unsaved changes asks the three-answer question
WEB-38 already asks on a course: save them and carry on, discard them and carry on, or stay where you are —
with Cancel and `Escape` both meaning stay. A tab with nothing to save never asks.

#### WEB-70 A job says what work it stood for

The Jobs tab named each job by its internal kind — `roster.import`, `contentDeletions.removeBytes` — which
tells an owner nothing. Each job now carries a short description in ordinary words of what work it
represented: which course or project it was for where the job names one, what it was doing, and what
finishing meant. A kind the panel does not recognise falls back to naming the kind itself rather than
showing nothing, so a job added later is never invisible.

#### WEB-71 A row's controls stay on the row

On a narrow screen the controls belonging to a row wrapped onto a line of their own: a project's menu
dropped below the project's name on the organization screen, and a course's Chat button and menu dropped
below the course's name and metadata on both the organization screen and the project's own screen. Each
row now keeps its controls on the same line as the text they belong to, at every width, with the text
giving way — truncating or wrapping within its own column — rather than the controls being pushed off it.

#### ADMIN-15 The console's screens do not repeat their own navigation

The Organizations screen ended with a row of buttons to Courses, Users and Deletion history, from a time
before the console had navigation of its own. WEB-54's secondary navigation now carries all three at the top
of every console screen, so the buttons at the foot are removed rather than offering a second way to the
same places.

### 48. Acknowledging What a Roster Upload Is

#### ROST-19 Importing a roster is acknowledged before it can happen

A roster import is the one moment in this platform where an institution's own record of who its students are
is handed to a third party. Above the roster upload, an instructor must tick an acknowledgement before the
import can be started at all: that uploading names, email addresses and other student information to this
service may be a disclosure of education records under FERPA and may be governed by state student-data and
retention law; that whether it is permitted is their institution's determination and not this service's; and
that this service keeps what it is given indefinitely with no way to delete one student's part of it.

The box is unticked every time the screen is opened — an acknowledgement carried over from last time is not
an acknowledgement. Until it is ticked the import cannot be started, and the reason is on screen rather than
in a disabled control that explains nothing. Choosing a file is still allowed while it is unticked; only
starting the import is gated, so the acknowledgement is read at the moment it means something rather than
before there is anything to acknowledge. The acknowledgement names the terms and the privacy policy and links
to both.

Nothing else about the import changes: the same CSV, the same options, the same job, the same report. A
student who joins by link rather than by roster is untouched by this, because no institutional record is
handed over on that path.

#### ROST-20 A roster acknowledgement is recorded, and readable afterwards by the people it concerns

ROST-19's acknowledgement is only worth what it can be shown to have been. Every roster import records one
entry: who acknowledged, when, which course and organization it was for, the file they imported, the import
job it started, and **which wording they were shown** — an identifier for the acknowledgement text as it stood
that day, so a later edit to that wording cannot be mistaken for what an earlier instructor agreed to. The
entry is written as part of starting the import, so an import that never started records nothing and an
import that started can never lack one.

An entry is never deleted and never edited. It is an account of something that happened, not a setting.

Three screens read it back:

- **The course's Roster tab** shows the course's own acknowledgements to the instructor who can already import
  there — newest first, each naming who acknowledged, when, and the file it accompanied — so the person who
  took the responsibility can see what they took and when.
- **The platform-administrator's course screen** (ADMIN-9) shows the same list for that course, alongside the
  approval history it already shows.
- **The platform-administrator's account screen** (ADMIN-11) shows every acknowledgement that account has
  made, across every course and organization, each linking to the course it was for.

This records an acknowledgement, not a transcript, so ADMIN-4's boundary is untouched.

### 49. Deleting, Reversibly, Then Permanently

#### DATA-7 Deleting content marks it deleted rather than removing it, for a stated window

Deleting an account, a person, an organization, a project, a course, or one person's conversation history in
a course marks the record deleted — a `deletedAt` timestamp and the account that did it — rather than removing
it. The record is gone from the product the moment it is marked: it does not appear in any list, cannot be
opened at its own address, answers nothing, costs nothing and counts toward nothing. What it is not is
irrecoverable, for a window this deployment configures (`DELETED_DATA_RETENTION_DAYS`, thirty days by
default).

Deleting a parent marks its children with the same timestamp, and that shared timestamp is what a restore
reads: restoring un-marks only the children marked at the same moment, so something deleted earlier, on
purpose, stays deleted. A platform administrator restores within the window; nobody else does, and nothing is
restorable after the sweep has run.

This is deletion, not the existing `archivedAt`, `endedAt`, `revokedAt` and `removedAt` markers, which mean
what they have always meant and are untouched: an archived project, an ended enrolment, a revoked membership
and a removed Discord server are all still present, and none of them is a deletion.

Records of events are not content and are never soft-deleted: a tenant deletion (ADMIN-5), a content deletion,
a roster acknowledgement (ROST-20) and a transcript access log entry each describe something that happened,
and an account of what happened cannot itself be deleted by the person it describes.

#### DATA-8 A scheduled sweep permanently removes what the window has released

A sweep runs on a schedule and permanently removes every record whose `deletedAt` is older than the retention
window — the rows, in foreign-key-safe order, and the bytes: attachment files, export files, and the model
provider's own file objects and vector stores, through the same content-deletion job that already removes them
today rather than a second implementation.

The window is the deployment's to choose, not the code's: `DELETED_DATA_RETENTION_DAYS` is read from the
deployment's configuration alongside every other setting (CFG-1), documented in `env.example`, and defaults to
**30 days** when unset — long enough that a mis-click is recoverable across a weekend and a holiday, short
enough to be a retention answer an institution can accept. Whatever it is set to is what the privacy policy
says, so the two cannot drift.

The sweep is a job like any other, so its runs, failures and retries are visible on the Jobs screen and in the
queue's own retry policy rather than in a log nobody reads. It schedules its own next run, and one is queued
when the worker starts, so a deployment that has been down does not silently stop deleting. A retention window
of zero disables the sweep, which is a deliberate choice a deployment can make and not a default.

A sweep that cannot remove something — a provider call that fails, a file already gone — records what it could
not do and moves on rather than abandoning the whole run, and the record stays marked so the next run tries
again.

#### DATA-9 Nothing deleted is ever read back

Every read of a deletable entity excludes what is marked deleted. This is a property of the queries rather
than of the callers' discipline: the repositories are where it is enforced, a test walks the repository
layer and fails a read of a deletable table that does not filter, and the exceptions — a restore, the sweep,
and a platform administrator's own view of what is pending removal — are named in that test's allowlist rather
than left to be noticed. A record marked deleted answers no question on any surface: not the web panel, not
Discord, not an assistant through MCP.

#### TEN-10 A tenant's deletion covers everything that belongs to the tenant

ADMIN-5's deletion walks a hand-written list of tables, and the list has drifted from the schema more than
once — each time discovered as a foreign-key failure in production rather than by a test. Every table
carrying a tenant's data is covered, and a test derives the expectation from the schema rather than repeating
the list, so a table added later without being added to the deletion fails that test instead of failing a
deletion.

#### WEB-72 Deleting a thing is offered in one place, and it looks dangerous

Every screen about a single entity that can be deleted ends with a Danger zone: the account screen, the
organization's own screen, the course's settings under General, and the platform administrator's course,
project and account screens. It is the last section on the screen, visibly separated from what is above it,
and holds the delete for that entity and nothing else.

Deleting asks first, in the dialog this panel already uses for a destructive act, and the dialog names what
will go, says it is reversible for the retention window and permanent afterwards, and requires the entity's own
name to be typed before the destructive button does anything — the same gate WEB-50 already applies to a
course and a project.

#### WEB-73 A person deletes their own conversation history in a course

The chat screen's heading row carries a Delete history control, to the right of the heading, styled as this
panel styles a destructive action. It deletes that person's own conversations in the course on screen and
nothing else: no other person's, no other course's, and nothing about the course itself. It confirms first,
naming the course, and it is the same soft delete as everything else — reversible for the window, then swept.

A person who has asked nothing in the course is offered nothing to delete.

#### WEB-74 A course's Discord tab names the server, not only its id

The Discord server chooser in a course's settings lists each of the organization's connected servers by the
name WEB-68 records, falling back to the id for a server connected before that name was captured. A course
is assigned to a server by choosing a name an instructor recognises rather than by matching a snowflake.

#### PROJ-11 The irreversible delete is no less guarded than the reversible one

PROJ-8 and PROJ-9's permanent deletion of a course or a project — reached from the row menu on the
organization and project screens — checks no role at all: any staff member of the organization can destroy a
course outright, while DATA-7's reversible delete of the same course is owner-only. The more destructive of
the two is the less protected, which is backwards.

The permanent path takes the same owner check the reversible one has. And because two controls both labelled
"Delete", on the same object, with opposite consequences, is a trap no dialog wording fully closes, the
permanent path is retired in favour of the reversible one wherever the reversible one can do the job: a course
or project deleted from anywhere in the product is soft-deleted, and the sweep is what makes it permanent.
What remains of PROJ-8/PROJ-9 is the preview — an administrator still sees what a deletion will take with it
before confirming.

### 50. Reading Usage, and Finding Your Way Around It

#### WEB-75 The MCP entry is named for what it does

The navigation drawer's **MCP** entry is labelled **Connect to other AI tools**. "MCP" names a protocol most
instructors have never heard of; the entry's job is connecting Bloombot to the AI assistants they already use.
Only the drawer label changes — the screen's address and what it does stay as they are.

#### WEB-76 The legal pages carry the site's header and footer

The privacy policy and the terms render inside a header bar and footer like the rest of the site, rather than
as a bare page with no way back. They need no sign-in, so their header names the app itself — its name and a
short description, e.g. "Bloombot — AI course assistant" — never an organization, and its menu carries only
links that make sense without an account: signing in or signing up, the home page, the privacy policy and the
terms. A reader who is already signed in is not offered a sign-in; their menu leads back into the app instead.

#### WEB-77 A course's usage can be narrowed by person, surface and date

A course's Usage tab carries the same filters its Transcripts tab does: a person (anyone with usage recorded
in that course), a surface (Discord, web, MCP, or any), and a date range. The spend, call count and per-surface
breakdown shown reflect the filters applied. The per-surface breakdown is a list, one surface per line, so the
surfaces can be compared at a glance instead of read out of a single run-on sentence.

#### WEB-78 An organization's usage can be narrowed by person, surface and date

The Usage tab of an organization's settings carries the same filters, with the person filter listing everyone
with usage recorded anywhere in the organization, across every project and course. The organization total,
its per-surface breakdown and every course's figures reflect the filters, and every per-surface breakdown is a
list, one surface per line. The spending cap's state — no cap, room left, reached — is always judged against
the organization's whole spend, never a filtered part of it, because that is what the cap enforces.

#### WEB-79 A course in the organization's usage opens that course's usage

Each course named under **Usage by course** in an organization's settings links to that course's own
settings, opened at its Usage tab.

### 51. Courses Without Discord

#### TEN-11 A course may have no Discord server at all

A course that is taught only through web chat or an AI assistant has no use for Discord, but an unset Discord
server currently means "the organization's only server", not "none": the course still routes in that server,
still takes part in PROJ-3's name checks there, and is pinned to it the moment a second server is installed.
A course therefore records explicitly whether it uses Discord. A course that does not is never reached by a
Discord message, is never scaffolded, has no Discord roles assigned by a roster import, takes no part in
category or role name checks, is left alone when a second server is installed, and is never refused
enablement for lacking a server. It still answers on every other surface. Its stored roles and categories are
kept, so turning Discord back on restores them. Every existing course keeps using Discord exactly as before.

#### WEB-80 The Discord server is chosen first, and everything Discord-specific waits for it

The Discord server selector is always shown, at the top of a course's Discord settings, with "No Discord"
as one of its choices. A new course starts with no Discord server selected. While no server is selected,
every other Discord setting — roles, categories and channels, and creating the channels — is shown but
disabled. Self-enrolment by messaging is not one of them; see WEB-81.

#### WEB-81 Self-enrolment by messaging says who it applies to, and stays available without Discord

Enrolling by messaging a course (ENRL-13) is not only a Discord setting: on web chat and through an AI
assistant it enrols an organization's instructors and assistants the first time they ask (ENRL-16), and a
student who is not enrolled is never admitted there. The setting therefore stays editable on a course with no
Discord server, and its wording follows the course: with a server it says it applies to anyone messaging the
course on Discord and to staff on web chat and AI assistants; without one it says it applies only to
instructors and assistants asking through web chat or an AI assistant, and that students join through a join
link.

#### ROST-21 A roster for a course without Discord invites by email, and signing in with that email accepts

ROST-10 identifies a roster row by its Discord handle, which a course without Discord (TEN-11) never sees: a
web-only student signs in by email or Google, so the person a roster created for them was never the person who
later asked a question, and the roster admitted nobody. For a course without Discord, a roster row therefore
needs no Discord handle, and it becomes an invitation to that course for the row's email address rather than a
person.

An invitation is accepted by an account that has proven that address — signing in with an emailed link (AUTH-1),
or with Google asserting the address is verified (AUTH-2) — when it signs in, or straight away at import when
such an account already exists. Accepting enrols that account's own person in the organization, creating and
connecting one the way a join link does (ENRL-8) when it has none, and records the roster as the source
(ENRL-3). This is not the address match PPL-4 forbids: the account proved the address, and an invitation holds
no conversations, transcript or allowance to inherit — it grants an enrolment and merges nobody. An enrolment an
instructor ended is not revived by an invitation (ENRL-6). Re-importing the same address updates the invitation
rather than duplicating it. A course with Discord keeps ROST-10 unchanged.

#### WEB-82 A course's people include the students invited but not yet signed in

A course's People list shows each invitation not yet accepted (ROST-21) as invited, with the name and address
the roster gave, so an instructor can see who has not signed in. An instructor can remove an invitation that has
not been accepted — the way to correct a mistyped address before somebody else accepts it.


#### WEB-83 Removing a category or channel asks whether to delete it from Discord too

Removing a saved category or channel from a course that uses Discord asks whether to remove it from Bloombot
only, or to delete it from the Discord server as well. Removing it from Bloombot only takes effect when the
form is saved, as before. Choosing Discord too asks for one final confirmation, which names what will be
deleted, says that its messages are lost permanently and, for a category, that every channel inside it goes
too, including any not listed in the course. It names the Discord server, and the deletion is offered only when
one connected server can be told. Cancelling either dialog changes nothing.

The final confirmation, and the ordinary one where only that is offered, starts on its confirm button, so pressing
Enter confirms. The key or click that answered the question before never answers the final one too.

Once confirmed, the deletion starts immediately rather than waiting for the form to be saved, leaves other
unsaved edits as they were, and shows its progress and any failure on the course's screen. A category or
channel that was never saved, or a course without Discord, has nothing in Discord to delete, so only the
ordinary removal is offered. While the choice of Discord server has unsaved changes, the dialog says to save
them first instead of offering the Discord deletion.

If the course has changed since the screen was loaded, the deletion is refused and the person is told to reload.
If no answer arrives, the screen says the outcome is unknown and does not allow saving until the course is
reloaded, which asks before discarding unsaved edits.

#### WEB-84 The course editor can sync its categories and channels with Discord

An icon button at the right of the "Categories" heading, named "Sync with Discord", runs SRV-14 for a saved
course and shows a spinner while it runs. It is available only when the saved course uses Discord through one
connected server that can be told and the server choice has no unsaved change, and not while a save is in
progress, or a deletion is unconfirmed or its Discord job has not finished. Unsaved changes, including what an earlier sync brought in, must be
saved first; the screen says so and offers to save and then sync.

What Discord has and the course lacks is added to the form as unsaved rows, and the screen says how many and
asks for them to be reviewed and saved, since a listed category is one the bot answers in as this course
(BOT-13). Edits made while the sync ran are kept, nothing is listed twice, and a category removed meanwhile is
not brought back. If something found is left out for that reason, the screen says so. When there was
nothing to add on either side, and no role change to apply (WEB-87), it says that, and that a sync leaves out channels private to one person,
other courses' categories and channels Bloombot cannot see, since not everything skipped is counted. If the course's selected or saved server is no longer
the one read, nothing is added and the screen says why. For each listed category with channels left out, the
screen gives the category and their number (WEB-86). A failure is shown and the form is left as it was. While a sync runs, removing a row does not offer to delete it from Discord.

#### WEB-85 Deleting a course asks whether to delete it from Discord too

Deleting one course, from its Danger zone or its row's menu, asks first whether to delete it from Bloombot only
or from the Discord server as well (SRV-15), when the saved course uses Discord, one connected server can be
told, it lists at least one category or has a student channel on record, and no other course declares any of
its categories. The course's title is then typed, as before, and that is the final confirmation. For Discord it
names the server and the listed categories and says every channel inside them goes too, including unlisted and
students' channels, except that a category holding another course's student channels is left; that the private
student channels roster import made or took over for the course go wherever they are in that server, with how many are on
record, as does any category that leaves empty and no other course lists; that messages are lost permanently,
that the deletion starts immediately and cannot be undone although the course can be restored for a while; and
that Discord roles are left alone. Where a course uses Discord but the deletion cannot be offered, the prompt
says why. The editor also does not offer it while a sync (WEB-84) runs. Cancelling either dialog, or answering
one after moving to another course or screen, changes nothing.

What happens in Discord, per category and for the student channels, stays visible on the project screens after
the course and its row are gone, until dismissed, the page is reloaded, the person signs out or a different
account signs in. If no answer arrives, the screen says it is not known whether the course was deleted, and to
check before trying again.

#### WEB-86 The course editor shows which channels are private, and how many a sync left out

A private channel (SRV-16), whether just synced or saved, is marked "Private" with a short explanation that
Bloombot will not create it on Discord, and offers no admins-only control. There is no control to make a channel
private or not. Renaming it keeps it private, and removing it works as for any channel. After a sync the status
line gives each listed category's number of channels left out, such as "38 channels in Discord, not listed
because they may be private to a student". The numbers are not stored, so they are gone after a reload.

#### WEB-87 The course editor shows a role change waiting for a sync, and what a sync did about one

While a saved change of the admins or students role has not been applied to Discord (SRV-17), and the course
uses Discord, the editor says so beside the role fields and that a sync applies it. For a role that was cleared
it says instead that the old role keeps its access in Discord until a new role is set or it is removed there by
hand. After a sync that had one to
apply, the status line says how many categories and channels moved to the new role, which categories were left
and why, how many places Discord refused, which role had nothing to move or nowhere to move it, and that people
who have only the old role need the new one in Discord to keep access, never said of a role with no new one.
Whenever channels were searched for an old role, it says that channels Bloombot cannot see were not changed and
the old role may still have access there, and how many recorded student channels were not found. It says how many
admins-only channels, and which categories, were left unchanged for the students role, and why. It does not say
there was nothing to add. A sync with nothing to report says what a sync leaves out, channels Bloombot cannot
see among them.

#### WEB-88 The course editor shows a role name taken from Discord

When a sync takes a renamed role's new name (SRV-19), the role field shows it without a reload and without
counting as an unsaved change, and the status line gives the earlier and new names. It says the course now uses the
new name only if the course, read again, has it. If the course has the earlier one, a save made during the sync
having put it back, it says to enter the new name and save before the next sync, since that sync would otherwise
move access to a new role of the earlier name. If the course cannot be read again, it says to reload the page
before saving. If the person had edited that field meanwhile, their text stays, as an unsaved change. When the
saved name was kept because another role has it, the status line says which role is used, what the earlier one is
now called, and that entering that name switches to it.

#### WEB-89 Saving a change Discord does not have yet asks whether to sync too

Saving an existing course asks whether to save only or to save and sync, when the save holds a change a sync
(SRV-14, SRV-17) would carry to Discord: a new or renamed category or channel, a changed admins or students role
that is not empty, or Discord turned on or its server changed for a course with a category. Cancelling saves
nothing and keeps the edits. Saving only leaves Discord as it is. Saving and syncing starts the sync once the save
has succeeded, and not if it is refused.

It does not ask about changes a sync would not carry: a removal, an admins-only setting on an existing channel, a
private channel, a setting unrelated to Discord, rows a sync just brought from Discord, or a role put back to the
only earlier name still waiting for a sync (WEB-87). Nor does it ask when a sync could not run after the save:
Discord is off, no one connected server can be told, or a sync or a Discord deletion is unfinished.

The dialog says these changes may not be in Discord yet. For a renamed category or channel it says the new name is
created and any with the old name stays. It says access an old role has moves to the new one only for categories
that keep their saved names, and only when there is such a category and may be an old role. Neither is said when
Discord is turned on or its server changed. The click or key press that opens the question cannot answer it: focus
starts on Cancel, a held key does nothing, and the pointer is ignored until pressed again after half a second.
`Escape` works at once.

Saving from the prompt for leaving a tab (WEB-38) asks the same, before anything is written, and cancelling stays on
the tab. The sync button's own "Save and sync" does not ask again. Going to the Discord tab does not ask about
unsaved changes when the only ones are rows a sync added, since that is where they are reviewed.

#### WEB-90 Deleting a category's last channel from Discord asks whether to leave a `temp` channel

When the channel being deleted from Discord too (WEB-83) is the only one its saved category lists, and is not
itself named `temp`, the editor asks before the final confirmation whether to add a `temp` channel, so that people
can still see the category (SRV-20). The answers are to add it, which is the default so that Enter chooses it, to
leave the category empty, or to cancel the whole removal. The question says that a later sync adds the channel to
an empty category anyway (SRV-4). The final confirmation repeats what was chosen, and the status line says whether
the channel was added, not needed because others are there, or could not be added. The key or click that opened
the question does not answer it.

It is not asked when removing from Bloombot only, since the channel then stays in Discord, nor for a category.

#### WEB-91 A sync asks whether to delete from Discord what was removed from the course

When a sync is asked for (WEB-84), by its button or by "Save and sync" (WEB-89), and the saved course has removals
that can be deleted (SRV-21), the editor asks before starting it. The question names the server and every category
and channel, says that messages are lost permanently and that a category's channels all go with it, including any
not listed, and offers three answers: delete them and sync, which is the default so that Enter chooses it; keep them
and sync; or cancel, which starts neither. A save already made stays made. The key or click that opened the question
does not answer it, and there is no second confirmation.

Deleting comes first and the sync starts once every deletion has finished, since a sync would list again what is
still there. If a deletion is refused or fails, the sync does not start and the screen says why; what was not
deleted is asked about again next time. Keeping them forgets the removals, so they are not asked about again, and
the question says that the sync may list them again here as unsaved rows. Removals that cannot be deleted are named
with the reason. With nothing to ask, a sync starts at once, as before, and the screen names what cannot be deleted
as still in Discord, and why. While an earlier deletion is unfinished nothing is asked and no sync starts: the
screen says to sync again once it has finished. If a request to delete gets no readable answer, the screen says it
is not known whether the deletion was started, and nothing more can be asked until the course is reloaded.
