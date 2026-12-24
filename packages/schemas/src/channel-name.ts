/**
 * SRV-14 — a browser-safe mirror of `@bloombot/discord-rest`'s
 * `normalizeChannelName` (Discord's own slugging of a text channel's name),
 * for the same reason `category-name.ts` mirrors `@bloombot/db`'s: `apps/web`
 * depends on this package alone (PLAT-2).
 * `packages/actions/tests/category-name-drift.test.ts` fails if they differ.
 */
export function normalizeChannelName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, '-')
}
