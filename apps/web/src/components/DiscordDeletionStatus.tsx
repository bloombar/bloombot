/**
 * SRV-13/WEB-83: the progress of one category or channel being deleted from
 * Discord. By the time this shows, the row has already left the course, so
 * this line is what still says what was asked for — and, on failure, that
 * Discord may still have it.
 */

import { useCallback, useEffect, useState } from 'react'

import type { ApiError } from '../api/client.js'
import type { JobStatus } from '../api/types.js'
import { useJobPolling } from '../hooks/useJobPolling.js'
import { FailureIcon, PendingIcon, SpinnerIcon, SuccessIcon } from '../icons.js'
import { ErrorMessage } from './ErrorMessage.js'

export interface DiscordDeletionStatusProps {
  organizationId: string
  jobId: string
  target: 'category' | 'channel' | 'student-channels'
  /** What is being deleted, e.g. `the category “Week 1”`. */
  label: string
  /** WEB-90: a `temp` channel was asked for, so say what became of it. */
  addPlaceholder?: boolean
  /** Called once the job has succeeded or failed for good. Should be stable. */
  onSettled?: (jobId: string, succeeded: boolean) => void
  /** Test-only override. */
  pollIntervalMs?: number
  /** Test-only override. */
  stillQueuedHintAfterMs?: number
}

const ICONS = {
  pending: <PendingIcon aria-hidden="true" className="size-4 shrink-0" />,
  running: (
    <SpinnerIcon aria-hidden="true" className="size-4 shrink-0 animate-spin" />
  ),
  succeeded: (
    <SuccessIcon
      aria-hidden="true"
      className="size-4 shrink-0 text-success-600"
    />
  ),
  failed: (
    <FailureIcon
      aria-hidden="true"
      className="size-4 shrink-0 text-danger-600"
    />
  ),
}

/** How the worker's error begins when only `temp` is left to do (SRV-20). */
const PLACEHOLDER_ERROR =
  'discordServers.delete: could not add a “temp” channel'

/** In that error when no channel was found to delete, so none is said to be. */
const NOTHING_LEFT = '(nothing is left to delete under that name)'

function sentence(
  job: Pick<JobStatus, 'status' | 'attempts' | 'lastError' | 'result'>,
  target: DiscordDeletionStatusProps['target'],
  label: string,
  addPlaceholder: boolean
): string {
  const retrying = job.attempts > 0
  if (
    job.status !== 'succeeded' &&
    job.lastError?.startsWith(PLACEHOLDER_ERROR)
  ) {
    const after = {
      pending:
        'Adding a “temp” channel did not work yet and will be tried again.',
      running: 'Adding a “temp” channel…',
      failed: 'A “temp” channel may not have been added.',
    }[job.status]
    const before = job.lastError.includes(NOTHING_LEFT)
      ? `Looked for ${label}: nothing is left to delete under that name.`
      : `The deletion of ${label} is done.`
    return `${before} ${after}`
  }
  switch (job.status) {
    case 'pending':
      return retrying
        ? `Deleting ${label} from Discord did not finish. It will be tried again.`
        : `Waiting to delete ${label} from Discord…`
    case 'running':
      return `Deleting ${label} from Discord…`
    case 'succeeded':
      if (target === 'student-channels') return studentSentence(job)
      return (
        deletedSentence(job, target, label) +
        (addPlaceholder ? placeholderSentence(job) : '')
      )
    case 'failed':
      return `Could not finish deleting ${label} from Discord. Discord may still have all or part of it — check there.`
  }
}

function deletedSentence(
  job: Pick<JobStatus, 'attempts' | 'result'>,
  target: DiscordDeletionStatusProps['target'],
  label: string
): string {
  if ((job.result as { notFound?: boolean } | null)?.notFound !== true) {
    return `Deleted ${label} from Discord.`
  }
  // Not "already gone": a rename in Discord looks the same from here.
  return `Looked for ${label}: no ${target} with that name was found in Discord. If it was renamed in Discord, it is still there.${
    job.attempts > 1 ? ' An earlier attempt may have deleted it.' : ''
  }`
}

/** SRV-20: the job says nothing when there was nowhere to add it. */
function placeholderSentence(job: Pick<JobStatus, 'result'>): string {
  switch ((job.result as { placeholder?: string } | null)?.placeholder) {
    case 'added':
      return ' A “temp” channel was added to the category.'
    case 'not-needed':
      return ' No “temp” channel was needed: the category has other channels.'
    case 'refused':
      return ' A “temp” channel could not be added, so the category may be hidden.'
    default:
      return ' No “temp” channel was added.'
  }
}

/** SRV-15: counts only. After a retry they cover the last attempt alone, so none is given. */
function studentSentence(job: Pick<JobStatus, 'attempts' | 'result'>): string {
  const result = job.result as {
    notFound?: boolean
    deletedChannelCount?: number
    deletedCategoryCount?: number
  } | null
  if (job.attempts > 1 || result?.deletedChannelCount === undefined) {
    return 'Finished deleting the private student channels from Discord.'
  }
  if (result.notFound) {
    return 'No private student channels were left to delete in this Discord server.'
  }
  return `Deleted private student channels from Discord: ${result.deletedChannelCount}. Categories left empty and deleted: ${result.deletedCategoryCount ?? 0}.`
}

export function DiscordDeletionStatus({
  organizationId,
  jobId,
  target,
  label,
  addPlaceholder = false,
  onSettled,
  pollIntervalMs = 2_000,
  stillQueuedHintAfterMs = 8_000,
}: DiscordDeletionStatusProps) {
  const [job, setJob] = useState<
    Pick<JobStatus, 'id' | 'status' | 'attempts' | 'lastError' | 'result'>
  >({
    id: jobId,
    status: 'pending',
    attempts: 0,
    lastError: null,
    result: null,
  })
  const [error, setError] = useState<ApiError | undefined>(undefined)
  const handleStatus = useCallback((status: JobStatus) => {
    setError(undefined)
    setJob(status)
  }, [])
  const { settled, stillQueued } = useJobPolling({
    organizationId,
    job,
    onStatus: handleStatus,
    onError: setError,
    pollIntervalMs,
    stillQueuedHintAfterMs,
  })
  useEffect(() => {
    if (settled) onSettled?.(jobId, job.status === 'succeeded')
  }, [settled, job.status, jobId, onSettled])

  return (
    <div
      className="flex flex-col gap-1 text-sm"
      data-testid="discord-deletion-status"
    >
      <p
        role="status"
        className="flex items-start gap-1.5 text-neutral-700 [&>svg]:mt-0.5"
      >
        {ICONS[job.status]}
        {sentence(job, target, label, addPlaceholder)}
      </p>
      {job.status === 'failed' && job.lastError && (
        <p className="text-danger-700">{job.lastError}</p>
      )}
      {stillQueued && (
        <p role="status" className="text-warning-600">
          Still queued — make sure the background worker (
          <code>npm run worker:dev</code>) is running.
        </p>
      )}
      {error && <ErrorMessage error={error} />}
    </div>
  )
}
