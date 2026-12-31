/**
 * MCP-2: the tool surface is an explicit allowlist, not everything
 * `createPlatformRegistry` happens to register. The first test below is
 * the requirement itself — it fails without `buildToolDefinitions`'s own
 * allowlist filter (proved by temporarily deriving the tool list from
 * `registry.list()` instead of `MCP_TOOL_SURFACE`, which makes this test
 * fail the moment a fresh action is registered into the test registry).
 *
 * `EXPECTED_DESTRUCTIVE`, below, is the same idiom
 * `packages/actions/tests/access-audit.test.ts` already uses for ACT-5: an
 * exhaustive table, keyed by every name in `MCP_TOOL_SURFACE`, that a
 * reviewer reads and edits by hand. `destructive: true` alone (with no
 * table cross-checking it) catches an entry gaining the marker unasked but
 * never catches one *losing* it — a rework finding: `courses.save` shipped
 * on the surface entirely unmarked despite deleting every category and
 * channel on every call, and the suite stayed green throughout, because
 * nothing pinned what the array *should* say. This table does: a tool
 * added to `MCP_TOOL_SURFACE` with no matching row here fails the first
 * test below, and a tool whose `destructive` flag stops matching this
 * table's own value fails the second — so weakening (or strengthening) the
 * marker is a one-line diff a reviewer actually sees, the same as ACT-5's
 * own descriptor table.
 */

import {
  ActionRegistry,
  createPlatformRegistry,
  type Action,
} from '@bloombot/actions'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import {
  buildToolDefinitions,
  MCP_TOOL_SURFACE,
  type ToolSurfaceEntry,
} from '../src/tool-surface.js'

/** A harmless action with no relationship to anything on the real allowlist — registering this and nothing else proves whether `buildToolDefinitions` leaks it in. */
function buildLeakProbeAction(): Action<
  'test.leakProbe',
  Record<string, never>,
  { ok: true },
  { ok: true }
> {
  return {
    name: 'test.leakProbe',
    description:
      'A fresh action registered only to prove it does not leak onto the MCP tool surface by default.',
    inputSchema: z.object({}),
    policy: {
      descriptor: { resource: 'organization', access: 'read' },
      resolve: () => ({ ok: true }),
    },
    execute: () => ({ ok: true }),
  }
}

/**
 * Every entry `MCP_TOOL_SURFACE` names, and whether this repository has
 * deliberately decided it is destructive (MCP-4) — see `tool-surface.ts`'s
 * own module comment for the reasoning behind each `true` below.
 */
const EXPECTED_DESTRUCTIVE: Record<string, boolean> = {
  'projects.list': false,
  'courses.list': false,
  'courses.get': false,
  'courseAttachments.list': false,
  'courseInstructions.list': false,
  'discordServers.list': false,
  'enrolments.listForPerson': false,
  'enrolments.checkAccess': false,
  'costLedger.organizationUsage': false,
  'jobs.get': false,
  'projects.create': false,
  'projects.archive': false,
  'projects.unarchive': false,
  'projects.rename': false,
  'projects.duplicate': false,
  // WEB-57 — reversible the same way `projects.rename` above already is.
  'organizations.rename': false,
  // Replaces every category and channel on every call — see this file's
  // own module comment and `tool-surface.ts`'s.
  'courses.save': true,
  // ACT-7 — never touches categories or channels, unlike `courses.save`.
  'courses.updateSettings': false,
  'courses.enable': false,
  'courses.disable': false,
  'courseInstructions.save': false,
  'courseInstructions.restore': false,
  'courseJoinLinks.create': false,
  'courseJoinLinks.revoke': false,
  'enrolments.end': false,
  // Deletes a knowledge-file from the model provider and this platform's
  // own record of it, with no restore path.
  'courseAttachments.detach': true,
  // SRV-12 — ordinary writes, each naming the one category or channel it
  // acts on.
  'courseChannels.addCategory': false,
  'courseChannels.renameCategory': false,
  // Removes a category and every channel declared inside it, with no
  // restore path.
  'courseChannels.removeCategory': true,
  'courseChannels.addChannel': false,
  'courseChannels.updateChannel': false,
  // Removes a single channel, with no restore path.
  'courseChannels.removeChannel': true,
  // MCP-10 — deletes and discards nothing (SRV-7/SRV-8), but its effects are
  // visible to every member of a live Discord server the moment it runs.
  'discordServers.scaffold': true,
}

describe('MCP-2 — the tool surface is chosen, not derived', () => {
  // SRV-13 — deleting from a live Discord server is never an assistant's to do.
  it('does not expose the Discord deletions, though they are registered', () => {
    const registry = createPlatformRegistry()
    const registered = registry.catalog().map((entry) => entry.name)
    const exposed = buildToolDefinitions(registry).map(
      (definition) => definition.name
    )
    for (const name of [
      'discordServers.deleteCategory',
      'discordServers.deleteChannel',
      'discordServers.deleteCourse',
      // SRV-21
      'discordServers.listRemovals',
      'discordServers.deleteRemoved',
      'discordServers.forgetRemoved',
    ]) {
      expect(registered).toContain(name)
      expect(exposed).not.toContain(name)
    }
  })

  // SRV-14 — what it finds is reviewed and saved in the panel.
  it('does not expose the Discord sync, though it is registered', () => {
    const registry = createPlatformRegistry()
    expect(registry.catalog().map((entry) => entry.name)).toContain(
      'discordServers.sync'
    )
    expect(
      buildToolDefinitions(registry).map((definition) => definition.name)
    ).not.toContain('discordServers.sync')
  })

  it('does not expose a newly registered action that is not on the allowlist', () => {
    // The real platform registry (so every allowlisted action already
    // resolves) plus one brand-new action nothing added to `MCP_TOOL_SURFACE`
    // — this is exactly what happens when a future slice registers a new
    // action into `createPlatformRegistry` without also editing this
    // file's own allowlist. This test fails without `buildToolDefinitions`'s
    // allowlist filter: replace it with `registry.list()` and this action
    // appears in the output.
    const registry = createPlatformRegistry()
    registry.register(buildLeakProbeAction())

    const names = buildToolDefinitions(registry).map(
      (definition) => definition.name
    )
    expect(names).not.toContain('test.leakProbe')
  })

  it('exposes every allowlisted action once resolved against the real platform registry, and nothing else', () => {
    const registry = createPlatformRegistry()
    const definitions = buildToolDefinitions(registry)

    expect(definitions.map((definition) => definition.name).sort()).toEqual(
      [...MCP_TOOL_SURFACE.map((entry) => entry.actionName)].sort()
    )
  })

  it('throws at startup if the allowlist names an action that is not actually registered', () => {
    // An empty registry: every name in MCP_TOOL_SURFACE is "missing" from
    // it, so this is the same failure a typo or a renamed action would
    // produce — loud, not a silently shrunken tool list.
    const registry = new ActionRegistry()
    expect(() => buildToolDefinitions(registry)).toThrow(
      /is not registered in the platform's action registry/
    )
  })

  it("merges a required organizationId into every tool's own input schema", () => {
    const registry = createPlatformRegistry()
    for (const definition of buildToolDefinitions(registry)) {
      const schema = definition.inputSchema as {
        properties?: Record<string, unknown>
        required?: string[]
      }
      expect(schema.properties?.['organizationId']).toBeDefined()
      expect(schema.required).toContain('organizationId')
    }
  })

  describe('EXPECTED_DESTRUCTIVE — the ACT-5-style access-audit idiom, applied to MCP-4', () => {
    it('has a row for every action MCP_TOOL_SURFACE names — an entry added there with no row here fails here, not silently', () => {
      const surfaceNames = MCP_TOOL_SURFACE.map(
        (entry) => entry.actionName
      ).sort()
      const tableNames = Object.keys(EXPECTED_DESTRUCTIVE).sort()
      expect(tableNames).toEqual(surfaceNames)
    })

    it("matches MCP_TOOL_SURFACE's own destructive flag for every entry — a flag that drifts from this table fails here", () => {
      const registry = createPlatformRegistry()
      const actual = Object.fromEntries(
        buildToolDefinitions(registry).map((definition) => [
          definition.name,
          definition.destructive,
        ])
      )
      expect(actual).toEqual(EXPECTED_DESTRUCTIVE)
    })
  })

  it('throws if a destructive entry has no describeTarget — a confirmation with nothing to say what it destroys is not a real confirmation', () => {
    const registry = createPlatformRegistry()
    const surface: ToolSurfaceEntry[] = [
      { actionName: 'courseAttachments.detach', destructive: true },
    ]
    expect(() => buildToolDefinitions(registry, surface)).toThrow(
      /is marked destructive but has no describeTarget/
    )
  })

  it('buildToolDefinitions accepts an injected surface, for a test that needs a tool the real allowlist does not have (MCP-5)', () => {
    const registry = new ActionRegistry()
    registry.register(buildLeakProbeAction())
    const surface: ToolSurfaceEntry[] = [{ actionName: 'test.leakProbe' }]

    const definitions = buildToolDefinitions(registry, surface)

    expect(definitions.map((definition) => definition.name)).toEqual([
      'test.leakProbe',
    ])
  })

  describe("jobs.get's output is reduced to an allowlist — a job's own payload and result can each carry PII (a roster CSV; a roster-import report's own students) this surface must not hand to a model", () => {
    it('keeps only the allowed fields, dropping payload and result entirely — not merely one key inside them', () => {
      const registry = createPlatformRegistry()
      const jobsGet = buildToolDefinitions(registry).find(
        (definition) => definition.name === 'jobs.get'
      )
      expect(jobsGet?.sanitizeOutput).toBeTypeOf('function')

      const sanitized = jobsGet?.sanitizeOutput?.({
        id: 'job-1',
        kind: 'roster.import',
        status: 'succeeded',
        attempts: 1,
        maxAttempts: 5,
        lastError: null,
        payload: {
          courseId: 'course-1',
          csvText: 'name,email\nA,a@example.edu',
        },
        // A real completed roster-import job's own `result` shape
        // (`RosterImportReport`) — PII in several fields at once, the same
        // way the real report this was found live against carries it.
        result: {
          courseId: 'course-1',
          guildId: 'guild-1',
          peopleCreated: [{ line: 2, discord: 'ada#1', personId: 'p1' }],
          unresolvedHandles: [
            { line: 3, discord: 'bob#2', email: 'bob@school.edu' },
          ],
          channelsCreated: [
            {
              line: 2,
              email: 'ada@school.edu',
              channelName: 'ada',
              category: 'Week 1',
            },
          ],
        },
        createdAt: 1,
        updatedAt: 2,
      })

      expect(sanitized).not.toHaveProperty('payload')
      expect(sanitized).not.toHaveProperty('result')
      expect(sanitized).toEqual({
        id: 'job-1',
        kind: 'roster.import',
        status: 'succeeded',
        attempts: 1,
        maxAttempts: 5,
        lastError: null,
        createdAt: 1,
        updatedAt: 2,
      })
      // The allowlist's own point, stated as the actual property under
      // test rather than a key name: no address or handle survives
      // anywhere in the sanitized output, serialized or not.
      expect(JSON.stringify(sanitized)).not.toContain('school.edu')
      expect(JSON.stringify(sanitized)).not.toContain('#1')
      expect(JSON.stringify(sanitized)).not.toContain('#2')
    })

    it('leaves a non-object output untouched, rather than throwing', () => {
      const registry = createPlatformRegistry()
      const jobsGet = buildToolDefinitions(registry).find(
        (definition) => definition.name === 'jobs.get'
      )
      expect(jobsGet?.sanitizeOutput?.(null)).toBeNull()
      expect(jobsGet?.sanitizeOutput?.('not an object')).toBe('not an object')
    })
  })
})

// TEN-11 — the scaffold confirmation says plainly when the course uses no
// Discord, instead of naming a server that will never be built in.
describe('discordServers.scaffold confirmation text (TEN-11)', () => {
  const describeTarget = MCP_TOOL_SURFACE.find(
    (entry) => entry.actionName === 'discordServers.scaffold'
  )?.describeTarget

  it('names the server for a course that uses Discord', () => {
    expect(
      describeTarget?.(
        {
          title: 'Web Design',
          discordServerId: 'guild-1',
          discordEnabled: true,
        },
        {}
      )
    ).toContain('Discord server guild-1')
  })

  it('says the scaffold will be refused for a course that uses no Discord', () => {
    const text = describeTarget?.(
      {
        title: 'Web Design',
        discordServerId: null,
        discordEnabled: false,
      },
      {}
    )
    expect(text).toContain('uses no Discord')
    expect(text).toContain('Web Design')
  })
})
