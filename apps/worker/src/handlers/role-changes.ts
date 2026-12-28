/**
 * SRV-17/SRV-19: what a job that writes role permissions does about a course's
 * roles first. Shared by the scaffold, the sync and roster import.
 */

import { courses, isSameRoleName, jobs, type Database } from '@bloombot/db'
import type { JobContext } from '@bloombot/jobs'

type Course = NonNullable<ReturnType<typeof courses.getCourse>>
type Role = 'admins' | 'students'
type RoleIds = ReturnType<typeof courses.getRoleIds>

/**
 * Refuses, for good, while one role's name is one the other had and that change
 * has not reached Discord: writing or moving it would hand one group the
 * other's access, or take it away. Refusing before a role is used also keeps
 * one name from being remembered for both, so the advice below always works.
 */
function refuseSwappedRoles(course: Course, job: string): void {
  const admins = course.pendingAdminsRoles ?? []
  const students = course.pendingStudentsRoles ?? []
  const among = (name: string | null, others: string[]) =>
    name !== null && others.some((other) => isSameRoleName(name, other))

  const taken: string[] = []
  if (among(course.adminsRole, students)) {
    taken.push(
      `the admins role is now “${course.adminsRole}”, which the students role had`
    )
  }
  if (among(course.studentsRole, admins)) {
    taken.push(
      `the students role is now “${course.studentsRole}”, which the admins role had`
    )
  }

  // A cleared role's waiting change never applies: there is no role to move to.
  const cleared =
    among(course.studentsRole, admins) && course.adminsRole === null
      ? 'admins'
      : among(course.adminsRole, students) && course.studentsRole === null
        ? 'students'
        : undefined

  let message: string
  if (cleared) {
    message = `${taken.join(', and ')}. The ${cleared} role is cleared, so that change cannot reach Discord. Give that role a different name and save. The old one can be used for it only after the ${cleared} role has a new name and a sync has run, or after Discord is turned off for this course and on again.`
  } else if (taken.length > 0) {
    const which = taken.length > 1 ? 'each of those roles' : 'that role'
    message = `${taken.join(', and ')}, and that change has not reached Discord. Give ${which} a name neither role has had, for now (a temporary one, not an empty one), save and sync. Once nothing is waiting, set the name you want and sync again.`
  } else if (admins.some((name) => among(name, students))) {
    message =
      'both roles are waiting to move from the same earlier name. Turn Discord off for this course and save, then turn it on again, which forgets every waiting change.'
  } else {
    return
  }
  throw Object.assign(new Error(`${job}: ${message}`), { permanent: true })
}

/** SRV-19 — what a job's result says about the names of the course's roles. */
export interface RoleNameReport {
  /** Roles renamed in Discord, whose new names the course took. */
  renamedRoles?: { role: Role; from: string; to: string }[]
  /**
   * Roles renamed in Discord where another role has the saved name, which was
   * kept: `name` is the saved one, `nowCalled` the renamed role's.
   */
  keptRoleNames?: { role: Role; name: string; nowCalled: string }[]
}

const permanent = (message: string) =>
  Object.assign(new Error(message), { permanent: true })

/**
 * Adds what this attempt found to what earlier ones did, kept in the job's
 * payload: a retry finds the names already taken and must still report them.
 */
function rememberRoleNames(
  found: Required<RoleNameReport>,
  earlierInRun: RoleNameReport,
  context: JobContext
): Required<RoleNameReport> {
  const { organizationId, jobId, db } = context
  const stored = jobs.getJob(organizationId, jobId, db)?.payload
  const payload = (stored ? JSON.parse(stored) : {}) as Record<string, unknown>
  const earlier = (payload['roleNames'] ?? {}) as RoleNameReport
  const renamed = new Map(
    (earlier.renamedRoles ?? []).map((entry) => [entry.role, entry])
  )
  for (const entry of [
    ...(earlierInRun.renamedRoles ?? []),
    ...found.renamedRoles,
  ]) {
    const before = renamed.get(entry.role)
    // Renamed twice during one job: from the first name to the last.
    const from =
      before && isSameRoleName(before.to, entry.from) ? before.from : entry.from
    renamed.set(entry.role, { ...entry, from })
  }
  const kept = new Map(
    [
      ...(earlier.keptRoleNames ?? []),
      ...(earlierInRun.keptRoleNames ?? []),
      ...found.keptRoleNames,
    ].map((entry) => [entry.role, entry])
  )
  const all = {
    renamedRoles: [...renamed.values()],
    keptRoleNames: [...kept.values()],
  }
  if (all.renamedRoles.length + all.keptRoleNames.length > 0) {
    jobs.updateRunningJobPayload(
      organizationId,
      jobId,
      { ...payload, roleNames: all },
      db
    )
  }
  return all
}

/**
 * SRV-19 — fails for good where a Discord role this course has used for one
 * role would be found or adopted for the other: where it now has a name the
 * other has, or had before a change still waiting. That holds whether or not
 * the other role has an id, and whatever has been saved for either since. The
 * way out is in Discord, so the message says which roles to rename.
 */
function refuseOtherRolesIds(
  course: Course,
  ids: RoleIds,
  roles: { id: string; name: string }[],
  renames: courses.RoleRename[],
  job: string
): void {
  const of = (role: Role) =>
    role === 'admins'
      ? {
          name: course.adminsRole,
          earlier: course.pendingAdminsRoles ?? [],
          current: ids?.admins,
          used: ids?.usedAdmins ?? [],
        }
      : {
          name: course.studentsRole,
          earlier: course.pendingStudentsRoles ?? [],
          current: ids?.students,
          used: ids?.usedStudents ?? [],
        }

  const found: string[] = []
  /**
   * Discord roles someone may have meant for the other role: its name has no
   * stored id, as after a save that entered it.
   */
  const reused: { name: string; role: Role }[] = []
  for (const role of ['admins', 'students'] as const) {
    const other = role === 'admins' ? 'students' : 'admins'
    const mine = of(role)
    const theirs = of(other)
    const theirNames = [
      theirs.name,
      ...theirs.earlier,
      renames.find((entry) => entry.role === other)?.to ?? null,
    ].filter((name) => name !== null)
    for (const entry of roles) {
      if (!mine.used.includes(entry.id)) continue
      if (!theirNames.some((name) => isSameRoleName(name, entry.name))) continue
      if (
        !theirs.current &&
        entry.id !== mine.current &&
        theirs.name !== null &&
        isSameRoleName(theirs.name, entry.name)
      ) {
        reused.push({ name: entry.name.trim(), role: other })
      }
      // The name it had, where that can be told.
      const before =
        entry.id === mine.current
          ? mine.name
          : mine.current
            ? undefined
            : (mine.earlier.at(-1) ?? mine.name)
      const suggestion =
        before && !theirNames.some((name) => isSameRoleName(name, before))
          ? `“${before}”, for instance`
          : 'a new name, for instance'
      found.push(
        `the role named “${entry.name.trim()}”, which this course used for ${role} (to ${suggestion})`
      )
    }
  }
  if (found.length === 0) return
  // Renaming such a role would only have an empty one made in its place.
  const onPurpose = reused
    .map(
      ({ name, role }) =>
        ` If you mean “${name}” to be the ${role} role, turn Discord off for the course and save, then turn it on again and save: this also forgets any role change still waiting. “${name}” keeps the access it has in Discord now, and existing channels are not changed, so give it access to them by hand in Discord where it lacks it.`
    )
    .join('')
  throw permanent(
    `${job}: using the course’s role names now would give one group the other’s access. In Discord, rename ${found.join(', and ')}, to a name this course does not use for its other role, then try again.${onPurpose}`
  )
}

/**
 * SRV-19 — takes the new name of a role renamed in Discord, so it is not taken
 * for missing and made again. Call before any role is resolved, created or
 * granted, and use the course returned. `ids` must be read with the course,
 * before the server is: a save in between then fails the job instead of going
 * unseen. `roles` are the server's, and `earlierInRun` what an earlier call in
 * this run reported.
 *
 * Fails for good, storing nothing, where the course cannot take a new name,
 * where `refuseSwappedRoles` does, or `refuseOtherRolesIds` (two names
 * exchanged, say): using the names would hand one group the other's access.
 */
export function reconcileRenamedRoles(
  course: Course,
  ids: RoleIds,
  roles: { id: string; name: string }[],
  context: JobContext,
  job: string,
  earlierInRun: RoleNameReport = {}
): { course: Course; report: RoleNameReport } {
  const { organizationId, db } = context
  // SRV-17 — first, so that its own advice is given for its own state.
  refuseSwappedRoles(course, job)
  const saved = { admins: course.adminsRole, students: course.studentsRole }
  const named = (name: string) =>
    roles.filter((role) => isSameRoleName(role.name, name))

  const renames: courses.RoleRename[] = []
  const kept: Required<RoleNameReport>['keptRoleNames'] = []
  for (const role of ['admins', 'students'] as const) {
    const name = saved[role]
    const id = ids?.[role]
    if (name === null || !id) continue
    // Gone from the server: deleted, so found or made by name as before.
    const held = roles.find((entry) => entry.id === id)
    if (!held || isSameRoleName(held.name, name)) continue
    if (named(name).length > 0) {
      kept.push({ role, name, nowCalled: held.name })
    } else {
      renames.push({ role, id, from: name, to: held.name.trim() })
    }
  }

  refuseOtherRolesIds(course, ids, roles, renames, job)

  const shared = renames.find((entry) => named(entry.to).length > 1)
  if (shared) {
    throw permanent(
      `${job}: the ${shared.role} role “${shared.from}” was renamed “${shared.to}” in Discord, but more than one role in the server has that name. Rename one of them, then try again.`
    )
  }

  // Written before the names are stored, so that no crash between loses them.
  const all = rememberRoleNames(
    {
      renamedRoles: renames.map(({ role, from, to }) => ({ role, from, to })),
      keptRoleNames: kept,
    },
    earlierInRun,
    context
  )

  let current = course
  if (renames.length > 0) {
    const result = courses.adoptRoleNames(
      organizationId,
      course.id,
      { discordServerId: course.discordServerId, renames },
      db
    )
    if (!result.ok) {
      if (result.reason === 'changed') {
        throw new Error(
          `${job}: the course’s roles or server changed while this ran. Run it again.`
        )
      }
      const what = renames
        .map(
          ({ role, from, to }) =>
            `the ${role} role “${from}” was renamed “${to}”`
        )
        .join(' and ')
      throw permanent(
        `${job}: ${what} in Discord, and the course cannot take that name. ${result.conflict.message} Give it another name in Discord, then try again.`
      )
    }
    current = { ...course, ...result.course }
  }

  // Only what the course's names still bear out.
  const nameOf = (role: Role) =>
    role === 'admins' ? current.adminsRole : current.studentsRole
  const renamedRoles = all.renamedRoles.filter(
    (entry) =>
      isSameRoleName(nameOf(entry.role), entry.to) &&
      !isSameRoleName(entry.from, entry.to)
  )
  const keptRoleNames = all.keptRoleNames.filter((entry) =>
    isSameRoleName(nameOf(entry.role), entry.name)
  )
  return {
    course: current,
    report: {
      ...(renamedRoles.length > 0 ? { renamedRoles } : {}),
      ...(keptRoleNames.length > 0 ? { keptRoleNames } : {}),
    },
  }
}

/**
 * Records that the course's role is about to be given access on Discord. Call
 * before any write that could grant it. A save made since the course was read
 * fails the job, which reads it again when retried.
 */
export function recordRoleUse(
  course: Course,
  role: Role,
  /** SRV-19 — the Discord role found or made for the name. */
  roleId: string,
  context: { organizationId: string; db: Database },
  job: string
): void {
  const name = role === 'admins' ? course.adminsRole : course.studentsRole
  if (name === null) return
  const recorded = courses.markRoleUsed(
    context.organizationId,
    course.id,
    role,
    { name, discordServerId: course.discordServerId, roleId },
    context.db
  )
  if (!recorded) {
    throw new Error(
      `${job}: the course’s roles or server changed while this ran. Run it again.`
    )
  }
}
