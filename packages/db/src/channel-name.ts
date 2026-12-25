/**
 * SRV-16 — a mirror of `@bloombot/discord-rest`'s `normalizeChannelName`
 * (Discord's own slugging of a text channel's name), which this package does
 * not depend on. `packages/actions/tests/category-name-drift.test.ts` fails if
 * they differ.
 */
export function normalizeChannelName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-')
}
