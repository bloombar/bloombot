/**
 * WEB-91/SRV-21: what the course editor says it removed when it saves, and the
 * question a sync asks about what can be deleted from Discord.
 */

import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  Course,
  DiscordRemovalList,
  JobStatus,
  Project,
} from '../src/api/types.js'
import { ApiError } from '../src/api/client.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { renderWithModal, withModal } from './helpers/render-with-modal.js'
import { answerSyncQuestion } from './helpers/sync-question.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  getJobStatus: vi.fn(),
  syncCourseDiscord: vi.fn(),
  listDiscordRemovals: vi.fn(),
  deleteRemovedFromDiscord: vi.fn(),
  forgetDiscordRemovals: vi.fn(),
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

const channel = (id: string, name: string) => ({
  id,
  name,
  adminsOnly: false,
})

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
      channels: [channel('c-1', 'general'), channel('c-2', 'office')],
    },
    { id: 'cat-2', name: 'Week 2', channels: [channel('c-3', 'labs')] },
  ],
}

const FOUND: DiscordRemovalList = {
  serverId: 'guild-1',
  serverName: 'CS Server',
  removals: [
    { categoryName: 'Week 2' },
    { categoryName: 'Week 1', channelName: 'office' },
  ],
  blocked: [],
  deletionInProgress: false,
}

const job = (id: string, status: JobStatus['status']) =>
  ({
    id,
    kind: 'discordServers.delete',
    status,
    attempts: 1,
    maxAttempts: 5,
    lastError:
      status === 'failed' ? 'stopped: course “Other” declares it' : null,
    result: null,
    createdAt: 0,
    updatedAt: 0,
  }) satisfies JobStatus

/** What each followed job answers; a sync job just keeps running. */
let statuses: Record<string, JobStatus['status']>

beforeEach(() => {
  statuses = { 'delete-1': 'running', 'delete-2': 'running' }
  mocks.getCourse.mockResolvedValue(COURSE)
  mocks.saveCourse.mockImplementation((_organizationId, input) =>
    Promise.resolve({
      ...COURSE,
      categories: (input as Course).categories.map((category, c) => ({
        id: `new-cat-${c}`,
        name: category.name,
        channels: category.channels.map((entry, n) =>
          channel(`new-${c}-${n}`, entry.name)
        ),
      })),
    })
  )
  mocks.listDiscordServers.mockResolvedValue([
    {
      serverId: 'guild-1',
      organizationId: 'org-1',
      installedByAccountId: 'account-1',
      installedAt: 0,
      removedAt: null,
      serverName: 'CS Server',
    },
  ])
  mocks.syncCourseDiscord.mockResolvedValue({ jobId: 'sync-1' })
  mocks.listDiscordRemovals.mockResolvedValue(FOUND)
  mocks.deleteRemovedFromDiscord.mockResolvedValue({
    deletions: [
      { ...FOUND.removals[0], jobId: 'delete-1' },
      { ...FOUND.removals[1], jobId: 'delete-2' },
    ],
  })
  mocks.forgetDiscordRemovals.mockResolvedValue({ forgotten: 2 })
  mocks.getJobStatus.mockImplementation((_organizationId, id: string) =>
    Promise.resolve(job(id, statuses[id] ?? 'running'))
  )
})

afterEach(() => {
  vi.resetAllMocks()
})

const editor = (courseId = 'course-1') => (
  <CourseEditor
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

const syncButton = () =>
  screen.getByRole('button', { name: 'Sync with Discord' })
const saveButton = () => screen.getByRole('button', { name: 'Save course' })
const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }))
const QUESTION = 'Delete from Discord too?'
const question = () => screen.findByRole('dialog', { name: QUESTION })
const answer = async (name: string) => {
  fireEvent.click(within(await question()).getByRole('button', { name }))
}

async function open() {
  const view = renderWithModal(editor())
  await screen.findAllByLabelText('Category name')
  await waitFor(() => expect(syncButton()).toBeEnabled())
  return view
}

/** Removes a row from Bloombot only. */
async function remove(name: string) {
  click(name)
  const dialog = await screen.findByRole('dialog')
  fireEvent.click(
    within(dialog).getByRole('button', { name: 'Remove from Bloombot only' })
  )
  await waitFor(() =>
    expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
  )
}

const rename = (label: string, from: string, to: string) =>
  fireEvent.change(
    screen
      .getAllByLabelText(label)
      .find((input) => (input as HTMLInputElement).value === from)!,
    { target: { value: to } }
  )

/** Saves, without syncing where the edits make Bloombot ask. */
async function save(asks = false) {
  fireEvent.click(saveButton())
  if (asks) await answerSyncQuestion('Save only')
  await screen.findByText('Saved')
}

const sent = () =>
  mocks.saveCourse.mock.calls.at(-1)![1] as { removed?: unknown }

describe('what a save says was removed (SRV-21)', () => {
  it('names a removed channel and category by their saved names', async () => {
    await open()
    await remove('Remove channel office')
    await remove('Remove category Week 2')
    await save()

    expect(sent().removed).toEqual([
      { categoryName: 'Week 1', channelName: 'office' },
      { categoryName: 'Week 2' },
    ])
  })

  it('does not count a renamed row, and names a renamed then removed one as stored', async () => {
    await open()
    rename('Channel name', 'general', 'lobby')
    rename('Channel name', 'office', 'desk')
    await remove('Remove channel desk')
    rename('Category name', 'Week 2', 'Later')
    await save(true)

    expect(sent().removed).toEqual([
      { categoryName: 'Week 1', channelName: 'office' },
    ])
  })

  it('says nothing about a row never saved', async () => {
    await open()
    click('Add category')
    click('Remove category')
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: 'Remove',
      })
    )
    rename('Category name', 'Week 1', 'Week one')
    await save(true)

    expect(sent()).not.toHaveProperty('removed')
  })

  it('states it again when a refused save is retried, and once only when saved', async () => {
    await open()
    await remove('Remove channel office')
    mocks.saveCourse.mockRejectedValueOnce(
      new ApiError(409, { error: 'action_conflict' })
    )
    fireEvent.click(saveButton())
    await waitFor(() => expect(saveButton()).toBeEnabled())
    await save()
    expect(sent().removed).toHaveLength(1)

    rename('Channel name', 'general', 'lobby')
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalledTimes(3))
    expect(sent()).not.toHaveProperty('removed')
  })
})

describe('the question a sync asks (WEB-91)', () => {
  it('names the server and every item, and starts on the delete button', async () => {
    mocks.listDiscordRemovals.mockResolvedValue({
      ...FOUND,
      blocked: [
        { categoryName: 'Old', reason: 'course “Other” still declares it' },
      ],
    })
    await open()
    fireEvent.click(syncButton())

    const dialog = await question()
    expect(dialog).toHaveTextContent('the Discord server “CS Server”')
    expect(
      within(dialog)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      'The category “Week 2” and every channel in it',
      'The channel “office” in “Week 1”',
      'The category “Old” and every channel in it: course “Other” still declares it.',
    ])
    expect(
      within(dialog).getByRole('button', {
        name: 'Delete from Discord and sync',
      })
    ).toHaveFocus()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('deletes what was shown, and syncs only once every deletion has succeeded', async () => {
    await open()
    fireEvent.click(syncButton())
    await answer('Delete from Discord and sync')

    await screen.findByText(
      'Deleting the category “Week 2” from Discord…',
      {},
      { timeout: 4000 }
    )
    expect(mocks.deleteRemovedFromDiscord).toHaveBeenCalledWith('org-1', {
      courseId: 'course-1',
      serverId: 'guild-1',
      items: FOUND.removals,
    })
    expect(syncButton()).toBeDisabled()

    statuses['delete-1'] = 'succeeded'
    await screen.findByText(
      'Deleted the category “Week 2” from Discord.',
      {},
      { timeout: 4000 }
    )
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()

    statuses['delete-2'] = 'succeeded'
    await waitFor(
      () => expect(mocks.syncCourseDiscord).toHaveBeenCalledTimes(1),
      { timeout: 4000 }
    )
    expect(mocks.forgetDiscordRemovals).not.toHaveBeenCalled()
  }, 15_000)

  it('does not sync when a deletion fails, and shows why', async () => {
    statuses = { 'delete-1': 'succeeded', 'delete-2': 'failed' }
    await open()
    fireEvent.click(syncButton())
    await answer('Delete from Discord and sync')

    await screen.findByText(
      /Not everything could be deleted from Discord, so the sync did not start/,
      {},
      { timeout: 4000 }
    )
    expect(
      screen.getByText('stopped: course “Other” declares it')
    ).toBeInTheDocument()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('does not sync when the deletions are refused', async () => {
    mocks.deleteRemovedFromDiscord.mockRejectedValue(
      new ApiError(409, {
        error: 'action_conflict',
        conflict: {
          message: 'Nothing was deleted: this course has changed.',
        },
      })
    )
    await open()
    fireEvent.click(syncButton())
    await answer('Delete from Discord and sync')

    await screen.findByText('The sync did not start.')
    expect(screen.getByText(/this course has changed/)).toBeInTheDocument()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('forgets what was shown, then syncs, when told to keep it', async () => {
    await open()
    fireEvent.click(syncButton())
    await answer('Keep in Discord and sync')

    await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
    expect(mocks.forgetDiscordRemovals).toHaveBeenCalledWith('org-1', {
      courseId: 'course-1',
      serverId: 'guild-1',
      items: FOUND.removals,
    })
    expect(mocks.deleteRemovedFromDiscord).not.toHaveBeenCalled()
  })

  it('does nothing on Cancel, and can be asked again', async () => {
    await open()
    fireEvent.click(syncButton())
    await answer('Cancel')

    await waitFor(() => expect(syncButton()).toBeEnabled())
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
    expect(mocks.forgetDiscordRemovals).not.toHaveBeenCalled()
    expect(mocks.deleteRemovedFromDiscord).not.toHaveBeenCalled()
  })

  it('syncs at once when nothing can be deleted, naming what stays', async () => {
    mocks.listDiscordRemovals.mockResolvedValue({
      ...FOUND,
      removals: [],
      blocked: [
        { categoryName: 'Old', reason: 'course “Other” still declares it' },
        {
          categoryName: 'Week 1',
          channelName: 'office',
          reason: 'course “Third” still declares it',
        },
      ],
    })
    await open()
    fireEvent.click(syncButton())

    await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
    expect(screen.queryByRole('dialog', { name: QUESTION })).toBeNull()
    expect(
      screen.getByText(
        'Not deleted from Discord: the category “Old” and every channel in it: course “Other” still declares it; the channel “office” in “Week 1”: course “Third” still declares it.'
      )
    ).toHaveAttribute('role', 'status')
  })

  it('asks nothing and does not sync while a deletion is unfinished', async () => {
    mocks.listDiscordRemovals.mockResolvedValue({
      ...FOUND,
      deletionInProgress: true,
    })
    await open()
    fireEvent.click(syncButton())

    await screen.findByText(
      'The sync did not start: a deletion from Discord is still in progress. Sync again once it has finished.'
    )
    expect(screen.queryByRole('dialog', { name: QUESTION })).toBeNull()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
    await waitFor(() => expect(syncButton()).toBeEnabled())
  })

  it.each([
    [
      'the connection drops',
      () => Promise.reject(new ApiError(0, { error: 'network_error' })),
    ],
    ['the answer is cut off', () => Promise.resolve(undefined)],
  ])(
    'says it is not known whether a deletion started when %s, until a reload',
    async (_case, respond) => {
      mocks.deleteRemovedFromDiscord.mockImplementation(respond)
      await open()
      fireEvent.click(syncButton())
      await answer('Delete from Discord and sync')

      await screen.findByText(
        'No answer arrived, so it is not known whether the deletion was started. The sync did not start. Reload the course before trying again.'
      )
      expect(screen.queryByText('The sync did not start.')).toBeNull()
      expect(syncButton()).toBeDisabled()
      expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()

      click('Reload course')
      await waitFor(() => expect(syncButton()).toBeEnabled())
      expect(screen.queryByText(/it is not known whether/)).toBeNull()
    }
  )

  // WEB-89 — the click or key that opened the question must not answer it.
  it('ignores a press that comes too soon, and a key held down', async () => {
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      await open()
      fireEvent.click(syncButton())
      const confirm = within(await question()).getByRole('button', {
        name: 'Delete from Discord and sync',
      })

      fireEvent.pointerDown(confirm)
      fireEvent.click(confirm, { detail: 1 })
      // `false`: the key's default, pressing the button, was prevented.
      expect(fireEvent.keyDown(confirm, { key: 'Enter', repeat: true })).toBe(
        false
      )
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(mocks.deleteRemovedFromDiscord).not.toHaveBeenCalled()
      expect(screen.getByRole('dialog', { name: QUESTION })).toBeInTheDocument()
    } finally {
      now.mockRestore()
    }
  })

  it('shows the error, and does not sync, when the removals cannot be read', async () => {
    mocks.listDiscordRemovals.mockRejectedValue(
      new ApiError(0, { error: 'network_error' })
    )
    await open()
    fireEvent.click(syncButton())

    await screen.findByText('The sync did not start.')
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('asks after "Save and sync" from the sync button, and keeps the save on Cancel', async () => {
    await open()
    await remove('Remove channel office')
    fireEvent.click(syncButton())
    fireEvent.click(
      within(
        await screen.findByRole('dialog', { name: 'Save your changes first' })
      ).getByRole('button', { name: 'Save and sync' })
    )

    await answer('Cancel')
    expect(mocks.saveCourse).toHaveBeenCalledTimes(1)
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })

  it('asks after "Save and sync" from the Save button (WEB-89)', async () => {
    await open()
    await remove('Remove channel office')
    rename('Channel name', 'general', 'lobby')
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save and sync')

    await answer('Keep in Discord and sync')
    await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
  })

  it('starts no sync once the person has left the course', async () => {
    const view = await open()
    fireEvent.click(syncButton())
    await answer('Delete from Discord and sync')
    await screen.findByText(
      'Deleting the category “Week 2” from Discord…',
      {},
      { timeout: 4000 }
    )

    mocks.getCourse.mockResolvedValue({ ...COURSE, id: 'course-2' })
    view.rerender(withModal(editor('course-2')))
    await screen.findAllByLabelText('Category name')
    statuses = { 'delete-1': 'succeeded', 'delete-2': 'succeeded' }
    // Longer than a status poll.
    await new Promise((resolve) => setTimeout(resolve, 2500))

    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
  })
})
