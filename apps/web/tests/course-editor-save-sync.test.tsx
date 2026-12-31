/**
 * WEB-89: saving a change Discord does not have yet asks whether to sync too.
 * Which changes those are is `sync-question.test.ts`'s; this is the editor.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Course, JobStatus, Project } from '../src/api/types.js'
import { ApiError } from '../src/api/client.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { renderWithModal, withModal } from './helpers/render-with-modal.js'
import { answerSyncQuestion, SYNC_QUESTION } from './helpers/sync-question.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  getJobStatus: vi.fn(),
  syncCourseDiscord: vi.fn(),
  listDiscordRemovals: vi.fn(),
  scaffoldCourseDiscord: vi.fn(),
  listCourseInstructionRevisions: vi.fn(),
  saveCourseInstructions: vi.fn(),
  deleteDiscordChannel: vi.fn(),
  previewDeleteCourse: vi.fn(),
  softDeleteCourse: vi.fn(),
}))

vi.mock('../src/api/client.js', async () => ({
  ...(await vi.importActual<typeof import('../src/api/client.js')>(
    '../src/api/client.js'
  )),
  ...mocks,
}))

const PROJECT: Project = {
  id: 'project-1',
  organizationId: 'org-1',
  name: 'Fall 2026',
  archivedAt: null,
  createdAt: 0,
}

const COURSE: Course = {
  id: 'course-1',
  organizationId: 'org-1',
  projectId: 'project-1',
  title: 'Web Design',
  enabled: true,
  adminsRole: 'admins',
  studentsRole: 'students',
  promptId: null,
  instructions: 'Old.',
  model: null,
  vectorStoreId: null,
  maxRequestsPerDay: null,
  conversationScope: 'course',
  selfEnrolFromDiscord: false,
  answerUnenrolled: true,
  discordServerId: 'guild-1',
  discordEnabled: true,
  createdAt: 0,
  aiApprovedAt: 1000,
  categories: [
    {
      id: 'cat-1',
      name: 'Week 1',
      channels: [{ id: 'chan-1', name: 'general', adminsOnly: false }],
    },
  ],
}

const SAVED: Course = {
  ...COURSE,
  categories: [{ ...COURSE.categories[0]!, name: 'Week one' }],
}

const job = (status: JobStatus['status'], result: unknown = null) =>
  ({
    id: 'job-1',
    kind: 'discordServers.sync',
    status,
    attempts: 1,
    maxAttempts: 5,
    lastError: null,
    result,
    createdAt: 0,
    updatedAt: 0,
  }) satisfies JobStatus

const FOUND = {
  courseId: 'course-1',
  guildId: 'guild-1',
  created: { categories: 0, channels: 0 },
  notListed: [],
  categories: [
    { name: 'Week 1', channels: [{ name: 'office', adminsOnly: false }] },
    { name: 'Week 2', channels: [{ name: 'reading', adminsOnly: false }] },
  ],
}

beforeEach(() => {
  // WEB-91 — nothing removed, so a sync starts at once.
  mocks.listDiscordRemovals.mockResolvedValue({
    serverId: 'guild-1',
    serverName: null,
    removals: [],
    blocked: [],
  })
  mocks.getCourse.mockResolvedValue(COURSE)
  mocks.saveCourse.mockResolvedValue(SAVED)
  mocks.listDiscordServers.mockResolvedValue([
    {
      serverId: 'guild-1',
      organizationId: 'org-1',
      installedByAccountId: 'account-1',
      installedAt: 0,
      removedAt: null,
      serverName: null,
    },
  ])
  mocks.syncCourseDiscord.mockResolvedValue({ jobId: 'job-1' })
  mocks.getJobStatus.mockResolvedValue(job('running'))
  mocks.listCourseInstructionRevisions.mockResolvedValue([
    {
      id: 'revision-1',
      instructions: 'Old.',
      createdByAccountId: null,
      createdAt: 0,
    },
  ])
})

afterEach(() => {
  vi.resetAllMocks()
})

const editor = (courseId: string | undefined, isOwner = false) => (
  <CourseEditor
    isOwner={isOwner}
    navigate={vi.fn()}
    organizationId="org-1"
    project={PROJECT}
    courseId={courseId}
    tab="discord"
    onSaved={vi.fn()}
    onOpenChat={vi.fn()}
    onCancel={vi.fn()}
    syncPollIntervalMs={10}
  />
)

const saveButton = () => screen.getByRole('button', { name: 'Save course' })
const syncButton = () =>
  screen.getByRole('button', { name: 'Sync with Discord' })
const question = () => screen.queryByRole('dialog', { name: SYNC_QUESTION })
const tab = (name: string) => screen.getByRole('tab', { name })
const selected = (name: string) =>
  expect(tab(name)).toHaveAttribute('aria-selected', 'true')
const rename = (name = 'Week one') =>
  fireEvent.change(screen.getByLabelText('Category name'), {
    target: { value: name },
  })

async function open() {
  const view = renderWithModal(editor('course-1'))
  await screen.findByLabelText('Category name')
  await waitFor(() => expect(syncButton()).toBeEnabled())
  return view
}

describe('CourseEditor: saving a change Discord lacks (WEB-89)', () => {
  it('asks before saving, mentioning only what applies', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())

    const dialog = await screen.findByRole('dialog', { name: SYNC_QUESTION })
    expect(dialog).toHaveAccessibleDescription(
      'Some of these changes may not be in Discord yet. A renamed category or channel is created under its new name, and any with the old name stays in Discord.'
    )
    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })

  it('mentions moving access for a changed role only', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Admins role'), {
      target: { value: 'staff' },
    })
    fireEvent.click(saveButton())

    expect(
      await screen.findByRole('dialog', { name: SYNC_QUESTION })
    ).toHaveAccessibleDescription(
      'Some of these changes may not be in Discord yet. In categories that keep their names, any access the old role has moves to the new one.'
    )
  })

  it('cancels without saving, keeping the edit', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())
    await answerSyncQuestion('Cancel')

    await waitFor(() => expect(question()).not.toBeInTheDocument())
    expect(mocks.saveCourse).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Category name')).toHaveValue('Week one')
    expect(saveButton()).toBeEnabled()
  })

  it('saves only', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')

    await screen.findByText('Saved')
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('saves and then syncs', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save and sync')

    await screen.findByText('Syncing with Discord…')
    expect(mocks.saveCourse).toHaveBeenCalledTimes(1)
    expect(mocks.saveCourse.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.syncCourseDiscord.mock.invocationCallOrder[0]!
    )
  })

  it('does not sync when the save is refused', async () => {
    mocks.saveCourse.mockRejectedValue(
      new ApiError(409, {
        error: 'action_conflict',
        conflict: { message: 'That role is taken.' },
      })
    )
    await open()
    rename()
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save and sync')

    await screen.findByText(/That role is taken/)
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('opens one dialog and saves once for a double click', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')

    await screen.findByText('Saved')
    expect(question()).not.toBeInTheDocument()
    expect(mocks.saveCourse).toHaveBeenCalledTimes(1)
  })

  it('does nothing when another course was opened meanwhile', async () => {
    const view = await open()
    rename()
    fireEvent.click(saveButton())
    await screen.findByRole('dialog', { name: SYNC_QUESTION })
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      id: 'course-2',
      title: 'Other',
    })
    view.rerender(withModal(editor('course-2')))
    await screen.findByRole('heading', { name: 'Other', level: 1 })
    await answerSyncQuestion('Save and sync')
    await act(async () => {})

    expect(mocks.saveCourse).not.toHaveBeenCalled()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('saves the form as it is when answered, not as it was when asked', async () => {
    mocks.scaffoldCourseDiscord.mockResolvedValue({ jobId: 'job-1' })
    await open()
    // A scaffold that will take a renamed role's new name (SRV-19).
    fireEvent.click(
      screen.getByRole('button', { name: 'Create Discord channels' })
    )
    await waitFor(() => expect(mocks.getJobStatus).toHaveBeenCalled())
    rename()
    fireEvent.click(saveButton())
    await screen.findByRole('dialog', { name: SYNC_QUESTION })
    mocks.getCourse.mockResolvedValue({ ...COURSE, adminsRole: 'faculty' })
    mocks.getJobStatus.mockResolvedValue(job('succeeded', {}))
    await waitFor(
      () => expect(screen.getByLabelText('Admins role')).toHaveValue('faculty'),
      { timeout: 5_000 }
    )
    await answerSyncQuestion('Save only')

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(mocks.saveCourse.mock.calls[0]![1].adminsRole).toBe('faculty')
  }, 15_000)

  it('does not ask about rows a sync just brought', async () => {
    mocks.getJobStatus.mockResolvedValue(job('succeeded', FOUND))
    await open()
    fireEvent.click(syncButton())
    await screen.findByText(/Review them, then save/)
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  it('asks once a row a sync brought is renamed', async () => {
    mocks.getJobStatus.mockResolvedValue(job('succeeded', FOUND))
    await open()
    fireEvent.click(syncButton())
    await screen.findByText(/Review them, then save/)
    fireEvent.change(screen.getAllByLabelText('Channel name')[1]!, {
      target: { value: 'desk' },
    })
    fireEvent.click(saveButton())

    expect(
      await screen.findByRole('dialog', { name: SYNC_QUESTION })
    ).toHaveAccessibleDescription(/old name stays in Discord/)
  })

  it('does not ask while a sync is running', async () => {
    await open()
    fireEvent.click(syncButton())
    await screen.findByText('Syncing with Discord…')
    rename()
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  it('does not ask over a form it is going to refuse', async () => {
    await open()
    // Two new categories of one name: a change, and a duplicate.
    for (const at of [1, 2]) {
      fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
      fireEvent.change(screen.getAllByLabelText('Category name')[at]!, {
        target: { value: 'Week 3' },
      })
    }
    fireEvent.click(saveButton())

    await screen.findByText(/already named/)
    expect(question()).not.toBeInTheDocument()
    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })

  it('does not ask over a daily limit it is going to refuse', async () => {
    await open()
    // Visited while nothing is unsaved, so that it asks nothing.
    fireEvent.click(tab('AI'))
    const limit = screen.getByLabelText('Max requests per day')
    fireEvent.click(tab('Discord'))
    rename()
    fireEvent.change(limit, { target: { value: 'lots' } })
    fireEvent.click(saveButton())

    await screen.findAllByText(/whole number greater than zero/)
    expect(question()).not.toBeInTheDocument()
    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })

  it('does not ask for a new course', async () => {
    renderWithModal(editor(undefined))
    await waitFor(() =>
      expect(screen.getByLabelText('Discord server')).toBeEnabled()
    )
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'guild-1' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add category' }))
    rename()
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  it('starts the question on Cancel, so a key press changes nothing', async () => {
    await open()
    rename()
    fireEvent.click(saveButton())
    const dialog = await screen.findByRole('dialog', { name: SYNC_QUESTION })

    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
  })

  it('does not ask on going back to a role name still waiting', async () => {
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      pendingStudentsRoles: ['cohort'],
    })
    await open()
    fireEvent.change(screen.getByLabelText('Students role'), {
      target: { value: 'cohort' },
    })
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  it("does not ask when the course's server is no longer connected", async () => {
    mocks.getCourse.mockResolvedValue({ ...COURSE, discordServerId: 'gone' })
    renderWithModal(editor('course-1'))
    await screen.findByText(/no longer active/)
    rename()
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  /** Deletes "general" from Discord, confirming both dialogs. */
  const deleteGeneral = async () => {
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove channel general' })
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Also delete from Discord' })
    )
    // The category's only channel (WEB-90).
    fireEvent.click(
      await screen.findByRole('button', { name: 'Leave it empty' })
    )
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete from Discord' })
    )
  }

  it('does not ask while a Discord deletion is unfinished', async () => {
    mocks.deleteDiscordChannel.mockResolvedValue({ jobId: 'job-1' })
    await open()
    await deleteGeneral()
    // Accepted, and its job still running.
    await waitFor(() =>
      expect(screen.queryByLabelText('Channel name')).not.toBeInTheDocument()
    )
    rename()
    await waitFor(() => expect(saveButton()).toBeEnabled())
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  it('does not ask after a deletion that was never answered', async () => {
    mocks.deleteDiscordChannel.mockRejectedValue(
      new ApiError(0, { error: 'network_error' })
    )
    await open()
    await deleteGeneral()
    await screen.findByRole('button', { name: 'Reload course' })
    rename()
    // `Save course` is disabled; the tab prompt still offers to save.
    fireEvent.click(tab('General'))
    fireEvent.click(await screen.findByRole('button', { name: 'Save changes' }))
    await act(async () => {})

    expect(question()).not.toBeInTheDocument()
    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })

  it('does not ask while the course is being deleted', async () => {
    mocks.previewDeleteCourse.mockResolvedValue({})
    mocks.softDeleteCourse.mockReturnValue(new Promise(() => {}))
    renderWithModal(editor('course-1', true))
    await screen.findByLabelText('Category name')
    await waitFor(() => expect(syncButton()).toBeEnabled())
    fireEvent.click(tab('General'))
    const remove = screen.getByRole('button', { name: 'Delete course' })
    fireEvent.click(tab('Discord'))
    rename()
    fireEvent.click(remove)
    const prompt = await screen.findByRole('dialog', {
      name: 'Delete Web Design?',
    })
    fireEvent.change(within(prompt).getByLabelText('Course title'), {
      target: { value: 'Web Design' },
    })
    fireEvent.click(
      within(prompt).getByRole('button', { name: 'Delete course' })
    )
    await waitFor(() => expect(mocks.softDeleteCourse).toHaveBeenCalled())
    fireEvent.click(saveButton())

    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(question()).not.toBeInTheDocument()
  })

  describe('from the prompt for leaving a tab', () => {
    const leave = async (to: string) => {
      fireEvent.click(tab(to))
      fireEvent.click(
        await screen.findByRole('button', { name: 'Save changes' })
      )
    }

    it('writes neither the instructions nor the form when cancelled', async () => {
      await open()
      // Both halves unsaved: the AI tab is visited while nothing is.
      fireEvent.click(tab('AI'))
      const instructions = await screen.findByDisplayValue('Old.')
      fireEvent.click(tab('Discord'))
      fireEvent.change(instructions, { target: { value: 'New.' } })
      rename()
      await leave('General')
      await answerSyncQuestion('Cancel')

      await waitFor(() => expect(question()).not.toBeInTheDocument())
      selected('Discord')
      expect(mocks.saveCourseInstructions).not.toHaveBeenCalled()
      expect(mocks.saveCourse).not.toHaveBeenCalled()
      expect(instructions).toHaveValue('New.')
      expect(screen.getByLabelText('Category name')).toHaveValue('Week one')
    })

    it('saves, moves on and syncs, with the outcome on the Discord tab', async () => {
      await open()
      rename()
      await leave('General')
      await answerSyncQuestion('Save and sync')

      await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
      selected('General')
      mocks.getJobStatus.mockResolvedValue(job('succeeded', FOUND))
      await waitFor(() => expect(mocks.getJobStatus).toHaveBeenCalled())
      fireEvent.click(tab('Discord'))
      // Only what the sync brought is unsaved, so returning asks nothing.
      selected('Discord')
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
      expect(
        await screen.findByText(/from Discord\. Review them, then save/)
      ).toBeVisible()
    })

    it('still asks when the person has an unsaved edit too', async () => {
      await open()
      rename()
      await leave('General')
      await answerSyncQuestion('Save and sync')
      await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
      mocks.getJobStatus.mockResolvedValue(job('succeeded', FOUND))
      await waitFor(() => expect(saveButton()).toBeEnabled())
      fireEvent.change(screen.getByLabelText('Title'), {
        target: { value: 'Another title' },
      })
      fireEvent.click(tab('Discord'))

      expect(
        await screen.findByRole('dialog', { name: 'Save your changes?' })
      ).toBeInTheDocument()
      selected('General')
    })

    it('saves the form as it is when the question is answered', async () => {
      mocks.scaffoldCourseDiscord.mockResolvedValue({ jobId: 'job-1' })
      await open()
      fireEvent.click(
        screen.getByRole('button', { name: 'Create Discord channels' })
      )
      await waitFor(() => expect(mocks.getJobStatus).toHaveBeenCalled())
      rename()
      await leave('General')
      await screen.findByRole('dialog', { name: SYNC_QUESTION })
      mocks.getCourse.mockResolvedValue({ ...COURSE, adminsRole: 'faculty' })
      mocks.getJobStatus.mockResolvedValue(job('succeeded', {}))
      await waitFor(
        () =>
          expect(screen.getByLabelText('Admins role')).toHaveValue('faculty'),
        { timeout: 5_000 }
      )
      await answerSyncQuestion('Save only')

      await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
      expect(mocks.saveCourse.mock.calls[0]![1].adminsRole).toBe('faculty')
    }, 15_000)

    it('does nothing when another course was opened meanwhile', async () => {
      const view = await open()
      rename()
      await leave('General')
      await screen.findByRole('dialog', { name: SYNC_QUESTION })
      mocks.getCourse.mockResolvedValue({
        ...COURSE,
        id: 'course-2',
        title: 'Other',
      })
      view.rerender(withModal(editor('course-2')))
      await screen.findByRole('heading', { name: 'Other', level: 1 })
      await answerSyncQuestion('Save and sync')
      await act(async () => {})

      selected('Discord')
      expect(mocks.saveCourse).not.toHaveBeenCalled()
      expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
      // The new course is not left saving, which would hold its tabs.
      expect(screen.queryByText('Saving…')).not.toBeInTheDocument()
      fireEvent.click(tab('General'))
      selected('General')
    })

    it('saves only and moves on', async () => {
      await open()
      rename()
      await leave('General')
      await answerSyncQuestion('Save only')

      await waitFor(() => selected('General'))
      expect(mocks.saveCourse).toHaveBeenCalledTimes(1)
      expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
    })
  })
})
