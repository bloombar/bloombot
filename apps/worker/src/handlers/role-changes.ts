/**
 * SRV-17: what a job that writes role permissions does about a course's roles
 * first. Shared by the scaffold, the sync and roster import.
 */

import { courses, isSameRoleName, type Database } from '@bloombot/db'

type Course = NonNullable<ReturnType<typeof courses.getCourse>>

/**
 * Refuses, for good, while one role's name is one the other had and that change
 * has not reached Discord: writing or moving it would hand one group the
 * other's access, or take it away. Refusing before a role is used also keeps
 * one name from being remembered for both, so the advice below always works.
 */
export function refuseSwappedRoles(course: Course, job: string): void {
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

/**
 * Records that the course's role is about to be given access on Discord. Call
 * before any write that could grant it. A save made since the course was read
 * fails the job, which reads it again when retried.
 */
export function recordRoleUse(
  course: Course,
  role: 'admins' | 'students',
  context: { organizationId: string; db: Database },
  job: string
): void {
  const name = role === 'admins' ? course.adminsRole : course.studentsRole
  if (name === null) return
  const recorded = courses.markRoleUsed(
    context.organizationId,
    course.id,
    role,
    { name, discordServerId: course.discordServerId },
    context.db
  )
  if (!recorded) {
    throw new Error(
      `${job}: the course’s roles or server changed while this ran. Run it again.`
    )
  }
}
