/**
 * WEB-15/WEB-17: the one modal dialog this panel renders — alert, confirm,
 * prompt and choice are four *modes* of this single component, not four
 * separate implementations. ("Choice" is a confirm with a third button —
 * "save, discard, or stay here" — added for the course editor's own
 * per-tab unsaved-changes prompt.) `ModalProvider.tsx` is the only thing that
 * renders this component; nothing else in this app renders a `<dialog>`
 * itself (`AppShell.tsx`'s own mobile drawer is a different kind of
 * surface — a persistent navigation panel, not an alert/confirm/prompt —
 * and keeps its own, simpler `<dialog>` for that reason).
 *
 * Built on the native `<dialog>` element (the same choice, and the same
 * reasoning, this app's own former `ConfirmDialog.tsx` already made —
 * folded into this file rather than kept alongside it, since a second
 * dialog implementation is exactly the duplication this component exists
 * to remove): `showModal()` already traps focus, makes the rest of the
 * page inert to interaction and assistive technology, and restores focus
 * to the triggering element once it closes. What this component adds on
 * top:
 *
 *  - **Which control gets initial focus is chosen deliberately, not left
 *    to the browser's own "first focusable element" default.** A
 *    destructive confirm's default focus lands on Cancel, never on the
 *    destructive button itself — accidentally pressing `Enter` the instant
 *    the dialog opens must never run the destructive action. The one
 *    exception is a caller that asks for it (`focusConfirm`, WEB-83).
 *  - **`Escape` closes a cancellable dialog** (confirm, prompt, choice) —
 *    for a choice it means "stay here", the same answer Cancel gives. The
 *    native dialog's own `cancel` event already fires for it; this
 *    component's own `onCancel` is what that event resolves to.
 *  - **A prompt's value comes back through the same `onConfirm`,** and its
 *    own `Enter` inside the text field submits, the same convention a
 *    single-line form field already carries.
 */

import { useEffect, useId, useRef, type ReactNode } from 'react'

import { Button } from '../Button.js'
import { textInputClasses } from '../fieldStyles.js'

export type ModalKind = 'alert' | 'confirm' | 'prompt' | 'choice'

/** WEB-89 — how long a guarded dialog ignores a press, long enough for a double-click to end. */
const GUARD_MS = 500

export interface ModalProps {
  open: boolean
  kind: ModalKind
  title: string
  description?: ReactNode
  confirmLabel: string
  /** Absent for `kind: 'alert'` — an alert has only one way out. */
  cancelLabel?: string
  /** `kind: 'confirm'` only — renders the confirm button in the danger palette (WEB-15), and moves initial focus to Cancel instead of it. */
  destructive?: boolean
  /**
   * `kind: 'choice'` only — the label of the third button, the one that
   * is neither "do the thing" (confirm) nor "back out" (cancel). A
   * three-way question ("Save, discard, or stay?") needs exactly one more
   * button than a confirm does, so it is one more mode of this same
   * component rather than a second dialog implementation (this file's own
   * module comment).
   */
  altLabel?: string
  /** `kind: 'choice'` only — activated by the `altLabel` button. */
  onAlt?: () => void
  /**
   * WEB-89 — for a question with an answer that cannot be undone, which the
   * click or key press that opened it must not give. Focus starts on Cancel,
   * a held key answers nothing, and the pointer is ignored until it is
   * pressed again after a short wait. `Escape` still works at once.
   */
  guarded?: boolean
  /** WEB-83 — focus starts on the confirm button even when `destructive` or `guarded`, so `Enter` confirms. */
  focusConfirm?: boolean
  /**
   * Arbitrary content between the description and the buttons — the one
   * escape hatch this component offers, for a dialog whose middle is not a
   * sentence and not a text field (WEB-39's own course import, whose middle
   * is a file drop zone and, afterwards, the report of what arrived).
   *
   * Rendered in a `<div>`, not the description's `<p>`: a drop zone is a
   * button and a paragraph may not contain one. A caller using this owns the
   * content's own state and renders `<Modal>` itself rather than going
   * through `ModalProvider`'s promise API, which has nowhere to put state
   * that outlives a single answer.
   */
  body?: ReactNode
  /** Disables the confirm button — a dialog whose body is not yet filled in has nothing to confirm. Initial focus moves off it while it is disabled. */
  confirmDisabled?: boolean
  /** `kind: 'prompt'` only. */
  promptLabel?: string
  promptValue?: string
  promptPlaceholder?: string
  promptError?: string
  onPromptValueChange?: (value: string) => void
  onConfirm: () => void
  onCancel: () => void
}

export function Modal({
  open,
  kind,
  title,
  description,
  confirmLabel,
  cancelLabel,
  destructive = false,
  guarded = false,
  focusConfirm = false,
  body,
  confirmDisabled = false,
  altLabel,
  onAlt,
  promptLabel,
  promptValue = '',
  promptPlaceholder,
  promptError,
  onPromptValueChange,
  onConfirm,
  onCancel,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const cancelRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const promptRef = useRef<HTMLInputElement>(null)
  const openedAtRef = useRef(0)
  // Whether the pointer was last pressed after the wait.
  const pressedRef = useRef(false)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    // WEB-89 — a guarded question that follows another dialog is opened anew:
    // it is announced, and gets its own focus and wait.
    if (open && guarded && dialog.open) dialog.close()
    if (open && !dialog.open) {
      dialog.showModal()
      openedAtRef.current = performance.now()
      pressedRef.current = false
      // Deliberate initial focus (this file's own module comment): a
      // prompt focuses its own field, a destructive confirm focuses
      // Cancel, and everything else focuses the confirm/acknowledge
      // button — never the browser's own "first focusable element"
      // default, which for this markup would already have been Cancel or
      // the field regardless, but is pinned explicitly rather than relied
      // on so a later reorder of this markup cannot silently change it.
      if (kind === 'prompt') promptRef.current?.focus()
      else if (confirmDisabled || ((destructive || guarded) && !focusConfirm))
        cancelRef.current?.focus()
      else confirmRef.current?.focus()
    } else if (!open && dialog.open) {
      dialog.close()
    }
    // `confirmDisabled` is deliberately not a dependency: it changes as the
    // dialog is filled in (a file chosen, then cleared), and re-running this
    // effect then would yank focus back to Cancel mid-interaction. It is read
    // only at the moment the dialog opens, which is the only moment initial
    // focus means anything.
  }, [open, kind, destructive, guarded, focusConfirm])

  const id = useId()
  const titleId = `${id}-title`
  const descriptionId = description ? `${id}-description` : undefined
  const promptInputId = `${id}-prompt`
  // WEB-50 rework finding, round 2: the error text used to be a sibling
  // text node *inside* the `<label>` — which reads into the label's own
  // accessible *name* (an `aria-invalid` field whose name is "Course
  // title Type the title exactly to confirm" is not what a screen reader,
  // or `getByLabelText('Course title')`, should hear back). Given its own
  // id and reached through `aria-describedby` instead — the standard
  // "name says what the field is, description says what is wrong with it"
  // split — so the field's own accessible name stays exactly `promptLabel`
  // regardless of whether an error is currently showing.
  const promptErrorId = promptError ? `${id}-prompt-error` : undefined

  return (
    <dialog
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      {...(descriptionId ? { 'aria-describedby': descriptionId } : {})}
      className={`w-full ${body === undefined ? 'max-w-sm' : 'max-w-lg'} rounded-lg border border-neutral-200 p-0 shadow-xl backdrop:bg-neutral-900/40`}
      // WEB-17: `Escape` — the native dialog's own `cancel` event — closes
      // a cancellable dialog. An alert has no `cancelLabel`/`onCancel`
      // distinct from acknowledging it, so `Escape` there resolves the
      // same way the one button does. `preventDefault()` here is
      // deliberate: the browser's own default action for `cancel` is to
      // close the dialog itself, which would race this component's own
      // `open` prop — `onCancel()` instead runs `ModalProvider`'s own
      // `settle()`, which flips `open` to `false`, and *this* component's
      // own effect (above) is the one and only place that ever calls the
      // native `close()` — never the browser's own default, never a
      // second path (no `onClose` handler here) — so a native `close`
      // event only ever fires once per settle, not twice.
      onCancel={(event) => {
        event.preventDefault()
        onCancel()
      }}
      // WEB-89 — see `guarded`. A click from the keyboard has no `detail`.
      {...(guarded
        ? {
            onKeyDownCapture: (event) => {
              if (event.repeat && (event.key === 'Enter' || event.key === ' '))
                event.preventDefault()
            },
            onPointerDownCapture: (event) => {
              pressedRef.current =
                performance.now() - openedAtRef.current >= GUARD_MS
              if (!pressedRef.current) event.preventDefault()
            },
            // An ignored press must not move what `Enter` will answer either.
            onMouseDownCapture: (event) => {
              if (!pressedRef.current || event.detail > 1)
                event.preventDefault()
            },
            onClickCapture: (event) => {
              // `detail` above 1 is the later click of a double-click.
              if (
                event.detail === 0 ||
                (event.detail === 1 && pressedRef.current)
              )
                return
              event.preventDefault()
              event.stopPropagation()
            },
          }
        : {})}
    >
      <form
        method="dialog"
        className="flex flex-col gap-4 p-6"
        onSubmit={(event) => {
          event.preventDefault()
          onConfirm()
        }}
      >
        <h2 id={titleId} className="text-base font-semibold text-neutral-900">
          {title}
        </h2>
        {description && (
          <p id={descriptionId} className="text-sm text-neutral-600">
            {description}
          </p>
        )}
        {body !== undefined && (
          <div className="flex flex-col gap-3">{body}</div>
        )}
        {kind === 'prompt' && (
          <div className="flex flex-col gap-1">
            <label
              htmlFor={promptInputId}
              className="text-sm font-medium text-neutral-800"
            >
              {promptLabel}
            </label>
            <input
              id={promptInputId}
              ref={promptRef}
              type="text"
              value={promptValue}
              onChange={(event) => onPromptValueChange?.(event.target.value)}
              placeholder={promptPlaceholder}
              aria-invalid={promptError ? true : undefined}
              {...(promptErrorId ? { 'aria-describedby': promptErrorId } : {})}
              className={textInputClasses}
            />
            {promptError && (
              <span
                id={promptErrorId}
                className="text-sm font-normal text-danger-700"
              >
                {promptError}
              </span>
            )}
          </div>
        )}
        {/* Wraps: a `choice` with two long labels (WEB-83) does not fit one
            row of this dialog, least of all on a narrow screen. */}
        <div className="flex flex-wrap justify-end gap-2">
          {kind !== 'alert' && (
            <Button
              ref={cancelRef}
              type="button"
              variant="secondary"
              onClick={onCancel}
            >
              {cancelLabel ?? 'Cancel'}
            </Button>
          )}
          {/* The third way out of a `choice` dialog — "discard", where the
              confirm button is "save" and cancel is "stay here". Rendered
              between the two so the two *destructive-ish* answers are not
              adjacent to each other, and typed `button` so it never
              submits the form (which is what runs `onConfirm`). */}
          {kind === 'choice' && altLabel !== undefined && (
            <Button type="button" variant="secondary" onClick={onAlt}>
              {altLabel}
            </Button>
          )}
          <Button
            ref={confirmRef}
            type="submit"
            variant={destructive ? 'destructive' : 'primary'}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
