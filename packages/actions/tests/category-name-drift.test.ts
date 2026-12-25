/**
 * WEB-51: `apps/web` duplicates `@bloombot/db`'s own `normalizeCategoryName`
 * as `@bloombot/schemas`'s own copy of the same name — `apps/web` cannot
 * depend on `@bloombot/db` at all (PLAT-2), so the client-side same-course
 * duplicate check and the server's PROJ-3/BOT-13 refusal each carry their
 * own copy of the identical comparison. This package is the one place in
 * the workspace that already depends on both (`package.json`), so it is
 * where a drift between the two would actually be caught — running the same
 * inputs through both and failing the moment they disagree, rather than
 * trusting the two module comments to stay in sync by hand.
 */

import { describe, expect, it } from 'vitest'

import {
  normalizeCategoryName as dbNormalizeCategoryName,
  normalizeChannelName as dbNormalizeChannelName,
} from '@bloombot/db'
import { normalizeChannelName as discordNormalizeChannelName } from '@bloombot/discord-rest'
import {
  normalizeCategoryName as schemasNormalizeCategoryName,
  normalizeChannelName as schemasNormalizeChannelName,
} from '@bloombot/schemas'

describe('normalizeCategoryName: @bloombot/db and @bloombot/schemas agree', () => {
  const inputs = [
    'Web Design',
    'WEB DESIGN',
    ' web  DESIGN ',
    'WebDesign',
    'Web-Design',
    'Web\tDesign\n',
    '',
    '   ',
    'GLOBAL - abc123',
    'global-abc123',
  ]

  it.each(inputs)('normalizes %j identically', (input) => {
    expect(schemasNormalizeCategoryName(input)).toBe(
      dbNormalizeCategoryName(input)
    )
  })
})

// SRV-14 — the same arrangement for channel names.
describe('normalizeChannelName: @bloombot/discord-rest and @bloombot/schemas agree', () => {
  it.each([
    'General Chat',
    '  Office   Hours ',
    'a\tb\n',
    'already-slugged',
    '',
  ])('normalizes %j identically', (input) => {
    expect(schemasNormalizeChannelName(input)).toBe(
      discordNormalizeChannelName(input)
    )
    expect(dbNormalizeChannelName(input)).toBe(
      discordNormalizeChannelName(input)
    )
  })
})
