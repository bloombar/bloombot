/**
 * SRV-18: the course editor says which rows have custom permissions, carries
 * them through a sync and a save, and never counts them as an edit.
 */

import { fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type {
  Course,
  JobStatus,
  Project,
  RecordedPermissions,
} from '../src/api/types.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { answerSyncQuestion } from './helpers/sync-question.js'
import { renderWithModal } from './helpers/render-with-modal.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  getJobStatus: vi.fn(),
  syncCourseDiscord: vi.fn(),
  listDiscordRemovals: vi.fn(),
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

const readOnly = {
  everyone: { allow: [], deny: ['view_channel'] },
  students: { allow: ['view_channel'], deny: ['send_messages'] },
}
const usualCategory = {
  everyone: { allow: [], deny: ['view_channel'] },
  admins: { allow: ['send_messages', 'view_channel'], deny: [] },
  students: { allow: ['view_channel', 'send_messages'], deny: [] },
}

type Recorded = RecordedPermissions | null

const course = (category: Recorded, channel: Recorded): Course => ({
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
      permissions: category,
      channels: [
        {
          id: 'chan-1',
          name: 'news',
          adminsOnly: false,
          permissions: channel,
        },
      ],
    },
  ],
})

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

beforeEach(() => {
  // WEB-91 — nothing removed, so a sync starts at once.
  mocks.listDiscordRemovals.mockResolvedValue({
    serverId: 'guild-1',
    serverName: null,
    removals: [],
    blocked: [],
  })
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
})

afterEach(() => {
  vi.resetAllMocks()
})

async function open() {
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
      syncPollIntervalMs={10}
    />
  )
  await screen.findByLabelText('Category name')
  await waitFor(() =>
    expect(
      screen.getByRole('button', { name: 'Sync with Discord' })
    ).toBeEnabled()
  )
}

const note = /Custom permissions, used if Bloombot has to create/
const saveButton = () => screen.getByRole('button', { name: 'Save course' })
const sent = () => mocks.saveCourse.mock.calls[0]![1].categories[0]
const rename = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('CourseEditor: recorded permissions (SRV-18)', () => {
  it('marks only rows whose permissions differ from the usual ones', async () => {
    mocks.getCourse.mockResolvedValue(course(usualCategory, readOnly))
    await open()
    expect(screen.getAllByText(note)).toHaveLength(1)
    expect(screen.getByText(note)).toHaveTextContent('this channel')
  })

  it('marks nothing with nothing recorded', async () => {
    mocks.getCourse.mockResolvedValue(course(null, {}))
    await open()
    expect(screen.queryByText(note)).not.toBeInTheDocument()
  })

  it('keeps them through a rename, and drops them when admins-only changes', async () => {
    mocks.getCourse.mockResolvedValue(course(readOnly, readOnly))
    mocks.saveCourse.mockResolvedValue(course(readOnly, readOnly))
    await open()
    expect(screen.getAllByText(note)).toHaveLength(2)
    expect(saveButton()).toBeDisabled()

    fireEvent.click(screen.getByLabelText('Admins only'))
    expect(screen.getAllByText(note)).toHaveLength(1)
    // Put back, the form is as it was.
    fireEvent.click(screen.getByLabelText('Admins only'))
    expect(screen.getAllByText(note)).toHaveLength(2)
    expect(saveButton()).toBeDisabled()

    rename('Channel name', 'updates')
    fireEvent.click(saveButton())
    await answerSyncQuestion('Save only')
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    expect(sent().permissions).toEqual(readOnly)
    expect(sent().channels[0].permissions).toEqual(readOnly)
  })

  it('shows what a sync stored without making the form unsaved', async () => {
    mocks.getCourse.mockResolvedValueOnce(course(null, null))
    mocks.getCourse.mockResolvedValue(course(null, readOnly))
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        courseId: 'course-1',
        guildId: 'guild-1',
        created: { categories: 0, channels: 0 },
        notListed: [],
        privateChannels: [],
        categories: [],
      })
    )
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Sync with Discord' }))

    expect(await screen.findByText(note)).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
  })

  it('saves what a sync found with its permissions', async () => {
    mocks.getCourse.mockResolvedValue(course(null, null))
    mocks.saveCourse.mockResolvedValue(course(null, null))
    mocks.getJobStatus.mockResolvedValue(
      job('succeeded', {
        courseId: 'course-1',
        guildId: 'guild-1',
        created: { categories: 0, channels: 0 },
        notListed: [],
        privateChannels: [],
        categories: [
          {
            name: 'Labs',
            permissions: readOnly,
            channels: [
              { name: 'help', adminsOnly: false, permissions: readOnly },
            ],
          },
        ],
      })
    )
    await open()
    fireEvent.click(screen.getByRole('button', { name: 'Sync with Discord' }))
    await waitFor(() => expect(screen.getAllByText(note)).toHaveLength(2))
    fireEvent.click(saveButton())
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalled())
    const added = mocks.saveCourse.mock.calls[0]![1].categories[1]
    expect(added.permissions).toEqual(readOnly)
    expect(added.channels[0].permissions).toEqual(readOnly)
  })
})
