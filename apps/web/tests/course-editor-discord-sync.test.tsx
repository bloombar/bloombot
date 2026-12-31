/**
 * WEB-84/SRV-14: the course editor's "Sync with Discord" button — when it can
 * be used, what it does with unsaved changes, and how the job's result reaches
 * the form.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Course, JobStatus, Project } from '../src/api/types.js'
import { ApiError } from '../src/api/client.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { answerSyncQuestion } from './helpers/sync-question.js'
import { renderWithModal, withModal } from './helpers/render-with-modal.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  getJobStatus: vi.fn(),
  syncCourseDiscord: vi.fn(),
  listDiscordRemovals: vi.fn(),
  deleteDiscordChannel: vi.fn(),
  scaffoldCourseDiscord: vi.fn(),
  importRoster: vi.fn(),
  listRosterAcknowledgements: vi.fn(),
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
      channels: [{ id: 'chan-1', name: 'general', adminsOnly: false }],
    },
  ],
}

const job = (status: JobStatus['status'], result: unknown = null) =>
  ({
    id: 'job-1',
    kind: 'discordServers.sync',
    status,
    attempts: 1,
    maxAttempts: 5,
    lastError: status === 'failed' ? 'The bot cannot see the server.' : null,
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
    { name: 'Week 1', channels: [{ name: 'office', adminsOnly: true }] },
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
  mocks.listDiscordServers.mockResolvedValue(
    ['guild-1'].map((serverId) => ({
      serverId,
      organizationId: 'org-1',
      installedByAccountId: 'account-1',
      installedAt: 0,
      removedAt: null,
      serverName: null,
    }))
  )
  mocks.syncCourseDiscord.mockResolvedValue({ jobId: 'job-1' })
  // Running until a test says otherwise.
  mocks.getJobStatus.mockResolvedValue(job('running'))
})

afterEach(() => {
  vi.resetAllMocks()
})

const editor = (
  courseId: string | undefined,
  tab: 'discord' | 'roster' = 'discord'
) => (
  <CourseEditor
    navigate={vi.fn()}
    organizationId="org-1"
    project={PROJECT}
    courseId={courseId}
    tab={tab}
    onSaved={vi.fn()}
    onOpenChat={vi.fn()}
    onCancel={vi.fn()}
    syncPollIntervalMs={10}
  />
)

const button = () => screen.getByRole('button', { name: 'Sync with Discord' })
const channelNames = () =>
  screen
    .queryAllByLabelText('Channel name')
    .map((input) => (input as HTMLInputElement).value)
const saveButton = () => screen.getByRole('button', { name: 'Save course' })
const finish = () =>
  mocks.getJobStatus.mockResolvedValue(job('succeeded', FOUND))

async function open() {
  const view = renderWithModal(editor('course-1'))
  await screen.findByLabelText('Category name')
  await waitFor(() => expect(button()).toBeEnabled())
  return view
}

/** Presses the button and waits for the job to be followed. */
async function startSync() {
  fireEvent.click(button())
  await screen.findByText('Syncing with Discord…')
  await waitFor(() => expect(mocks.getJobStatus).toHaveBeenCalled())
}

describe('CourseEditor: Sync with Discord (WEB-84)', () => {
  it('sits beside the Categories heading, leaving the group named "Categories"', async () => {
    await open()
    const group = screen.getByRole('group', { name: 'Categories' })
    const heading = within(group).getByRole('heading', { name: 'Categories' })
    expect(heading.parentElement).toContainElement(button())
    expect(button()).toHaveAttribute('title', 'Sync with Discord')
    expect(button()).toHaveTextContent('')
  })

  it('is not offered for a new course', async () => {
    renderWithModal(editor(undefined))
    await screen.findByRole('group', { name: 'Categories' })
    expect(
      screen.queryByRole('button', { name: 'Sync with Discord' })
    ).not.toBeInTheDocument()
  })

  it('is disabled for a course saved without Discord', async () => {
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      discordEnabled: false,
      discordServerId: null,
    })
    renderWithModal(editor('course-1'))
    await screen.findByLabelText('Category name')
    await waitFor(() =>
      expect(screen.getByLabelText('Discord server')).toBeEnabled()
    )
    expect(button()).toBeDisabled()
  })

  it('is disabled while the server choice is unsaved', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'none' },
    })
    expect(button()).toBeDisabled()
  })

  it('adds what it found as unsaved rows, and says to review them', async () => {
    await open()
    await startSync()
    expect(button()).toBeDisabled()
    finish()

    expect(
      await screen.findByText(
        'Added 1 category and 2 channels from Discord. Review them, then save.'
      )
    ).toBeInTheDocument()
    expect(channelNames()).toEqual(['general', 'office', 'reading'])
    expect(screen.getAllByLabelText('Admins only')[1]).toBeChecked()
    expect(saveButton()).toBeEnabled()
    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })

  it('says so when there was nothing to add', async () => {
    await open()
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', { ...FOUND, categories: [] })
    )
    fireEvent.click(button())

    expect(
      await screen.findByText(
        'Nothing to add here or on Discord. A sync leaves out channels private to one person, other courses’ categories and channels Bloombot can’t see.'
      )
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it("gives each category's count of channels left out, not that both sides agree (WEB-86)", async () => {
    await open()
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        ...FOUND,
        categories: [],
        notListed: [
          { category: 'Week 1', count: 1 },
          { category: 'Web - STUDENTS 01', count: 38 },
        ],
      })
    )
    fireEvent.click(button())

    expect(
      await screen.findByText(
        '“Week 1”: 1 channel in Discord, not listed because it may be private to a student. “Web - STUDENTS 01”: 38 channels in Discord, not listed because they may be private to a student.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/Nothing to add/)).not.toBeInTheDocument()
  })

  it('names the permissions left out because the bot lacks them (SRV-18)', async () => {
    await open()
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        ...FOUND,
        categories: [],
        leftOutAllows: [
          { permission: 'manage_messages', places: 2 },
          { permission: 'manage_roles', places: 1 },
        ],
      })
    )
    fireEvent.click(button())

    expect(
      await screen.findByText(
        'Left out permissions the bot does not have in this server: “Manage Messages” in 2 places, “Manage Roles” in 1 place.'
      )
    ).toBeInTheDocument()
  })

  it('says what recorded permissions could not be applied or read as they were', async () => {
    await open()
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        ...FOUND,
        categories: [],
        unresolvedRoles: ['class-web'],
        unnamedRoleDenies: 2,
        closedInCategory: 1,
        partlyRead: 3,
      })
    )
    fireEvent.click(button())

    const status = await screen.findByText(/class-web/)
    for (const sentence of [
      'The role “class-web” is not in Discord and could not be created.',
      'Permissions denied to a role this course does not name were denied to everyone in 2 places.',
      '1 channel was given its category’s recorded permissions, because the category in Discord is more open.',
      'Permissions could not be fully read in 3 places.',
    ]) {
      expect(status).toHaveTextContent(sentence)
    }
  })

  it('marks a private row, offers it no admins-only control, and saves it as private (WEB-86)', async () => {
    mocks.saveCourse.mockResolvedValue(COURSE)
    await open()
    await startSync()
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        ...FOUND,
        categories: [],
        privateChannels: [
          {
            name: 'Week 1',
            channels: [{ name: 'team-a', adminsOnly: true }],
          },
        ],
      })
    )
    await waitFor(() => expect(channelNames()).toEqual(['general', 'team-a']))
    // The ordinary row keeps its control; the private one has a marker instead.
    expect(screen.getAllByLabelText('Admins only')).toHaveLength(1)
    expect(
      screen.getByText(/Bloombot will not create this channel on Discord/)
    ).toBeInTheDocument()

    fireEvent.change(screen.getAllByLabelText('Channel name')[1]!, {
      target: { value: 'team-renamed' },
    })
    fireEvent.click(saveButton())
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(mocks.saveCourse.mock.calls[0]![1].categories[0].channels).toEqual([
      { name: 'general', adminsOnly: false, private: false },
      { name: 'team-renamed', adminsOnly: true, private: true },
    ])
  })

  it('keeps a loaded private channel private through a save (WEB-86)', async () => {
    const loaded = {
      ...COURSE,
      categories: [
        {
          id: 'cat-1',
          name: 'Week 1',
          channels: [
            { id: 'chan-1', name: 'team-a', adminsOnly: false, private: true },
          ],
        },
      ],
    }
    mocks.getCourse.mockResolvedValue(loaded)
    mocks.saveCourse.mockResolvedValue(loaded)
    await open()
    expect(screen.queryByLabelText('Admins only')).not.toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week one' },
    })
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(mocks.saveCourse.mock.calls[0]![1].categories[0].channels).toEqual([
      { name: 'team-a', adminsOnly: false, private: true },
    ])
  })

  it('does not sync over unsaved changes unless they are saved first', async () => {
    await open()
    fireEvent.change(screen.getByLabelText('Channel name'), {
      target: { value: 'chatter' },
    })

    fireEvent.click(button())
    const dialog = await screen.findByRole('dialog', {
      name: 'Save your changes first',
    })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Save your changes first' })
      ).not.toBeInTheDocument()
    )
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()

    mocks.saveCourse.mockResolvedValue(COURSE)
    fireEvent.click(button())
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and sync' })
    )
    await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
    expect(mocks.saveCourse).toHaveBeenCalled()
  })

  it('counts an unsaved import as unsaved', async () => {
    await open()
    finish()
    fireEvent.click(button())
    await screen.findByText(/Review them, then save/)

    fireEvent.click(button())
    expect(
      await screen.findByRole('dialog', { name: 'Save your changes first' })
    ).toBeInTheDocument()
    expect(mocks.syncCourseDiscord).toHaveBeenCalledTimes(1)
  })

  it('keeps edits made while the job ran', async () => {
    await open()
    await startSync()
    fireEvent.change(screen.getByLabelText('Channel name'), {
      target: { value: 'chatter' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add channel' }))
    fireEvent.change(screen.getAllByLabelText('Channel name')[1]!, {
      target: { value: 'Office' },
    })
    finish()

    await screen.findByText(/Review them, then save/)
    expect(channelNames()).toEqual(['chatter', 'Office', 'reading'])
  })

  it('holds the result while a save is in flight, so the save cannot drop it', async () => {
    let finishSave: (course: Course) => void = () => {}
    mocks.saveCourse.mockReturnValue(
      new Promise<Course>((resolve) => {
        finishSave = resolve
      })
    )
    await open()
    await startSync()
    // Something to save, typed while the job runs.
    fireEvent.change(screen.getByLabelText('Admins role'), {
      target: { value: 'Renamed' },
    })
    fireEvent.click(saveButton())
    expect(mocks.saveCourse).toHaveBeenCalled()
    finish()
    const reads = mocks.getJobStatus.mock.calls.length
    await waitFor(() =>
      expect(mocks.getJobStatus.mock.calls.length).toBeGreaterThan(reads)
    )
    expect(channelNames()).toEqual(['general'])

    finishSave(COURSE)
    await screen.findByText(/Review them, then save/)
    expect(channelNames()).toEqual(['general', 'office', 'reading'])
  })

  it('offers no deletion from Discord while syncing', async () => {
    await open()
    await startSync()
    fireEvent.click(
      screen.getByRole('button', { name: 'Remove channel general' })
    )
    const dialog = await screen.findByRole('dialog', {
      name: 'Remove general?',
    })
    expect(dialog).toHaveTextContent('wait for the sync')
    expect(
      within(dialog).queryByRole('button', {
        name: 'Also delete from Discord',
      })
    ).not.toBeInTheDocument()
  })

  it("does not carry a sync into another course's form", async () => {
    const view = await open()
    await startSync()
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      id: 'course-2',
      title: 'Other',
      categories: [],
    })
    view.rerender(withModal(editor('course-2')))
    await screen.findByRole('heading', { name: 'Other', level: 1 })
    finish()

    await waitFor(() => expect(button()).toBeEnabled())
    expect(screen.queryByText('Syncing with Discord…')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Category name')).not.toBeInTheDocument()
  })

  it('shows a failed job and leaves the form alone', async () => {
    await open()
    mocks.getJobStatus.mockResolvedValue(job('failed'))
    fireEvent.click(button())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The bot cannot see the server.'
    )
    expect(channelNames()).toEqual(['general'])
    expect(saveButton()).toBeDisabled()
    expect(button()).toBeEnabled()
  })

  it('shows a refused request and leaves the form alone', async () => {
    await open()
    mocks.syncCourseDiscord.mockRejectedValue(
      new ApiError(409, {
        error: 'action_conflict',
        conflict: { message: 'This course uses no Discord.' },
      })
    )
    fireEvent.click(button())

    expect(
      await screen.findByText(/This course uses no Discord/)
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    expect(button()).toBeEnabled()
  })

  /** Deletes "general" from Discord and confirms both dialogs. */
  async function deleteGeneral() {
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

  it('stays disabled until a deletion job has settled', async () => {
    mocks.deleteDiscordChannel.mockResolvedValue({ jobId: 'job-9' })
    await open()
    // Retrying: claimed once, pending again.
    mocks.getJobStatus.mockResolvedValue({
      ...job('pending'),
      id: 'job-9',
    })
    await deleteGeneral()

    await screen.findByText(
      /did not finish\. It will be tried again/,
      undefined,
      {
        timeout: 5_000,
      }
    )
    expect(button()).toBeDisabled()

    mocks.getJobStatus.mockResolvedValue({
      ...job('succeeded', { notFound: false }),
      id: 'job-9',
    })
    await waitFor(() => expect(button()).toBeEnabled(), { timeout: 5_000 })
  }, 15_000)

  it('leaves the next course usable when the course changes during "Save and sync"', async () => {
    let finishSave: (course: Course) => void = () => {}
    mocks.saveCourse.mockReturnValue(
      new Promise<Course>((resolve) => {
        finishSave = resolve
      })
    )
    const view = await open()
    fireEvent.change(screen.getByLabelText('Channel name'), {
      target: { value: 'chatter' },
    })
    fireEvent.click(button())
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and sync' })
    )
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())

    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      id: 'course-2',
      title: 'Other',
    })
    view.rerender(withModal(editor('course-2')))
    await screen.findByRole('heading', { name: 'Other', level: 1 })
    // The save's own end is what resumes the sync.
    await act(async () => finishSave(COURSE))

    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    expect(mocks.syncCourseDiscord).not.toHaveBeenCalled()
    expect(screen.queryByText('Syncing with Discord…')).not.toBeInTheDocument()
    expect(button()).toBeEnabled()
  })

  it('follows a rename made after "Save and sync"', async () => {
    await open()
    mocks.saveCourse.mockResolvedValue(COURSE)
    fireEvent.change(screen.getByLabelText('Admins role'), {
      target: { value: 'staff' },
    })
    fireEvent.click(button())
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save and sync' })
    )
    await screen.findByText('Syncing with Discord…')
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week one' },
    })
    finish()

    await screen.findByText(/Review them, then save/)
    expect(channelNames()).toEqual(['general', 'office', 'reading'])
  })

  it('never says "in sync" when something found was left out', async () => {
    await open()
    await startSync()
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week one' },
    })
    // A save re-keys the rows, so the rename can no longer be followed.
    mocks.saveCourse.mockResolvedValue({
      ...COURSE,
      categories: [{ ...COURSE.categories[0]!, name: 'Week one' }],
    })
    fireEvent.click(saveButton())
    await screen.findByText('Saved')
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', { ...FOUND, categories: [FOUND.categories[0]] })
    )

    expect(
      await screen.findByText(/Some of what Discord has was not added/)
    ).toBeInTheDocument()
    expect(screen.queryByText(/Nothing to add/)).not.toBeInTheDocument()
  })

  it('adds nothing from a server the course no longer has selected', async () => {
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
    await open()
    await startSync()
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'guild-2' },
    })
    finish()

    expect(
      await screen.findByText(/Discord server changed during the sync/)
    ).toBeInTheDocument()
    expect(channelNames()).toEqual(['general'])
  })

  // The selection matches what was read; the saved course does not.
  it('adds nothing when the saved server is not the one read', async () => {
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
    await open()
    await startSync()
    fireEvent.change(screen.getByLabelText('Discord server'), {
      target: { value: 'guild-2' },
    })
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', { ...FOUND, guildId: 'guild-2' })
    )

    expect(
      await screen.findByText(/Discord server changed during the sync/)
    ).toBeInTheDocument()
    expect(channelNames()).toEqual(['general'])
  })

  /** Syncs until the "review them" message shows. */
  async function syncedWithRows() {
    await open()
    finish()
    fireEvent.click(button())
    await screen.findByText(/Review them, then save/)
  }
  const reviewMessage = () => screen.queryByText(/Review them, then save/)

  it('drops the review message once the rows are saved', async () => {
    await syncedWithRows()
    mocks.saveCourse.mockResolvedValue(COURSE)
    fireEvent.click(saveButton())

    await screen.findByText('Saved')
    expect(reviewMessage()).not.toBeInTheDocument()
  })

  it('drops the review message once the rows are discarded', async () => {
    await syncedWithRows()
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Discard changes' })
    )

    await waitFor(() => expect(reviewMessage()).not.toBeInTheDocument())
  })

  it('drops the review message when the course is reloaded', async () => {
    await syncedWithRows()
    mocks.deleteDiscordChannel.mockRejectedValue(
      new ApiError(0, { error: 'network_error' })
    )
    await deleteGeneral()
    fireEvent.click(
      await screen.findByRole('button', { name: 'Reload course' })
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Reload' }))

    await waitFor(() => expect(channelNames()).toEqual(['general']))
    expect(reviewMessage()).not.toBeInTheDocument()
  })
})

describe('CourseEditor: a changed role (WEB-87)', () => {
  const PENDING = { ...COURSE, pendingStudentsRoles: ['pupils'] }
  const note = () => screen.queryByText(/has not reached Discord yet/)

  const transfer = (overrides: Record<string, unknown> = {}) => ({
    moved: { categories: 0, channels: 0 },
    refused: { categories: 0, channels: 0 },
    skippedCategories: [],
    skippedChannels: 0,
    oldRoleMissing: [],
    newRoleMissing: [],
    stopped: false,
    pending: false,
    checked: false,
    unreachableChannels: 0,
    adminsOnlyChannels: 0,
    adminsOnlyCategories: [],
    ...overrides,
  })

  /** Runs a sync that found nothing to add, and returns the status line. */
  async function syncedStatus(roleTransfer: ReturnType<typeof transfer>) {
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', { ...FOUND, categories: [], roleTransfer })
    )
    fireEvent.click(button())
    const line = await screen.findByText(
      (_text, element) =>
        element?.getAttribute('role') === 'status' &&
        /role/.test(element.textContent ?? '')
    )
    return line.textContent
  }

  it('says a saved change has not reached Discord, only while one waits', async () => {
    mocks.getCourse.mockResolvedValue(PENDING)
    await open()
    expect(note()).toBeInTheDocument()
  })

  it('says nothing when none waits', async () => {
    await open()
    expect(note()).not.toBeInTheDocument()
  })

  it('says nothing for a course without Discord', async () => {
    mocks.getCourse.mockResolvedValue({
      ...PENDING,
      discordEnabled: false,
      discordServerId: null,
    })
    renderWithModal(editor('course-1'))
    await screen.findByLabelText('Category name')
    expect(note()).not.toBeInTheDocument()
  })

  it('shows it once a save returns a change still waiting', async () => {
    await open()
    mocks.saveCourse.mockResolvedValue(PENDING)
    fireEvent.change(screen.getByLabelText('Students role'), {
      target: { value: 'cohort' },
    })
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')

    await waitFor(() => expect(note()).toBeInTheDocument())
  })

  it('reports what moved and what people need, and drops the note', async () => {
    mocks.getCourse.mockResolvedValueOnce(PENDING)
    await open()

    const line = await syncedStatus(
      transfer({ moved: { categories: 1, channels: 2 } })
    )

    expect(line).toBe(
      'Moved access in 1 category and 2 channels to the new role. People who have only the old role need the new one in Discord to keep access.'
    )
    await waitFor(() => expect(note()).not.toBeInTheDocument())
  })

  it('reports what was skipped and refused, and keeps the note', async () => {
    mocks.getCourse.mockResolvedValue(PENDING)
    await open()

    const line = await syncedStatus(
      transfer({
        refused: { categories: 0, channels: 1 },
        skippedCategories: ['Week 1'],
        skippedChannels: 2,
        newRoleMissing: ['students'],
        stopped: true,
        pending: true,
      })
    )

    expect(line).toContain(
      'Access in “Week 1” was not changed, because another course lists that category too.'
    )
    expect(line).toContain('2 channels belonging to another course’s students.')
    expect(line).toContain('Discord refused the change in 1 channel.')
    expect(line).toContain('there is no new students role in Discord')
    expect(line).toContain('Sync again.')
    expect(line).toContain('People who have only the old admins role')
    expect(line).not.toContain('Nothing to add')
    expect(note()).toBeInTheDocument()
  })

  it('never says there was nothing to add when a role was looked at', async () => {
    await open()

    const line = await syncedStatus(transfer({ oldRoleMissing: ['students'] }))

    expect(line).toBe(
      'The old students role is not in Discord, so it had no access to move.'
    )
  })

  const UNSEEN =
    'Channels Bloombot can’t see in Discord were not changed, and the old role may still have access there.'

  it.each([
    ['moved something', { moved: { categories: 1, channels: 0 } }],
    ['found nothing holding the old role', {}],
  ])('warns of unseen channels after a sync that %s', async (_case, more) => {
    await open()

    const line = await syncedStatus(transfer({ checked: true, ...more }))

    expect(line).toContain(UNSEEN)
  })

  it('gives no such warning when no channel was looked at', async () => {
    await open()

    const line = await syncedStatus(
      transfer({ checked: false, oldRoleMissing: ['students'] })
    )

    expect(line).not.toContain(UNSEEN)
  })

  it.each([
    [1, '1 channel recorded as a student’s could not be found in Discord'],
    [3, '3 channels recorded as a student’s could not be found in Discord'],
  ])('reports %i recorded channels not found', async (count, sentence) => {
    await open()

    const line = await syncedStatus(
      transfer({ checked: true, unreachableChannels: count })
    )

    expect(line).toContain(`${sentence}: deleted, or hidden from Bloombot.`)
  })

  it.each([
    [1, '1 admins-only channel was'],
    [2, '2 admins-only channels were'],
  ])(
    'says %i admins-only channels were left, and why',
    async (count, start) => {
      await open()

      const line = await syncedStatus(transfer({ adminsOnlyChannels: count }))

      expect(line).toContain(
        `${start} left unchanged for the students role: the old role can view there and may be a staff role. If students should see them, set that in Discord.`
      )
    }
  )

  it('names a category left for the same reason', async () => {
    await open()

    const line = await syncedStatus(
      transfer({ adminsOnlyCategories: ['Week 1'] })
    )

    expect(line).toContain(
      'The students role’s access to the category “Week 1” was not changed: an admins-only channel there takes its access from it. Set it in Discord.'
    )
  })

  it('offers nobody a new role where there is none', async () => {
    await open()

    const line = await syncedStatus(
      transfer({ newRoleMissing: ['students'], pending: true })
    )

    expect(line).toBe(
      'The old students role keeps its access: there is no new students role in Discord to give it to.'
    )
  })

  it('names the role that has a new one when the other has none', async () => {
    await open()

    const line = await syncedStatus(
      transfer({
        moved: { categories: 1, channels: 0 },
        newRoleMissing: ['students'],
        pending: true,
      })
    )

    expect(line).toContain(
      'People who have only the old admins role need the new one in Discord to keep access.'
    )
    expect(line).not.toContain('only the old role')
  })

  const clearedNote = (role: string) =>
    `The ${role} role was cleared, so the old role keeps its access in Discord until a new ${role} role is set or it is removed there by hand.`

  it.each([
    ['students', { studentsRole: null, pendingStudentsRoles: ['pupils'] }],
    ['admins', { adminsRole: null, pendingAdminsRoles: ['staff'] }],
  ])('promises no sync for a cleared %s role', async (role, changed) => {
    mocks.getCourse.mockResolvedValue({ ...COURSE, ...changed })
    await open()

    expect(screen.getByText(clearedNote(role))).toBeInTheDocument()
    expect(note()).not.toBeInTheDocument()
  })

  it('says both when one role was cleared and another waits', async () => {
    mocks.getCourse.mockResolvedValue({
      ...PENDING,
      adminsRole: null,
      pendingAdminsRoles: ['staff'],
    })
    await open()

    expect(screen.getByText(clearedNote('admins'))).toBeInTheDocument()
    expect(note()).toBeInTheDocument()
  })
})

describe('CourseEditor: a role renamed in Discord (SRV-19, WEB-88)', () => {
  const RENAMED = { ...COURSE, adminsRole: 'crew' }
  const adminsField = () =>
    screen.getByLabelText<HTMLInputElement>('Admins role')
  const renamed = {
    ...FOUND,
    categories: [],
    renamedRoles: [{ role: 'admins', from: 'admins', to: 'crew' }],
  }
  const sentence =
    'The admins role “admins” was renamed “crew” in Discord, and the course now uses that name.'

  /** Ends the running job, the course by then reading as `after`. */
  const end = (ended: JobStatus, after: Course = RENAMED) => {
    mocks.getCourse.mockResolvedValue(after)
    mocks.getJobStatus.mockResolvedValue(ended)
  }

  it('shows the new name as saved, and says what changed', async () => {
    await open()
    await startSync()
    end(job('succeeded', renamed))

    expect(await screen.findByText(sentence)).toBeInTheDocument()
    await waitFor(() => expect(adminsField().value).toBe('crew'))
    expect(saveButton()).toBeDisabled()
    expect(screen.queryByText(/Nothing to add/)).not.toBeInTheDocument()
  })

  it('leaves what was typed into the field meanwhile, as unsaved', async () => {
    await open()
    await startSync()
    fireEvent.change(adminsField(), { target: { value: 'tutors' } })
    end(job('succeeded', renamed))

    await screen.findByText(sentence)
    await waitFor(() => expect(mocks.getCourse).toHaveBeenCalledTimes(2))
    expect(adminsField().value).toBe('tutors')
    expect(saveButton()).toBeEnabled()
    // Against the new name now: typing it back leaves nothing to save.
    fireEvent.change(adminsField(), { target: { value: 'crew' } })
    expect(saveButton()).toBeDisabled()
  })

  it('says which role is used when the saved name was kept', async () => {
    await open()
    await startSync()
    end(
      job('succeeded', {
        ...FOUND,
        categories: [],
        keptRoleNames: [
          { role: 'students', name: 'students', nowCalled: 'last-term' },
        ],
      }),
      COURSE
    )

    expect(
      await screen.findByText(
        'The course’s students role is now the Discord role named “students”. The one it used before is now called “last-term”; enter that name as the students role to switch to it.'
      )
    ).toBeInTheDocument()
  })

  it('shows a name taken before the sync failed', async () => {
    await open()
    await startSync()
    end(job('failed'))

    await screen.findByRole('alert')
    await waitFor(() => expect(adminsField().value).toBe('crew'))
    expect(saveButton()).toBeDisabled()
  })

  it('shows a name a scaffold took', async () => {
    mocks.scaffoldCourseDiscord.mockResolvedValue({ jobId: 'job-1' })
    await open()
    end(job('succeeded', {}))
    fireEvent.click(
      screen.getByRole('button', { name: 'Create Discord channels' })
    )

    await waitFor(() => expect(adminsField().value).toBe('crew'))
    expect(saveButton()).toBeDisabled()
  })

  it('says the old name was put back, and what to do before the next sync', async () => {
    await open()
    await startSync()
    // The course as a save during the sync left it.
    end(job('succeeded', renamed), COURSE)

    expect(
      await screen.findByText(
        'The admins role “admins” was renamed “crew” in Discord, but the course still has “admins”: a save made during the sync put it back. Enter “crew” as the admins role and save before the next sync; otherwise the sync moves access to a new role named “admins”.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/now uses that name/)).not.toBeInTheDocument()
  })

  it('says to reload when the course could not be read again', async () => {
    await open()
    await startSync()
    mocks.getCourse.mockRejectedValue(new ApiError(500, { error: 'boom' }))
    mocks.getJobStatus.mockResolvedValue(job('succeeded', renamed))

    expect(
      await screen.findByText(
        'The admins role “admins” was renamed “crew” in Discord, but the course could not be read again. Reload the page before saving.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/now uses that name/)).not.toBeInTheDocument()
  })

  it('shows a name a roster import took', async () => {
    mocks.listRosterAcknowledgements.mockResolvedValue([])
    mocks.importRoster.mockResolvedValue({ jobId: 'job-1' })
    renderWithModal(editor('course-1', 'roster'))
    const drop = await screen.findByRole('button', { name: /Roster CSV/ })
    end(job('succeeded', {}))
    fireEvent.drop(drop, {
      dataTransfer: {
        files: [new File(['First,Last,Email,Discord,GitHub\n'], 'r.csv')],
        types: ['Files'],
      },
    })
    fireEvent.click(
      screen.getByRole('checkbox', { name: /Uploading my students' names/ })
    )
    fireEvent.click(screen.getByRole('button', { name: 'Import roster' }))

    // Read once on opening, and again when the import finished.
    await waitFor(() => expect(mocks.getCourse).toHaveBeenCalledTimes(2))
    fireEvent.click(screen.getByRole('tab', { name: 'Discord' }))
    await waitFor(() => expect(adminsField().value).toBe('crew'))
  })
})
