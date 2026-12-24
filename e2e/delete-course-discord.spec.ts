/**
 * SRV-15/WEB-85, end to end: an owner deletes one course from Bloombot only
 * and another from Discord too.
 *
 * Real: the browser, `apps/api`, a throwaway SQLite database, the actions and
 * `apps/worker`'s own deletion handler. Not real: Discord — a loopback fake
 * guild, and a server binding inserted directly.
 */

import { randomUUID } from 'node:crypto'

import { expect, test } from '@playwright/test'

import {
  deletionJobs,
  runDeletionJobs,
} from './support/discord-deletion-jobs.js'
import {
  bindDiscordServer,
  chooseDiscordServer,
} from './support/discord-server.js'
import { FakeDiscordGuildServer } from './support/fake-discord-guild-server.js'
import { navigateTo } from './support/navigate.js'
import { signIn } from './support/sign-in.js'

test('a course is deleted from Bloombot only, and another with its Discord categories too (SRV-15, WEB-85)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv15-${suffix}@example.edu`
  const projectName = `Fall ${suffix}`
  const kept = { title: `Kept ${suffix}`, category: `Stays ${suffix}` }
  const gone = { title: `Gone ${suffix}`, category: `Goes ${suffix}` }

  const discordServer = await FakeDiscordGuildServer.start()
  try {
    await signIn(page, email)
    const guildId = await bindDiscordServer(email)
    await expect(page.getByTestId('organization-switcher')).toBeVisible()

    const category = (id: string, name: string) => ({
      id,
      type: 4,
      name,
      parent_id: null,
    })
    const channel = (id: string, name: string, parent: string) => ({
      id,
      type: 0,
      name,
      parent_id: parent,
    })
    discordServer.setGuildChannels(guildId, [
      category('cat-stays', kept.category),
      channel('s-general', 'general', 'cat-stays'),
      category('cat-goes', gone.category),
      channel('g-general', 'general', 'cat-goes'),
      channel('g-undeclared', 'a-students-channel', 'cat-goes'),
    ])
    const guildIds = () =>
      (discordServer.guildChannelsFor(guildId) as { id: string }[]).map(
        (entry) => entry.id
      )
    const everything = guildIds()

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(projectName)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page.getByRole('button', { name: projectName, exact: true }).click()
    const toList = () =>
      page.getByRole('button', { name: `← ${projectName}` }).click()

    for (const course of [kept, gone]) {
      await page.getByRole('button', { name: 'New course' }).click()
      await page.getByLabel('Title').fill(course.title)
      await chooseDiscordServer(page)
      await page.getByRole('button', { name: 'Add category' }).click()
      await page.getByLabel('Category name').fill(course.category)
      await page.getByRole('button', { name: 'Save course' }).click()
      await expect(page.getByRole('tab', { name: 'General' })).toBeVisible()
      await toList()
    }

    // From the row menu, from Bloombot only.
    await page
      .getByRole('button', { name: `Actions for "${kept.title}"` })
      .click()
    await page
      .getByRole('group', { name: `Actions for "${kept.title}"` })
      .getByRole('button', { name: 'Delete' })
      .click()
    const dialog = page.getByRole('dialog')
    await dialog
      .getByRole('button', { name: 'Delete from Bloombot only' })
      .click()
    await expect(dialog).toContainText(
      'Discord channels and roles are not touched.'
    )
    await dialog.getByLabel('Course title').fill(kept.title)
    await dialog.getByRole('button', { name: 'Delete' }).click()
    await expect(
      page.getByRole('button', { name: kept.title, exact: true })
    ).toHaveCount(0)
    expect(deletionJobs(email)).toEqual([])
    expect(guildIds()).toEqual(everything)

    // From the editor's Danger zone, from Discord too — on a narrow screen,
    // where all three answers must still be reachable.
    await page.getByRole('button', { name: gone.title, exact: true }).click()
    const viewport = page.viewportSize()!
    await page.setViewportSize({ width: 360, height: 700 })
    await page.getByRole('button', { name: 'Delete course' }).click()
    for (const name of [
      'Cancel',
      'Also delete from Discord',
      'Delete from Bloombot only',
    ]) {
      await expect(dialog.getByRole('button', { name })).toBeInViewport({
        ratio: 1,
      })
    }
    await dialog
      .getByRole('button', { name: 'Also delete from Discord' })
      .click()
    await expect(dialog).toContainText(
      `Discord server “${guildId}” the category “${gone.category}”`
    )
    await dialog.getByLabel('Course title').fill(gone.title)
    await dialog.getByRole('button', { name: 'Delete course' }).click()
    await page.setViewportSize(viewport)

    // The last course: the list is empty, and the outcome is still shown.
    await expect(
      page.getByText('No courses in this project yet.')
    ).toBeVisible()
    await expect(
      page.getByText(`The course “${gone.title}” was deleted from Bloombot.`)
    ).toBeVisible()
    expect(deletionJobs(email)).toHaveLength(1)
    await runDeletionJobs(email, discordServer)
    await expect(
      page.getByText(`Deleted the category “${gone.category}” from Discord.`)
    ).toBeVisible({ timeout: 10_000 })
    expect(guildIds()).toEqual(['cat-stays', 's-general'])
  } finally {
    await discordServer.stop()
  }
})
