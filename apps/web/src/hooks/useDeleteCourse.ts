/**
 * WEB-72/WEB-85: deleting one course, shared by the editor's Danger zone and
 * the course row's menu. Where the course can also be deleted from Discord
 * (SRV-15), asks which first; either way the course's title must then be typed,
 * which is the final confirmation.
 */

import { useRef } from 'react'

import {
  ApiError,
  deleteDiscordCourse,
  previewDeleteCourse,
  softDeleteCourse,
} from '../api/client.js'
import type { CourseDeletionPreview } from '../api/types.js'
import { useModal } from '../components/modal/ModalProvider.js'
import { trackCourseWrite } from '../pages/pending-course-writes.js'
import { recordCourseDeletion } from './course-deletion-outcomes.js'

export interface DeleteCourseRequest {
  courseId: string
  /** The title the person has to type. */
  title: string
  confirmLabel: string
  /**
   * The final prompt's text. `discordNote` is what to say about Discord: what
   * will be deleted there, or why it cannot be offered, or nothing.
   */
  describe: (
    preview: CourseDeletionPreview,
    discordNote: string,
    deletesDiscord: boolean
  ) => string
  /** Asked after every wait: `false` once the person has moved on. */
  isCurrent: () => boolean
  /** A reason only the calling screen knows for not offering Discord now. */
  blockedReason?: string | undefined
  /** Called once confirmed, before anything is sent. */
  onStart: () => void
}

/** `'unknown'`: no answer came back, so it may or may not have happened. */
export type DeleteCourseResult = 'cancelled' | 'deleted' | 'unknown'

/**
 * Returns the flow. It rejects with the `ApiError` when the preview or the
 * deletion is refused, in which case nothing was deleted.
 */
export function useDeleteCourse(organizationId: string) {
  const { choose, prompt } = useModal()
  // A second click while the first is still reading the preview is ignored.
  const running = useRef(new Set<string>())

  const run = async ({
    courseId,
    title,
    confirmLabel,
    describe,
    isCurrent,
    blockedReason,
    onStart,
  }: DeleteCourseRequest): Promise<DeleteCourseResult> => {
    const preview = await previewDeleteCourse(organizationId, courseId)
    if (!isCurrent()) return 'cancelled'

    const offer = preview.discord
    const server =
      offer?.uses && offer.available && blockedReason === undefined
        ? offer
        : undefined
    const reason = !offer?.uses
      ? undefined
      : offer.available
        ? blockedReason
        : offer.reason

    let discord: typeof server
    if (server) {
      const choice = await choose({
        title: `Delete ${title || 'this course'}?`,
        description: `Delete it from Bloombot only, which leaves Discord as it is, or also delete its categories, with every channel inside them, from the Discord server “${server.serverName ?? server.serverId}”. Either way, you will be asked to type the course’s title next.`,
        confirmLabel: 'Delete from Bloombot only',
        altLabel: 'Also delete from Discord',
      })
      if (choice === 'cancel' || !isCurrent()) return 'cancelled'
      if (choice === 'alt') discord = server
    }

    let note = ''
    if (discord) {
      const names = discord.categoryNames.map((name) => `“${name}”`).join(', ')
      const what =
        discord.categoryNames.length === 1 ? 'category' : 'categories'
      note = `It also deletes from the Discord server “${discord.serverName ?? discord.serverId}” the ${what} ${names}, with every channel inside, including channels the course does not list and students’ channels. Their messages are lost permanently. This starts immediately, and this part cannot be undone, even though the course itself can be restored for a while. Discord roles are left alone. `
    } else if (reason !== undefined) {
      note = `Its Discord categories cannot be deleted from here, because ${reason}. `
    }

    const typed = await prompt({
      title: `Delete ${title || 'this course'}?`,
      description: describe(preview, note, discord !== undefined),
      label: 'Course title',
      placeholder: title,
      confirmLabel,
      destructive: true,
      validate: (value) =>
        value === title ? undefined : 'Type the title exactly to confirm.',
    })
    if (typed === undefined || !isCurrent()) return 'cancelled'
    onStart()

    if (!discord) {
      const sent = softDeleteCourse(organizationId, courseId)
      trackCourseWrite(organizationId, courseId, sent)
      await sent
      return 'deleted'
    }

    // Recorded even if the person has moved on: it names its course.
    const outcome = { organizationId, courseId, courseTitle: title }
    const unknown = () => {
      recordCourseDeletion({ ...outcome, jobs: undefined })
      return 'unknown' as const
    }
    try {
      const sent = deleteDiscordCourse(organizationId, {
        courseId,
        serverId: discord.serverId,
        categoryNames: discord.categoryNames,
      })
      trackCourseWrite(organizationId, courseId, sent)
      // A success whose body was cut off carries no jobs to follow.
      const jobs = ((await sent) as Awaited<typeof sent> | undefined)?.deletions
      if (!Array.isArray(jobs)) return unknown()
      recordCourseDeletion({ ...outcome, jobs })
      return 'deleted'
    } catch (caught) {
      if (
        caught instanceof ApiError &&
        (caught.body.error === 'network_error' ||
          caught.body.error === 'unreadable_response')
      ) {
        return unknown()
      }
      throw caught
    }
  }

  return async (request: DeleteCourseRequest): Promise<DeleteCourseResult> => {
    if (running.current.has(request.courseId)) return 'cancelled'
    running.current.add(request.courseId)
    try {
      return await run(request)
    } finally {
      running.current.delete(request.courseId)
    }
  }
}
