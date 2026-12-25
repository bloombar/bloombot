/**
 * Actions over `packages/db`'s `projects` repo (PROJ-1, PROJ-2, PROJ-4,
 * PROJ-5, PROJ-6), proving the action shape against a real repository —
 * `projects.create`, `projects.archive`, `projects.unarchive`,
 * `projects.list` (PROJ-5's read), `projects.duplicate` (PROJ-4) and
 * `projects.rename` (PROJ-6).
 */

import {
  courses,
  courseWebSources,
  deletions,
  memberships,
  organizations,
  projects,
  writeTransaction,
  type Database,
} from '@bloombot/db'
import { z } from 'zod'

import {
  enqueueCourseApprovalNotifyPending,
  enqueueRemoveDeletedContentBytes,
} from './courses.js'
import { ActionConflictError, ActionRefusedError } from '../errors.js'
import type { Action } from '../types.js'

type Organization = ReturnType<typeof organizations.getOrganizationById>
type Project = NonNullable<ReturnType<typeof projects.getProject>>

const createInputSchema = z.object({
  name: z.string().min(1),
})
type CreateInput = z.infer<typeof createInputSchema>

/**
 * Finding 3 (rework pass): `createProject` (`repos/projects.ts`) leaves a
 * name collision unhandled by design (D-12) — a fresh id can never have
 * collided with anything before its own insert, so the repo just lets
 * `projects_org_name_active_unique` (`schema.ts`) throw
 * `SQLITE_CONSTRAINT_UNIQUE` rather than wrap its own return type. This
 * package is exactly the layer D-12 leaves that for: every other write here
 * converts a repo-level collision into `ActionConflictError` (D-18), so a
 * duplicate project name has to as well, rather than reach the caller as an
 * unmapped 500 (`HTTP_STATUS_BY_ACTION_ERROR`, `errors.ts`, has no entry for
 * a raw driver error).
 */
function isUniqueNameConstraintError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error as { code?: unknown }).code === 'SQLITE_CONSTRAINT_UNIQUE'
  )
}

/**
 * `projects.create` has no existing project to resolve — the record it
 * protects is the *organization* a new project is created inside, so the
 * policy resolves that instead (still tenant-scoped: `getOrganizationById`
 * only ever returns the organization named by `organizationId` itself).
 */
export const createProjectAction: Action<
  'projects.create',
  CreateInput,
  NonNullable<Organization>,
  Project
> = {
  name: 'projects.create',
  description:
    "Create a project (a term or cohort) in the caller's organization.",
  inputSchema: createInputSchema,
  policy: {
    descriptor: { resource: 'organization', access: 'write' },
    resolve: (_input, context) =>
      organizations.getOrganizationById(context.organizationId, context.db),
  },
  execute: ({ organizationId, input, db }) => {
    try {
      return projects.createProject(organizationId, { name: input.name }, db)
    } catch (error) {
      if (!isUniqueNameConstraintError(error)) throw error
      // The database just refused this exact write for this exact reason,
      // so the conflicting row is there to find — the same fallback
      // `renameProject` (`repos/projects.ts`) uses for the race where it was
      // renamed or archived between the failed write and this lookup.
      const conflictingProject = projects
        .listProjects(organizationId, db)
        .find((project) => project.name === input.name)
      // Typed as `ProjectNameConflict` (not an inline object literal passed
      // straight to `ActionConflictError`) so this matches the same shape
      // `renameProject`'s own fallback builds, rather than tripping
      // `ActionConflictError`'s excess-property check on `name` and
      // `conflictingProjectId`.
      const conflict: projects.ProjectNameConflict = {
        message: `Project name "${input.name}" is already used by another active project in this organization.`,
        name: input.name,
        conflictingProjectId: conflictingProject?.id ?? '',
      }
      throw new ActionConflictError(conflict)
    }
  },
}

const listInputSchema = z
  .object({
    // Finding 8 (rework pass): PROJ-5 itself says nothing about archived
    // projects — this defaults to excluding them because `listProjects`
    // (`repos/projects.ts`) already does, and PROJ-2's own reasoning for
    // that default ("what is currently in use" is the common case) applies
    // here unchanged; `includeArchived: true` opts into seeing everything,
    // e.g. for an admin view that lists past terms too.
    includeArchived: z.boolean().optional(),
  })
  // Finding 5 (rework pass): every field here is optional, so `{}` already
  // validates — but a body-less `POST` (`routes/actions.ts`) hands
  // `dispatch` `undefined`, not `{}`, and a bare `z.object` refuses
  // `undefined` at the top level regardless of what is optional inside it.
  // `.default({})` makes "no input at all" and "`{}`" the same call, the way
  // this action's own browser client and every direct-`dispatch` test
  // already treat them.
  .default({})
type ListInput = z.infer<typeof listInputSchema>

/**
 * PROJ-5: list the caller's own organization's projects. No existing project
 * to resolve, the same reason `projects.create`'s own policy resolves the
 * organization instead — a read is authorized the same way a write is, not
 * exempted from having a policy at all.
 */
export const listProjectsAction: Action<
  'projects.list',
  ListInput,
  NonNullable<Organization>,
  Project[]
> = {
  name: 'projects.list',
  description:
    "List the caller's organization's projects, archived ones included on request.",
  inputSchema: listInputSchema,
  policy: {
    descriptor: { resource: 'organization', access: 'read' },
    resolve: (_input, context) =>
      organizations.getOrganizationById(context.organizationId, context.db),
  },
  execute: ({ organizationId, input, db }) =>
    // `exactOptionalPropertyTypes`: only pass `includeArchived` through when
    // the caller actually supplied it, rather than `undefined` explicitly —
    // the same "omitted, not merely `undefined`" distinction `courses.save`'s
    // own `keepOrClear` (`actions/courses.ts`) is written against.
    projects.listProjects(organizationId, db, {
      ...(input.includeArchived !== undefined
        ? { includeArchived: input.includeArchived }
        : {}),
    }),
}

const projectIdInputSchema = z.object({
  projectId: z.string().min(1),
})
type ProjectIdInput = z.infer<typeof projectIdInputSchema>

/** Both `projects.archive` and `projects.unarchive` resolve the same way: the project named by `input.projectId`, scoped to the caller's organization (ACT-2) — not a different organization's project of the same id. */
function resolveOwnProject(
  input: ProjectIdInput,
  context: { organizationId: string; db: Database }
): Project | undefined {
  return projects.getProject(
    context.organizationId,
    input.projectId,
    context.db
  )
}

export const archiveProjectAction: Action<
  'projects.archive',
  ProjectIdInput,
  Project,
  { archived: boolean }
> = {
  name: 'projects.archive',
  description:
    'Archive a project (PROJ-2), stopping its courses from routing without deleting them.',
  inputSchema: projectIdInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'write' },
    resolve: resolveOwnProject,
  },
  // `entity.id`, not `input.projectId` — the id the policy already resolved
  // and checked, not the raw one a caller supplied (ACT-2).
  execute: ({ organizationId, entity, db }) => {
    // Finding 4 (rework pass): `archiveProject`'s return is rows-changed,
    // not state — archiving an already-archived project changes `0` rows
    // (its own no-op treatment of the case, `repos/projects.ts`), not a
    // failure. There is no conflict case for archiving, so the project is
    // archived either way once this returns; report that state, not the
    // row count, matching how `projects.unarchive` (below) already reports
    // its own idempotent case honestly.
    projects.archiveProject(organizationId, entity.id, db)
    return { archived: true }
  },
}

export const unarchiveProjectAction: Action<
  'projects.unarchive',
  ProjectIdInput,
  Project,
  Project
> = {
  name: 'projects.unarchive',
  description:
    'Unarchive a project (PROJ-2), resuming routing for its enabled courses.',
  inputSchema: projectIdInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'write' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, db }) => {
    const result = projects.unarchiveProject(organizationId, entity.id, db)
    // `undefined` only if the project vanished between `resolve` and here —
    // a race nothing in this package causes on purpose, but still refused
    // rather than thrown raw (ACT-3's same refusal, not a new error shape).
    if (!result) throw new ActionRefusedError()
    // PROJ-3/PROJ-2's own collision, named (unlike ACT-3's refusal above) —
    // see `docs/DECISIONS.md` for why that asymmetry is deliberate.
    if (!result.ok) throw new ActionConflictError(result.conflict)
    return result.project
  },
}

const renameInputSchema = z.object({
  projectId: z.string().min(1),
  name: z.string().min(1),
})
type RenameInput = z.infer<typeof renameInputSchema>

/**
 * PROJ-6: rename a project, over `renameProject` (`repos/projects.ts`),
 * which has been sitting there with no caller. `renameProject` already
 * enforces PROJ-1's active-name uniqueness and already builds the "collides
 * with project X" refusal itself — this action does not re-detect that
 * race, only converts the repo's own `SaveProjectResult` into the
 * `ActionConflictError` shape every other write in this file already uses
 * (D-18), the same conversion `projects.unarchive` (above) does for
 * `UnarchiveProjectResult`.
 */
export const renameProjectAction: Action<
  'projects.rename',
  RenameInput,
  Project,
  Project
> = {
  name: 'projects.rename',
  description: 'Rename a project (PROJ-6), leaving its courses untouched.',
  inputSchema: renameInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'write' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, input, db }) => {
    const result = projects.renameProject(
      organizationId,
      entity.id,
      input.name,
      db
    )
    // `undefined` only if the project vanished between `resolve` and here —
    // a race nothing in this package causes on purpose, the same guard
    // `projects.unarchive` (above) holds itself to.
    if (!result) throw new ActionRefusedError()
    if (!result.ok) throw new ActionConflictError(result.conflict)
    return result.project
  },
}

const duplicateInputSchema = z.object({
  projectId: z.string().min(1),
  // The new project's own name — required, not derived (e.g. "Copy of X"),
  // since `createProject` would only have to refuse a collision on a guessed
  // name anyway; asking the caller for one up front matches `projects.create`'s
  // own input.
  name: z.string().min(1),
})
type DuplicateInput = z.infer<typeof duplicateInputSchema>

/**
 * What `projects.duplicate` reports: the new project itself, how many
 * courses were copied into it, and that every one of them was created
 * disabled (finding 7 of the PROJ-4/5/TEN-7/8 rework) — a caller who
 * duplicates a term and finds nothing routing should not have to issue a
 * second `courses.list` just to learn why; the answer is right here.
 */
export interface DuplicateProjectOutput {
  project: Project
  coursesCopied: number
  /** Always `true` — see the PROJ-3 decision below — named rather than
   *  typed as `boolean` so a caller reading this shape cannot mistake it
   *  for a flag that could ever come back `false`. */
  coursesDisabled: true
}

/**
 * PROJ-4: copy a project into a new one, bringing its courses with their
 * categories, channels, instructions and settings — rosters and transcripts
 * are per-course/per-person tables `courses.createCourse` never touches, so
 * leaving them alone needs no special handling here, only not copying them.
 * Knowledge-file attachments are *not* copied (see `docs/DECISIONS.md`):
 * they are provider-side objects (`courseAttachments.attach`'s own upload,
 * a vector store) this action has no business re-uploading on a course's
 * behalf. A course's own websites (FILE-6/MDL-9) carry none of that
 * weight — a plain, instructor-visible row this platform already owns
 * outright, the same "settings," not "provider state" — so they *are*
 * copied, below, the same as `promptId`/`instructions`/`vectorStoreId`.
 *
 * PROJ-3 decision (`docs/DECISIONS.md`): every copied course is created
 * *disabled*, regardless of the source course's own `enabled` flag. A
 * duplicate's courses carry the same category and role names as their
 * originals — exactly the collision PROJ-3 forbids among enabled courses —
 * so enabling them immediately is refused the same way any other PROJ-3
 * collision would be; copying disabled instead means the duplicate can
 * never itself put the organization in a state PROJ-3 would have refused,
 * whether or not the source project is archived.
 *
 * The whole copy — the new project and every course copied into it — runs
 * inside one transaction (finding 1 of the PROJ-4/5/TEN-7/8 rework): a
 * database fault or a process crash partway through used to leave a new
 * project committed with only some of its courses, indistinguishable from a
 * complete duplicate, while also consuming the chosen name — a retry under
 * the same name was refused as a collision with the very stub the failure
 * left behind. `projects.createProject` and `courses.createCourse` both
 * accept `Executor`/`TransactingExecutor` now (`repos/projects.ts`,
 * `repos/courses.ts`), not just a top-level `Database`, so this can open one
 * `db.transaction(...)` and pass its `tx` through every write below; a
 * failure anywhere in the loop rolls the whole thing back, including the
 * project insert, so the name is free again for a retry.
 */
export const duplicateProjectAction: Action<
  'projects.duplicate',
  DuplicateInput,
  Project,
  DuplicateProjectOutput
> = {
  name: 'projects.duplicate',
  description:
    'Copy a project (PROJ-4) into a new one, bringing its courses, categories, channels, instructions and settings — disabled — and leaving rosters and transcripts untouched.',
  inputSchema: duplicateInputSchema,
  policy: {
    descriptor: { resource: 'organization', access: 'write' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, input, db }) => {
    // ADMIN-14 — every course this duplicate creates is pending
    // (`enqueueCourseApprovalNotifyPending`'s own doc comment, `courses.js`:
    // this action never calls `approveIfAdministratorOwned` at all, unlike
    // `courses.save`/`courses.import`). Collected inside the transaction
    // below, then enqueued once it commits — the outer, non-transactional
    // `db`, never `tx` itself, the same ordering `courses.import`'s own
    // execute holds itself to for the identical reason.
    const createdCourseIds: string[] = []
    const output = writeTransaction(db, (tx): DuplicateProjectOutput => {
      let newProject: Project
      try {
        newProject = projects.createProject(
          organizationId,
          { name: input.name },
          tx
        )
      } catch (error) {
        // The same D-12 collision `projects.create` converts, above — a
        // duplicate's own chosen name can collide with an existing project
        // exactly the way a fresh one can.
        if (!isUniqueNameConstraintError(error)) throw error
        const conflictingProject = projects
          .listProjects(organizationId, tx)
          .find((project) => project.name === input.name)
        const conflict: projects.ProjectNameConflict = {
          message: `Project name "${input.name}" is already used by another active project in this organization.`,
          name: input.name,
          conflictingProjectId: conflictingProject?.id ?? '',
        }
        throw new ActionConflictError(conflict)
      }

      let coursesCopied = 0
      for (const courseRow of courses.listCourses(organizationId, tx, {
        projectId: entity.id,
      })) {
        // `listCourses` returns base rows only — categories and channels come
        // from `getCourse`, the same split `repos/courses.ts`'s own comment
        // documents.
        const source = courses.getCourse(organizationId, courseRow.id, tx)
        // Finding 2 of the PROJ-4/5/TEN-7/8 rework: `source` missing here
        // means a course this same transaction just listed could not be
        // re-read a moment later — every other guard in this file throws
        // rather than silently accepts a partial result, and skipping this
        // course used to return success with an incomplete duplicate
        // nothing told the caller about.
        if (!source) throw new ActionRefusedError()

        const result = courses.createCourse(
          organizationId,
          {
            projectId: newProject.id,
            title: source.title,
            // ROST-13 — no `filePrefix` to copy: the column is gone.
            enabled: false, // PROJ-3 decision, above.
            adminsRole: source.adminsRole,
            studentsRole: source.studentsRole,
            promptId: source.promptId,
            instructions: source.instructions,
            model: source.model,
            vectorStoreId: source.vectorStoreId,
            maxRequestsPerDay: source.maxRequestsPerDay,
            conversationScope: source.conversationScope,
            // ENRL-13/ENRL-14 (must-fix 3, review round 1) — copied like
            // every other setting here, not silently dropped: rolling a
            // term forward is exactly when an instructor who ticked either
            // box needs it to carry over, and a duplicate that quietly
            // reverted to the defaults would answer or admit differently
            // from its source with nothing telling anyone why.
            selfEnrolFromDiscord: source.selfEnrolFromDiscord,
            answerUnenrolled: source.answerUnenrolled,
            // TEN-9 (also-fix, coordinator round 1 rework) — copied like
            // every other field above, not dropped: rolling a term forward
            // in a two-binding organization is the natural next thing an
            // instructor does after this slice, and a duplicate that
            // silently forgot which server its source routed in would need
            // every copied course edited by hand before any of them could
            // be enabled again.
            discordServerId: source.discordServerId,
            // TEN-11 — a duplicate of a no-Discord course is a no-Discord
            // course (the server id above is already null for it).
            discordEnabled: source.discordEnabled,
            categories: source.categories.map((category) => ({
              name: category.name,
              // SRV-18 — recorded permissions are part of the course.
              permissions: category.permissions,
              // SRV-16 — a private channel is this term's people, not
              // part of the course being rolled forward.
              channels: category.channels
                .filter((channel) => !channel.private)
                .map((channel) => ({
                  name: channel.name,
                  adminsOnly: channel.adminsOnly,
                  permissions: channel.permissions,
                })),
            })),
          },
          tx
        )
        // `enabled: false` means `createCourse` never runs PROJ-3's
        // *cross-course* check (its own guard, `input.enabled &&
        // projectResult.project.archivedAt === null`), and `newProject.id`
        // was created in this organization moments earlier — that half is
        // genuinely unreachable in practice. `createCourse`'s own
        // *self*-conflict check (`findSelfConflict`, `repos/courses.ts`)
        // is not guarded by `enabled` at all, though, and since SRV-10
        // round 3 it is no longer vacuous either: `source` is copied
        // verbatim, including its `adminsRole`/`studentsRole`, and a
        // course saved before that check's normalized comparison existed
        // can be stored with an aliasing pair (must-fix 1's own
        // grandfathering — a save that leaves such a pair untouched still
        // goes through). Duplicating that course is a *create*, which
        // `findSelfConflict` always checks, so this branch is genuinely
        // reachable for such a source course, and the whole duplicate
        // (every course in the project, not just this one) fails as soon
        // as it is reached. The message names which course caused it —
        // `result.conflict.message` alone says only that some role name
        // collided, not which of potentially several courses in this
        // project it came from.
        if (!result.ok) {
          throw new ActionConflictError({
            ...result.conflict,
            message: `Course "${source.title}": ${result.conflict.message}`,
          })
        }

        // FILE-6/MDL-9 (also-fix) — copied the same as every other field
        // above, not dropped: without this, rolling a term forward
        // silently lost every course's own websites while `coursesCopied`
        // still reported success, and an instructor would not learn a
        // duplicated course answers ungrounded until a student asked it
        // something the original's websites used to cover.
        for (const webSource of courseWebSources.listWebSourcesForCourse(
          organizationId,
          source.id,
          tx
        )) {
          courseWebSources.addWebSource(
            organizationId,
            { courseId: result.course.id, domain: webSource.domain },
            tx
          )
        }

        coursesCopied += 1
        // ADMIN-14 — named for the enqueue after this transaction commits
        // (this action's own `execute`, above); collected rather than
        // enqueued here since `tx` is still open and `enqueueJob`
        // (`@bloombot/db`) does not accept one.
        createdCourseIds.push(result.course.id)
      }

      return { project: newProject, coursesCopied, coursesDisabled: true }
    })

    for (const courseId of createdCourseIds) {
      enqueueCourseApprovalNotifyPending(organizationId, courseId, db)
    }
    return output
  },
}

/** PROJ-9's `projects.delete` needs the caller's own account id, the same reason `courses.ts`'s identically-named helper gives — see that file's own doc comment. */
function requireAccountId(accountId: string | undefined): string {
  if (!accountId) throw new ActionRefusedError()
  return accountId
}

/**
 * PROJ-9: preview what deleting a project would remove — PROJ-8's own
 * per-course counts, totalled across every course in it, plus how many
 * courses will go. Read access only, the same "a preview is a read"
 * reasoning `courses.ts#previewDeleteCourseAction`'s own doc comment gives.
 */
export const previewDeleteProjectAction: Action<
  'projects.previewDelete',
  ProjectIdInput,
  Project,
  deletions.ProjectDeletionPreview
> = {
  name: 'projects.previewDelete',
  description:
    'Preview deleting a project (PROJ-9): PROJ-8’s own counts, totalled across every course in it, plus how many courses will go.',
  inputSchema: projectIdInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'read' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, db }) => {
    const preview = deletions.previewProjectDeletion(
      organizationId,
      entity.id,
      db
    )
    // Same TEN-2 race every other action in this file guards against, not
    // asserted away — the policy already proved this project exists and
    // belongs to this organization moments earlier.
    if (!preview) throw new ActionRefusedError()
    return preview
  },
}

/**
 * PROJ-9: permanently delete a project — every course in it exactly as
 * `courses.delete` describes, then the project itself, in one transaction
 * (`@bloombot/db`'s `deletions.ts#deleteProject` does the actual removal).
 *
 * PROJ-11: this is the *irreversible* half of PROJ-9, so it takes the same
 * owner check `projects.softDelete` (below) already holds itself to — the
 * same fix `courses.ts#deleteCourseAction` gets, for the identical reason
 * (an adversarial review found the permanent path checking no role at all
 * while the reversible delete of the same project was owner-only). Retired
 * from the ordinary UI (`useProjectMenu.tsx`'s row kebab calls
 * `projects.softDelete` now, same as the Danger zone); kept as an
 * administrative capability rather than removed — see `docs/DECISIONS.md`
 * for why.
 */
export const deleteProjectAction: Action<
  'projects.delete',
  ProjectIdInput,
  Project,
  deletions.ProjectDeletionPreview
> = {
  name: 'projects.delete',
  description:
    'Permanently delete a project (PROJ-9) and every course in it — categories and channels, knowledge files, conversations and their messages, enrolments and join links. Spending already recorded survives. Only an existing owner of the organization may call this. Cannot be undone.',
  inputSchema: projectIdInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'write' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, accountId, db }) => {
    const deletedByAccountId = requireAccountId(accountId)

    // PROJ-11/TEN-5 — the same `callerMembership` owner check
    // `projects.softDelete` below holds itself to: a non-owner member is
    // refused (`ActionRefusedError`, ACT-3), reading as not-found the same
    // way every other TEN-5 refusal in this file does.
    const callerMembership = memberships.getMembership(
      organizationId,
      deletedByAccountId,
      db
    )
    if (!callerMembership || callerMembership.role !== 'owner') {
      throw new ActionRefusedError()
    }

    const result = deletions.deleteProject(
      organizationId,
      entity.id,
      { deletedByAccountId },
      db
    )
    if (!result) throw new ActionRefusedError()
    // Only after the delete actually committed — same reason
    // `courses.ts#deleteCourseAction` gives. `result.byteRemovals` — one
    // `CourseByteRemoval` per course this project owned — was gathered
    // inside that same transaction, not read separately here.
    enqueueRemoveDeletedContentBytes(organizationId, result.byteRemovals, db)
    return result.preview
  },
}

/**
 * WEB-72/DATA-7 — soft-delete a project: marks it (and, with the same
 * timestamp, every live course — and each of those courses' own
 * conversations — it owns, `@bloombot/db`'s
 * `projects.ts#softDeleteProject`'s own doc comment) rather than removing
 * it. Reversible within the deployment's retention window (a platform
 * administrator's own restore, not built by this slice); permanent once
 * DATA-8's sweep runs.
 *
 * Distinct from `projects.delete` (PROJ-9, above) — that action
 * *permanently* wipes a project outright, no restore, ever; this one is what
 * `useProjectMenu.tsx`'s own row kebab and the Danger zone both call now
 * (PROJ-11). The two share the identical owner check below rather than one
 * being the guarded path and the other not.
 *
 * **Only an existing owner of the organization may call this** — the same
 * `callerMembership` check `organizations.ts#softDeleteOrganizationAction`/
 * `courses.ts#softDeleteCourseAction` both hold themselves to, for the
 * identical reason (a policy cannot see the caller's own account id). A
 * non-owner member is refused (`ActionRefusedError`, ACT-3) — TEN-5: the
 * refusal reads as not-found.
 */
export const softDeleteProjectAction: Action<
  'projects.softDelete',
  ProjectIdInput,
  Project,
  Project
> = {
  name: 'projects.softDelete',
  description:
    "Delete a project (WEB-72/DATA-7): reversible for the deployment's retention window, then permanent. Only an existing owner of the organization may call this.",
  inputSchema: projectIdInputSchema,
  policy: {
    descriptor: { resource: 'project', access: 'write' },
    resolve: resolveOwnProject,
  },
  execute: ({ organizationId, entity, accountId, db }) => {
    if (!accountId) throw new ActionRefusedError()

    const callerMembership = memberships.getMembership(
      organizationId,
      accountId,
      db
    )
    if (!callerMembership || callerMembership.role !== 'owner') {
      throw new ActionRefusedError()
    }

    const deleted = projects.softDeleteProject(
      organizationId,
      entity.id,
      accountId,
      db
    )
    // Same TEN-2 race every other write in this file guards against, not
    // asserted away — the policy already proved this project exists moments
    // earlier.
    if (!deleted) throw new ActionRefusedError()
    return deleted
  },
}
