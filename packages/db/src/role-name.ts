/**
 * How two Discord role names compare: ignoring case and surrounding
 * whitespace, as `apps/worker` resolves a course's role names against a
 * server's roles. Shared by `repos/courses.ts`'s name checks and the
 * handling of a changed role (SRV-17).
 */

/**
 * SRV-10's own rework: `discordServers.scaffold`/`roster.import`
 * (`apps/worker`) resolve a course's role names against a Discord guild's
 * own roles case- and whitespace-insensitively (each handler's own
 * `resolveRoleId`) — the same normalization Discord's own UI effectively
 * imposes, since two roles differing only by case read as the same thing to
 * anyone administering the server by hand. `repos/courses.ts#findSelfConflict` has to
 * compare `adminsRole`/`studentsRole` the same way, not by exact string:
 * before this, a course naming `adminsRole: "Staff"` and
 * `studentsRole: "staff"` passed this check as two different names, and
 * `apps/worker`'s own SRV-10 role-creation code then resolved both names
 * onto the *same* Discord role — silently granting the admins-only
 * overwrite to every student. See `docs/DECISIONS.md` for the fuller
 * reasoning behind reaching into this repo from what started as a
 * worker-only slice.
 */
// PROJ-7 — `null` in, `null` out: an absent role never normalizes to a
// string another candidate's own normalized name could accidentally equal.
export function normalizeRoleName(name: string | null): string | null {
  return name === null ? null : name.trim().toLowerCase()
}

/** SRV-17 — a change between two names this calls the same is no change. */
export function isSameRoleName(a: string | null, b: string | null): boolean {
  return normalizeRoleName(a) === normalizeRoleName(b)
}
