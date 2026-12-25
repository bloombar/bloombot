/**
 * Test helper: a loopback stand-in for the SRV-6 guild-management endpoints
 * `discord-scaffold.ts`'s handler calls through `@bloombot/discord-rest` —
 * `GET`/`POST /guilds/{id}/channels` and `GET /guilds/{id}/roles` — plus,
 * since this slice, `GET /guilds/{id}/members` (ROST-10/ROST-11), which
 * `roster-import.ts`'s handler calls to resolve a roster row's Discord
 * handle. Bound to `127.0.0.1:0` so the OS picks a free port and no test in
 * this app reaches the real network. Duplicated from
 * `packages/discord-rest/tests/helpers/fake-discord-server.ts` rather than
 * imported across a package boundary test helpers are not published
 * through (that file's own module comment states the same convention),
 * narrowed to only the endpoints this app's own handler actually calls —
 * no `/token` or `/users/@me/guilds`, since this process never does an
 * OAuth exchange.
 *
 * Stateful, not fixed responses: `POST /guilds/{id}/channels` actually
 * appends the created category or channel to this fake's own per-guild
 * store and echoes it back, so a second `GET`/`POST` against the same guild
 * — including a second full run of the handler, in the same test — sees
 * exactly what the first call created. That is what lets SRV-7's
 * idempotence test assert against this fake's own recorded requests (zero
 * creates on a second run), not only against the handler's own report.
 * This fake implements no route that edits a channel or category *as a
 * whole*; `DELETE /channels/{id}` (SRV-13) is the one that removes one, so a
 * scaffold or roster test can assert it was never called. The other write, `PUT
 * /channels/{id}/permissions/{overwriteId}` (rework finding 5 of the
 * ROST-9..12 rework), is as narrow at this layer as
 * `DiscordRestClient#grantChannelMemberAccess` is at `client.ts`'s own —
 * it rewrites only the named target's own overwrite entry on a channel
 * already in this fake's own store, never the channel's
 * `name`/`parent_id`/anything else. `failNextChannelCreate`/
 * `failNextPermissionPut` let a test prove this handler catches and reports
 * a failed write per row (rework findings 4/5) rather than throwing out of
 * the whole run. A change to a category's overwrites reaches the children
 * synced with it, as on Discord.
 *
 * `POST /guilds/{id}/roles` (SRV-10) is stateful the same way `POST
 * /guilds/{id}/channels` is: the created role is appended to this guild's
 * own role list and echoed back, so a subsequent `GET /guilds/{id}/roles`
 * (or a second scaffold/import run in the same test) sees exactly what it
 * made. `failNextRoleCreate` queues a non-2xx response — a `403` for a bot
 * missing Manage Roles, say — the same failure-injection shape
 * `failNextChannelCreate` already gives channel creation.
 *
 * Finding 1 of the SRV-6..8 rework: a created `GUILD_TEXT` channel's own
 * `name` is slugged before it is stored and echoed back — lowercased, each
 * run of whitespace collapsed to a single `-` — the same transform Discord's
 * real API silently applies at creation and that this fake used to skip,
 * which is exactly why the bug this rework fixes (a declared channel with a
 * space in its name duplicating on every run) went unnoticed: a fake that
 * merely echoes whatever it was posted never disagrees with a handler that
 * only compares declared names. A `GUILD_CATEGORY`'s own `name` is left
 * untouched — Discord does not slug a category's name the same way.
 */

import { normalizeChannelName, permissionBits } from '@bloombot/discord-rest'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http'

export interface RecordedRequest {
  method: string | undefined
  path: string
  headers: IncomingMessage['headers']
  body: Record<string, unknown> | undefined
}

/** Discord's own channel-type enum (API v10) — `0` is `GUILD_TEXT`, the only type this fake slugs a created name for; see this file's own module comment. */
const CHANNEL_TYPE_GUILD_TEXT = 0

/** Discord's own real channel-name length limit (API v10) — enforced below the same way the real API would refuse a create with a `name` over this, so a test cannot see a name the real API would reject: round 3's own must-fix. Before this, this fake simply echoed back whatever name it was posted, however long, which is exactly the kind of drift the `normalizeChannelName` cleanup (this file's own module comment) was meant to end. */
const MAX_CHANNEL_NAME_LENGTH = 100

/** The most channels Discord lets one category hold; a create beyond it is a 400. */
const MAX_CHANNELS_PER_CATEGORY = 50

/** The bot's own user id this fake reports from `/users/@me`, exported so a test can assert the overwrite the scaffold grants itself. */
export const FAKE_BOT_USER_ID = 'fake-bot-user-id'

/** What Discord gives a new server's `@everyone` role, as far as channels go. */
export const DEFAULT_EVERYONE_PERMISSIONS = permissionBits([
  'view_channel',
  'send_messages',
  'read_message_history',
  'send_messages_in_threads',
  'create_public_threads',
  'create_private_threads',
  'add_reactions',
  'attach_files',
  'embed_links',
])

export class FakeDiscordGuildServer {
  readonly requests: RecordedRequest[] = []
  /**
   * Discord gives a channel posted without overwrites a copy of its
   * category's, which is what "synced" means there (SRV-18). Off unless a
   * test turns it on, since this fake does not carry a later change to the
   * category down to such a copy, as Discord would.
   */
  copyParentOverwrites = false

  private server: Server
  private guildChannels = new Map<string, unknown[]>()
  private guildRoles = new Map<string, unknown[]>()
  private guildMembers = new Map<string, unknown[]>()
  private botRoles = new Map<string, string[]>()
  private nextChannelId = 1
  private nextRoleId = 1
  private channelCreateFailureQueue: ({
    status: number
    body: unknown
  } | null)[] = []
  private permissionPutFailureQueue: { status: number; body: unknown }[] = []
  private roleCreateFailureQueue: { status: number; body: unknown }[] = []

  private channelDeleteFailureQueue: ({
    status: number
    body: unknown
  } | null)[] = []

  private overwriteDeleteFailureQueue: { status: number; body: unknown }[] = []

  private hiddenChannelIds = new Set<string>()

  private constructor(server: Server) {
    this.server = server
  }

  static start(): Promise<FakeDiscordGuildServer> {
    return new Promise((resolve) => {
      const server = createServer()
      const instance = new FakeDiscordGuildServer(server)
      server.on('request', (req, res) => {
        void instance.handle(req, res)
      })
      server.listen(0, '127.0.0.1', () => resolve(instance))
    })
  }

  get baseUrl(): string {
    const address = this.server.address()
    if (!address || typeof address === 'string') {
      throw new Error(
        'FakeDiscordGuildServer.baseUrl read before the server was listening'
      )
    }
    return `http://127.0.0.1:${address.port}`
  }

  stop(): Promise<void> {
    return new Promise((resolve, reject) => {
      this.server.close((error) => (error ? reject(error) : resolve()))
    })
  }

  /** Seed `guildId`'s existing channels/categories (Discord's own raw shape — `parent_id`, not `parentId`). */
  setGuildChannels(guildId: string, channels: unknown[]): void {
    this.guildChannels.set(guildId, [...channels])
  }

  /**
   * Opt-in: channels the bot cannot view. As Discord does, the channel listing
   * then omits them, without any error; a category stays listed while any
   * channel in it is visible.
   */
  hideFromBot(...channelIds: string[]): void {
    for (const id of channelIds) this.hiddenChannelIds.add(id)
  }

  private visibleChannels(guildId: string): unknown[] {
    const all = (this.guildChannels.get(guildId) ?? []) as {
      id?: string
      type?: number
      parent_id?: string | null
    }[]
    const hidden = (id: string | undefined) =>
      id !== undefined && this.hiddenChannelIds.has(id)
    return all.filter(
      (channel) =>
        !hidden(channel.id) ||
        (channel.type === 4 &&
          all.some(
            (child) => child.parent_id === channel.id && !hidden(child.id)
          ))
    )
  }

  /**
   * Changes one channel's overwrites. As Discord does for a category, the
   * children whose overwrites equal the category's (those "synced" with it)
   * are changed with it.
   */
  private changeOverwrites(
    channelId: string,
    change: (entries: { id?: string }[]) => unknown[]
  ): void {
    type Entry = { id?: string; type?: number; parent_id?: string | null } & {
      permission_overwrites?: { id?: string }[]
    }
    const key = (channel: Entry) =>
      (channel.permission_overwrites ?? [])
        .map((entry) => {
          const { id, type, allow, deny } = entry as Record<string, unknown>
          return [id, type, allow, deny].join(':')
        })
        .sort()
        .join()
    for (const [guildId, channels] of this.guildChannels) {
      const list = channels as Entry[]
      const target = list.find((channel) => channel.id === channelId)
      if (!target) continue
      const synced =
        target.type === 4
          ? list.filter(
              (channel) =>
                channel.parent_id === channelId && key(channel) === key(target)
            )
          : []
      const changed = new Set([target, ...synced])
      this.guildChannels.set(
        guildId,
        list.map((channel) =>
          changed.has(channel)
            ? {
                ...channel,
                permission_overwrites: change(
                  channel.permission_overwrites ?? []
                ),
              }
            : channel
        )
      )
      return
    }
  }

  /** Seed `guildId`'s roles (Discord's own raw shape — `{ id, name, ... }`). */
  setGuildRoles(guildId: string, roles: unknown[]): void {
    this.guildRoles.set(guildId, roles)
  }

  /** Seed `guildId`'s members (Discord's own raw shape — `{ user: { id, username, global_name }, nick }`) — what `roster-import.ts`'s handler resolves a roster row's `Discord` handle against. */
  /** SRV-18 — the roles the bot's own member holds in `guildId`, `@everyone` aside. */
  setBotRoles(guildId: string, roleIds: string[]): void {
    this.botRoles.set(guildId, roleIds)
  }

  setGuildMembers(guildId: string, members: unknown[]): void {
    this.guildMembers.set(guildId, members)
  }

  /** Queue one failure response for the next `POST /guilds/{id}/channels` (create), whichever guild it targets — rework finding 4: proves a handler catches one failed create per row rather than throwing out of the whole run. */
  failNextChannelCreate(
    status: number,
    body: unknown,
    afterSuccesses = 0
  ): void {
    for (let i = 0; i < afterSuccesses; i++) {
      this.channelCreateFailureQueue.push(null)
    }
    this.channelCreateFailureQueue.push({ status, body })
  }

  /** Queue one failure response for the next `PUT /channels/{id}/permissions/{id}` — rework finding 5: proves a failed access-repair is caught and reported per row, the same as a failed create. */
  failNextPermissionPut(status: number, body: unknown): void {
    this.permissionPutFailureQueue.push({ status, body })
  }

  /** SRV-17 — queue one failure for a `DELETE /channels/{id}/permissions/{id}`. */
  failNextOverwriteDelete(status: number, body: unknown): void {
    this.overwriteDeleteFailureQueue.push({ status, body })
  }

  /** Queue one failure response for the next `POST /guilds/{id}/roles` — SRV-10 requirement 6: a bot missing Manage Roles gets a 403 that must be reported and must not abort the rest of the run. */
  failNextRoleCreate(status: number, body: unknown): void {
    this.roleCreateFailureQueue.push({ status, body })
  }

  /** SRV-13 — queue one failure for a `DELETE /channels/{id}`, after letting `afterSuccesses` deletions through first, to test a partial failure. */
  failChannelDelete(status: number, body: unknown, afterSuccesses = 0): void {
    for (let i = 0; i < afterSuccesses; i++) {
      this.channelDeleteFailureQueue.push(null)
    }
    this.channelDeleteFailureQueue.push({ status, body })
  }

  /** `guildId`'s channels/categories as they stand right now — including anything a create call has appended since `setGuildChannels`, and with a `GUILD_TEXT` channel's name already slugged — the same escape hatch `packages/discord-rest`'s own `FakeDiscordServer#guildChannelsFor` provides, for a test that wants to assert on the guild's actual state rather than only on `requests`/`writeRequests()`. */
  guildChannelsFor(guildId: string): unknown[] {
    return this.guildChannels.get(guildId) ?? []
  }

  /** `guildId`'s roles as they stand right now — including any `POST /guilds/{id}/roles` create this run made (SRV-10) — the same escape hatch `guildChannelsFor` provides for channels, for a test that wants the real id a create call assigned rather than re-deriving it from a recorded request body. */
  guildRolesFor(guildId: string): unknown[] {
    return this.guildRoles.get(guildId) ?? []
  }

  /** Every `POST`/`PATCH`/`DELETE` this fake has ever received — a test's own structural proof, alongside `DiscordRestClient`'s own missing methods, that SRV-8 held: no delete call of any kind reached even a fake willing to record one. */
  writeRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.method !== 'GET')
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse
  ): Promise<void> {
    const chunks: Buffer[] = []
    for await (const chunk of req) {
      chunks.push(chunk as Buffer)
    }
    const raw = Buffer.concat(chunks).toString('utf8')
    const parsedBody = raw
      ? (JSON.parse(raw) as Record<string, unknown>)
      : undefined

    const [pathname, query] = (req.url ?? '').split('?')
    this.requests.push({
      method: req.method,
      path: req.url ?? '',
      headers: req.headers,
      body: parsedBody,
    })

    // `/users/@me` — how a scaffold run learns the bot's own user id, so it
    // can grant itself an overwrite on a category it closes to `@everyone`.
    if (pathname === '/users/@me' && req.method === 'GET') {
      this.respondJson(res, 200, { id: FAKE_BOT_USER_ID })
      return
    }

    const channelsMatch = /^\/guilds\/([^/]+)\/channels$/.exec(pathname ?? '')
    if (channelsMatch) {
      const guildId = channelsMatch[1] ?? ''
      if (req.method === 'GET') {
        this.respondJson(res, 200, this.visibleChannels(guildId))
        return
      }
      if (req.method === 'POST') {
        const queuedFailure = this.channelCreateFailureQueue.shift()
        if (queuedFailure) {
          this.respondJson(res, queuedFailure.status, queuedFailure.body)
          return
        }
        const postedName = parsedBody?.['name']
        const postedType = parsedBody?.['type']
        if (
          typeof postedName === 'string' &&
          postedName.length > MAX_CHANNEL_NAME_LENGTH
        ) {
          this.respondJson(res, 400, {
            message: 'Invalid Form Body',
            errors: {
              name: { _errors: [{ message: 'String value too long' }] },
            },
          })
          return
        }
        const parentId = parsedBody?.['parent_id']
        const siblings = (this.guildChannels.get(guildId) ?? []).filter(
          (entry) => (entry as { parent_id?: unknown }).parent_id === parentId
        )
        if (
          typeof parentId === 'string' &&
          siblings.length >= MAX_CHANNELS_PER_CATEGORY
        ) {
          this.respondJson(res, 400, {
            code: 50035,
            message: 'Invalid Form Body',
            errors: {
              parent_id: {
                _errors: [
                  {
                    code: 'CHANNEL_PARENT_MAX_CHANNELS',
                    message:
                      'Maximum number of channels in category reached (50)',
                  },
                ],
              },
            },
          })
          return
        }
        const parent = this.copyParentOverwrites
          ? ((this.guildChannels.get(guildId) ?? []).find(
              (entry) => (entry as { id?: string }).id === parentId
            ) as { permission_overwrites?: unknown[] } | undefined)
          : undefined
        const created = {
          id: String(this.nextChannelId++),
          parent_id: null,
          ...(parent?.permission_overwrites
            ? { permission_overwrites: [...parent.permission_overwrites] }
            : {}),
          ...parsedBody,
          // Finding 1 of the SRV-6..8 rework — see this file's own module
          // comment: a `GUILD_TEXT` channel's `name` is slugged the way
          // Discord's real API slugs it; a `GUILD_CATEGORY`'s is not.
          ...(postedType === CHANNEL_TYPE_GUILD_TEXT &&
          typeof postedName === 'string'
            ? { name: normalizeChannelName(postedName) }
            : {}),
        }
        const existing = this.guildChannels.get(guildId) ?? []
        this.guildChannels.set(guildId, [...existing, created])
        this.respondJson(res, 200, created)
        return
      }
    }

    const rolesMatch = /^\/guilds\/([^/]+)\/roles$/.exec(pathname ?? '')
    if (rolesMatch) {
      const guildId = rolesMatch[1] ?? ''
      if (req.method === 'GET') {
        // SRV-18 — every real server has an `@everyone` role, whose id is
        // the guild's; a test that does not seed one gets Discord's default.
        const roles = this.guildRoles.get(guildId) ?? []
        this.respondJson(
          res,
          200,
          roles.some((role) => (role as { id?: string }).id === guildId)
            ? roles
            : [
                {
                  id: guildId,
                  name: '@everyone',
                  permissions: DEFAULT_EVERYONE_PERMISSIONS,
                },
                ...roles,
              ]
        )
        return
      }
      if (req.method === 'POST') {
        const queuedFailure = this.roleCreateFailureQueue.shift()
        if (queuedFailure) {
          this.respondJson(res, queuedFailure.status, queuedFailure.body)
          return
        }
        const created = {
          id: `role-${this.nextRoleId++}`,
          ...parsedBody,
        }
        const existing = this.guildRoles.get(guildId) ?? []
        this.guildRoles.set(guildId, [...existing, created])
        this.respondJson(res, 200, created)
        return
      }
    }

    // ROST-10/ROST-11 — paginated the same way
    // `packages/discord-rest/tests/helpers/fake-discord-server.ts`'s own
    // `/guilds/{id}/members` route is, so a test can prove
    // `listGuildMembers` walks every page rather than reading only the
    // first.
    // SRV-18 — "Get Guild Member", asked only for the bot itself.
    const botMemberMatch = /^\/guilds\/([^/]+)\/members\/([^/]+)$/.exec(
      pathname ?? ''
    )
    if (req.method === 'GET' && botMemberMatch?.[2] === FAKE_BOT_USER_ID) {
      this.respondJson(res, 200, {
        roles: this.botRoles.get(botMemberMatch[1] ?? '') ?? [],
      })
      return
    }

    const membersMatch = /^\/guilds\/([^/]+)\/members$/.exec(pathname ?? '')
    if (req.method === 'GET' && membersMatch) {
      const guildId = membersMatch[1] ?? ''
      const full = this.guildMembers.get(guildId) ?? []
      const params = new URLSearchParams(query)
      const limit = Number(params.get('limit') ?? '1000')
      const after = params.get('after')
      let startIndex = 0
      if (after) {
        const index = full.findIndex(
          (member) => (member as { user?: { id?: string } }).user?.id === after
        )
        startIndex = index === -1 ? full.length : index + 1
      }
      this.respondJson(res, 200, full.slice(startIndex, startIndex + limit))
      return
    }

    // Rework finding 5 — Discord's own "Edit Channel Permissions" call,
    // `client.ts`'s one deliberate exception to "only ever `GET`/`POST`"
    // (see that file's own module comment). Narrow at this fake's own
    // layer too, matching `packages/discord-rest/tests/helpers/fake-discord-server.ts`'s
    // own route for the same endpoint: it only ever rewrites the named
    // target's own entry in the matched channel's `permission_overwrites`.
    const permissionOverwriteMatch =
      /^\/channels\/([^/]+)\/permissions\/([^/]+)$/.exec(pathname ?? '')
    if (req.method === 'PUT' && permissionOverwriteMatch) {
      const queuedFailure = this.permissionPutFailureQueue.shift()
      if (queuedFailure) {
        this.respondJson(res, queuedFailure.status, queuedFailure.body)
        return
      }
      const channelId = permissionOverwriteMatch[1] ?? ''
      const targetId = permissionOverwriteMatch[2] ?? ''
      const overwrite = {
        id: targetId,
        type: parsedBody?.['type'],
        allow: parsedBody?.['allow'],
        deny: parsedBody?.['deny'],
      }
      this.changeOverwrites(channelId, (entries) => [
        ...entries.filter((entry) => entry.id !== targetId),
        overwrite,
      ])
      res.writeHead(204)
      res.end()
      return
    }

    // SRV-17 — "Delete Channel Permission": one target's overwrite, nothing
    // else.
    if (req.method === 'DELETE' && permissionOverwriteMatch) {
      const queuedFailure = this.overwriteDeleteFailureQueue.shift()
      if (queuedFailure) {
        this.respondJson(res, queuedFailure.status, queuedFailure.body)
        return
      }
      const [, channelId, targetId] = permissionOverwriteMatch
      this.changeOverwrites(channelId ?? '', (entries) =>
        entries.filter((entry) => entry.id !== targetId)
      )
      res.writeHead(204)
      res.end()
      return
    }

    // SRV-13 — "Delete/Close Channel", for a category too. Deleting a
    // category leaves its children behind with no parent, as Discord does.
    const channelMatch = /^\/channels\/([^/]+)$/.exec(pathname ?? '')
    if (req.method === 'DELETE' && channelMatch) {
      const queuedFailure = this.channelDeleteFailureQueue.shift()
      if (queuedFailure) {
        this.respondJson(res, queuedFailure.status, queuedFailure.body)
        return
      }
      const channelId = channelMatch[1] ?? ''
      for (const [guildId, channels] of this.guildChannels) {
        const found = channels.find(
          (channel) => (channel as { id?: string }).id === channelId
        )
        if (!found) continue
        this.guildChannels.set(
          guildId,
          channels
            .filter((channel) => channel !== found)
            .map((channel) =>
              (channel as { parent_id?: string }).parent_id === channelId
                ? { ...(channel as object), parent_id: null }
                : channel
            )
        )
        this.respondJson(res, 200, found)
        return
      }
    }

    res.writeHead(404)
    res.end()
  }

  private respondJson(
    res: ServerResponse,
    status: number,
    body: unknown
  ): void {
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  }
}
