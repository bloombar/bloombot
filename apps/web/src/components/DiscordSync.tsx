/**
 * WEB-84: the icon button beside the course editor's "Categories" heading,
 * and the line under it saying what a sync (SRV-14) did.
 */

import type { ApiError } from '../api/client.js'
import type { Course } from '../api/types.js'
import type { DiscordSyncOutcome } from '../hooks/useDiscordSync.js'
import { SpinnerIcon, SyncIcon } from '../icons.js'
import { Button } from './Button.js'
import { ErrorMessage } from './ErrorMessage.js'

export function DiscordSyncButton({
  running,
  disabled,
  onClick,
}: {
  running: boolean
  disabled: boolean
  onClick: () => void
}) {
  return (
    <Button
      variant="ghost"
      aria-label="Sync with Discord"
      title="Sync with Discord"
      aria-busy={running}
      disabled={disabled || running}
      icon={
        running ? (
          <SpinnerIcon aria-hidden="true" className="size-4 animate-spin" />
        ) : (
          <SyncIcon aria-hidden="true" className="size-4" />
        )
      }
      onClick={onClick}
    />
  )
}

/** "1 category and 2 channels", leaving out whichever is none. */
function counted(categories: number, channels: number): string {
  return [
    categories > 0
      ? `${categories} ${categories === 1 ? 'category' : 'categories'}`
      : '',
    channels > 0
      ? `${channels} ${channels === 1 ? 'channel' : 'channels'}`
      : '',
  ]
    .filter(Boolean)
    .join(' and ')
}

/** WEB-86 — one category's count of channels left out; never their names. */
function notListedSentence({
  category,
  count,
}: DiscordSyncOutcome['notListed'][number]): string {
  const what =
    count === 1
      ? 'channel in Discord, not listed because it'
      : 'channels in Discord, not listed because they'
  return `“${category}”: ${count} ${what} may be private to a student.`
}

/** SRV-18 — permissions Discord would not let the bot set, by name and places. */
function leftOutSentence(
  leftOut: NonNullable<DiscordSyncOutcome['leftOutAllows']>
): string {
  const each = leftOut.map(({ permission, places }) => {
    const label = permission
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
    return `“${label}” in ${places} ${places === 1 ? 'place' : 'places'}`
  })
  return `Left out permissions the bot does not have in this server: ${each.join(', ')}.`
}

/** SRV-18 — what could not be applied or read as recorded. */
function permissionSentences({
  unresolvedRoles = [],
  unnamedRoleDenies,
  closedInCategory,
  partlyRead,
}: DiscordSyncOutcome['notes']): string[] {
  const places = (count: number) =>
    `${count} ${count === 1 ? 'place' : 'places'}`
  const sentences = unresolvedRoles.map(
    (role) => `The role “${role}” is not in Discord and could not be created.`
  )
  if (unnamedRoleDenies) {
    sentences.push(
      `Permissions denied to a role this course does not name were denied to everyone in ${places(unnamedRoleDenies)}.`
    )
  }
  if (closedInCategory) {
    sentences.push(
      `${counted(0, closedInCategory)} ${closedInCategory === 1 ? 'was given its' : 'were given their'} category’s recorded permissions, because the category in Discord is more open.`
    )
  }
  if (partlyRead) {
    sentences.push(
      `Permissions could not be fully read in ${places(partlyRead)}.`
    )
  }
  return sentences
}

/**
 * The course as read after the sync, `failed` if that read failed, and
 * `undefined` until it answers.
 */
export type CourseAfterSync = Course | 'failed' | undefined

/**
 * SRV-19/WEB-88 — one renamed role. That the course uses the new name is said
 * only of the course as read again: a save made during the sync can have put
 * the old one back.
 */
function renamedSentence(
  {
    role,
    from,
    to,
  }: NonNullable<DiscordSyncOutcome['notes']['renamedRoles']>[number],
  course: CourseAfterSync
): string {
  const renamed = `The ${role} role “${from}” was renamed “${to}” in Discord`
  if (course === undefined) return `${renamed}.`
  if (course === 'failed') {
    return `${renamed}, but the course could not be read again. Reload the page before saving.`
  }
  const stored = role === 'admins' ? course.adminsRole : course.studentsRole
  const same = (name: string) =>
    stored?.trim().toLowerCase() === name.trim().toLowerCase()
  if (same(to)) return `${renamed}, and the course now uses that name.`
  if (same(from)) {
    return `${renamed}, but the course still has “${from}”: a save made during the sync put it back. Enter “${to}” as the ${role} role and save before the next sync; otherwise the sync moves access to a new role named “${from}”.`
  }
  return `${renamed}, but the course’s ${role} role has since been saved as something else.`
}

/** SRV-19/WEB-88 — role names taken from Discord, or kept though renamed there. */
function roleNameSentences(
  { renamedRoles = [], keptRoleNames = [] }: DiscordSyncOutcome['notes'],
  course: CourseAfterSync
): string[] {
  return [
    ...renamedRoles.map((entry) => renamedSentence(entry, course)),
    ...keptRoleNames.map(
      ({ role, name, nowCalled }) =>
        `The course’s ${role} role is now the Discord role named “${name}”. The one it used before is now called “${nowCalled}”; enter that name as the ${role} role to switch to it.`
    ),
  ]
}

/**
 * SRV-17/WEB-87 — what a sync did about a changed role: always at least one
 * sentence, so that "nothing to add" is never said of such a sync.
 */
function roleSentences({
  moved,
  refused,
  skippedCategories,
  skippedChannels,
  oldRoleMissing,
  newRoleMissing,
  stopped,
  pending,
  checked,
  unreachableChannels = 0,
  adminsOnlyChannels = 0,
  adminsOnlyCategories = [],
}: NonNullable<DiscordSyncOutcome['roleTransfer']>): string[] {
  const sentences: string[] = []
  const anyMoved = moved.categories + moved.channels > 0
  if (anyMoved) {
    sentences.push(
      `Moved access in ${counted(moved.categories, moved.channels)} to the new role.`
    )
  }
  for (const category of skippedCategories) {
    sentences.push(
      `Access in “${category}” was not changed, because another course lists that category too.`
    )
  }
  if (skippedChannels > 0) {
    sentences.push(
      `Access was left as it was in ${counted(0, skippedChannels)} belonging to another course’s students.`
    )
  }
  if (refused.categories + refused.channels > 0) {
    sentences.push(
      `Discord refused the change in ${counted(refused.categories, refused.channels)}. Check the bot’s permissions there, then sync again.`
    )
  }
  if (adminsOnlyChannels > 0) {
    const were = adminsOnlyChannels === 1 ? 'channel was' : 'channels were'
    sentences.push(
      `${adminsOnlyChannels} admins-only ${were} left unchanged for the students role: the old role can view there and may be a staff role. If students should see them, set that in Discord.`
    )
  }
  for (const category of adminsOnlyCategories) {
    sentences.push(
      `The students role’s access to the category “${category}” was not changed: an admins-only channel there takes its access from it. Set it in Discord.`
    )
  }
  for (const role of newRoleMissing) {
    sentences.push(
      `The old ${role} role keeps its access: there is no new ${role} role in Discord to give it to.`
    )
  }
  for (const role of oldRoleMissing) {
    sentences.push(
      `The old ${role} role is not in Discord, so it had no access to move.`
    )
  }
  if (stopped) {
    sentences.push(
      'The course’s roles or server changed during the sync, so moving access stopped. Sync again.'
    )
  }
  // Never said of a role with no new one for people to be given.
  if (newRoleMissing.length === 0) {
    if (anyMoved || pending) {
      sentences.push(
        'People who have only the old role need the new one in Discord to keep access.'
      )
    }
  } else if (
    newRoleMissing.length === 1 &&
    (anyMoved || refused.categories + refused.channels > 0)
  ) {
    const other = newRoleMissing[0] === 'admins' ? 'students' : 'admins'
    sentences.push(
      `People who have only the old ${other} role need the new one in Discord to keep access.`
    )
  }
  if (sentences.length === 0) {
    sentences.push('No channel needed its access moved to the new role.')
  }
  if (unreachableChannels > 0) {
    sentences.push(
      `${counted(0, unreachableChannels)} recorded as a student’s could not be found in Discord: deleted, or hidden from Bloombot.`
    )
  }
  // Said every time: Discord lists no channel the bot cannot view, so a sync
  // cannot tell whether there is one.
  if (checked) {
    sentences.push(
      'Channels Bloombot can’t see in Discord were not changed, and the old role may still have access there.'
    )
  }
  return sentences
}

/**
 * With nothing to report, it says what a sync always leaves out rather than
 * that both sides agree: the job does not count everything it skips.
 */
function outcomeSentence(
  {
    addedCategories,
    addedChannels,
    skipped,
    notListed,
    serverChanged,
    created,
    leftOutAllows,
    notes,
    roleTransfer,
  }: DiscordSyncOutcome,
  course: CourseAfterSync
): string {
  const sentences: string[] = []
  if (created.categories + created.channels > 0) {
    sentences.push(
      `Created ${counted(created.categories, created.channels)} on Discord.`
    )
  }
  sentences.push(...roleNameSentences(notes, course))
  if (leftOutAllows?.length) sentences.push(leftOutSentence(leftOutAllows))
  sentences.push(...permissionSentences(notes))
  if (addedCategories + addedChannels > 0) {
    sentences.push(
      `Added ${counted(addedCategories, addedChannels)} from Discord. Review them, then save.`
    )
  }
  if (serverChanged) {
    sentences.push(
      'This course’s Discord server changed during the sync, so nothing was added here. Sync again.'
    )
  } else if (skipped) {
    sentences.push(
      'Some of what Discord has was not added, because its category was removed or renamed here. Sync again to look for it.'
    )
  }
  if (roleTransfer) sentences.push(...roleSentences(roleTransfer))
  sentences.push(...notListed.map(notListedSentence))
  return sentences.length > 0
    ? sentences.join(' ')
    : 'Nothing to add here or on Discord. A sync leaves out channels private to one person, other courses’ categories and channels Bloombot can’t see.'
}

export function DiscordSyncStatus({
  running,
  stillQueued,
  outcome,
  course,
  failure,
  error,
}: {
  running: boolean
  stillQueued: boolean
  outcome: DiscordSyncOutcome | undefined
  course: CourseAfterSync
  failure: string | undefined
  error: ApiError | undefined
}) {
  return (
    <>
      {(running || outcome) && (
        <p role="status" className="text-sm text-neutral-700">
          {running
            ? 'Syncing with Discord…'
            : outcomeSentence(outcome!, course)}
        </p>
      )}
      {stillQueued && (
        <p role="status" className="text-sm text-warning-600">
          Still queued — make sure the background worker (
          <code>npm run worker:dev</code>) is running.
        </p>
      )}
      {failure && (
        <p role="alert" className="text-sm text-danger-700">
          Could not sync with Discord. {failure}
        </p>
      )}
      {error && <ErrorMessage error={error} />}
    </>
  )
}
