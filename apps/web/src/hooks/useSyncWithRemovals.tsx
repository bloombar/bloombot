/**
 * WEB-91: before a sync, asks whether to delete from Discord what was removed
 * from the course (SRV-21). Deleting comes first: the sync starts once every
 * deletion job has succeeded, and not at all if one does not. Nothing is asked
 * while an earlier deletion is unfinished.
 */

import { useEffect, useRef, useState } from 'react'

import {
  ApiError,
  deleteRemovedFromDiscord,
  forgetDiscordRemovals,
  listDiscordRemovals,
} from '../api/client.js'
import type { DiscordRemoval, DiscordRemovalList } from '../api/types.js'
import { useModal } from '../components/modal/ModalProvider.js'

/** A queued deletion, as the editor's status lines take it. */
export interface QueuedRemoval extends DiscordRemoval {
  jobId: string
}

export interface UseSyncWithRemovalsOptions<Asked> {
  organizationId: string
  courseId: string | undefined
  /** Whether the course shown when this was rendered is still on screen. */
  isCurrentVisit: () => boolean
  /** The saved rows, for a sync that starts after the deletions. */
  savedRows: Asked
  startSync: (asked: Asked) => Promise<void>
  /** The deletions to follow; each must be reported to `settled`. */
  onQueued: (deletions: QueuedRemoval[]) => void
}

/** Removals that cannot be deleted, and why, as one sentence. */
function describeStillThere(blocked: DiscordRemovalList['blocked']) {
  const named = blocked.map(
    ({ reason, ...item }) =>
      `${describeRemoval(item).replace(/^T/, 't')}: ${reason}`
  )
  return `Not deleted from Discord: ${named.join('; ')}.`
}

function describeRemoval({ categoryName, channelName }: DiscordRemoval) {
  return channelName === undefined
    ? `The category “${categoryName}” and every channel in it`
    : `The channel “${channelName}” in “${categoryName}”`
}

/** Every item by name, scrolling when there are many. */
function RemovalList({ found }: { found: DiscordRemovalList }) {
  return (
    <div
      tabIndex={0}
      role="group"
      aria-label="Removed from the course"
      className="flex max-h-[40vh] flex-col gap-3 overflow-y-auto text-sm break-words text-neutral-800"
    >
      <ul className="list-disc pl-5">
        {found.removals.map((item) => (
          <li key={JSON.stringify(item)}>{describeRemoval(item)}</li>
        ))}
      </ul>
      {found.blocked.length > 0 && (
        <div className="flex flex-col gap-1 text-neutral-600">
          <p>Cannot be deleted now, so these stay in Discord:</p>
          <ul className="list-disc pl-5">
            {found.blocked.map(({ reason, ...item }) => (
              <li key={JSON.stringify(item)}>
                {describeRemoval(item)}: {reason}.
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export function useSyncWithRemovals<Asked>({
  organizationId,
  courseId,
  isCurrentVisit,
  savedRows,
  startSync,
  onQueued,
}: UseSyncWithRemovalsOptions<Asked>) {
  const { choose } = useModal()
  const [preparing, setPreparing] = useState(false)
  const [error, setError] = useState<ApiError | undefined>(undefined)
  /** The deletion jobs a sync is waiting for. */
  const [waitingFor, setWaitingFor] = useState<string[] | undefined>(undefined)
  /** Finished jobs, and whether each succeeded. */
  const [finished, setFinished] = useState<ReadonlyMap<string, boolean>>(
    () => new Map()
  )
  const [deletionFailed, setDeletionFailed] = useState(false)
  const [inProgress, setInProgress] = useState(false)
  /** Said when a sync starts with nothing to ask and something left. */
  const [stillThere, setStillThere] = useState<string | undefined>(undefined)
  // A delete request with no answer: it may or may not have been queued.
  const [unanswered, setUnanswered] = useState(false)
  const unansweredRef = useRef(false)
  // Set at once, so a second press cannot ask twice.
  const busyRef = useRef(false)

  // Another course: its sync is no longer wanted. The deletions go on.
  const [forCourse, setForCourse] = useState(courseId)
  if (forCourse !== courseId) {
    setForCourse(courseId)
    setPreparing(false)
    setError(undefined)
    setWaitingFor(undefined)
    setDeletionFailed(false)
    setInProgress(false)
    setStillThere(undefined)
    setUnanswered(false)
    unansweredRef.current = false
    busyRef.current = false
  }

  useEffect(() => {
    if (waitingFor === undefined || forCourse !== courseId) return
    if (!waitingFor.every((jobId) => finished.has(jobId))) return
    setWaitingFor(undefined)
    if (waitingFor.every((jobId) => finished.get(jobId))) {
      void startSync(savedRows)
    } else {
      setDeletionFailed(true)
    }
  })

  const ask = (found: DiscordRemovalList) =>
    choose({
      title: 'Delete from Discord too?',
      description: `These were removed from the course and may still be in the Discord server “${found.serverName ?? found.serverId}”. Deleting them loses their messages permanently, and a category goes with every channel in it, including any not listed. If you keep them, the sync may list them again here as unsaved rows.`,
      body: <RemovalList found={found} />,
      confirmLabel: 'Delete from Discord and sync',
      altLabel: 'Keep in Discord and sync',
      cancelLabel: 'Cancel',
      // Enter deletes, so nothing that came before may answer this.
      guarded: true,
      focusConfirm: true,
    })

  /** Starts a sync, asking first if anything removed can be deleted. */
  const start = async (asked: Asked) => {
    if (courseId === undefined || !isCurrentVisit() || busyRef.current) return
    if (unansweredRef.current) return
    busyRef.current = true
    setPreparing(true)
    setError(undefined)
    setDeletionFailed(false)
    setInProgress(false)
    setStillThere(undefined)
    try {
      const found = await listDiscordRemovals(organizationId, courseId)
      if (!isCurrentVisit()) return
      const { serverId, removals, blocked } = found
      // Asked now, "keep" would not stop it and "delete" would repeat it.
      if (found.deletionInProgress) {
        setInProgress(true)
        return
      }
      if (serverId === null || removals.length === 0) {
        if (blocked.length) setStillThere(describeStillThere(blocked))
        await startSync(asked)
        return
      }
      const choice = await ask(found)
      if (choice === 'cancel' || !isCurrentVisit()) return
      // Exactly what was shown: the server refuses if any of it has changed.
      const shown = { courseId, serverId, items: removals }
      if (choice === 'alt') {
        await forgetDiscordRemovals(organizationId, shown)
        if (isCurrentVisit()) await startSync(asked)
        return
      }
      const unknownOutcome = () => {
        unansweredRef.current = true
        setUnanswered(true)
      }
      let answer
      try {
        answer = await deleteRemovedFromDiscord(organizationId, shown)
      } catch (caught) {
        if (
          caught instanceof ApiError &&
          (caught.body.error === 'network_error' ||
            caught.body.error === 'unreadable_response')
        ) {
          if (isCurrentVisit()) unknownOutcome()
          return
        }
        throw caught
      }
      if (!isCurrentVisit()) return
      // A success whose body was cut off carries no jobs to wait for.
      if (!answer?.deletions) return unknownOutcome()
      onQueued(answer.deletions)
      setWaitingFor(answer.deletions.map((deletion) => deletion.jobId))
    } catch (caught) {
      if (!(caught instanceof ApiError)) throw caught
      if (isCurrentVisit()) setError(caught)
    } finally {
      if (isCurrentVisit()) {
        busyRef.current = false
        setPreparing(false)
      }
    }
  }

  const settled = (jobId: string, succeeded: boolean) => {
    setFinished((current) => new Map(current).set(jobId, succeeded))
  }

  /** The course has been read again, so another try is allowed. */
  const reloaded = () => {
    unansweredRef.current = false
    setUnanswered(false)
  }

  return {
    start,
    settled,
    reloaded,
    inProgress,
    stillThere,
    unanswered,
    /** A question, request or deletion is in progress. */
    busy: preparing || waitingFor !== undefined,
    waiting: waitingFor !== undefined,
    error,
    deletionFailed,
  }
}
