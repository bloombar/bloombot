/**
 * SRV-18/PORT-9: permissions arriving from outside — a save or an imported
 * file — are untrusted. This is their input schema, and what is stored of them.
 */

import type { schema } from '@bloombot/db'
import { isPermissionName, safePermissions } from '@bloombot/discord-rest'
import { z } from 'zod'

const names = z.array(
  z.string().refine(isPermissionName, {
    error: (issue) =>
      `“${String(issue.input)}” is not a Discord permission Bloombot knows.`,
  })
)
const subject = z.strictObject({ allow: names, deny: names })
const count = z.number().int().nonnegative().optional()

/** What `courses.save` accepts for a new category or channel. */
export const permissionsInputSchema = z.strictObject({
  everyone: subject.optional(),
  admins: subject.optional(),
  students: subject.optional(),
  otherRoles: count,
  members: count,
  dropped: count,
})

/** Those, without anything `safePermissions` will not carry, which is counted. */
export function storedPermissions(
  input: z.infer<typeof permissionsInputSchema> | undefined,
  adminsOnly = false
): schema.StoredPermissions | undefined {
  if (!input) return undefined
  const { otherRoles, members, dropped = 0, ...subjects } = input
  const safe = safePermissions(subjects, { adminsOnly })
  const total = dropped + safe.dropped
  return {
    ...safe.permissions,
    ...(otherRoles ? { otherRoles } : {}),
    ...(members ? { members } : {}),
    ...(total > 0 ? { dropped: total } : {}),
  }
}

/** A save's category list with every row's permissions made safe. */
export function storedCategories<
  Channel extends {
    adminsOnly: boolean
    permissions?: z.infer<typeof permissionsInputSchema> | undefined
  },
  Category extends {
    channels: Channel[]
    permissions?: z.infer<typeof permissionsInputSchema> | undefined
  },
>(categories: Category[]) {
  return categories.map((category) => ({
    ...category,
    permissions: storedPermissions(category.permissions),
    channels: category.channels.map((channel) => ({
      ...channel,
      permissions: storedPermissions(channel.permissions, channel.adminsOnly),
    })),
  }))
}
