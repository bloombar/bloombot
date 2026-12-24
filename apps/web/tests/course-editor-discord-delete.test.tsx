/**
 * WEB-83/SRV-13: removing a category or channel in the course editor — which
 * dialogs appear, what each answer does, and that a Discord deletion leaves
 * the rest of the form alone.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../src/api/client.js'
import type { Course, JobStatus, Project } from '../src/api/types.js'
import { DiscordDeletionStatus } from '../src/components/DiscordDeletionStatus.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { renderWithModal } from './helpers/render-with-modal.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  getJobStatus: vi.fn(),
  deleteDiscordCategory: vi.fn(),
  deleteDiscordChannel: vi.fn(),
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
  instructions: null,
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
      channels: [
        { id: 'chan-1', name: 'general', adminsOnly: false },
        { id: 'chan-2', name: 'labs', adminsOnly: false },
      ],
    },
  ],
}

beforeEach(() => {
  mocks.getCourse.mockResolvedValue(COURSE)
  mocks.listDiscordServers.mockResolvedValue(
    ['guild-1', 'guild-2'].map((serverId) => ({
      serverId,
      organizationId: 'org-1',
      installedByAccountId: 'account-1',
      installedAt: 0,
      removedAt: null,
      serverName: null,
    }))
  )
  mocks.deleteDiscordCategory.mockResolvedValue({ jobId: 'job-1' })
  mocks.deleteDiscordChannel.mockResolvedValue({ jobId: 'job-2' })
})

afterEach(() => {
  vi.resetAllMocks()
})

async function openDiscordTab(course: Course = COURSE) {
  mocks.getCourse.mockResolvedValue(course)
  const onSaved = vi.fn()
  renderWithModal(
    <CourseEditor
      navigate={vi.fn()}
      organizationId="org-1"
      project={PROJECT}
      courseId="course-1"
      tab="discord"
      onSaved={onSaved}
      onOpenChat={vi.fn()}
      onCancel={vi.fn()}
    />
  )
  await screen.findByLabelText('Category name')
  // The server list loads separately; rows are disabled until it has.
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: /^Remove category/ })
    ).toBeEnabled()
  )
  return { onSaved }
}

const click = (name: string | RegExp, scope = screen) =>
  fireEvent.click(scope.getByRole('button', { name }))
const dialog = (name: string | RegExp) => screen.findByRole('dialog', { name })
const answer = async (title: string | RegExp, button: string) =>
  fireEvent.click(
    within(await dialog(title)).getByRole('button', { name: button })
  )
/** Lets whatever awaited the last dialog's answer run, before asserting it did nothing. */
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const channelNames = () =>
  screen
    .queryAllByLabelText('Channel name')
    .map((input) => (input as HTMLInputElement).value)
const saveButton = () => screen.getByRole('button', { name: 'Save course' })
const noDeletion = () => {
  expect(mocks.deleteDiscordCategory).not.toHaveBeenCalled()
  expect(mocks.deleteDiscordChannel).not.toHaveBeenCalled()
}

describe('CourseEditor: removing from Discord (WEB-83)', () => {
  it('Bloombot only: removes the row from the form and waits for Save', async () => {
    await openDiscordTab()

    click('Remove channel general')
    const first = await dialog('Remove general?')
    expect(first).toHaveTextContent('once the form is saved')
    expect(first).toHaveTextContent('starts immediately')
    await answer('Remove general?', 'Remove from Bloombot only')

    await waitFor(() => expect(channelNames()).toEqual(['labs']))
    expect(saveButton()).toBeEnabled()
    noDeletion()
  })

  it('cancelling the first dialog changes nothing', async () => {
    await openDiscordTab()

    click('Remove category Week 1')
    await answer('Remove Week 1?', 'Cancel')
    await settle()

    expect(channelNames()).toEqual(['general', 'labs'])
    expect(saveButton()).toBeDisabled()
    noDeletion()
  })

  it('cancelling the final confirmation changes nothing', async () => {
    await openDiscordTab()

    click('Remove category Week 1')
    await answer('Remove Week 1?', 'Also delete from Discord')
    const final = await dialog('Delete “Week 1” from Discord?')
    expect(final).toHaveTextContent('including any not listed here')
    expect(final).toHaveTextContent('lost permanently')
    // A destructive confirmation never starts focused on the deletion.
    expect(within(final).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await answer('Delete “Week 1” from Discord?', 'Cancel')
    await settle()

    expect(channelNames()).toEqual(['general', 'labs'])
    expect(saveButton()).toBeDisabled()
    noDeletion()
  })

  it('deletes a category at once, leaving nothing to save', async () => {
    const { onSaved } = await openDiscordTab()

    click('Remove category Week 1')
    await answer('Remove Week 1?', 'Also delete from Discord')
    await answer('Delete “Week 1” from Discord?', 'Delete from Discord')

    expect(
      await screen.findByText(
        'Waiting to delete the category “Week 1” from Discord…'
      )
    ).toBeInTheDocument()
    expect(mocks.deleteDiscordCategory).toHaveBeenCalledWith('org-1', 'cat-1')
    expect(screen.queryByLabelText('Category name')).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    expect(mocks.saveCourse).not.toHaveBeenCalled()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('names the saved channel, not an unsaved rename, and keeps other edits', async () => {
    await openDiscordTab()
    const [general, labs] = screen.getAllByLabelText('Channel name')
    fireEvent.change(general!, { target: { value: 'chatter' } })
    fireEvent.change(labs!, { target: { value: 'workshops' } })

    click('Remove channel chatter')
    await answer('Remove chatter?', 'Also delete from Discord')
    await answer('Delete “general” from Discord?', 'Delete from Discord')

    await waitFor(() => expect(channelNames()).toEqual(['workshops']))
    expect(mocks.deleteDiscordChannel).toHaveBeenCalledWith('org-1', 'chan-1')
    // The other edit is still unsaved.
    expect(saveButton()).toBeEnabled()

    // Undoing it leaves the form clean: the deleted row left the baseline too.
    fireEvent.change(screen.getByLabelText('Channel name'), {
      target: { value: 'labs' },
    })
    expect(saveButton()).toBeDisabled()
  })

  it('tracks more than one deletion', async () => {
    await openDiscordTab()

    for (const name of ['general', 'labs']) {
      mocks.deleteDiscordChannel.mockResolvedValueOnce({ jobId: name })
      click(`Remove channel ${name}`)
      await answer(`Remove ${name}?`, 'Also delete from Discord')
      await answer(`Delete “${name}” from Discord?`, 'Delete from Discord')
      await waitFor(() => expect(channelNames()).not.toContain(name))
    }

    expect(screen.getAllByTestId('discord-deletion-status')).toHaveLength(2)
  })

  it('offers only the ordinary removal for a row never saved', async () => {
    await openDiscordTab()
    click('Add channel')

    click('Remove channel')
    const ordinary = await dialog('Remove this channel?')
    expect(
      within(ordinary).queryByRole('button', {
        name: 'Also delete from Discord',
      })
    ).not.toBeInTheDocument()
    expect(ordinary).not.toHaveTextContent('save the Discord server choice')
    await answer('Remove this channel?', 'Remove')

    await waitFor(() => expect(channelNames()).toEqual(['general', 'labs']))
    noDeletion()
  })

  it('offers only the ordinary removal for a course saved without Discord', async () => {
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      discordEnabled: false,
      discordServerId: null,
    })
    renderWithModal(
      <CourseEditor
        navigate={vi.fn()}
        organizationId="org-1"
        project={PROJECT}
        courseId="course-1"
        tab="discord"
        onSaved={vi.fn()}
        onOpenChat={vi.fn()}
        onCancel={vi.fn()}
      />
    )
    await screen.findByLabelText('Category name')
    // Turned on but not saved: still nothing to delete, and it says why.
    await waitFor(() =>
      expect(screen.getByLabelText('Discord server')).toBeEnabled()
    )
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'guild-1' },
    })

    click('Remove category Week 1')
    const ordinary = await dialog('Remove Week 1?')
    expect(ordinary).toHaveTextContent('save the Discord server choice first')
    expect(
      within(ordinary).queryByRole('button', {
        name: 'Also delete from Discord',
      })
    ).not.toBeInTheDocument()
  })

  it('asks to save a changed server choice before offering the deletion', async () => {
    await openDiscordTab()
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'guild-2' },
    })

    click('Remove channel general')
    const ordinary = await dialog('Remove general?')
    expect(ordinary).toHaveTextContent('save the Discord server choice first')
    await answer('Remove general?', 'Remove')

    await waitFor(() => expect(channelNames()).toEqual(['labs']))
    noDeletion()
  })

  it('changes nothing and says why when the server refuses', async () => {
    mocks.deleteDiscordCategory.mockRejectedValue(
      new ApiError(409, {
        error: 'action_conflict',
        conflict: { message: 'Nothing was deleted: another course has it.' },
      })
    )
    await openDiscordTab()

    click('Remove category Week 1')
    await answer('Remove Week 1?', 'Also delete from Discord')
    await answer('Delete “Week 1” from Discord?', 'Delete from Discord')

    expect(
      await screen.findByText('Nothing was deleted: another course has it.')
    ).toBeInTheDocument()
    expect(channelNames()).toEqual(['general', 'labs'])
    expect(saveButton()).toBeDisabled()
    expect(
      screen.queryByTestId('discord-deletion-status')
    ).not.toBeInTheDocument()
  })

  it('blocks saving and further removal while the request is in flight', async () => {
    let finish: (value: { jobId: string }) => void = () => {}
    mocks.deleteDiscordChannel.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    await openDiscordTab()
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week One' },
    })
    expect(saveButton()).toBeEnabled()

    click('Remove channel general')
    await answer('Remove general?', 'Also delete from Discord')
    await answer('Delete “general” from Discord?', 'Delete from Discord')

    await waitFor(() => expect(saveButton()).toBeDisabled())
    expect(
      screen.getByRole('button', { name: 'Remove channel labs' })
    ).toBeDisabled()

    finish({ jobId: 'job-2' })
    await waitFor(() => expect(saveButton()).toBeEnabled())
  })
})

describe('DiscordDeletionStatus (WEB-83)', () => {
  const job = (overrides: Partial<JobStatus>): JobStatus => ({
    id: 'job-1',
    kind: 'discordServers.delete',
    status: 'succeeded',
    attempts: 1,
    maxAttempts: 5,
    lastError: null,
    result: null,
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  })
  const show = () =>
    renderWithModal(
      <DiscordDeletionStatus
        organizationId="org-1"
        jobId="job-1"
        label="the category “Week 1”"
        pollIntervalMs={5}
        stillQueuedHintAfterMs={10}
      />
    )

  it('reports success', async () => {
    mocks.getJobStatus.mockResolvedValue(job({}))
    show()

    expect(
      await screen.findByText('Deleted the category “Week 1” from Discord.')
    ).toBeInTheDocument()
  })

  it('says when it was already gone', async () => {
    mocks.getJobStatus.mockResolvedValue(job({ result: { alreadyGone: true } }))
    show()

    expect(await screen.findByText(/already gone/)).toBeInTheDocument()
  })

  it('on failure, says Discord may still have it, and why', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({ status: 'failed', lastError: 'missing Manage Channels' })
    )
    show()

    expect(
      await screen.findByText(/Discord may still have it/)
    ).toBeInTheDocument()
    expect(screen.getByText('missing Manage Channels')).toBeInTheDocument()
  })

  it('says a worker is needed when the job stays queued', async () => {
    mocks.getJobStatus.mockResolvedValue(job({ status: 'pending' }))
    show()

    expect(await screen.findByText(/Still queued/)).toBeInTheDocument()
  })
})
