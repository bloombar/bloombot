/** SRV-18/PORT-9: the table of permission names, and what may pass. */

import { describe, expect, it } from 'vitest'

import {
  hasPermissions,
  heldPermissions,
  opensToEveryone,
  permissionLabel,
  permissionBits,
  permissionNames,
  PERMISSION_NAMES,
  safePermissions,
} from '../src/index.js'

describe('permission names', () => {
  it("uses Discord's own bits", () => {
    expect(permissionBits(['view_channel'])).toBe('1024')
    expect(permissionBits(['send_messages'])).toBe('2048')
    expect(permissionBits(['manage_channels'])).toBe('16')
    expect(permissionBits(['manage_roles'])).toBe('268435456')
    expect(permissionBits(['send_messages_in_threads'])).toBe('274877906944')
    expect(permissionBits(['nonsense'])).toBe('0')
  })

  it('round-trips every name, and counts the bits it does not know', () => {
    expect(permissionNames(permissionBits(PERMISSION_NAMES))).toEqual({
      names: PERMISSION_NAMES,
      unknown: 0,
    })
    expect(permissionNames(String((1n << 60n) | (1n << 47n) | 1024n))).toEqual({
      names: ['view_channel'],
      unknown: 2,
    })
    expect(permissionNames('not a number')).toEqual({ names: [], unknown: 0 })
  })
})

describe('safePermissions', () => {
  const powers = [
    'administrator',
    'manage_channels',
    'manage_roles',
    'manage_webhooks',
    'manage_messages',
    'manage_threads',
    'manage_events',
    'mention_everyone',
  ]

  it('drops management ALLOWs for everyone and students, but not for admins', () => {
    const { permissions, dropped } = safePermissions({
      everyone: { allow: powers, deny: [] },
      students: { allow: [...powers, 'view_channel'], deny: [] },
      admins: { allow: powers, deny: [] },
    })
    expect(permissions).toEqual({
      students: { allow: ['view_channel'], deny: [] },
      admins: { allow: powers, deny: [] },
    })
    expect(dropped).toBe(powers.length * 2)
  })

  it('always keeps a deny, which wins over an allow, and drops unknown names', () => {
    expect(
      safePermissions({
        students: {
          allow: ['send_messages', 'bogus'],
          deny: ['manage_channels', 'send_messages'],
        },
      })
    ).toEqual({
      permissions: {
        students: { allow: [], deny: ['manage_channels', 'send_messages'] },
      },
      dropped: 1,
    })
  })

  it('allows nobody but admins to view an admins-only channel', () => {
    expect(
      safePermissions(
        {
          everyone: { allow: ['view_channel'], deny: [] },
          students: { allow: ['view_channel', 'add_reactions'], deny: [] },
          admins: { allow: ['view_channel'], deny: [] },
        },
        { adminsOnly: true }
      )
    ).toEqual({
      permissions: {
        students: { allow: ['add_reactions'], deny: [] },
        admins: { allow: ['view_channel'], deny: [] },
      },
      dropped: 2,
    })
  })

  it('says whether there is anything to apply', () => {
    expect(hasPermissions(null)).toBe(false)
    expect(hasPermissions({})).toBe(false)
    expect(hasPermissions({ admins: { allow: [], deny: [] } })).toBe(true)
  })
})

describe('heldPermissions', () => {
  it('is every role’s together, without manage_roles short of Administrator', () => {
    const held = heldPermissions([
      permissionBits(['view_channel']),
      permissionBits(['send_messages', 'manage_roles']),
    ])
    expect([...held].sort()).toEqual(['send_messages', 'view_channel'])
    expect(heldPermissions([permissionBits(['administrator'])]).size).toBe(
      PERMISSION_NAMES.length
    )
  })

  it('has a readable name for each', () => {
    expect(permissionLabel('send_messages_in_threads')).toBe(
      'Send Messages In Threads'
    )
  })
})

describe('opensToEveryone', () => {
  const both = { admins: true, students: true }
  const deny = { allow: [], deny: ['view_channel'] }
  const allow = { allow: ['view_channel'], deny: [] }

  it('says whether what would be applied hides it from @everyone', () => {
    expect(opensToEveryone({ everyone: deny, students: allow }, both)).toBe(
      false
    )
    expect(opensToEveryone({ students: allow }, both)).toBe(true)
    expect(opensToEveryone({ everyone: allow }, both)).toBe(true)
  })

  it('counts the denies of a role the course does not name, which fall on everyone', () => {
    expect(
      opensToEveryone(
        { students: { allow: [], deny: ['send_messages'] } },
        { admins: true, students: false }
      )
    ).toBe(true)
  })

  it.each(['admins', 'students'] as const)(
    'does not count as open what an unnamed %s role’s view deny closes',
    (role) => {
      expect(
        opensToEveryone(
          { [role]: deny },
          { admins: true, students: true, [role]: false }
        )
      ).toBe(false)
    }
  )

  it('leaves it to what is inherited when nothing would be applied', () => {
    expect(opensToEveryone({}, both)).toBeUndefined()
    expect(
      opensToEveryone({ students: allow }, { admins: true, students: false })
    ).toBeUndefined()
  })
})
