/**
 * SRV-14/WEB-84: asks for a course's Discord sync, follows the job, and hands
 * its result to the course editor to merge into the form — only once nothing
 * else (a save, a deletion) is about to replace that form.
 */

import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, syncCourseDiscord } from '../api/client.js'
import type { DiscordSyncResult, JobStatus } from '../api/types.js'
import { useJobPolling } from './useJobPolling.js'

export interface DiscordSyncOutcome {
  addedCategories: number
  addedChannels: number
  /** Something found was not added. */
  skipped: boolean
  /** Channels the job left out, counted per category. */
  notListed: DiscordSyncResult['notListed']
  /** The course's server is no longer the one read, so nothing was added. */
  serverChanged: boolean
  created: DiscordSyncResult['created']
  /** SRV-18 — permissions the bot could not set, if any. */
  leftOutAllows: DiscordSyncResult['leftOutAllows']
  /** SRV-18 — what else was not applied or read as recorded. */
  notes: Pick<
    DiscordSyncResult,
    | 'unresolvedRoles'
    | 'unnamedRoleDenies'
    | 'closedInCategory'
    | 'partlyRead'
    | 'renamedRoles'
    | 'keptRoleNames'
  >
  /** SRV-17 — what was done about a changed role, if one was pending. */
  roleTransfer: DiscordSyncResult['roleTransfer']
}

export interface UseDiscordSyncOptions<Asked> {
  organizationId: string
  courseId: string | undefined
  /** While true, a finished job's result is held rather than applied. */
  holdResult: boolean
  /** Merges the result into the form and says how much it added. */
  apply: (
    result: DiscordSyncResult,
    asked: Asked
  ) => Omit<
    DiscordSyncOutcome,
    'created' | 'roleTransfer' | 'leftOutAllows' | 'notes'
  >
  /** A failed job may have stored something first (SRV-19). */
  onFailed: () => void
  pollIntervalMs: number
  stillQueuedHintAfterMs: number
}

type FollowedJob = Pick<JobStatus, 'id' | 'status' | 'lastError' | 'result'>

export function useDiscordSync<Asked>({
  organizationId,
  courseId,
  holdResult,
  apply,
  onFailed,
  pollIntervalMs,
  stillQueuedHintAfterMs,
}: UseDiscordSyncOptions<Asked>) {
  const [starting, setStarting] = useState(false)
  const [job, setJob] = useState<FollowedJob | undefined>(undefined)
  const [asked, setAsked] = useState<Asked | undefined>(undefined)
  const [outcome, setOutcome] = useState<DiscordSyncOutcome | undefined>(
    undefined
  )
  const [error, setError] = useState<ApiError | undefined>(undefined)
  const [failure, setFailure] = useState<string | undefined>(undefined)

  // Everything here belongs to one course; drop it during render when the
  // course changes, so nothing can reach the next one's form.
  const [forCourse, setForCourse] = useState(courseId)
  const courseRef = useRef(courseId)
  courseRef.current = courseId
  if (forCourse !== courseId) {
    setForCourse(courseId)
    setStarting(false)
    setJob(undefined)
    setAsked(undefined)
    setOutcome(undefined)
    setError(undefined)
    setFailure(undefined)
  }

  const handleStatus = useCallback((status: JobStatus) => {
    setError(undefined)
    // A late answer for a job no longer followed changes nothing.
    setJob((current) => (current?.id === status.id ? status : current))
  }, [])
  const { stillQueued } = useJobPolling({
    organizationId,
    job,
    onStatus: handleStatus,
    onError: setError,
    pollIntervalMs,
    stillQueuedHintAfterMs,
  })

  useEffect(() => {
    if (job === undefined || asked === undefined || forCourse !== courseId) {
      return
    }
    if (job.status === 'failed') {
      setFailure(job.lastError ?? 'The sync did not finish.')
      setJob(undefined)
      onFailed()
    } else if (job.status === 'succeeded' && !holdResult) {
      const result = job.result as DiscordSyncResult
      setOutcome({
        ...apply(result, asked),
        created: result.created,
        leftOutAllows: result.leftOutAllows,
        notes: result,
        roleTransfer: result.roleTransfer,
      })
      setJob(undefined)
    }
  })

  const start = async (snapshot: Asked) => {
    // "Save and sync" resumes after a save, by which time the screen may be
    // showing another course.
    if (courseId === undefined || courseRef.current !== courseId) return
    setStarting(true)
    setOutcome(undefined)
    setError(undefined)
    setFailure(undefined)
    try {
      const { jobId } = await syncCourseDiscord(organizationId, courseId)
      if (courseRef.current !== courseId) return
      setAsked(() => snapshot)
      setJob({ id: jobId, status: 'pending', lastError: null, result: null })
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (courseRef.current === courseId) setError(caught)
    } finally {
      if (courseRef.current === courseId) setStarting(false)
    }
  }

  const clearOutcome = useCallback(() => setOutcome(undefined), [])

  return {
    running: starting || job !== undefined,
    stillQueued,
    outcome,
    error,
    failure,
    start,
    /** Drops the last result's message, once its rows are saved or discarded. */
    clearOutcome,
  }
}
