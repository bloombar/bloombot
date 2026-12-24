/**
 * A save (or a deletion) that finishes after the person has moved to another
 * course must not touch that course's form, nor take them back.
 */

import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '../src/api/client.js'
import type { Course, Project } from '../src/api/types.js'
import { CourseEditor } from '../src/pages/CourseEditor.js'
import { renderWithModal, withModal } from './helpers/render-with-modal.js'

const mocks = vi.hoisted(() => ({
  getCourse: vi.fn(),
  saveCourse: vi.fn(),
  softDeleteCourse: vi.fn(),
  previewDeleteCourse: vi.fn(),
  listDiscordServers: vi.fn(),
  listCourseInstructionRevisions: vi.fn(),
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
  enabled: true,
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
  discordServerId: null,
  discordEnabled: false,
  createdAt: 0,
  aiApprovedAt: 1000,
  categories: [],
})

const onSaved = vi.fn()
const onCancel = vi.fn()

const editor = (courseId: string | undefined) => (
  <CourseEditor
    organizationId="org-1"
    project={PROJECT}
    isOwner
    courseId={courseId}
    onSaved={onSaved}
    onCancel={onCancel}
    onOpenChat={() => {}}
    onNavigateTab={() => {}}
    navigate={() => {}}
  />
)

/** A promise settled by the test, standing in for a slow request. */
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const titleField = (value: string) => screen.findByDisplayValue(value)
const saveButton = () => screen.getByRole('button', { name: /^Save course/ })

/** Opens course 1, changes its title and presses Save, leaving it in flight. */
async function startSave() {
  const save = deferred<Course>()
  mocks.saveCourse.mockReturnValueOnce(save.promise)
  const view = renderWithModal(editor('course-1'))
  fireEvent.change(await titleField('Web Design'), {
    target: { value: 'Web Design II' },
  })
  await waitFor(() => expect(saveButton()).toBeEnabled())
  fireEvent.click(saveButton())
  await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalledTimes(1))
  return { save, view }
}

beforeEach(() => {
  mocks.listDiscordServers.mockResolvedValue([])
  mocks.previewDeleteCourse.mockResolvedValue({})
  mocks.listCourseInstructionRevisions.mockResolvedValue([])
  mocks.getCourse.mockImplementation((_organization: string, id: string) =>
    Promise.resolve(
      id === 'course-1'
        ? course('course-1', 'Web Design')
        : course('course-2', 'Databases')
    )
  )
})

afterEach(() => {
  vi.resetAllMocks()
})

describe('CourseEditor: a save that finishes after switching course', () => {
  it("leaves the next course's form alone and does not go back", async () => {
    const { save, view } = await startSave()
    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')

    await act(async () => save.resolve(course('course-1', 'Web Design II')))

    expect(screen.getByDisplayValue('Databases')).toBeInTheDocument()
    expect(screen.queryByDisplayValue('Web Design II')).not.toBeInTheDocument()
    expect(screen.queryByText('Saved')).not.toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('lets the next course be edited and saved meanwhile, under its own id', async () => {
    const { save, view } = await startSave()
    view.rerender(withModal(editor('course-2')))
    fireEvent.change(await titleField('Databases'), {
      target: { value: 'Databases II' },
    })
    await waitFor(() => expect(saveButton()).toBeEnabled())

    const second = deferred<Course>()
    mocks.saveCourse.mockReturnValueOnce(second.promise)
    fireEvent.click(saveButton())
    await waitFor(() => expect(mocks.saveCourse).toHaveBeenCalledTimes(2))
    expect(mocks.saveCourse.mock.calls[1]![1]).toMatchObject({
      id: 'course-2',
      title: 'Databases II',
    })

    // The first save ending must not make the second look finished.
    await act(async () => save.resolve(course('course-1', 'Web Design II')))
    expect(saveButton()).toBeDisabled()

    await act(async () => second.resolve(course('course-2', 'Databases II')))
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(onSaved.mock.calls[0]![0]).toMatchObject({ id: 'course-2' })
  })

  it("does not show the first course's refusal on the next", async () => {
    const { save, view } = await startSave()
    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')

    await act(async () =>
      save.reject(
        new ApiError(409, {
          error: 'action_conflict',
          conflict: { message: 'That title is taken.' },
        })
      )
    )

    expect(screen.queryByText(/That title is taken/)).not.toBeInTheDocument()
  })

  it('does not take the person back once they have left the editor', async () => {
    const { save, view } = await startSave()
    view.unmount()
    await act(async () => save.resolve(course('course-1', 'Web Design II')))
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('reads the course only after its save has finished, on coming back to it', async () => {
    const { save, view } = await startSave()
    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')
    mocks.getCourse.mockClear()

    view.rerender(withModal(editor('course-1')))
    await act(async () => {})
    expect(mocks.getCourse).not.toHaveBeenCalled()

    mocks.getCourse.mockResolvedValue(course('course-1', 'Web Design II'))
    await act(async () => save.resolve(course('course-1', 'Web Design II')))
    expect(await titleField('Web Design II')).toBeInTheDocument()
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('waits for the save too when the course is reopened from the course list', async () => {
    const { save, view } = await startSave()
    view.unmount()
    mocks.getCourse.mockClear()
    renderWithModal(editor('course-1'))
    await act(async () => {})
    expect(mocks.getCourse).not.toHaveBeenCalled()

    mocks.getCourse.mockResolvedValue(course('course-1', 'Web Design II'))
    await act(async () => save.resolve(course('course-1', 'Web Design II')))
    expect(await titleField('Web Design II')).toBeInTheDocument()
  })

  it('reads the course after a refused save as well', async () => {
    const { save, view } = await startSave()
    view.unmount()
    renderWithModal(editor('course-1'))
    await act(async () =>
      save.reject(new ApiError(409, { error: 'action_conflict' }))
    )
    expect(await titleField('Web Design')).toBeInTheDocument()
  })

  it("does not count the last course's unsaved instructions as the next one's", async () => {
    const view = renderWithModal(editor('course-1'))
    await titleField('Web Design')
    fireEvent.click(screen.getByRole('tab', { name: 'AI' }))
    fireEvent.change(await screen.findByLabelText('Instructions'), {
      target: { value: 'Be brief.' },
    })
    await waitFor(() => expect(saveButton()).toBeEnabled())

    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')
    expect(saveButton()).toBeDisabled()
  })

  it('does not carry a refusal already shown to the next course', async () => {
    const { save, view } = await startSave()
    await act(async () =>
      save.reject(
        new ApiError(409, {
          error: 'action_conflict',
          conflict: { message: 'That title is taken.' },
        })
      )
    )
    expect(await screen.findByText(/That title is taken/)).toBeInTheDocument()

    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')
    expect(screen.queryByText(/That title is taken/)).not.toBeInTheDocument()
  })

  it('still reports an ordinary save', async () => {
    const { save } = await startSave()
    await act(async () => save.resolve(course('course-1', 'Web Design II')))
    expect(await screen.findByText('Saved')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

describe('CourseEditor: a deletion that finishes after switching course', () => {
  it('does not take the person away from the next course', async () => {
    const deletion = deferred<undefined>()
    mocks.softDeleteCourse.mockReturnValueOnce(deletion.promise)
    const view = renderWithModal(editor('course-1'))
    await titleField('Web Design')
    fireEvent.click(screen.getByRole('button', { name: 'Delete course' }))
    fireEvent.change(await screen.findByLabelText('Course title'), {
      target: { value: 'Web Design' },
    })
    const buttons = screen.getAllByRole('button', { name: 'Delete course' })
    fireEvent.click(buttons[buttons.length - 1]!)
    await waitFor(() => expect(mocks.softDeleteCourse).toHaveBeenCalled())

    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')
    await act(async () => deletion.resolve(undefined))

    expect(onCancel).not.toHaveBeenCalled()
  })
  it('deletes nothing when the prompt is answered over another course', async () => {
    const view = renderWithModal(editor('course-1'))
    await titleField('Web Design')
    fireEvent.click(screen.getByRole('button', { name: 'Delete course' }))
    fireEvent.change(await screen.findByLabelText('Course title'), {
      target: { value: 'Web Design' },
    })
    view.rerender(withModal(editor('course-2')))
    await titleField('Databases')

    const dialog = screen.getByRole('dialog')
    await act(async () => {
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'Delete course' })
      )
    })

    expect(mocks.softDeleteCourse).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Delete course' })).toBeEnabled()
  })
})
