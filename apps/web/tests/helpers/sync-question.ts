/** WEB-89: answers the question saving asks about a change Discord lacks. */

import { fireEvent, screen, within } from '@testing-library/react'

export const SYNC_QUESTION = 'Sync with Discord too?'

export async function answerSyncQuestion(
  answer: 'Save and sync' | 'Save only' | 'Cancel'
): Promise<void> {
  const dialog = await screen.findByRole('dialog', { name: SYNC_QUESTION })
  fireEvent.click(within(dialog).getByRole('button', { name: answer }))
}
