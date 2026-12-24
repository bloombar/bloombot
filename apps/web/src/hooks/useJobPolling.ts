/**
 * Follows a background job (JOB-1..5) until it settles, by polling
 * `jobs.get` — shared by `components/ScaffoldButton.tsx` (SRV-6) and
 * `components/DiscordDeletionStatus.tsx` (SRV-13).
 *
 * The caller owns the job state and hands it in; this only schedules the
 * reads and says when a job that has never been attempted has sat long enough
 * that the person should be told a worker has to be running.
 */

import { useEffect, useRef, useState } from 'react'

import { ApiError, getJobStatus } from '../api/client.js'
import type { JobStatus } from '../api/types.js'

export interface UseJobPollingOptions {
  organizationId: string
  /** The job to follow, or `undefined` while there is none. */
  job: Pick<JobStatus, 'id' | 'status'> | undefined
  /** Both callbacks should be stable (a state setter is). */
  onStatus: (status: JobStatus) => void
  onError: (error: ApiError) => void
  pollIntervalMs: number
  /** How long a job may stay unclaimed before `stillQueued` turns on. */
  stillQueuedHintAfterMs: number
}

export function useJobPolling({
  organizationId,
  job,
  onStatus,
  onError,
  pollIntervalMs,
  stillQueuedHintAfterMs,
}: UseJobPollingOptions): { settled: boolean; stillQueued: boolean } {
  const [stillQueued, setStillQueued] = useState(false)
  // When polling of the current job began — kept by job id, so a second job
  // starts its own clock.
  const sinceRef = useRef<{ id: string; at: number } | undefined>(undefined)
  const settled = job?.status === 'succeeded' || job?.status === 'failed'
  const jobId = job?.id

  useEffect(() => {
    if (jobId === undefined || settled) return
    if (sinceRef.current?.id !== jobId) {
      sinceRef.current = { id: jobId, at: Date.now() }
    }
    const since = sinceRef.current.at
    const poll = () => {
      getJobStatus(organizationId, jobId).then(
        (status) => {
          onStatus(status)
          // Judged on the freshly read status, not elapsed time alone: a job
          // that has started `running`, or is `pending` again after a failed
          // attempt, has plainly been claimed by a worker.
          setStillQueued(
            status.status === 'pending' &&
              status.attempts === 0 &&
              Date.now() - since > stillQueuedHintAfterMs
          )
        },
        (caught: unknown) => {
          if (caught instanceof ApiError) onError(caught)
          else throw caught
        }
      )
    }
    const timer = setInterval(poll, pollIntervalMs)
    return () => clearInterval(timer)
  }, [
    organizationId,
    jobId,
    settled,
    onStatus,
    onError,
    pollIntervalMs,
    stillQueuedHintAfterMs,
  ])

  return { settled, stillQueued: stillQueued && !settled }
}
