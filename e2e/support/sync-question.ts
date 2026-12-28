/** WEB-89: answers the question saving asks, as a person who has read it would. */

import type { Page } from '@playwright/test'

export const syncQuestion = (page: Page) =>
  page.getByRole('dialog', { name: 'Sync with Discord too?' })

export async function answerSyncQuestion(
  page: Page,
  answer: 'Save and sync' | 'Save only' | 'Cancel'
): Promise<void> {
  const button = syncQuestion(page).getByRole('button', { name: answer })
  await button.waitFor()
  // The dialog ignores the pointer for its first half second.
  await page.waitForTimeout(600)
  await button.click()
}
