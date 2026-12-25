/**
 * Test helper: an in-memory `DiscordRestClient` (`@bloombot/discord-rest`'s
 * port) — no loopback server, no network at all, the same "a plain object
 * implementing the port" shape `build-test-app.ts#createFakeGoogleVerifier`
 * already uses for `GoogleIdTokenVerifier`. Records every call so a test can
 * assert what `routes/discord-servers.ts` actually sent — in particular,
 * that the returned access token is never handed to anything beyond the two
 * calls it exists for (TEN-4: discarded afterward).
 */

import type {
  DiscordChannel,
  DiscordGuildMember,
  DiscordGuildSummary,
  DiscordIdentifiedUser,
  DiscordOAuthToken,
  DiscordRestClient,
  DiscordRole,
} from '@bloombot/discord-rest'

export interface ExchangeCall {
  code: string
  redirectUri: string
  codeVerifier: string
}

export interface FakeDiscordRestClient extends DiscordRestClient {
  exchangeCalls: ExchangeCall[]
  getUserGuildsCalls: string[]
  getBotGuildsCalls: string[]
  getCurrentUserCalls: string[]
}

export interface FakeDiscordRestClientOptions {
  /** The access token `exchangeAuthorizationCode` resolves with. Defaults to a distinctive, greppable value so a test can prove it never reaches a log or the database. */
  accessToken?: string
  /** What `getUserGuilds` resolves with — the caller's own guild list, `owner`/`permissions` and all. */
  userGuilds?: DiscordGuildSummary[]
  /** What `getBotGuilds` resolves with — the guilds the bot itself is a member of. */
  botGuilds?: DiscordGuildSummary[]
  /** What `getCurrentUser` (LINK-7) resolves with — the connecting caller's own real snowflake and username. Defaults to a distinctive, greppable id/username pair. */
  currentUser?: DiscordIdentifiedUser
  /** When set, `exchangeAuthorizationCode` rejects with this instead of resolving — a Discord REST failure a route must let propagate to `errorMiddleware`, not swallow. */
  exchangeError?: Error
}

export const FAKE_DISCORD_USER_ID = 'fake-discord-user-id'

export const FAKE_DISCORD_ACCESS_TOKEN = 'fake-discord-user-access-token'

export function createFakeDiscordRestClient(
  options: FakeDiscordRestClientOptions = {}
): FakeDiscordRestClient {
  const exchangeCalls: ExchangeCall[] = []
  const getUserGuildsCalls: string[] = []
  const getBotGuildsCalls: string[] = []
  const getCurrentUserCalls: string[] = []
  const accessToken = options.accessToken ?? FAKE_DISCORD_ACCESS_TOKEN

  return {
    exchangeCalls,
    getUserGuildsCalls,
    getBotGuildsCalls,
    getCurrentUserCalls,

    exchangeAuthorizationCode(input): Promise<DiscordOAuthToken> {
      exchangeCalls.push(input)
      if (options.exchangeError) return Promise.reject(options.exchangeError)
      return Promise.resolve({
        accessToken,
        tokenType: 'Bearer',
        scope: 'identify guilds bot',
        expiresIn: 604800,
      })
    },

    getUserGuilds(userAccessToken): Promise<DiscordGuildSummary[]> {
      getUserGuildsCalls.push(userAccessToken)
      return Promise.resolve(options.userGuilds ?? [])
    },

    getBotGuilds(botToken): Promise<DiscordGuildSummary[]> {
      getBotGuildsCalls.push(botToken)
      return Promise.resolve(options.botGuilds ?? [])
    },

    getCurrentUser(userAccessToken): Promise<DiscordIdentifiedUser> {
      getCurrentUserCalls.push(userAccessToken)
      return Promise.resolve(
        options.currentUser ?? {
          id: FAKE_DISCORD_USER_ID,
          username: 'fake-discord-username',
        }
      )
    },

    // SRV-6's guild-management calls, and ROST-10/ROST-11's
    // `listGuildMembers` alongside them — `apps/api` never scaffolds a
    // server or imports a roster itself (both are `apps/worker`'s own
    // handlers, over the queue), so nothing in this app's routes calls
    // these; they exist only so this fake keeps satisfying
    // `DiscordRestClient` as that port grows.
    listGuildChannels(): Promise<DiscordChannel[]> {
      return Promise.resolve([])
    },
    listGuildRoles(): Promise<DiscordRole[]> {
      return Promise.resolve([])
    },
    listGuildMembers(): Promise<DiscordGuildMember[]> {
      return Promise.resolve([])
    },
    createGuildCategory(_botToken, _guildId, input): Promise<DiscordChannel> {
      return Promise.resolve({
        id: 'fake-category-id',
        type: 4,
        name: input.name,
        parentId: null,
      })
    },
    createGuildChannel(_botToken, _guildId, input): Promise<DiscordChannel> {
      return Promise.resolve({
        id: 'fake-channel-id',
        type: 0,
        name: input.name,
        parentId: input.parentId,
      })
    },
    // SRV-10's own addition — same reasoning as the guild-management calls
    // above: nothing in `apps/api`'s own routes calls this (it is
    // `discord-scaffold.ts`/`roster-import.ts`'s alone), so this fake only
    // needs to keep satisfying `DiscordRestClient` as that port grows.
    createGuildRole(_botToken, _guildId, input): Promise<DiscordRole> {
      return Promise.resolve({ id: 'fake-role-id', name: input.name })
    },
    // Rework finding 5's own narrow addition — same reasoning as the
    // guild-management calls above: nothing in `apps/api`'s own routes
    // calls this (it is `roster-import.ts`'s alone), so this fake only
    // needs to keep satisfying `DiscordRestClient` as that port grows.
    grantChannelMemberAccess(): Promise<void> {
      return Promise.resolve()
    },

    getBotUserId(): Promise<string> {
      return Promise.resolve('fake-bot-user-id')
    },

    // SRV-13 — `apps/api` only enqueues a deletion; the worker performs it.
    deleteGuildChannel(): Promise<void> {
      return Promise.resolve()
    },

    grantBotChannelAccess(): Promise<void> {
      return Promise.resolve()
    },

    // ROST-15's own narrow addition — same reasoning as the two calls
    // above: nothing in `apps/api`'s own routes calls this (it is
    // `roster-import.ts`'s alone), so this fake only needs to keep
    // satisfying `DiscordRestClient` as that port grows.
    putChannelPermissionOverwrite(): Promise<void> {
      return Promise.resolve()
    },

    // SRV-17 — likewise the worker's alone.
    deleteChannelPermissionOverwrite(): Promise<void> {
      return Promise.resolve()
    },

    // SRV-18 — likewise.
    getGuildMemberRoleIds(): Promise<string[]> {
      return Promise.resolve([])
    },
  }
}
