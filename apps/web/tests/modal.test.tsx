/**
 * WEB-15/WEB-16/WEB-17: the modal primitive (`Modal.tsx` + `useModal()`
 * from `ModalProvider.tsx`) — alert, confirm, prompt and choice, all one
 * dialog markup. `install-button.test.tsx` and `course-editor.test.tsx` cover a
 * real destructive flow through it; this file tests the primitive itself.
 */

import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ModalProvider,
  useModal,
} from '../src/components/modal/ModalProvider.js'

function AlertHarness() {
  const { alert } = useModal()
  return (
    <button type="button" onClick={() => void alert({ title: 'Saved' })}>
      trigger alert
    </button>
  )
}

function ConfirmHarness({
  onResult,
  destructive = false,
}: {
  onResult: (result: boolean) => void
  destructive?: boolean
}) {
  const { confirm } = useModal()
  return (
    <button
      type="button"
      onClick={() =>
        void confirm({
          title: 'Delete this course?',
          description: 'This cannot be undone.',
          destructive,
        }).then(onResult)
      }
    >
      trigger confirm
    </button>
  )
}

function PromptHarness({
  onResult,
  destructive = false,
  validate,
}: {
  onResult: (result: string | undefined) => void
  destructive?: boolean
  validate?: (value: string) => string | undefined
}) {
  const { prompt } = useModal()
  return (
    <button
      type="button"
      onClick={() =>
        void prompt({
          title: 'Type the course name',
          label: 'Course name',
          destructive,
          ...(validate ? { validate } : {}),
        }).then(onResult)
      }
    >
      trigger prompt
    </button>
  )
}

/** The three-way question — see `ChooseOptions` in `ModalProvider.tsx`. */
function ChooseHarness({
  onResult,
}: {
  onResult: (result: 'confirm' | 'alt' | 'cancel') => void
}) {
  const { choose } = useModal()
  return (
    <button
      type="button"
      onClick={() =>
        void choose({
          title: 'Save your changes?',
          confirmLabel: 'Save changes',
          altLabel: 'Discard changes',
        }).then(onResult)
      }
    >
      trigger choose
    </button>
  )
}

describe('Modal primitive (WEB-15/WEB-16/WEB-17)', () => {
  it('confirm(): cancelling resolves false and never runs the caller-supplied action', async () => {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <ConfirmHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger confirm' }))

    const dialog = await screen.findByRole('dialog', {
      name: 'Delete this course?',
    })
    fireEvent.click(
      screen.getByRole('button', { name: 'Cancel', hidden: false })
    )
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false))
    expect(dialog).not.toBeVisible()
  })

  it('confirm(): confirming resolves true exactly once', async () => {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <ConfirmHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger confirm' }))
    await screen.findByRole('dialog')
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true))
    expect(onResult).toHaveBeenCalledTimes(1)
  })

  it('a destructive confirm renders the confirm button in the destructive style, and does not default-focus it', async () => {
    render(
      <ModalProvider>
        <ConfirmHarness onResult={vi.fn()} destructive />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger confirm' }))
    await screen.findByRole('dialog')
    const confirmButton = screen.getByRole('button', { name: 'Confirm' })
    const cancelButton = screen.getByRole('button', { name: 'Cancel' })
    // WEB-15: destructive is styled distinctly from primary — asserted
    // through the class this app's own `Button.tsx` gives `variant="destructive"`.
    expect(confirmButton.className).toContain('danger')
    // WEB-15/coordinator instruction: never default-focused.
    expect(cancelButton).toHaveFocus()
  })

  it('alert(): acknowledging resolves the promise', async () => {
    render(
      <ModalProvider>
        <AlertHarness />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger alert' }))
    const dialog = await screen.findByRole('dialog', { name: 'Saved' })
    // An alert offers no Cancel — one way out.
    expect(
      screen.queryByRole('button', { name: 'Cancel' })
    ).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'OK' }))
    await waitFor(() => expect(dialog).not.toBeVisible())
  })

  // ADMIN-5's own rework finding: `PromptOptions` carried no `destructive`
  // flag, so a severe prompt (typing a tenant's own name to delete it)
  // rendered its submit button primary, identically to an ordinary save —
  // the same distinct styling `confirm`'s own `destructive` already gets.
  it('a destructive prompt renders the confirm button in the destructive style', async () => {
    render(
      <ModalProvider>
        <PromptHarness onResult={vi.fn()} destructive />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger prompt' }))
    await screen.findByRole('dialog')
    const confirmButton = screen.getByRole('button', { name: 'Confirm' })
    expect(confirmButton.className).toContain('danger')
  })

  it('prompt(): confirming resolves the typed value; cancelling resolves undefined', async () => {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <PromptHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger prompt' }))
    await screen.findByRole('dialog')
    const field = screen.getByLabelText('Course name')
    expect(field).toHaveFocus()
    fireEvent.change(field, { target: { value: 'Intro to Testing' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() =>
      expect(onResult).toHaveBeenCalledWith('Intro to Testing')
    )
  })

  // WEB-50 rework round 1: the confirm button is disabled while `validate`
  // rejects the current value, not merely checked on click.
  it('prompt(): the confirm button is disabled while validate rejects the value, and enables once it does not', async () => {
    const validate = (value: string) =>
      value === 'Web Design' ? undefined : 'Type the name exactly to confirm.'
    render(
      <ModalProvider>
        <PromptHarness onResult={vi.fn()} validate={validate} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger prompt' }))
    await screen.findByRole('dialog')
    const field = screen.getByLabelText('Course name')
    const confirmButton = screen.getByRole('button', { name: 'Confirm' })

    // Nothing typed yet — disabled, but no error visible (round 2's own
    // "not on an untouched field" rule, the test right below this one).
    expect(confirmButton).toBeDisabled()

    fireEvent.change(field, { target: { value: 'the wrong name' } })
    expect(confirmButton).toBeDisabled()

    fireEvent.change(field, { target: { value: 'Web Design' } })
    expect(confirmButton).not.toBeDisabled()
  })

  // WEB-50 rework round 2: a disabled button with no visible reason is a
  // dead end — `validate`'s own message now shows as helper text once the
  // field has actually been edited, but never for an untouched, empty
  // field the person has not had a chance to fix yet.
  it('prompt(): validate’s message shows once the field is touched and invalid, never on an untouched field', async () => {
    const validate = (value: string) =>
      value === 'Web Design' ? undefined : 'Type the name exactly to confirm.'
    render(
      <ModalProvider>
        <PromptHarness onResult={vi.fn()} validate={validate} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger prompt' }))
    const dialog = await screen.findByRole('dialog')
    const field = within(dialog).getByLabelText('Course name')

    // Untouched, empty — invalid by `validate`'s own rule, but nothing
    // typed yet, so no error shows.
    expect(
      within(dialog).queryByText('Type the name exactly to confirm.')
    ).not.toBeInTheDocument()

    fireEvent.change(field, { target: { value: 'the wrong name' } })
    expect(
      within(dialog).getByText('Type the name exactly to confirm.')
    ).toBeInTheDocument()
    // The field's own accessible name stays exactly the label — the error
    // is reached through `aria-describedby`, not folded into the name
    // (this file's own module comment in `Modal.tsx` has why).
    expect(within(dialog).getByLabelText('Course name')).toBe(field)

    fireEvent.change(field, { target: { value: 'Web Design' } })
    expect(
      within(dialog).queryByText('Type the name exactly to confirm.')
    ).not.toBeInTheDocument()
  })

  // Fails before the change: `choose()` did not exist, and `Modal` had no
  // third button to render — a two-button confirm cannot tell "discard"
  // from "stay here".
  it('choose(): offers three answers, and each resolves as itself', async () => {
    for (const [name, expected] of [
      ['Save changes', 'confirm'],
      ['Discard changes', 'alt'],
      ['Cancel', 'cancel'],
    ] as const) {
      const onResult = vi.fn()
      const { unmount } = render(
        <ModalProvider>
          <ChooseHarness onResult={onResult} />
        </ModalProvider>
      )
      fireEvent.click(screen.getByRole('button', { name: 'trigger choose' }))
      await screen.findByRole('dialog', { name: 'Save your changes?' })
      fireEvent.click(screen.getByRole('button', { name }))
      await waitFor(() => expect(onResult).toHaveBeenCalledWith(expected))
      unmount()
    }
  })

  it('choose(): Escape means "stay here", the same answer Cancel gives', async () => {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <ChooseHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger choose' }))
    const dialog = await screen.findByRole('dialog')
    // The same jsdom `<dialog>` gap the confirm case below documents.
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith('cancel'))
  })

  it('Escape cancels a confirm dialog', async () => {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <ConfirmHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger confirm' }))
    const dialog = await screen.findByRole('dialog')
    // jsdom's own `<dialog>` gap (`tests/setup.ts`'s own module comment) —
    // this polyfill does not simulate `Escape` dispatching the native
    // `cancel` event the way a real browser does, so this test drives the
    // same `onCancel` path `Modal.tsx` wires that event to directly. The
    // real key-driven path is `e2e/keyboard.spec.ts`'s own job, against a
    // real browser (WEB-17's own "a keyboard test that clicks is not a
    // keyboard test").
    fireEvent(dialog, new Event('cancel', { cancelable: true }))
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false))
  })
})

/** A question after another, as saving from the course editor's tab prompt asks. */
function GuardedHarness({ onResult }: { onResult: (result: string) => void }) {
  const { choose } = useModal()
  const labels = { confirmLabel: 'Go', altLabel: 'Other' }
  return (
    <button
      type="button"
      onClick={async () => {
        await choose({ title: 'First?', ...labels })
        onResult(await choose({ title: 'Second?', ...labels, guarded: true }))
      }}
    >
      trigger guarded
    </button>
  )
}

describe('a guarded choice (WEB-89)', () => {
  let now = 1000
  const at = (ms: number) => {
    now = 1000 + ms
  }

  beforeEach(() => {
    at(0)
    vi.spyOn(performance, 'now').mockImplementation(() => now)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function openSecond() {
    const onResult = vi.fn()
    render(
      <ModalProvider>
        <GuardedHarness onResult={onResult} />
      </ModalProvider>
    )
    fireEvent.click(screen.getByRole('button', { name: 'trigger guarded' }))
    const first = await screen.findByRole('dialog', { name: 'First?' })
    fireEvent.click(within(first).getByRole('button', { name: 'Go' }))
    const dialog = await screen.findByRole('dialog', { name: 'Second?' })
    const button = (name: string) =>
      within(dialog).getByRole('button', { name })
    return { onResult, button }
  }
  const press = (element: HTMLElement, detail = 1) => {
    fireEvent.pointerDown(element)
    fireEvent.click(element, { detail })
  }
  const settled = () => act(async () => {})

  it('starts on Cancel, even straight after another choice', async () => {
    const { button } = await openSecond()
    expect(button('Cancel')).toHaveFocus()
  })

  // WEB-90 — or a double-click's second press moves what `Enter` answers.
  it('does not let an ignored press move focus', async () => {
    const { button } = await openSecond()
    const other = button('Other')
    // `false`: the event's default, taking focus, was prevented.
    at(499)
    expect(fireEvent.pointerDown(other)).toBe(false)
    expect(fireEvent.mouseDown(other, { detail: 2 })).toBe(false)

    // A later click of a double-click stays ignored after the wait.
    at(500)
    expect(fireEvent.pointerDown(other)).toBe(true)
    expect(fireEvent.mouseDown(other, { detail: 2 })).toBe(false)
    expect(fireEvent.mouseDown(other, { detail: 1 })).toBe(true)
  })

  it('ignores the pointer until the wait is over', async () => {
    const { onResult, button } = await openSecond()
    at(499)
    press(button('Go'))
    press(button('Other'))
    press(button('Cancel'))
    await settled()
    expect(onResult).not.toHaveBeenCalled()

    at(500)
    press(button('Go'))
    await settled()
    expect(onResult).toHaveBeenCalledWith('confirm')
  })

  it('ignores a release after the wait of a press during it', async () => {
    const { onResult, button } = await openSecond()
    at(100)
    fireEvent.pointerDown(button('Go'))
    at(2000)
    fireEvent.click(button('Go'), { detail: 1 })
    await settled()
    expect(onResult).not.toHaveBeenCalled()
  })

  it('ignores the later click of a slow double-click', async () => {
    const { onResult, button } = await openSecond()
    at(900)
    press(button('Go'), 2)
    await settled()
    expect(onResult).not.toHaveBeenCalled()
  })

  it('ignores a held key, and takes a fresh one at once', async () => {
    const { onResult, button } = await openSecond()
    for (const key of ['Enter', ' ']) {
      // `false`: the default, the button's activation, was prevented.
      expect(fireEvent.keyDown(button('Go'), { key, repeat: true })).toBe(false)
      expect(fireEvent.keyDown(button('Go'), { key })).toBe(true)
    }
    // A keyboard's click has no `detail`.
    fireEvent.click(button('Other'))
    await settled()
    expect(onResult).toHaveBeenCalledWith('alt')
  })

  it('closes on Escape at once', async () => {
    const { onResult } = await openSecond()
    fireEvent(screen.getByRole('dialog'), new Event('cancel'))
    await settled()
    expect(onResult).toHaveBeenCalledWith('cancel')
  })

  it('leaves other choices as they were', async () => {
    const { button } = await openSecond()
    at(600)
    press(button('Cancel'))
    await settled()
    fireEvent.click(screen.getByRole('button', { name: 'trigger guarded' }))
    const first = await screen.findByRole('dialog', { name: 'First?' })
    const go = within(first).getByRole('button', { name: 'Go' })
    expect(go).toHaveFocus()
    expect(fireEvent.keyDown(go, { key: 'Enter', repeat: true })).toBe(true)
    press(go)
    expect(
      await screen.findByRole('dialog', { name: 'Second?' })
    ).toBeInTheDocument()
  })
})
