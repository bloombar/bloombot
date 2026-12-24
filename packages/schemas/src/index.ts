/** Public surface of `@bloombot/schemas`. */

export {
  legacyBotConfigSchema,
  legacyCategorySchema,
  legacyChannelSchema,
  legacyCourseSchema,
  legacyOpenAiAssistantSchema,
  legacyRolesSchema,
  type LegacyBotConfig,
  type LegacyCategory,
  type LegacyChannel,
  type LegacyChannelInput,
  type LegacyCourse,
  type LegacyOpenAiAssistant,
  type LegacyRoles,
} from './legacy-yaml.js'

export {
  parseRosterCsv,
  type ParseRosterCsvOptions,
  rosterRowSchema,
  type RosterParseError,
  type RosterParseResult,
  type RosterRow,
} from './roster.js'

export {
  normalizeWebSourceDomain,
  type WebSourceDomainResult,
} from './web-source-domain.js'

export {
  joinLinkExpirySchema,
  resolveJoinLinkExpiry,
  JOIN_LINK_EXPIRY_OPTIONS,
  type JoinLinkExpiryOption,
  type JoinLinkExpiryValue,
} from './join-link-expiry.js'

export { normalizeCategoryName } from './category-name.js'

export { normalizeChannelName } from './channel-name.js'

export {
  courseExportFileSchema,
  exportedCourseSchema,
  notCarriedSchema,
  readCourseExport,
  COURSE_EXPORT_KIND,
  COURSE_EXPORT_VERSION,
  type CourseExportFile,
  type CourseExportNotCarried,
  type CourseExportReadResult,
  type ExportedCourse,
} from './course-export.js'
