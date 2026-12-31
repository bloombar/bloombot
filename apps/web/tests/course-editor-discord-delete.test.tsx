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
import { renderWithModal, withModal } from './helpers/render-with-modal.js'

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
    expect(final).toHaveTextContent('Discord server “guild-1”')
    expect(
      within(final).getByRole('button', { name: 'Delete from Discord' })
    ).toHaveFocus()
    await answer('Delete “Week 1” from Discord?', 'Cancel')
    await settle()

    expect(channelNames()).toEqual(['general', 'labs'])
    expect(saveButton()).toBeDisabled()
    noDeletion()
  })

  it('starts on the deletion for a channel, ignoring a held Enter', async () => {
    await openDiscordTab()

    click('Remove channel general')
    await answer('Remove general?', 'Also delete from Discord')
    const final = await dialog('Delete “general” from Discord?')
    const confirm = within(final).getByRole('button', {
      name: 'Delete from Discord',
    })
    expect(confirm).toHaveFocus()
    // `false`: the key's default, pressing the button, was prevented.
    expect(fireEvent.keyDown(confirm, { key: 'Enter', repeat: true })).toBe(
      false
    )
    expect(fireEvent.keyDown(confirm, { key: 'Enter' })).toBe(true)
    noDeletion()
  })

  it('starts on Remove for a category that is not on Discord', async () => {
    await openDiscordTab()
    click('Add category')

    click('Remove category')
    const ordinary = await dialog('Remove this category?')
    expect(
      within(ordinary).getByRole('button', { name: 'Remove' })
    ).toHaveFocus()
  })

  it('starts on Remove for a channel that is not on Discord', async () => {
    await openDiscordTab()
    click('Add channel')

    click('Remove channel')
    const ordinary = await dialog('Remove this channel?')
    expect(
      within(ordinary).getByRole('button', { name: 'Remove' })
    ).toHaveFocus()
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
    expect(mocks.deleteDiscordCategory).toHaveBeenCalledWith('org-1', {
      categoryId: 'cat-1',
      categoryName: 'Week 1',
      serverId: 'guild-1',
    })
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
    expect(mocks.deleteDiscordChannel).toHaveBeenCalledWith('org-1', {
      channelId: 'chan-1',
      channelName: 'general',
      categoryName: 'Week 1',
      serverId: 'guild-1',
    })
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
      // `labs` is by then the only channel left (WEB-90).
      if (name === 'labs') {
        await answer('Add a temp channel to “Week 1”?', 'Leave it empty')
      }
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

describe('CourseEditor: deletion edge cases (WEB-83)', () => {
  const deleteGeneral = async () => {
    click('Remove channel general')
    await answer('Remove general?', 'Also delete from Discord')
    await answer('Delete “general” from Discord?', 'Delete from Discord')
  }

  it('does not offer the deletion when two servers are connected and the course names neither', async () => {
    mocks.getCourse.mockResolvedValue({ ...COURSE, discordServerId: null })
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
    await settle()

    // With no server to tell, the Discord settings are disabled outright.
    expect(
      screen.getByRole('button', { name: 'Remove channel general' })
    ).toBeDisabled()
    noDeletion()
  })

  it('does not offer the deletion for a course naming a disconnected server', async () => {
    await openDiscordTab({ ...COURSE, discordServerId: 'guild-gone' })

    click('Remove channel general')
    const ordinary = await dialog('Remove general?')
    expect(ordinary).toHaveTextContent('cannot tell which connected server')
    expect(
      within(ordinary).queryByRole('button', {
        name: 'Also delete from Discord',
      })
    ).not.toBeInTheDocument()
  })

  it.each([
    ['no answer', new ApiError(0, { error: 'network_error' })],
    [
      'an unreadable answer',
      new ApiError(502, { error: 'unreadable_response' }),
    ],
  ])('after %s, blocks saving until the course is reloaded', async (_, why) => {
    mocks.deleteDiscordChannel.mockRejectedValue(why)
    await openDiscordTab()
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week One' },
    })

    await deleteGeneral()

    expect(
      await screen.findByText(/it is not known whether/)
    ).toBeInTheDocument()
    expect(saveButton()).toBeDisabled()
    expect(
      screen.getByRole('button', { name: 'Remove channel labs' })
    ).toBeDisabled()

    // It had in fact gone through. Reloading asks first, having edits to lose.
    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      categories: [
        {
          ...COURSE.categories[0]!,
          channels: [COURSE.categories[0]!.channels[1]!],
        },
      ],
    })
    click('Reload course')
    await answer('Reload this course?', 'Cancel')
    await settle()
    expect(channelNames()).toEqual(['general', 'labs'])

    click('Reload course')
    await answer('Reload this course?', 'Reload')
    await waitFor(() => expect(channelNames()).toEqual(['labs']))
    expect(
      screen.queryByText(/it is not known whether/)
    ).not.toBeInTheDocument()
  })

  it('treats a success with no readable job as unanswered', async () => {
    // What the real client resolves when a 200's body is cut off: no `result`.
    mocks.deleteDiscordChannel.mockResolvedValue(undefined)
    await openDiscordTab()

    await deleteGeneral()

    expect(
      await screen.findByText(/it is not known whether/)
    ).toBeInTheDocument()
    expect(channelNames()).toEqual(['general', 'labs'])
  })

  const editor = (courseId: string) => (
    <CourseEditor
      navigate={vi.fn()}
      organizationId="org-1"
      project={PROJECT}
      courseId={courseId}
      tab="discord"
      onSaved={vi.fn()}
      onOpenChat={vi.fn()}
      onCancel={vi.fn()}
    />
  )
  const openCourse1 = async () => {
    const view = renderWithModal(editor('course-1'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Remove channel general' })
      ).toBeEnabled()
    )
    return view
  }
  /** A channel deletion left unanswered until the returned function is called. */
  const holdDeletion = () => {
    let finish: (value: { jobId: string }) => void = () => {}
    mocks.deleteDiscordChannel.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    return (jobId: string) => act(async () => finish({ jobId }))
  }

  it('does not put a finished deletion on the course switched to meanwhile', async () => {
    let finish: (value: { jobId: string }) => void = () => {}
    mocks.deleteDiscordChannel.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    const view = renderWithModal(editor('course-1'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Remove channel general' })
      ).toBeEnabled()
    )
    await deleteGeneral()
    await waitFor(() => expect(mocks.deleteDiscordChannel).toHaveBeenCalled())

    mocks.getCourse.mockResolvedValue({
      ...COURSE,
      id: 'course-2',
      title: 'Other',
    })
    view.rerender(withModal(editor('course-2')))
    await screen.findByLabelText('Category name')
    // The next course is not held up by the last one's request.
    expect(
      screen.getByRole('button', { name: 'Remove channel general' })
    ).toBeEnabled()
    finish({ jobId: 'job-2' })
    await settle()

    expect(
      screen.queryByTestId('discord-deletion-status')
    ).not.toBeInTheDocument()
    expect(channelNames()).toEqual(['general', 'labs'])
  })

  it('does not let a reload asked for on an earlier visit replace later edits', async () => {
    mocks.deleteDiscordChannel.mockResolvedValue(undefined)
    mocks.getCourse.mockResolvedValue(COURSE)
    const view = renderWithModal(editor('course-1'))
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Remove channel general' })
      ).toBeEnabled()
    )
    await deleteGeneral()
    await screen.findByText(/it is not known whether/)

    let finishReload: (course: Course) => void = () => {}
    mocks.getCourse.mockReturnValueOnce(
      new Promise<Course>((resolve) => {
        finishReload = resolve
      })
    )
    click('Reload course')
    await settle()

    view.rerender(withModal(editor('course-2')))
    await screen.findByLabelText('Category name')
    view.rerender(withModal(editor('course-1')))
    fireEvent.change(await screen.findByLabelText('Category name'), {
      target: { value: 'Week One' },
    })
    await act(async () => finishReload(COURSE))

    expect(screen.getByLabelText('Category name')).toHaveValue('Week One')
  })

  it('reads the course only after its deletion is answered, on coming back to it', async () => {
    const finish = holdDeletion()
    const view = await openCourse1()
    await deleteGeneral()
    await waitFor(() => expect(mocks.deleteDiscordChannel).toHaveBeenCalled())
    view.rerender(withModal(editor('course-2')))
    await screen.findByLabelText('Category name')

    mocks.getCourse.mockClear()
    view.rerender(withModal(editor('course-1')))
    await settle()
    expect(mocks.getCourse).not.toHaveBeenCalled()

    await finish('job-2')
    await waitFor(() => expect(mocks.getCourse).toHaveBeenCalledTimes(1))
  })

  it("does not end the next course's deletion when the last one's is answered", async () => {
    const finishFirst = holdDeletion()
    const view = await openCourse1()
    await deleteGeneral()
    await waitFor(() =>
      expect(mocks.deleteDiscordChannel).toHaveBeenCalledTimes(1)
    )
    view.rerender(withModal(editor('course-2')))
    await screen.findByLabelText('Category name')

    const finishSecond = holdDeletion()
    await deleteGeneral()
    await waitFor(() =>
      expect(mocks.deleteDiscordChannel).toHaveBeenCalledTimes(2)
    )
    const removeLabs = () =>
      screen.getByRole('button', { name: 'Remove channel labs' })
    expect(removeLabs()).toBeDisabled()

    await finishFirst('job-1')
    expect(removeLabs()).toBeDisabled()
    await finishSecond('job-2')
    expect(removeLabs()).toBeEnabled()
  })

  it.each([
    ['channel', 'Remove channel general', 'Remove general?', 'general'],
    ['category', 'Remove category Week 1', 'Remove Week 1?', 'Week 1'],
  ])(
    'deletes no %s when the confirmation is answered over another course',
    async (_kind, button, title, name) => {
      const view = await openCourse1()
      click(button)
      await answer(title, 'Also delete from Discord')
      await dialog(`Delete “${name}” from Discord?`)

      view.rerender(withModal(editor('course-2')))
      await screen.findByLabelText('Category name')
      await answer(`Delete “${name}” from Discord?`, 'Delete from Discord')
      await settle()

      noDeletion()
    }
  )

  // The `Save course` button is disabled meanwhile; this is the other way to
  // `handleSave`, a tab prompt already waiting when the deletion starts.
  it('does not save from a tab prompt answered while the request is in flight', async () => {
    mocks.deleteDiscordChannel.mockReturnValue(new Promise(() => {}))
    await openDiscordTab()
    fireEvent.change(screen.getByLabelText('Category name'), {
      target: { value: 'Week One' },
    })
    click('Remove channel general')
    await answer('Remove general?', 'Also delete from Discord')
    await dialog('Delete “general” from Discord?')
    // jsdom does not make the page behind a dialog inert: this queues the
    // tab prompt behind the confirmation.
    fireEvent.click(screen.getByRole('tab', { name: 'General' }))
    await answer('Delete “general” from Discord?', 'Delete from Discord')
    await answer('Save your changes?', 'Save changes')
    await settle()

    expect(mocks.saveCourse).not.toHaveBeenCalled()
  })
})

describe('CourseEditor: deleting the only channel of a category (WEB-90)', () => {
  const only = (name: string, extra: { private?: boolean } = {}): Course => ({
    ...COURSE,
    categories: [
      {
        id: 'cat-1',
        name: 'Week 1',
        channels: [{ id: 'chan-1', name, adminsOnly: false, ...extra }],
      },
    ],
  })
  const QUESTION = 'Add a temp channel to “Week 1”?'
  const FINAL = 'Delete “general” from Discord?'
  const start = async (name = 'general') => {
    click(`Remove channel ${name}`)
    await answer(`Remove ${name}?`, 'Also delete from Discord')
  }
  const sent = {
    channelId: 'chan-1',
    channelName: 'general',
    categoryName: 'Week 1',
    serverId: 'guild-1',
  }

  it('asks first, starting on adding it, which a held Enter does not answer', async () => {
    await openDiscordTab(only('general'))
    await start()

    const question = await dialog(QUESTION)
    expect(question).toHaveTextContent(
      'Discord hides a category with no channels. A temp channel lets people see it. A later sync with Discord adds one to an empty category anyway.'
    )
    const add = within(question).getByRole('button', {
      name: 'Add temp channel',
    })
    expect(add).toHaveFocus()
    expect(fireEvent.keyDown(add, { key: 'Enter', repeat: true })).toBe(false)
    expect(fireEvent.keyDown(add, { key: 'Enter' })).toBe(true)
    noDeletion()
  })

  it.each([
    [
      'Add temp channel',
      'If that leaves the category empty, a “temp” channel will be added to it.',
      { ...sent, addPlaceholder: true },
    ],
    ['Leave it empty', 'No “temp” channel will be added.', sent],
  ])('%s: repeats it, then sends it', async (button, repeated, request) => {
    await openDiscordTab(only('general'))
    await start()
    await answer(QUESTION, button)
    expect(await dialog(FINAL)).toHaveTextContent(repeated)
    await answer(FINAL, 'Delete from Discord')

    await waitFor(() => expect(channelNames()).toEqual([]))
    expect(mocks.deleteDiscordChannel).toHaveBeenCalledWith('org-1', request)
    // The course does not list `temp` (SRV-4).
    expect(saveButton()).toBeDisabled()
  })

  it('Cancel drops the whole removal', async () => {
    await openDiscordTab(only('general'))
    await start()
    await answer(QUESTION, 'Cancel')
    await settle()

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(channelNames()).toEqual(['general'])
    noDeletion()
  })

  it('is not asked when removing from Bloombot only', async () => {
    await openDiscordTab(only('general'))
    click('Remove channel general')
    await answer('Remove general?', 'Remove from Bloombot only')

    await waitFor(() => expect(channelNames()).toEqual([]))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it.each(['temp', ' Temp '])(
    'is not asked for a channel named %j',
    async (name) => {
      await openDiscordTab(only(name))
      click(/^Remove channel/)
      await answer(/^Remove .*\?$/, 'Also delete from Discord')

      expect(
        await dialog(/^Delete “.*” from Discord\?$/)
      ).not.toHaveTextContent('temp” channel')
    }
  )

  it('counts a private channel', async () => {
    await openDiscordTab(only('general', { private: true }))
    await start()

    expect(await dialog(QUESTION)).toBeInTheDocument()
  })

  it('judges the saved course, not unsaved rows', async () => {
    await openDiscordTab(only('general'))
    click('Add channel')
    await start()

    expect(await dialog(QUESTION)).toBeInTheDocument()
  })

  it('is not asked while the saved course lists another, removed or not', async () => {
    await openDiscordTab()
    click('Remove channel labs')
    await answer('Remove labs?', 'Remove from Bloombot only')
    await waitFor(() => expect(channelNames()).toEqual(['general']))
    await start()

    expect(await dialog(FINAL)).toBeInTheDocument()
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
        target="category"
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

  it.each([
    [{ placeholder: 'added' }, ' A “temp” channel was added to the category.'],
    [
      { placeholder: 'not-needed' },
      ' No “temp” channel was needed: the category has other channels.',
    ],
    [
      { placeholder: 'refused' },
      ' A “temp” channel could not be added, so the category may be hidden.',
    ],
    [{}, ' No “temp” channel was added.'],
  ])(
    'says what became of a `temp` channel asked for: %j',
    async (result, said) => {
      mocks.getJobStatus.mockResolvedValue(job({ result }))
      renderWithModal(
        <DiscordDeletionStatus
          organizationId="org-1"
          jobId="job-1"
          target="channel"
          label="the channel “general” in “Week 1”"
          addPlaceholder
          pollIntervalMs={5}
        />
      )

      expect(
        await screen.findByText(
          `Deleted the channel “general” in “Week 1” from Discord.${said}`
        )
      ).toBeInTheDocument()
    }
  )

  it.each([
    [
      'pending',
      'Adding a “temp” channel did not work yet and will be tried again.',
    ],
    ['running', 'Adding a “temp” channel…'],
    ['failed', 'A “temp” channel may not have been added.'],
  ] as const)(
    'while %s over `temp` alone, says the deletion is done',
    async (status, said) => {
      mocks.getJobStatus.mockResolvedValue(
        job({
          status,
          lastError:
            'discordServers.delete: could not add a “temp” channel to "Week 1": 500',
        })
      )
      renderWithModal(
        <DiscordDeletionStatus
          organizationId="org-1"
          jobId="job-1"
          target="channel"
          label="the channel “general” in “Week 1”"
          addPlaceholder
          pollIntervalMs={5}
        />
      )

      expect(
        await screen.findByText(
          `The deletion of the channel “general” in “Week 1” is done. ${said}`
        )
      ).toBeInTheDocument()
    }
  )

  it('does not say a channel was deleted when none was found to delete', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({
        status: 'pending',
        lastError:
          'discordServers.delete: could not add a “temp” channel to "Week 1" (nothing is left to delete under that name): 500',
      })
    )
    renderWithModal(
      <DiscordDeletionStatus
        organizationId="org-1"
        jobId="job-1"
        target="channel"
        label="the channel “general” in “Week 1”"
        addPlaceholder
        pollIntervalMs={5}
      />
    )

    expect(
      await screen.findByText(
        'Looked for the channel “general” in “Week 1”: nothing is left to delete under that name. Adding a “temp” channel did not work yet and will be tried again.'
      )
    ).toBeInTheDocument()
    expect(screen.queryByText(/The deletion of/)).not.toBeInTheDocument()
  })

  it('says nothing by that name was found, not that it was already gone', async () => {
    mocks.getJobStatus.mockResolvedValue(job({ result: { notFound: true } }))
    show()

    const line = await screen.findByText(/no category with that name was found/)
    expect(line).toHaveTextContent('If it was renamed in Discord, it is still')
    expect(line).not.toHaveTextContent('gone')
    expect(line).not.toHaveTextContent('earlier attempt')
  })

  it('says an earlier attempt may have deleted what a retry did not find', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({ attempts: 2, result: { notFound: true } })
    )
    show()

    expect(
      await screen.findByText(/earlier attempt may have deleted it/)
    ).toBeInTheDocument()
  })

  it('does not blame a missing worker once the job has been attempted', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({ status: 'pending', attempts: 1 })
    )
    show()

    expect(await screen.findByText(/will be tried again/)).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(screen.queryByText(/Still queued/)).not.toBeInTheDocument()
  })

  it('on failure, says Discord may still have it, and why', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({ status: 'failed', lastError: 'missing Manage Channels' })
    )
    show()

    expect(
      await screen.findByText(/Discord may still have all or part of it/)
    ).toBeInTheDocument()
    expect(screen.getByText('missing Manage Channels')).toBeInTheDocument()
  })

  it('says a worker is needed when the job stays queued', async () => {
    mocks.getJobStatus.mockResolvedValue(
      job({ status: 'pending', attempts: 0 })
    )
    show()

    expect(await screen.findByText(/Still queued/)).toBeInTheDocument()
  })
})
