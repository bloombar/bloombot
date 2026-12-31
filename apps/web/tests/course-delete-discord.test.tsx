/**
 * WEB-85/SRV-15: deleting a course, from the editor's Danger zone and from its
 * row's menu — which dialogs appear, what each says and does, and that the
 * Discord outcome is still there after the screen that asked has gone.
 * Rendered through `ProjectsPanel`, so leaving the editor and losing the row
 * happen as they do in the app.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../src/api/client.js'
import { courseDeletionRecorder } from '../src/hooks/course-deletion-outcomes.js'
import type {
  Course,
  CourseDiscordDeletionOffer,
  Project,
} from '../src/api/types.js'
import { ProjectsPanel } from '../src/pages/ProjectsPanel.js'
import type { ProjectsRoute, Route } from '../src/routing/route.js'
import { renderWithModal } from './helpers/render-with-modal.js'

const mocks = vi.hoisted(() => ({
  listProjects: vi.fn(),
  listCourses: vi.fn(),
  getCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  listCourseJoinLinks: vi.fn(),
  previewDeleteCourse: vi.fn(),
  softDeleteCourse: vi.fn(),
  deleteDiscordCourse: vi.fn(),
  syncCourseDiscord: vi.fn(),
  listDiscordRemovals: vi.fn(),
  getJobStatus: vi.fn(),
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

const course = (id: string, title: string): Course => ({
  id,
  organizationId: 'org-1',
  projectId: 'project-1',
  title,
  enabled: false,
  adminsRole: null,
  studentsRole: null,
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
    { id: `${id}-cat`, name: 'Week 1', channels: [] },
    { id: `${id}-cat-2`, name: 'Students', channels: [] },
  ],
})

const OFFER: CourseDiscordDeletionOffer = {
  uses: true,
  available: true,
  serverId: 'guild-1',
  serverName: 'CS Guild',
  categoryNames: ['Week 1', 'Students'],
  studentChannelCount: 3,
}

const preview = (discord: CourseDiscordDeletionOffer = OFFER) => ({
  organizationId: 'org-1',
  courseId: 'course-1',
  courseTitle: 'Web Design',
  conversations: 3,
  messages: 9,
  enrolments: 2,
  courseAttachments: 1,
  discord,
})

/** The courses `listCourses` answers with; a test empties it to delete. */
let listed: Course[]

beforeEach(() => {
  // WEB-91 — nothing removed, so a sync starts at once.
  mocks.listDiscordRemovals.mockResolvedValue({
    serverId: 'guild-1',
    serverName: null,
    removals: [],
    blocked: [],
  })
  listed = [course('course-1', 'Web Design')]
  mocks.listProjects.mockResolvedValue([PROJECT])
  mocks.listCourses.mockImplementation(() => Promise.resolve(listed))
  mocks.getCourse.mockImplementation((_organization: string, id: string) =>
    Promise.resolve(course(id, id === 'course-1' ? 'Web Design' : 'Databases'))
  )
  mocks.listDiscordServers.mockResolvedValue([
    {
      serverId: 'guild-1',
      organizationId: 'org-1',
      installedByAccountId: 'account-1',
      installedAt: 0,
      removedAt: null,
      serverName: 'CS Guild',
    },
  ])
  mocks.listCourseJoinLinks.mockResolvedValue([])
  mocks.previewDeleteCourse.mockResolvedValue(preview())
  const remove = <T,>(result: T) => {
    listed = []
    return Promise.resolve(result)
  }
  mocks.softDeleteCourse.mockImplementation(() => remove({ id: 'course-1' }))
  mocks.deleteDiscordCourse.mockImplementation(() =>
    remove({
      deletions: [
        { jobId: 'job-1', categoryName: 'Week 1' },
        { jobId: 'job-2', categoryName: 'Students' },
      ],
    })
  )
  mocks.syncCourseDiscord.mockResolvedValue({ jobId: 'sync-1' })
  mocks.getJobStatus.mockReturnValue(new Promise(() => {}))
})

afterEach(() => {
  vi.resetAllMocks()
})

const navigated = vi.fn()
let goTo: (route: Route) => void

/** `ProjectsPanel` with the address held in state, as `pages/Shell.tsx` does. */
function Harness({ start }: { start: ProjectsRoute }) {
  const [route, setRoute] = useState(start)
  goTo = (next) => setRoute(next as ProjectsRoute)
  return (
    <ProjectsPanel
      organizationId="org-1"
      isOwner
      route={route}
      navigate={(next) => {
        navigated(next)
        goTo(next)
      }}
      onOpenChat={() => {}}
    />
  )
}

const editorRoute = (courseId: string): ProjectsRoute => ({
  kind: 'course-editor',
  organizationId: 'org-1',
  projectId: 'project-1',
  courseId,
  tab: 'general',
})
const listRoute: ProjectsRoute = {
  kind: 'project-courses',
  organizationId: 'org-1',
  projectId: 'project-1',
}

const dialog = () => screen.findByRole('dialog')
const press = async (name: string) =>
  fireEvent.click(within(await dialog()).getByRole('button', { name }))
const typeTitle = async () =>
  fireEvent.change(within(await dialog()).getByLabelText('Course title'), {
    target: { value: 'Web Design' },
  })
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const nothingSent = () => {
  expect(mocks.softDeleteCourse).not.toHaveBeenCalled()
  expect(mocks.deleteDiscordCourse).not.toHaveBeenCalled()
}

/** The two places a course is deleted from, and how to start each. */
const PLACES = [
  {
    place: 'the editor',
    route: editorRoute('course-1'),
    confirm: 'Delete course',
    open: async () =>
      fireEvent.click(
        await screen.findByRole('button', { name: 'Delete course' })
      ),
  },
  {
    place: 'the row menu',
    route: listRoute,
    confirm: 'Delete',
    open: async () => {
      fireEvent.click(
        await screen.findByRole('button', {
          name: 'Actions for "Web Design"',
        })
      )
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
    },
  },
]

describe.each(PLACES)(
  'deleting a course from $place (WEB-85)',
  ({ route, open, confirm }) => {
    async function start() {
      renderWithModal(<Harness start={route} />)
      await open()
    }
    const confirmDeletion = async () => {
      await typeTitle()
      await press(confirm)
    }

    it('deletes from Discord too, and shows the outcome after the course is gone', async () => {
      await start()
      expect(await dialog()).toHaveTextContent('Discord server “CS Guild”')
      await press('Also delete from Discord')

      const last = await dialog()
      for (const said of [
        'From the Discord server “CS Guild”: It deletes the categories “Week 1”, “Students”',
        'including channels the course does not list and students’ channels',
        'holding another course’s student channels is not deleted',
        'private student channels roster import made or took over for this course, wherever they are in that server (3 on record)',
        'any category that leaves empty and no other course lists',
        'lost permanently',
        'starts immediately',
        'cannot be undone, even though the course itself can be restored',
        'Discord roles are left alone',
      ]) {
        expect(last).toHaveTextContent(said)
      }
      expect(last).not.toHaveTextContent('channels and roles are not touched')
      nothingSent()
      await confirmDeletion()

      // The course list, now empty, under the outcome.
      expect(
        await screen.findByText('No courses in this project yet.')
      ).toBeInTheDocument()
      expect(
        screen.getByText('The course “Web Design” was deleted from Bloombot.')
      ).toBeInTheDocument()
      expect(
        screen.getByText(
          'Waiting to delete the category “Students” from Discord…'
        )
      ).toBeInTheDocument()
      expect(mocks.deleteDiscordCourse).toHaveBeenCalledWith('org-1', {
        courseId: 'course-1',
        serverId: 'guild-1',
        categoryNames: ['Week 1', 'Students'],
      })
      expect(mocks.softDeleteCourse).not.toHaveBeenCalled()

      fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
      expect(screen.queryByText(/was deleted from Bloombot/)).toBeNull()
    })

    it('deletes from Bloombot only, with today’s prompt', async () => {
      await start()
      await press('Delete from Bloombot only')
      const last = await dialog()
      expect(last).toHaveTextContent('permanent after that')
      expect(last).not.toHaveTextContent('Discord server')
      if (confirm === 'Delete') {
        expect(last).toHaveTextContent('3 conversation(s), 9 message(s)')
        expect(last).toHaveTextContent(
          'Discord channels and roles are not touched.'
        )
      }
      await confirmDeletion()

      await screen.findByText('No courses in this project yet.')
      expect(mocks.softDeleteCourse).toHaveBeenCalledWith('org-1', 'course-1')
      expect(mocks.deleteDiscordCourse).not.toHaveBeenCalled()
      expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
    })

    it.each([
      ['the first question', []],
      ['the final prompt', ['Also delete from Discord']],
    ])('changes nothing when cancelled at %s', async (_, before) => {
      await start()
      for (const button of before) await press(button)
      await press('Cancel')
      await settle()

      nothingSent()
      expect(navigated).not.toHaveBeenCalled()
    })

    it('says why Discord cannot be offered, and asks only for the title', async () => {
      mocks.previewDeleteCourse.mockResolvedValue(
        preview({
          uses: true,
          available: false,
          reason: 'no Discord server is connected',
        })
      )
      await start()

      const only = await dialog()
      expect(only).toHaveTextContent(
        'Its Discord channels cannot be deleted from here, because no Discord server is connected.'
      )
      expect(
        within(only).queryByRole('button', {
          name: 'Also delete from Discord',
        })
      ).toBeNull()
    })

    it('says nothing about deleting from Discord for a course that uses none', async () => {
      mocks.previewDeleteCourse.mockResolvedValue(preview({ uses: false }))
      await start()

      expect(await dialog()).not.toHaveTextContent('cannot be deleted')
      await confirmDeletion()
      await screen.findByText('No courses in this project yet.')
      expect(mocks.softDeleteCourse).toHaveBeenCalled()
    })

    it('reports a refusal, deleting nothing', async () => {
      mocks.deleteDiscordCourse.mockRejectedValue(
        new ApiError(409, {
          error: 'action_conflict',
          conflict: {
            message: 'Nothing was deleted: this course has changed.',
          },
        })
      )
      await start()
      await press('Also delete from Discord')
      await confirmDeletion()

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'this course has changed'
      )
      expect(screen.queryByText(/was deleted from Bloombot/)).toBeNull()
      expect(navigated).not.toHaveBeenCalled()
    })

    it.each([
      [
        'the network fails',
        () => Promise.reject(new ApiError(0, { error: 'network_error' })),
      ],
      [
        'the answer is unreadable',
        () =>
          Promise.reject(new ApiError(502, { error: 'unreadable_response' })),
      ],
      ['a success has no body', () => Promise.resolve(undefined)],
    ])('says the outcome is unknown when %s', async (_, answer) => {
      mocks.deleteDiscordCourse.mockImplementation(answer)
      await start()
      await press('Also delete from Discord')
      await confirmDeletion()

      expect(
        await screen.findByText(/not known whether “Web Design” was deleted/)
      ).toHaveTextContent('before trying again')
      expect(screen.queryByText(/was deleted from Bloombot/)).toBeNull()
      // The list, read afresh, is what shows whether the course is there.
      const reads = confirm === 'Delete' ? 2 : 1
      await waitFor(() =>
        expect(mocks.listCourses).toHaveBeenCalledTimes(reads)
      )
      expect(screen.queryByRole('button', { name: 'Delete course' })).toBeNull()
    })

    it('reads the preview once however often Delete is pressed', async () => {
      mocks.previewDeleteCourse.mockReturnValue(new Promise(() => {}))
      await start()
      await open()

      expect(mocks.previewDeleteCourse).toHaveBeenCalledTimes(1)
    })
  }
)

describe('a dialog answered after moving on (WEB-85)', () => {
  it.each(['Delete from Bloombot only', 'Also delete from Discord'])(
    'does nothing over another course: %s',
    async (choice) => {
      renderWithModal(<Harness start={editorRoute('course-1')} />)
      fireEvent.click(
        await screen.findByRole('button', { name: 'Delete course' })
      )
      await dialog()
      act(() => goTo(editorRoute('course-2')))
      await screen.findByDisplayValue('Databases')

      await press(choice)
      await settle()

      expect(screen.queryByRole('dialog')).toBeNull()
      nothingSent()
    }
  )

  it('sends nothing when the final prompt is answered over another course', async () => {
    renderWithModal(<Harness start={editorRoute('course-1')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete course' })
    )
    await press('Also delete from Discord')
    await typeTitle()
    act(() => goTo(editorRoute('course-2')))
    await screen.findByDisplayValue('Databases')

    await press('Delete course')
    await settle()

    nothingSent()
  })

  it('does nothing when the rows have gone', async () => {
    renderWithModal(<Harness start={listRoute} />)
    await PLACES[1]!.open()
    await dialog()
    act(() => goTo(editorRoute('course-2')))
    await screen.findByDisplayValue('Databases')

    await press('Also delete from Discord')
    await settle()

    expect(screen.queryByRole('dialog')).toBeNull()
    nothingSent()
  })

  it('keeps the outcome, and stays on the next course, when the answer comes late', async () => {
    let answer!: (value: unknown) => void
    mocks.deleteDiscordCourse.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    renderWithModal(<Harness start={editorRoute('course-1')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete course' })
    )
    await press('Also delete from Discord')
    await typeTitle()
    await press('Delete course')
    await waitFor(() => expect(mocks.deleteDiscordCourse).toHaveBeenCalled())
    act(() => goTo(editorRoute('course-2')))
    await screen.findByDisplayValue('Databases')

    await act(async () =>
      answer({ deletions: [{ jobId: 'job-1', categoryName: 'Week 1' }] })
    )

    expect(navigated).not.toHaveBeenCalled()
    expect(screen.getByDisplayValue('Databases')).toBeInTheDocument()
    expect(
      screen.getByText('The course “Web Design” was deleted from Bloombot.')
    ).toBeInTheDocument()
  })
})

describe('the outcome and the request (WEB-85)', () => {
  it("shows only this organization's deletions", async () => {
    const record = courseDeletionRecorder()
    for (const organizationId of ['org-1', 'org-2']) {
      record({
        organizationId,
        courseId: `course-of-${organizationId}`,
        courseTitle: `Title of ${organizationId}`,
        jobs: undefined,
      })
    }
    renderWithModal(<Harness start={listRoute} />)

    expect(await screen.findByText(/Title of org-1/)).toBeInTheDocument()
    expect(screen.queryByText(/Title of org-2/)).toBeNull()
  })

  it.each([
    [
      { deletedChannelCount: 4, deletedCategoryCount: 1 },
      'Deleted private student channels from Discord: 4. Categories left empty and deleted: 1.',
    ],
    [
      { deletedChannelCount: 0, deletedCategoryCount: 0, notFound: true },
      'No private student channels were left to delete in this Discord server.',
    ],
  ])('follows the student channels’ job: %o', async (result, sentence) => {
    mocks.deleteDiscordCourse.mockResolvedValue({
      deletions: [],
      studentChannels: { jobId: 'job-s' },
    })
    mocks.previewDeleteCourse.mockResolvedValue(
      preview({ ...OFFER, categoryNames: [] } as CourseDiscordDeletionOffer)
    )
    mocks.getJobStatus.mockResolvedValue({
      id: 'job-s',
      status: 'succeeded',
      attempts: 1,
      lastError: null,
      result,
    })
    renderWithModal(<Harness start={listRoute} />)
    await PLACES[1]!.open()
    await press('Also delete from Discord')
    expect(await dialog()).toHaveTextContent('The course lists no categories.')
    await typeTitle()
    await press('Delete')

    expect(
      await screen.findByText(sentence, {}, { timeout: 5_000 })
    ).toBeInTheDocument()
  })

  it('has the editor wait for the deletion before reading the course again', async () => {
    mocks.deleteDiscordCourse.mockReturnValue(new Promise(() => {}))
    renderWithModal(<Harness start={editorRoute('course-1')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete course' })
    )
    await press('Also delete from Discord')
    await typeTitle()
    await press('Delete course')
    await waitFor(() => expect(mocks.deleteDiscordCourse).toHaveBeenCalled())

    act(() => goTo(editorRoute('course-2')))
    await screen.findByDisplayValue('Databases')
    mocks.getCourse.mockClear()
    act(() => goTo(editorRoute('course-1')))
    await settle()

    expect(mocks.getCourse).not.toHaveBeenCalled()
  })

  it('asks nothing when the preview arrives over another course', async () => {
    let answer!: (value: unknown) => void
    mocks.previewDeleteCourse.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      })
    )
    renderWithModal(<Harness start={editorRoute('course-1')} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete course' })
    )
    act(() => goTo(editorRoute('course-2')))
    await screen.findByDisplayValue('Databases')

    await act(async () => answer(preview()))
    await settle()

    expect(screen.queryByRole('dialog')).toBeNull()
    nothingSent()
  })
})

describe('the editor while a sync runs (WEB-85)', () => {
  it('does not offer to delete from Discord', async () => {
    renderWithModal(
      <Harness
        start={{ ...editorRoute('course-1'), tab: 'discord' } as ProjectsRoute}
      />
    )
    const sync = await screen.findByRole('button', {
      name: 'Sync with Discord',
    })
    await waitFor(() => expect(sync).toBeEnabled())
    fireEvent.click(sync)
    await waitFor(() => expect(mocks.syncCourseDiscord).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    fireEvent.click(
      await screen.findByRole('button', { name: 'Delete course' })
    )

    expect(await dialog()).toHaveTextContent(
      'because a sync with Discord is still running'
    )
  })
})
