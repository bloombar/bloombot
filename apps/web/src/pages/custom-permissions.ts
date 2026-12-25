/**
 * SRV-18: whether a category's or channel's recorded permissions differ from
 * what Bloombot would set with none recorded, which is when the editor says so.
 */

import type { RecordedPermissions } from '../api/types.js'

/** Allow and deny per subject, as one comparable string. */
function fingerprint(permissions: RecordedPermissions): string {
  return JSON.stringify(
    (['everyone', 'admins', 'students'] as const).map((subject) => {
      const entry = permissions[subject]
      return entry
        ? [[...entry.allow].sort(), [...entry.deny].sort()]
        : undefined
    })
  )
}

const access = { allow: ['view_channel', 'send_messages'], deny: [] }
const hidden = { allow: [], deny: ['view_channel'] }

/** What a row gets with nothing recorded (SRV-2, SRV-3); an ordinary channel inherits. */
const USUAL = {
  category: fingerprint({ everyone: hidden, admins: access, students: access }),
  adminsOnly: fingerprint({ everyone: hidden, admins: access }),
}

export function hasCustomPermissions(
  permissions: RecordedPermissions | undefined,
  kind: 'category' | 'adminsOnly' | 'channel'
): boolean {
  if (
    !permissions ||
    !(permissions.everyone ?? permissions.admins ?? permissions.students)
  ) {
    return false
  }
  return kind === 'channel' || fingerprint(permissions) !== USUAL[kind]
}
