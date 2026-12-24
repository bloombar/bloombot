/**
 * SRV-13/WEB-83, end to end: removing categories and channels in the course
 * editor, from Bloombot only and from Discord too.
 *
 * Real: the browser, `apps/api`, a throwaway SQLite database, the actions, and
 * `apps/worker`'s own deletion handler run through `@bloombot/jobs` (no worker
 * *process* runs in this harness, so this spec claims the job itself, as
 * `roster-import-panel.spec.ts` does). Not real: Discord — a loopback fake
 * guild, and a server binding inserted directly.
 */

import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'

import {
  accounts,
  closeDatabase,
  courses,
  jobs,
  memberships,
  openDatabase,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'

import {
  createDiscordDeleteHandler,
  DISCORD_DELETE_JOB_KIND,
} from '../apps/worker/src/handlers/discord-delete.js'
import {
  bindDiscordServer,
  chooseDiscordServer,
} from './support/discord-server.js'
import { E2E_DATABASE_PATH } from './support/env.js'
import { FakeDiscordGuildServer } from './support/fake-discord-guild-server.js'
import { createFakeLogger } from './support/fake-logger.js'
import { navigateTo } from './support/navigate.js'
import { signIn } from './support/sign-in.js'

/** This organization's deletion jobs, newest state. */
function deletionJobs(email: string) {
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    const account = accounts.getAccountByEmail(email, db)!
    const [membership] = memberships.listMembershipsForAccount(account.id, db)
    return jobs
      .listJobsForOrganization(membership!.organizationId, 50, db)
      .filter((job) => job.kind === DISCORD_DELETE_JOB_KIND)
  } finally {
    closeDatabase(db)
  }
}

/** Renames a stored channel as another person would, keeping its id. */
function renameChannel(
  email: string,
  courseTitle: string,
  from: string,
  to: string
): void {
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    const account = accounts.getAccountByEmail(email, db)!
    const [membership] = memberships.listMembershipsForAccount(account.id, db)
    const { organizationId } = membership!
    const course = courses
      .listCourses(organizationId, db)
      .find((row) => row.title === courseTitle)!
    const channel = courses
      .getCourse(organizationId, course.id, db)!
      .categories.flatMap((category) => category.channels)
      .find((entry) => entry.name === from)!
    courses.updateCourseChannel(organizationId, channel.id, { name: to }, db)
  } finally {
    closeDatabase(db)
  }
}

/** Claims jobs until no deletion job of `email`'s organization is pending. */
async function runDeletionJobs(
  email: string,
  discordServer: FakeDiscordGuildServer
): Promise<void> {
  const handlers = new HandlerRegistry()
  handlers.register(
    DISCORD_DELETE_JOB_KIND,
    createDiscordDeleteHandler({
      discordRestClient: createDiscordRestClient({
        clientId: 'unused',
        clientSecret: 'unused',
        apiBase: discordServer.baseUrl,
        oauthBase: discordServer.baseUrl,
      }),
      botToken: 'bot-token',
    })
  )
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    for (let attempt = 0; attempt < 30; attempt++) {
      if (deletionJobs(email).every((job) => job.status !== 'pending')) return
      await runNextJob({
        db,
        logger: createFakeLogger(),
        handlers,
        owner: 'e2e-worker',
        leaseMs: 60_000,
        handlerTimeoutMs: 60_000,
        retryPolicy: { baseDelayMs: 1000, backoffFactor: 2 },
      })
    }
    throw new Error('runDeletionJobs: a deletion job stayed pending')
  } finally {
    closeDatabase(db)
  }
}

test('removing from Bloombot only leaves Discord alone; deleting from Discord removes a channel and a category, and cancelling deletes nothing (SRV-13, WEB-83)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv13-${suffix}@example.edu`
  const keep = `Keep ${suffix}`
  const doomed = `Doomed ${suffix}`

  const discordServer = await FakeDiscordGuildServer.start()
  try {
    await signIn(page, email)
    const guildId = await bindDiscordServer(email)
    await expect(page.getByTestId('organization-switcher')).toBeVisible()

    const channel = (id: string, name: string, parent: string) => ({
      id,
      type: 0,
      name,
      parent_id: parent,
    })
    discordServer.setGuildChannels(guildId, [
      { id: 'cat-keep', type: 4, name: keep, parent_id: null },
      channel('k-local', 'local-only', 'cat-keep'),
      channel('k-gone', 'by-discord', 'cat-keep'),
      channel('k-stays', 'general', 'cat-keep'),
      { id: 'cat-doomed', type: 4, name: doomed, parent_id: null },
      channel('d-declared', 'general', 'cat-doomed'),
      channel('d-undeclared', 'handmade', 'cat-doomed'),
    ])
    const guildIds = () =>
      (discordServer.guildChannelsFor(guildId) as { id: string }[]).map(
        (entry) => entry.id
      )
    const everything = guildIds()

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(`Fall ${suffix}`)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page
      .getByRole('button', { name: `Fall ${suffix}`, exact: true })
      .click()

    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Title').fill(`Deleting ${suffix}`)
    await chooseDiscordServer(page)
    const declare = async (name: string, channels: string[]) => {
      await page.getByRole('button', { name: 'Add category' }).click()
      await page.getByLabel('Category name').last().fill(name)
      for (const channelName of channels) {
        await page.getByRole('button', { name: 'Add channel' }).last().click()
        await page.getByLabel('Channel name').last().fill(channelName)
      }
    }
    await declare(keep, ['local-only', 'by-discord', 'general'])
    await declare(doomed, ['general'])
    await page.getByRole('button', { name: 'Save course' }).click()
    await page.getByRole('tab', { name: 'Discord' }).click()

    const save = page.getByRole('button', { name: 'Save course' })
    const remove = (name: string) =>
      page.getByRole('button', { name: `Remove channel ${name}`, exact: true })
    const dialog = (name: string) => page.getByRole('dialog', { name })

    // Bloombot only: the row goes, Discord is untouched, Save records it.
    await remove('local-only').click()
    await dialog('Remove local-only?')
      .getByRole('button', { name: 'Remove from Bloombot only' })
      .click()
    await save.click()
    await expect(save).toBeDisabled()
    expect(guildIds()).toEqual(everything)
    expect(deletionJobs(email)).toEqual([])

    // Cancelling the final confirmation deletes nothing. On a narrow screen,
    // where the three answers must still be on screen.
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: 360, height: 700 })
    await page
      .getByRole('button', { name: `Remove category ${doomed}` })
      .click()
    const first = dialog(`Remove ${doomed}?`)
    for (const name of [
      'Cancel',
      'Also delete from Discord',
      'Remove from Bloombot only',
    ]) {
      await expect(first.getByRole('button', { name })).toBeInViewport({
        ratio: 1,
      })
    }
    await first
      .getByRole('button', { name: 'Also delete from Discord' })
      .click()
    const final = dialog(`Delete “${doomed}” from Discord?`)
    await expect(final).toContainText(`Discord server “${guildId}”`)
    await expect(final.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(final).toBeHidden()
    await page.setViewportSize(viewport)
    expect(guildIds()).toEqual(everything)
    expect(deletionJobs(email)).toEqual([])
    await expect(save).toBeDisabled()

    // Renamed elsewhere after the page loaded: the confirmation named the old
    // channel, so the request is refused and nothing changes.
    renameChannel(email, `Deleting ${suffix}`, 'by-discord', 'by-hand')
    await remove('by-discord').click()
    await dialog('Remove by-discord?')
      .getByRole('button', { name: 'Also delete from Discord' })
      .click()
    await dialog('Delete “by-discord” from Discord?')
      .getByRole('button', { name: 'Delete from Discord' })
      .click()
    await expect(
      page.getByText(/changed since the page was loaded\. Reload/)
    ).toBeVisible()
    await expect(remove('by-discord')).toHaveCount(1)
    expect(deletionJobs(email)).toEqual([])
    renameChannel(email, `Deleting ${suffix}`, 'by-hand', 'by-discord')

    // A channel, from Discord too — without pressing Save.
    await remove('by-discord').click()
    await dialog('Remove by-discord?')
      .getByRole('button', { name: 'Also delete from Discord' })
      .click()
    await dialog('Delete “by-discord” from Discord?')
      .getByRole('button', { name: 'Delete from Discord' })
      .click()
    await expect(remove('by-discord')).toHaveCount(0)
    await expect(save).toBeDisabled()
    await runDeletionJobs(email, discordServer)
    await expect(
      page.getByText(`Deleted the channel “by-discord” in “${keep}”`)
    ).toBeVisible({ timeout: 10_000 })
    expect(guildIds()).toEqual(everything.filter((id) => id !== 'k-gone'))

    // A category, with the channel nobody declared.
    await page
      .getByRole('button', { name: `Remove category ${doomed}` })
      .click()
    await dialog(`Remove ${doomed}?`)
      .getByRole('button', { name: 'Also delete from Discord' })
      .click()
    await dialog(`Delete “${doomed}” from Discord?`)
      .getByRole('button', { name: 'Delete from Discord' })
      .click()
    await expect(page.getByLabel('Category name')).toHaveCount(1)
    await runDeletionJobs(email, discordServer)
    await expect(
      page.getByText(`Deleted the category “${doomed}” from Discord.`)
    ).toBeVisible({ timeout: 10_000 })
    expect(guildIds()).toEqual(['cat-keep', 'k-local', 'k-stays'])

    // What was stored matches, after a reload.
    await page.reload()
    await expect(page.getByLabel('Category name')).toHaveValue(keep)
    await expect(page.getByLabel('Category name')).toHaveCount(1)
    await expect(page.getByLabel('Channel name')).toHaveValue('general')
  } finally {
    await discordServer.stop()
  }
})
