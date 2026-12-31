/** Public surface of `@bloombot/db`. */

export {
  openDatabase,
  closeDatabase,
  writeTransaction,
  type Database,
  type Executor,
  type TransactingExecutor,
} from './client.js'
export { runMigrations } from './migrate.js'
export { resolveReal, repoDataDir, isUnderRepoData } from './path-guard.js'
export { normalizeCategoryName } from './category-name.js'
export { isSameRoleName } from './role-name.js'
export { normalizeChannelName } from './channel-name.js'
export {
  createFilesystemAttachmentStorage,
  type AttachmentStorage,
} from './attachment-storage.js'
export * as schema from './schema.js'

export * as organizations from './repos/organizations.js'
export * as accounts from './repos/accounts.js'
export * as memberships from './repos/memberships.js'
export * as discordServers from './repos/discord-servers.js'
export * as discordDeclarations from './repos/discord-declarations.js'
export * as projects from './repos/projects.js'
export * as courses from './repos/courses.js'
export * as courseDiscordRemovals from './repos/course-discord-removals.js'
export { isSameRemovalTarget, type RemovalTarget } from './removal-target.js'
export * as people from './repos/people.js'
export * as conversations from './repos/conversations.js'
export * as usage from './repos/usage.js'
export * as signInTokens from './repos/sign-in-tokens.js'
export * as sessions from './repos/sessions.js'
export * as discordInstallStates from './repos/discord-install-states.js'
export * as jobs from './repos/jobs.js'
export * as courseAttachments from './repos/course-attachments.js'
export * as courseInstructionRevisions from './repos/course-instruction-revisions.js'
export * as costLedger from './repos/cost-ledger.js'
export * as enrolments from './repos/enrolments.js'
export * as selfEnrolment from './repos/self-enrolment.js'
export * as courseInvitations from './repos/course-invitations.js'
export * as courseJoinLinks from './repos/course-join-links.js'
export * as courseWebSources from './repos/course-web-sources.js'
export * as rosterChannelAssignments from './repos/roster-channel-assignments.js'
export * as membershipInvitations from './repos/membership-invitations.js'
export * as personLinkChallenges from './repos/person-link-challenges.js'
export * as transcriptAccess from './repos/transcript-access.js'
export * as transcriptExports from './repos/transcript-exports.js'
export * as mcpOauth from './repos/mcp-oauth.js'
export * as discordHandledMessages from './repos/discord-handled-messages.js'
export * as discordGatewayStatus from './repos/discord-gateway-status.js'
export * as deletions from './repos/deletions.js'
export * as courseApproval from './repos/course-approval.js'
export * as rosterImportAcknowledgements from './repos/roster-import-acknowledgements.js'
