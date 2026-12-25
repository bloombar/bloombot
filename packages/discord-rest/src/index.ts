/** Public surface of `@bloombot/discord-rest` — Discord's OAuth2 and REST API behind a port (TEN-4). */

export {
  createDiscordRestClient,
  describeDiscordError,
  DiscordRequestError,
  type CreateDiscordRestClientOptions,
  type DiscordChannel,
  type DiscordGuildMember,
  type DiscordIdentifiedUser,
  type DiscordOAuthToken,
  type DiscordRestClient,
  type DiscordRole,
  type UnresolvedRoleEntry,
} from './client.js'

export { buildDiscordAuthorizationUrl } from './authorize-url.js'
export type { BuildDiscordAuthorizationUrlInput } from './authorize-url.js'

export { administersGuild, type DiscordGuildSummary } from './permissions.js'

export {
  allowBotOverwrite,
  allowMemberOverwrite,
  allowRoleOverwrite,
  denyEveryoneOverwrite,
  overwriteAllowsView,
  overwriteDeniesView,
  type DiscordOverwriteType,
  type DiscordPermissionOverwrite,
} from './channel-overwrites.js'

export { DiscordTransportError } from './http.js'

export { normalizeChannelName } from './channel-naming.js'

export {
  hasPermissions,
  heldPermissions,
  opensToEveryone,
  permissionLabel,
  isPermissionName,
  PERMISSION_NAMES,
  PERMISSION_SUBJECTS,
  permissionBits,
  permissionNames,
  safePermissions,
  type ChannelPermissions,
  type PermissionName,
  type PermissionSubject,
  type SubjectPermissions,
} from './permission-names.js'
