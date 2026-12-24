/**
 * SRV-13/WEB-83: the progress of one category or channel being deleted from
 * Discord. By the time this shows, the row has already left the course, so
 * this line is what still says what was asked for — and, on failure, that
 * Discord may still have it.
 */

import { useCallback, useState } from 'react'

import type { ApiError } from '../api/client.js'
import type { JobStatus } from '../api/types.js'
import { useJobPolling } from '../hooks/useJobPolling.js'
import { FailureIcon, PendingIcon, SpinnerIcon, SuccessIcon } from '../icons.js'
import { ErrorMessage } from './ErrorMessage.js'

export interface DiscordDeletionStatusProps {
  organizationId: string
  jobId: string
  /** What is being deleted, e.g. `the category “Week 1”`. */
  label: string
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

function sentence(
  status: JobStatus['status'],
  label: string,
  alreadyGone: boolean
): string {
  switch (status) {
    case 'pending':
      return `Waiting to delete ${label} from Discord…`
    case 'running':
      return `Deleting ${label} from Discord…`
    case 'succeeded':
      return alreadyGone
        ? `Nothing to delete: ${label} was already gone from Discord.`
        : `Deleted ${label} from Discord.`
    case 'failed':
      return `Could not delete ${label} from Discord. It has been removed from this course in Bloombot, but Discord may still have it — check there.`
  }
}

export function DiscordDeletionStatus({
  organizationId,
  jobId,
  label,
  pollIntervalMs = 2_000,
  stillQueuedHintAfterMs = 8_000,
}: DiscordDeletionStatusProps) {
  const [job, setJob] = useState<
    Pick<JobStatus, 'id' | 'status' | 'lastError' | 'result'>
  >({ id: jobId, status: 'pending', lastError: null, result: null })
  const [error, setError] = useState<ApiError | undefined>(undefined)
  const handleStatus = useCallback((status: JobStatus) => {
    setError(undefined)
    setJob(status)
  }, [])
  const { stillQueued } = useJobPolling({
    organizationId,
    job,
    onStatus: handleStatus,
    onError: setError,
    pollIntervalMs,
    stillQueuedHintAfterMs,
  })

  const alreadyGone =
    (job.result as { alreadyGone?: boolean } | null)?.alreadyGone === true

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
        {sentence(job.status, label, alreadyGone)}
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
