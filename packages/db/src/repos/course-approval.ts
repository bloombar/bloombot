/**
 * Repository for COST-8's approval gate: `course_approval_events` (the audit
 * trail) and the three `courses` columns it accompanies
 * (`ai_approved_at`/`ai_approved_by_account_id`/`ai_approval_decided_at`,
 * `schema.ts`'s own comment on why all three are nullable).
 *
 * `accountId` is `null` throughout this file for exactly one action,
 * `'auto-approve'` — the automatic rule (COST-8's own "a course belonging to
 * an administrator is approved automatically") has no human decision-maker
 * to record, unlike `'approve'`/`'revoke'`, which a platform administrator
 * always performs by hand (WEB-53), as is `'deny'` (ADMIN-16). See
 * `docs/DECISIONS.md` D-116 and D-155.
 *
 * Every function here is scoped by `organizationId`, its first parameter,
 * except `listCoursesForApproval` — a platform-administrator read spanning
 * every organization by definition, the same documented TEN-2 exception
 * `cost-ledger.ts#listOrganizationTotals` already is.
 */

import { and, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm'

import type { Database, Executor, TransactingExecutor } from '../client.js'
import { writeTransaction } from '../client.js'
import {
  accounts,
  courseApprovalEvents,
  courseColumns,
  courses,
  memberships,
  organizations,
  projects,
  type CourseApprovalAction,
} from '../schema.js'

export type CourseApprovalEvent = typeof courseApprovalEvents.$inferSelect

/**
 * ADMIN-6, must-fix (second review round): a scoped, indexed point lookup —
 * `courses.id` is that table's own primary key — for the one thing
 * `routes/admin.ts#GET /courses/:courseId` actually needs before it can
 * call anything else in this file or `repos/courses.ts` at all: which
 * organization a course id belongs to. `undefined` when the id does not
 * exist.
 *
 * Deliberately *not* `listCoursesForApproval(db).find(...)` — the pattern
 * `approveCourse`/`revokeCourseApproval`'s own two callers in
 * `routes/admin.ts` use (`docs/DECISIONS.md` D-117), and the pattern this
 * function's own first version copied for `GET /courses/:courseId` before a
 * review caught it. That scan is a full `courses`/`projects`/`organizations`
 * join plus the owner-email and approver-email batches, every row of it
 * discarded but one — an acceptable trade behind a rare, deliberate button
 * click (D-117's own words), but not behind an interactive page load, which
 * `GET /courses/:courseId` is. `GET /courses` itself still needs the full
 * scan (it lists every course), and approve/revoke still resolve through it
 * too (D-117's own reasoning for those two still holds — see D-118's
 * update); this is for the one caller that only ever wants a single course's
 * organization id and nothing else `listCoursesForApproval` computes.
 */
export function findCourseOrganizationId(
  courseId: string,
  db: Database
): string | undefined {
  // DATA-9 — a soft-deleted course cannot be opened at its own address,
  // including through this id-only lookup.
  return db
    .select({ organizationId: courses.organizationId })
    .from(courses)
    .where(and(eq(courses.id, courseId), isNull(courses.deletedAt)))
    .get()?.organizationId
}

/**
 * `courseId`'s own audit trail (WEB-53's "recorded with who acted and
 * when"), newest first — the same shape `transcript-access.ts#listAccessLogForCourse`
 * already reads back ADMIN-2's audit trail in. Scoped by `organizationId`
 * like every function in this file except `listCoursesForApproval`.
 */
export function listApprovalEventsForCourse(
  organizationId: string,
  courseId: string,
  db: Database
): CourseApprovalEvent[] {
  return db
    .select()
    .from(courseApprovalEvents)
    .where(
      and(
        eq(courseApprovalEvents.organizationId, organizationId),
        eq(courseApprovalEvents.courseId, courseId)
      )
    )
    .orderBy(desc(courseApprovalEvents.createdAt))
    .all()
}

/**
 * Record one approval event and return the row — used by `approveCourse`/
 * `revokeCourseApproval` below, never exported on its own: every caller of
 * this file records an event as part of an approval decision, never in
 * isolation.
 */
function recordApprovalEvent(
  organizationId: string,
  courseId: string,
  action: CourseApprovalAction,
  accountId: string | null,
  now: number,
  db: Executor
): CourseApprovalEvent {
  return db
    .insert(courseApprovalEvents)
    .values({
      id: crypto.randomUUID(),
      organizationId,
      courseId,
      action,
      accountId,
      createdAt: now,
    })
    .returning()
    .get()
}

/**
 * Approve a course (COST-8) — `action` is `'auto-approve'` (creation-time or
 * `answerQuestion`'s own lazy approval, `accountId` always `null`) or
 * `'approve'` (a platform administrator's deliberate decision, WEB-53,
 * `accountId` always set). Idempotent: a course that is already approved is
 * left untouched and no event is written — approving an already-approved
 * course is not itself a new decision worth auditing.
 *
 * `undefined` when `courseId` does not exist, or does not belong to
 * `organizationId` (TEN-2/TEN-5).
 *
 * `db` accepts `Executor`, not just `Database` — `@bloombot/actions`'
 * `courses.import` calls this from inside its own transaction, atomically
 * with `createCourse` itself, the same "called from inside another
 * transaction" widening `course-instruction-revisions.ts#createRevision`'s
 * own doc comment already explains for the identical reason.
 */
export function approveCourse(
  organizationId: string,
  courseId: string,
  accountId: string | null,
  action: 'auto-approve' | 'approve',
  now: number,
  db: Executor
): Course | undefined {
  // DATA-9 — a soft-deleted course cannot be approved.
  const course = db
    .select()
    .from(courses)
    .where(
      and(
        eq(courses.id, courseId),
        eq(courses.organizationId, organizationId),
        isNull(courses.deletedAt)
      )
    )
    .get()
  if (!course) return undefined

  // Already approved — a no-op, not an error (this function's own doc
  // comment).
  if (course.aiApprovedAt !== null) return withoutDenial(course)

  // ADMIN-16 — only an administrator's own `'approve'` overturns a denial.
  // `answerQuestion` reads the course before calling this, so a denial can
  // land in between; the automatic rule must not undo it.
  if (action === 'auto-approve' && isDenied(course)) return undefined

  const updated = db
    .update(courses)
    .set({
      aiApprovedAt: now,
      aiApprovedByAccountId: accountId,
      aiApprovalDecidedAt: now,
      aiApprovalDeniedAt: null,
    })
    .where(
      and(eq(courses.id, courseId), eq(courses.organizationId, organizationId))
    )
    .returning(courseColumns)
    .get()
  // Unreachable in practice — the same TEN-2 race every other repo function
  // in this package guards against rather than trusts away: the row was
  // just read, above, inside this same call.
  if (!updated) return undefined

  recordApprovalEvent(organizationId, courseId, action, accountId, now, db)
  return updated
}

/**
 * Revoke a course's approval (COST-8) — always a platform administrator's
 * own deliberate decision, so `accountId` is required here, unlike
 * `approveCourse`'s optional one. Clears `aiApprovedAt`/
 * `aiApprovedByAccountId` back to `null` (the course is pending again) but
 * — critically — *sets* `aiApprovalDecidedAt`, which is what stops
 * `answerQuestion`'s own lazy auto-approval from re-approving a course a
 * platform administrator just took away AI access from (`schema.ts`'s own
 * comment on that column).
 *
 * `undefined` when `courseId` does not exist, or does not belong to
 * `organizationId` (TEN-2/TEN-5).
 */
export function revokeCourseApproval(
  organizationId: string,
  courseId: string,
  accountId: string,
  now: number,
  db: Executor
): Course | undefined {
  // DATA-9 — a soft-deleted course cannot have its approval revoked
  // (nothing to revoke — it already answers nothing).
  const updated = db
    .update(courses)
    .set({
      aiApprovedAt: null,
      aiApprovedByAccountId: null,
      aiApprovalDecidedAt: now,
      // ADMIN-16 — a revoked course is plainly pending, not denied.
      aiApprovalDeniedAt: null,
    })
    .where(
      and(
        eq(courses.id, courseId),
        eq(courses.organizationId, organizationId),
        isNull(courses.deletedAt)
      )
    )
    .returning(courseColumns)
    .get()
  if (!updated) return undefined

  recordApprovalEvent(organizationId, courseId, 'revoke', accountId, now, db)
  return updated
}

type Course = Omit<
  typeof courses.$inferSelect,
  | 'aiApprovalDeniedAt'
  | 'adminsRoleId'
  | 'studentsRoleId'
  | 'adminsUsedRoleIds'
  | 'studentsUsedRoleIds'
>

/** Drops the columns `courseColumns` leaves out from a full `courses` row. */
function withoutDenial(row: typeof courses.$inferSelect): Course {
  const {
    /* eslint-disable @typescript-eslint/no-unused-vars */
    aiApprovalDeniedAt: _denied,
    adminsRoleId: _adminsRoleId,
    studentsRoleId: _studentsRoleId,
    adminsUsedRoleIds: _adminsUsedRoleIds,
    studentsUsedRoleIds: _studentsUsedRoleIds,
    /* eslint-enable @typescript-eslint/no-unused-vars */
    ...course
  } = row
  return course
}

/**
 * ADMIN-16 — whether a course's approval request currently stands denied.
 * A denial is superseded by any later decision: every one of those moves
 * `aiApprovalDecidedAt`, including one written by code that does not know
 * the denial column exists (a rollback, or a process still serving during a
 * deploy), so the two timestamps are compared rather than the column trusted
 * on its own.
 */
function isDenied(course: {
  aiApprovedAt: number | null
  aiApprovalDecidedAt: number | null
  aiApprovalDeniedAt: number | null
}): boolean {
  return (
    course.aiApprovedAt === null &&
    course.aiApprovalDeniedAt !== null &&
    course.aiApprovalDeniedAt === course.aiApprovalDecidedAt
  )
}

/** ADMIN-16 — a standing denial: when, and which administrator. */
export interface CourseDenial {
  deniedAt: number
  accountId: string | null
}

export type DenyCourseResult = 'denied' | 'already_approved' | 'not_found'

/**
 * ADMIN-16 — deny a pending course, archiving its approval request. The
 * course itself is untouched: still unapproved, still enabled, still its
 * owner's. Sets `aiApprovalDecidedAt`, so `answerQuestion`'s lazy
 * auto-approval never approves it afterwards (COST-8).
 *
 * An approved course is refused (`'already_approved'`) and left as it was.
 * Denying an already-denied course returns `'denied'` and writes nothing.
 * `'not_found'` for a missing, soft-deleted or other organization's course.
 */
export function denyCourse(
  organizationId: string,
  courseId: string,
  accountId: string,
  now: number,
  db: TransactingExecutor
): DenyCourseResult {
  return writeTransaction(db, (tx) => {
    const scope = and(
      eq(courses.id, courseId),
      eq(courses.organizationId, organizationId),
      isNull(courses.deletedAt)
    )
    const course = tx.select().from(courses).where(scope).get()
    if (!course) return 'not_found'
    if (course.aiApprovedAt !== null) return 'already_approved'
    if (isDenied(course)) return 'denied'

    tx.update(courses)
      .set({ aiApprovalDecidedAt: now, aiApprovalDeniedAt: now })
      .where(scope)
      .run()
    recordApprovalEvent(organizationId, courseId, 'deny', accountId, now, tx)
    return 'denied'
  })
}

/**
 * ADMIN-16 — every course in `organizationId` whose denial still stands,
 * keyed by course id. One read for the organization and project screens.
 */
export function listDenialsForOrganization(
  organizationId: string,
  db: Database
): Map<string, CourseDenial> {
  const rows = db
    .select()
    .from(courses)
    .where(
      and(
        eq(courses.organizationId, organizationId),
        isNotNull(courses.aiApprovalDeniedAt),
        isNull(courses.deletedAt)
      )
    )
    .all()
  const events = db
    .select()
    .from(courseApprovalEvents)
    .where(
      and(
        eq(courseApprovalEvents.organizationId, organizationId),
        eq(courseApprovalEvents.action, 'deny')
      )
    )
    .all()

  return new Map(
    rows.filter(isDenied).map((course) => [
      course.id,
      {
        deniedAt: course.aiApprovalDeniedAt as number,
        accountId:
          events.find(
            (event) =>
              event.courseId === course.id &&
              event.createdAt === course.aiApprovalDeniedAt
          )?.accountId ?? null,
      },
    ])
  )
}

/** ADMIN-16 — one course's standing denial, `undefined` when there is none. */
export function findCourseDenial(
  organizationId: string,
  courseId: string,
  db: Database
): CourseDenial | undefined {
  return listDenialsForOrganization(organizationId, db).get(courseId)
}

/**
 * `true` when `organizationId` is "an administrator's" own organization
 * (COST-8's second half of the definition: "one in an organization an
 * administrator owns") — an `owner` membership (TEN-1) held by a
 * non-disabled account whose email `isAdminEmail` accepts. `isAdminEmail` is
 * supplied by the caller rather than imported: this package holds no
 * dependency on `@bloombot/auth` (an env-reading package) at all, the same
 * "dependencies as arguments" discipline `packages/core`'s own `answer.ts`
 * holds itself to (D-29) — see `docs/DECISIONS.md` D-116 for the full
 * reasoning and where each caller gets its own real predicate from.
 *
 * Shared by `@bloombot/actions`' `courses.save`/`courses.import` (creation
 * time) and `@bloombot/core`'s `answerQuestion` (lazy auto-approval): both
 * need the identical "does this organization have an administrator owner"
 * read, and a second copy of it in each package is exactly the kind of
 * duplicated logic that drifts the moment one copy is fixed and the other
 * is not.
 */
export function isAdministratorOwnedOrganization(
  organizationId: string,
  isAdminEmail: (email: string | null | undefined) => boolean,
  db: Executor
): boolean {
  const owners = db
    .select({
      accountId: memberships.accountId,
      email: accounts.email,
      disabledAt: accounts.disabledAt,
    })
    .from(memberships)
    .innerJoin(accounts, eq(accounts.id, memberships.accountId))
    .where(
      and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.role, 'owner'),
        // DATA-9 — a soft-deleted account is not a candidate owner either.
        isNull(accounts.deletedAt)
      )
    )
    .all()

  return owners.some(
    (owner) => owner.disabledAt === null && isAdminEmail(owner.email)
  )
}

/**
 * Every active (non-disabled) `owner` membership's email for
 * `organizationId` — ADMIN-14's own "carrying the course, its project, its
 * organization and its owner" (`docs/SPEC.md` §45): the pending-approval
 * notification names who owns the organization a course landed in, not
 * merely whether one of them happens to be a platform administrator (the
 * question `isAdministratorOwnedOrganization`, just above, answers instead —
 * same query shape, a different projection of the same rows, factored out
 * here rather than duplicated).
 */
export function listActiveOwnerEmails(
  organizationId: string,
  db: Executor
): string[] {
  const owners = db
    .select({ email: accounts.email, disabledAt: accounts.disabledAt })
    .from(memberships)
    .innerJoin(accounts, eq(accounts.id, memberships.accountId))
    .where(
      and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.role, 'owner'),
        // DATA-9 — a soft-deleted account is not named here either.
        isNull(accounts.deletedAt)
      )
    )
    .all()

  return owners
    .filter((owner) => owner.disabledAt === null)
    .map((owner) => owner.email)
}

/** One row `listCoursesForApproval` below returns — everything WEB-53's admin console (next slice) needs to render one course, pending or approved. */
export interface CourseForApproval {
  courseId: string
  courseTitle: string
  projectId: string
  projectName: string
  organizationName: string
  organizationId: string
  /**
   * Every active owner's account id and email, ADMIN-4's own "who to ask"
   * for a course a platform administrator is deciding on — the id, not
   * only the email (ADMIN-12/ADMIN-7's "every project, course and account
   * named on this screen is a link"), so `apps/web`'s Courses row can link
   * each owner to its own `'admin-account'` screen rather than name it as
   * plain text.
   */
  owners: { accountId: string; email: string }[]
  createdAt: number
  aiApprovedAt: number | null
  /**
   * `null` for a pending course, and also for one approved by
   * `'auto-approve'` (this file's own module comment — no human
   * decision-maker to name). WEB-53's console shows the email rather than
   * this id; kept here too since a caller that already has the id has no
   * other way to distinguish "approved automatically" from "the account
   * that approved it was later deleted".
   */
  aiApprovedByAccountId: string | null
  /** The approving account's email — WEB-53's "who acted" — `null` under the same conditions as `aiApprovedByAccountId`. */
  aiApprovedByEmail: string | null
  /**
   * `courses.aiApprovalDecidedAt` (`schema.ts`'s own comment on the three
   * columns), passed through so a caller can tell "never decided at all" —
   * a course created before COST-8 shipped, or one that predates any
   * approval action — from "decided pending", the state a deliberate
   * revoke leaves behind. `routes/admin.ts`'s own unapprove route is
   * exactly that caller: idempotence must not skip *recording* a decision
   * merely because the course is already unapproved-looking
   * (`aiApprovedAt === null`) — only once it is already *decided* pending
   * too, or the administrator's own explicit "off" silently reverts to
   * "on" the moment `answerQuestion`'s lazy auto-approval next sees it.
   */
  aiApprovalDecidedAt: number | null
  /** ADMIN-16 — when the approval request was denied; `null` unless the denial still stands, so it doubles as "is this course on the archived list". */
  aiApprovalDeniedAt: number | null
  /** ADMIN-16 — the denying account's email, `null` when not denied (or that account is deleted). */
  aiApprovalDeniedByEmail: string | null
}

/**
 * Every course across every organization (this file's own module comment
 * has the TEN-2 exception this is), with enough for WEB-53's admin console
 * to list both pending and approved courses without a second round trip per
 * row. Newest-created first — an administrator's own queue is naturally
 * "what showed up recently that needs a decision," not an alphabetical
 * list.
 */
export function listCoursesForApproval(db: Database): CourseForApproval[] {
  const rows = db
    .select({
      courseId: courses.id,
      courseTitle: courses.title,
      organizationId: courses.organizationId,
      organizationName: organizations.name,
      projectId: projects.id,
      projectName: projects.name,
      createdAt: courses.createdAt,
      aiApprovedAt: courses.aiApprovedAt,
      aiApprovedByAccountId: courses.aiApprovedByAccountId,
      aiApprovalDecidedAt: courses.aiApprovalDecidedAt,
      aiApprovalDeniedAt: courses.aiApprovalDeniedAt,
    })
    .from(courses)
    .innerJoin(projects, eq(projects.id, courses.projectId))
    .innerJoin(organizations, eq(organizations.id, courses.organizationId))
    // DATA-9 — a soft-deleted course, project or organization does not
    // appear in the platform administrator's own approval queue either.
    .where(
      and(
        isNull(courses.deletedAt),
        isNull(projects.deletedAt),
        isNull(organizations.deletedAt)
      )
    )
    .orderBy(desc(courses.createdAt))
    .all()

  // ADMIN-16 — who denied each course whose denial still stands, from the
  // history, in one read.
  const denierByCourseId = new Map<string, string | null>()
  if (rows.some(isDenied)) {
    const deniedAtByCourseId = new Map(
      rows.filter(isDenied).map((row) => [row.courseId, row.aiApprovalDeniedAt])
    )
    for (const event of db
      .select()
      .from(courseApprovalEvents)
      .where(eq(courseApprovalEvents.action, 'deny'))
      .all()) {
      if (deniedAtByCourseId.get(event.courseId) === event.createdAt) {
        denierByCourseId.set(event.courseId, event.accountId)
      }
    }
  }

  // Approver emails, batched by id — the same "one extra query rather than
  // one per row" shape the owner-email lookup below already takes, over
  // only the (usually small) set of accounts this page's courses were
  // actually approved by.
  const approverAccountIds = [
    ...new Set(
      [
        ...rows.map((row) => row.aiApprovedByAccountId),
        ...denierByCourseId.values(),
      ].filter((id): id is string => id !== null)
    ),
  ]
  const approverEmailsByAccountId = new Map<string, string>()
  if (approverAccountIds.length > 0) {
    // DATA-9 — a soft-deleted account is not named as an approver either.
    const approverRows = db
      .select({ id: accounts.id, email: accounts.email })
      .from(accounts)
      .where(
        and(
          inArray(accounts.id, approverAccountIds),
          isNull(accounts.deletedAt)
        )
      )
      .all()
    for (const approver of approverRows) {
      approverEmailsByAccountId.set(approver.id, approver.email)
    }
  }

  // One query for every organization's active owners, rather than one per
  // course row — the same "batch the fan-out" shape `costLedger`'s own
  // cross-organization read already takes for its per-organization totals.
  const ownerRows = db
    .select({
      organizationId: memberships.organizationId,
      accountId: memberships.accountId,
      email: accounts.email,
      disabledAt: accounts.disabledAt,
    })
    .from(memberships)
    .innerJoin(accounts, eq(accounts.id, memberships.accountId))
    // DATA-9 — a soft-deleted account is not named as an owner either.
    .where(and(eq(memberships.role, 'owner'), isNull(accounts.deletedAt)))
    .all()

  const ownersByOrganizationId = new Map<
    string,
    { accountId: string; email: string }[]
  >()
  for (const owner of ownerRows) {
    if (owner.disabledAt !== null) continue
    const entry = { accountId: owner.accountId, email: owner.email }
    const existing = ownersByOrganizationId.get(owner.organizationId)
    if (existing) {
      existing.push(entry)
    } else {
      ownersByOrganizationId.set(owner.organizationId, [entry])
    }
  }

  return rows.map((row) => ({
    courseId: row.courseId,
    courseTitle: row.courseTitle,
    organizationId: row.organizationId,
    organizationName: row.organizationName,
    projectId: row.projectId,
    projectName: row.projectName,
    owners: ownersByOrganizationId.get(row.organizationId) ?? [],
    createdAt: row.createdAt,
    aiApprovedAt: row.aiApprovedAt,
    aiApprovalDecidedAt: row.aiApprovalDecidedAt,
    aiApprovalDeniedAt: isDenied(row) ? row.aiApprovalDeniedAt : null,
    aiApprovalDeniedByEmail:
      approverEmailsByAccountId.get(denierByCourseId.get(row.courseId) ?? '') ??
      null,
    aiApprovedByAccountId: row.aiApprovedByAccountId,
    aiApprovedByEmail:
      row.aiApprovedByAccountId === null
        ? null
        : (approverEmailsByAccountId.get(row.aiApprovedByAccountId) ?? null),
  }))
}
