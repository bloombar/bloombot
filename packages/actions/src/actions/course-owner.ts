/**
 * The one check for who may delete a course, shared by `courses.softDelete`
 * (WEB-72/DATA-7) and `discordServers.deleteCourse` (SRV-15), so the second
 * can never be open to somebody the first refuses.
 */

import { memberships, type Executor } from '@bloombot/db'

import { ActionRefusedError } from '../errors.js'

/**
 * The caller's account id, if they are an owner of the organization. Anyone
 * else is refused (ACT-3); the refusal reads as not-found (TEN-5).
 */
export function requireCourseDeleter(
  organizationId: string,
  accountId: string | undefined,
  db: Executor
): string {
  if (!accountId) throw new ActionRefusedError()
  const membership = memberships.getMembership(organizationId, accountId, db)
  if (!membership || membership.role !== 'owner') {
    throw new ActionRefusedError()
  }
  return accountId
}
