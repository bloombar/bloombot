/**
 * WEB-84: the icon button beside the course editor's "Categories" heading,
 * and the line under it saying what a sync (SRV-14) did.
 */

import type { ApiError } from '../api/client.js'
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

/**
 * With nothing to report, it says what a sync always leaves out rather than
 * that both sides agree: the job does not count everything it skips.
 */
function outcomeSentence({
  addedCategories,
  addedChannels,
  skipped,
  notListed,
  serverChanged,
  created,
}: DiscordSyncOutcome): string {
  const sentences: string[] = []
  if (created.categories + created.channels > 0) {
    sentences.push(
      `Created ${counted(created.categories, created.channels)} on Discord.`
    )
  }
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
  sentences.push(...notListed.map(notListedSentence))
  return sentences.length > 0
    ? sentences.join(' ')
    : 'Nothing to add here or on Discord. A sync leaves out channels private to one person and other courses’ categories.'
}

export function DiscordSyncStatus({
  running,
  stillQueued,
  outcome,
  failure,
  error,
}: {
  running: boolean
  stillQueued: boolean
  outcome: DiscordSyncOutcome | undefined
  failure: string | undefined
  error: ApiError | undefined
}) {
  return (
    <>
      {(running || outcome) && (
        <p role="status" className="text-sm text-neutral-700">
          {running ? 'Syncing with Discord…' : outcomeSentence(outcome!)}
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
