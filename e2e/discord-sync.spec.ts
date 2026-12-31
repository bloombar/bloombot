/**
 * SRV-14/WEB-84, end to end: syncing a course's categories and channels with
 * Discord in both directions, saving what was pulled in, and syncing again.
 *
 * Real: the browser, `apps/api`, a throwaway SQLite database, the action, and
 * `apps/worker`'s own sync handler run through `@bloombot/jobs` (no worker
 * *process* runs in this harness, so this spec claims the job itself, as
 * `discord-delete.spec.ts` does). Not real: Discord — a loopback fake guild,
 * and a server binding inserted directly.
 */

import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'

import { expect, test } from '@playwright/test'

import {
  accounts,
  closeDatabase,
  jobs,
  memberships,
  openDatabase,
} from '@bloombot/db'
import { createDiscordRestClient } from '@bloombot/discord-rest'
import { HandlerRegistry, runNextJob } from '@bloombot/jobs'

import {
  createDiscordSyncHandler,
  DISCORD_SYNC_JOB_KIND,
} from '../apps/worker/src/handlers/discord-sync.js'
import {
  deletionJobs,
  runDeletionJobs,
} from './support/discord-deletion-jobs.js'
import {
  bindDiscordServer,
  chooseDiscordServer,
} from './support/discord-server.js'
import { E2E_DATABASE_PATH } from './support/env.js'
import { FakeDiscordGuildServer } from './support/fake-discord-guild-server.js'
import { createFakeLogger } from './support/fake-logger.js'
import { navigateTo } from './support/navigate.js'
import { signIn } from './support/sign-in.js'
import { answerSyncQuestion, syncQuestion } from './support/sync-question.js'

/** Waits for this organization's next sync job to be queued, then runs it. */
async function runSyncJob(
  email: string,
  discordServer: FakeDiscordGuildServer
): Promise<void> {
  const handlers = new HandlerRegistry()
  handlers.register(
    DISCORD_SYNC_JOB_KIND,
    createDiscordSyncHandler({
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
    const account = accounts.getAccountByEmail(email, db)!
    const [membership] = memberships.listMembershipsForAccount(account.id, db)
    const pending = () =>
      jobs
        .listJobsForOrganization(membership!.organizationId, 50, db)
        .filter(
          (job) =>
            job.kind === DISCORD_SYNC_JOB_KIND && job.status === 'pending'
        ).length
    await expect.poll(pending).toBe(1)
    // The queue is shared with other specs, so claim until ours has run.
    for (let attempt = 0; attempt < 30 && pending() > 0; attempt++) {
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
    expect(pending()).toBe(0)
  } finally {
    closeDatabase(db)
  }
}

test('syncing creates what Discord lacks, pulls in what the course lacks to be saved, and then finds nothing (SRV-14, WEB-84)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv14-${suffix}@example.edu`
  const week = `Week ${suffix}`
  const labs = `Labs ${suffix}`
  const extras = `Extras ${suffix}`
  const teams = `Web ${suffix} - TEAMS 01`
  const students = `Web ${suffix} - STUDENTS 01`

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
      { id: 'cat-week', type: 4, name: week, parent_id: null },
      channel('w-general', 'general-chat', 'cat-week'),
      channel('w-office', 'office-hours', 'cat-week'),
      { id: 'cat-private', type: 4, name: `Rooms ${suffix}`, parent_id: null },
      {
        ...channel('w-private', 'ada-lovelace', 'cat-private'),
        permission_overwrites: [
          { id: 'member-1', type: 1, allow: '1024', deny: '0' },
        ],
      },
      { id: 'cat-extras', type: 4, name: extras, parent_id: null },
      channel('e-reading', 'reading', 'cat-extras'),
      { id: 'cat-teams', type: 4, name: teams, parent_id: null },
      {
        ...channel('t-a', 'team-alpha', 'cat-teams'),
        permission_overwrites: [
          { id: 'member-2', type: 1, allow: '1024', deny: '0' },
        ],
      },
      { id: 'cat-students', type: 4, name: students, parent_id: null },
      {
        ...channel('s-a', 'grace-hopper', 'cat-students'),
        permission_overwrites: [
          { id: 'member-3', type: 1, allow: '1024', deny: '0' },
        ],
      },
    ])
    const guildNames = () =>
      (discordServer.guildChannelsFor(guildId) as { name: string }[]).map(
        (entry) => entry.name
      )

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(`Fall ${suffix}`)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page
      .getByRole('button', { name: `Fall ${suffix}`, exact: true })
      .click()

    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Title').fill(`Syncing ${suffix}`)
    await chooseDiscordServer(page)
    const declare = async (name: string, channels: string[]) => {
      await page.getByRole('button', { name: 'Add category' }).click()
      await page.getByLabel('Category name').last().fill(name)
      for (const channelName of channels) {
        await page.getByRole('button', { name: 'Add channel' }).last().click()
        await page.getByLabel('Channel name').last().fill(channelName)
      }
    }
    await declare(week, ['General Chat'])
    await declare(labs, ['bench'])
    // Listed with no channels, and already in Discord.
    await declare(teams, [])
    await declare(students, [])
    await page.getByRole('button', { name: 'Save course' }).click()
    await page.getByRole('tab', { name: 'Discord' }).click()

    const save = page.getByRole('button', { name: 'Save course' })
    const syncButton = page.getByRole('button', { name: 'Sync with Discord' })
    const channelNames = () =>
      page
        .getByLabel('Channel name')
        .evaluateAll((inputs) =>
          inputs.map((input) => (input as unknown as { value: string }).value)
        )

    // At the right of the heading, on a phone as on a desktop.
    const viewport = page.viewportSize()!
    const group = page.getByRole('group', { name: 'Categories', exact: true })
    for (const width of [viewport.width, 360]) {
      await page.setViewportSize({ width, height: 700 })
      const heading = (await group
        .getByRole('heading', { name: 'Categories' })
        .boundingBox())!
      const button = (await syncButton.boundingBox())!
      const box = (await group.boundingBox())!
      expect(button.x).toBeGreaterThan(heading.x + heading.width)
      expect(box.x + box.width - (button.x + button.width)).toBeLessThan(24)
      expect(
        Math.abs(
          button.y + button.height / 2 - (heading.y + heading.height / 2)
        )
      ).toBeLessThan(8)
    }
    await page.setViewportSize(viewport)

    await syncButton.click()
    await runSyncJob(email, discordServer)
    await expect(
      page.getByText(
        `Created 1 category and 1 channel on Discord. Added 1 category and 3 channels from Discord. Review them, then save. “${students}”: 1 channel in Discord, not listed because it may be private to a student.`
      )
    ).toBeVisible({ timeout: 10_000 })
    // To Discord: the category it lacked, with its channel.
    expect(guildNames()).toContain(labs)
    expect(guildNames()).toContain('bench')
    // From Discord: unsaved rows, without the private channel.
    await expect
      .poll(channelNames)
      .toEqual([
        'General Chat',
        'office-hours',
        'bench',
        'team-alpha',
        'reading',
      ])
    const marker = page.getByText(
      'Bloombot will not create this channel on Discord'
    )
    await expect(marker).toHaveCount(1)
    await expect(page.getByLabel('Admins only')).toHaveCount(4)
    await expect(page.getByText('grace-hopper')).toHaveCount(0)
    await expect(save).toBeEnabled()

    await save.click()
    await expect(save).toBeDisabled()
    await page.reload()
    await expect(page.getByLabel('Category name')).toHaveCount(5)
    await expect.poll(channelNames).toContain('office-hours')
    await expect(marker).toHaveCount(1)

    // SRV-16 — deleted in Discord, a private channel is not put back.
    discordServer.setGuildChannels(
      guildId,
      discordServer
        .guildChannelsFor(guildId)
        .filter((entry) => (entry as { id: string }).id !== 't-a')
    )
    const before = guildNames()
    await syncButton.click()
    await runSyncJob(email, discordServer)
    await expect(
      page.getByText(
        `Created 1 channel on Discord. “${students}”: 1 channel in Discord, not listed because it may be private to a student.`
      )
    ).toBeVisible({ timeout: 10_000 })
    // Only the placeholder of the emptied category.
    expect(guildNames()).toEqual([...before, 'temp'])
    await expect(save).toBeDisabled()

    // WEB-89 — a change Discord lacks asks whether to sync too.
    const question = syncQuestion(page)
    const addChannel = async (name: string) => {
      await page.getByRole('button', { name: 'Add channel' }).first().click()
      await page
        .getByRole('group', { name: 'Category', exact: true })
        .first()
        .getByLabel('Channel name')
        .last()
        .fill(name)
    }
    await addChannel('saved-only')
    await save.click()
    await answerSyncQuestion(page, 'Cancel')
    await expect(question).toHaveCount(0)
    // Nothing saved, the edit kept, and focus back where it was.
    await expect(save).toBeEnabled()
    await expect(save).toBeFocused()

    await save.click()
    await answerSyncQuestion(page, 'Save only')
    await expect(save).toBeDisabled()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    expect(guildNames()).not.toContain('saved-only')

    // From the prompt for leaving the tab, and back to see what came of it.
    await addChannel('saved-and-synced')
    await page.getByRole('tab', { name: 'General' }).click()
    await page
      .getByRole('dialog', { name: 'Save your changes?' })
      .getByRole('button', { name: 'Save changes' })
      .click()
    await answerSyncQuestion(page, 'Save and sync')
    await expect(page.getByRole('tab', { name: 'General' })).toHaveAttribute(
      'aria-selected',
      'true'
    )
    await runSyncJob(email, discordServer)
    expect(guildNames()).toContain('saved-only')
    expect(guildNames()).toContain('saved-and-synced')
    await page.getByRole('tab', { name: 'Discord' }).click()
    await expect(page.getByText('Created 2 channels on Discord.')).toBeVisible({
      timeout: 10_000,
    })
    await expect(save).toBeDisabled()
  } finally {
    await discordServer.stop()
  }
})

test('a changed students role is moved by the next sync, and one renamed in Discord is taken up (SRV-17, SRV-19, WEB-87, WEB-88)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv17-${suffix}@example.edu`
  const week = `Week ${suffix}`
  const before = `students-${suffix}`
  const after = `cohort-${suffix}`

  const discordServer = await FakeDiscordGuildServer.start()
  try {
    await signIn(page, email)
    const guildId = await bindDiscordServer(email)
    await expect(page.getByTestId('organization-switcher')).toBeVisible()

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(`Fall ${suffix}`)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page
      .getByRole('button', { name: `Fall ${suffix}`, exact: true })
      .click()

    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Title').fill(`Roles ${suffix}`)
    await chooseDiscordServer(page)
    await page.getByLabel('Students role').fill(before)
    await page.getByRole('button', { name: 'Add category' }).click()
    await page.getByLabel('Category name').last().fill(week)
    await page.getByRole('button', { name: 'Save course' }).click()
    await page.getByRole('tab', { name: 'Discord' }).click()

    const save = page.getByRole('button', { name: 'Save course' })
    const syncButton = page.getByRole('button', { name: 'Sync with Discord' })
    const note = page.getByText('has not reached Discord yet')
    /** The names of the roles holding an overwrite on the course's category. */
    const rolesOnCategory = () => {
      const roles = discordServer.guildRolesFor(guildId) as {
        id: string
        name: string
      }[]
      const category = (
        discordServer.guildChannelsFor(guildId) as {
          name: string
          permission_overwrites: { id: string }[]
        }[]
      ).find((entry) => entry.name === week)!
      return category.permission_overwrites
        .flatMap((entry) => roles.find((role) => role.id === entry.id) ?? [])
        .map((role) => role.name)
    }

    await syncButton.click()
    await runSyncJob(email, discordServer)
    await expect(page.getByText('Created 1 category')).toBeVisible({
      timeout: 10_000,
    })
    expect(rolesOnCategory()).toEqual([before])
    await expect(note).toHaveCount(0)

    await page.getByLabel('Students role').fill(after)
    await save.click()
    await answerSyncQuestion(page, 'Save only')
    await expect(note).toBeVisible()
    // Saving alone changes nothing on Discord.
    expect(rolesOnCategory()).toEqual([before])

    await syncButton.click()
    await runSyncJob(email, discordServer)
    await expect(
      page.getByText(
        'Moved access in 1 category to the new role. People who have only the old role need the new one in Discord to keep access.'
      )
    ).toBeVisible({ timeout: 10_000 })
    expect(rolesOnCategory()).toEqual([after])
    await expect(note).toHaveCount(0)

    // SRV-19/WEB-88 — renamed in Discord: the course takes the name.
    const renamed = `renamed-${suffix}`
    const roles = () =>
      discordServer.guildRolesFor(guildId) as { id: string; name: string }[]
    discordServer.setGuildRoles(
      guildId,
      roles().map((role) =>
        role.name === after ? { ...role, name: renamed } : role
      )
    )
    const count = roles().length
    await syncButton.click()
    await runSyncJob(email, discordServer)
    await expect(
      page.getByText(
        `The students role “${after}” was renamed “${renamed}” in Discord, and the course now uses that name.`
      )
    ).toBeVisible({ timeout: 10_000 })
    await expect(page.getByLabel('Students role')).toHaveValue(renamed)
    await expect(save).toBeDisabled()
    // No empty role was made under the old name.
    expect(roles()).toHaveLength(count)
    await page.reload()
    await expect(page.getByLabel('Students role')).toHaveValue(renamed)
  } finally {
    await discordServer.stop()
  }
})

test('the click or key press that opens the sync question cannot answer it (WEB-89)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `web89-${suffix}@example.edu`
  const writes: string[] = []

  await signIn(page, email)
  await bindDiscordServer(email)
  await expect(page.getByTestId('organization-switcher')).toBeVisible()
  await navigateTo(page, 'Projects')
  await page.getByRole('button', { name: 'New project' }).click()
  const newProject = page.getByRole('dialog', { name: 'New project' })
  await newProject.getByLabel('Project name').fill(`Fall ${suffix}`)
  await newProject.getByRole('button', { name: 'Create' }).click()
  await page
    .getByRole('button', { name: `Fall ${suffix}`, exact: true })
    .click()
  await page.getByRole('button', { name: 'New course' }).click()
  await page.getByLabel('Title').fill(`Gestures ${suffix}`)
  await chooseDiscordServer(page)
  await page.getByLabel('Students role').fill(`students-${suffix}`)
  await page.getByRole('button', { name: 'Add category' }).click()
  await page.getByLabel('Category name').fill(`Week ${suffix}`)
  await page.getByRole('button', { name: 'Save course' }).click()
  await page.getByRole('tab', { name: 'Discord' }).click()

  // A rename and a new role: the longest question.
  await page.getByLabel('Category name').fill(`Unit ${suffix}`)
  await page.getByLabel('Students role').fill(`cohort-${suffix}`)
  page.on('request', (request) => {
    if (/courses\.save|discordServers\.sync/.test(request.url())) {
      writes.push(request.url())
    }
  })

  const question = syncQuestion(page)
  const cancel = question.getByRole('button', { name: 'Cancel' })
  /** The question is still open and nothing was sent; then backs out. */
  const unanswered = async () => {
    await expect(question).toBeVisible()
    await page.waitForTimeout(300)
    await expect(question).toBeVisible()
    expect(writes).toEqual([])
    await page.keyboard.press('Escape')
    await expect(question).toHaveCount(0)
  }

  const saveChanges = page
    .getByRole('dialog', { name: 'Save your changes?' })
    .getByRole('button', { name: 'Save changes' })
  for (const at of ['top edge', 'centre']) {
    await page.getByRole('tab', { name: 'General' }).click()
    const box = (await saveChanges.boundingBox())!
    await page.mouse.move(
      box.x + box.width / 2,
      at === 'centre' ? box.y + box.height / 2 : box.y + 2
    )
    // A double-click at a person's pace: by the second click the next dialog
    // is open, which `mouse.dblclick`'s two together would not wait for.
    for (const clickCount of [1, 2]) {
      await page.mouse.down({ clickCount })
      await page.mouse.up({ clickCount })
      await page.waitForTimeout(100)
    }
    await unanswered()
  }

  const save = page.getByRole('button', { name: 'Save course' })
  const holdEnter = async () => {
    // A second `down` without an `up` is a held key's repeat.
    for (let times = 0; times < 4; times++) await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
  }
  await save.focus()
  await holdEnter()
  await expect(cancel).toBeFocused()
  await unanswered()
  await page.getByRole('tab', { name: 'General' }).click()
  await saveChanges.focus()
  await holdEnter()
  await expect(cancel).toBeFocused()
  await unanswered()

  // A second, deliberate act does answer it.
  await save.click()
  await answerSyncQuestion(page, 'Save only')
  await expect(save).toBeDisabled()
  expect(writes.filter((url) => url.includes('courses.save'))).toHaveLength(1)
})

test('a synced read-only channel travels in the exported file to an imported course (SRV-18, PORT-9)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv18-${suffix}@example.edu`
  const projectName = `Fall ${suffix}`
  const title = `Permissions ${suffix}`
  const week = `Week ${suffix}`
  const studentsRole = `students-${suffix}`

  const discordServer = await FakeDiscordGuildServer.start()
  try {
    await signIn(page, email)
    const guildId = await bindDiscordServer(email)
    await expect(page.getByTestId('organization-switcher')).toBeVisible()
    // VIEW_CHANNEL is 1024 and SEND_MESSAGES 2048.
    const students = { id: 'r-students', type: 0, allow: '1024', deny: '2048' }
    const everyone = { id: guildId, type: 0, allow: '0', deny: '1024' }
    discordServer.setGuildRoles(guildId, [
      { id: 'r-students', name: studentsRole },
    ])
    discordServer.setGuildChannels(guildId, [
      { id: 'cat', type: 4, name: week, parent_id: null },
      {
        id: 'news',
        type: 0,
        name: 'announcements',
        parent_id: 'cat',
        permission_overwrites: [
          everyone,
          students,
          { id: '987650001', type: 1, allow: '1024', deny: '0' },
        ],
      },
    ])

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(projectName)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page.getByRole('button', { name: projectName, exact: true }).click()
    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Title').fill(title)
    await chooseDiscordServer(page)
    await page.getByLabel('Students role').fill(studentsRole)
    await page.getByRole('button', { name: 'Add category' }).click()
    await page.getByLabel('Category name').fill(week)
    await page.getByRole('button', { name: 'Add channel' }).click()
    await page.getByLabel('Channel name').fill('announcements')
    await page.getByRole('button', { name: 'Save course' }).click()
    await page.getByRole('tab', { name: 'Discord' }).click()

    const note = page.getByText('Custom permissions, used if Bloombot')
    const save = page.getByRole('button', { name: 'Save course' })
    await expect(note).toHaveCount(0)
    await page.getByRole('button', { name: 'Sync with Discord' }).click()
    await runSyncJob(email, discordServer)
    // Stored by the sync: shown at once, with nothing to save. The category,
    // open to everyone here, is as unusual as its channel.
    await expect(note).toHaveCount(2, { timeout: 10_000 })
    await expect(save).toBeDisabled()

    await page.getByRole('button', { name: `← ${projectName}` }).click()
    await page.getByRole('button', { name: `Actions for "${title}"` }).click()
    const downloadPromise = page.waitForEvent('download')
    await page
      .getByRole('group', { name: `Actions for "${title}"` })
      .getByRole('button', { name: 'Export' })
      .click()
    const exported = readFileSync(await (await downloadPromise).path(), 'utf8')
    expect(exported).toContain('send_messages')
    expect(exported).toContain('memberOverwrites: 1')
    expect(exported).not.toContain('987650001')
    expect(exported).not.toContain('r-students')

    await navigateTo(page, 'Projects')
    await page
      .getByRole('button', { name: `Actions for "${projectName}"` })
      .click()
    await page
      .getByRole('group', { name: `Actions for "${projectName}"` })
      .getByRole('button', { name: 'Import' })
      .click()
    const dialog = page.getByRole('dialog', {
      name: `Import a course into "${projectName}"`,
    })
    await dialog.locator('input[type="file"]').setInputFiles({
      name: 'course.yml',
      mimeType: 'application/yaml',
      buffer: Buffer.from(exported),
    })
    await dialog.getByRole('button', { name: 'Import' }).click()
    const report = page.getByTestId('course-import-report')
    await expect(report).toContainText(
      '1 channel permission setting for an individual person was left out'
    )
    await expect(report).toContainText('rename its categories before syncing')
    await page.getByRole('button', { name: 'Done' }).click()

    await page.getByRole('button', { name: projectName, exact: true }).click()
    await page.getByRole('button', { name: `${title} 2`, exact: true }).click()
    await page.getByRole('tab', { name: 'Discord' }).click()
    await expect(note).toHaveCount(2)
  } finally {
    await discordServer.stop()
  }
})

test('a sync asks about what was removed: deleted from Discord on Enter, or kept (SRV-21, WEB-91)', async ({
  page,
}) => {
  const suffix = randomUUID().slice(0, 8)
  const email = `srv21-${suffix}@example.edu`
  const week = `Week ${suffix}`
  const extras = `Extras ${suffix}`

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
      { id: 'cat-week', type: 4, name: week, parent_id: null },
      channel('w-general', 'general', 'cat-week'),
      channel('w-office', 'office', 'cat-week'),
      { id: 'cat-extras', type: 4, name: extras, parent_id: null },
      channel('e-reading', 'reading', 'cat-extras'),
      channel('e-unlisted', 'handmade', 'cat-extras'),
    ])
    const guildIds = () =>
      (discordServer.guildChannelsFor(guildId) as { id: string }[]).map(
        (entry) => entry.id
      )

    await navigateTo(page, 'Projects')
    await page.getByRole('button', { name: 'New project' }).click()
    const newProject = page.getByRole('dialog', { name: 'New project' })
    await newProject.getByLabel('Project name').fill(`Fall ${suffix}`)
    await newProject.getByRole('button', { name: 'Create' }).click()
    await page
      .getByRole('button', { name: `Fall ${suffix}`, exact: true })
      .click()
    await page.getByRole('button', { name: 'New course' }).click()
    await page.getByLabel('Title').fill(`Removing ${suffix}`)
    await chooseDiscordServer(page)
    for (const [name, channels] of [
      [week, ['general', 'office']],
      [extras, ['reading']],
    ] as const) {
      await page.getByRole('button', { name: 'Add category' }).click()
      await page.getByLabel('Category name').last().fill(name)
      for (const channelName of channels) {
        await page.getByRole('button', { name: 'Add channel' }).last().click()
        await page.getByLabel('Channel name').last().fill(channelName)
      }
    }
    const save = page.getByRole('button', { name: 'Save course' })
    await save.click()
    await page.getByRole('tab', { name: 'Discord' }).click()
    const everything = guildIds()

    const removeFromBloombot = async (button: string, title: string) => {
      await page.getByRole('button', { name: button, exact: true }).click()
      await page
        .getByRole('dialog', { name: title })
        .getByRole('button', { name: 'Remove from Bloombot only' })
        .click()
    }
    await removeFromBloombot('Remove channel office', 'Remove office?')
    await removeFromBloombot(`Remove category ${extras}`, `Remove ${extras}?`)
    await save.click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    expect(guildIds()).toEqual(everything)

    // Opened by a held Enter: the repeat answers nothing.
    const sync = page.getByRole('button', { name: 'Sync with Discord' })
    const question = page.getByRole('dialog', {
      name: 'Delete from Discord too?',
    })
    const accept = question.getByRole('button', {
      name: 'Delete from Discord and sync',
    })
    await expect(sync).toBeEnabled()
    await sync.focus()
    await page.keyboard.down('Enter')
    await expect(accept).toBeFocused()
    await page.keyboard.down('Enter')
    await page.keyboard.up('Enter')
    await expect(question).toBeVisible()
    await expect(question.getByRole('listitem')).toHaveText([
      `The channel “office” in “${week}”`,
      `The category “${extras}” and every channel in it`,
    ])
    expect(deletionJobs(email)).toEqual([])

    await page.keyboard.press('Enter')
    await expect(question).toBeHidden()
    await expect.poll(() => deletionJobs(email).length).toBe(2)
    await runDeletionJobs(email, discordServer)
    await expect(
      page.getByText(`Deleted the category “${extras}” from Discord.`)
    ).toBeVisible({ timeout: 10_000 })
    await runSyncJob(email, discordServer)
    await expect(
      page.getByText(/leaves out channels private to one person/)
    ).toBeVisible({ timeout: 10_000 })
    expect(guildIds()).toEqual(['cat-week', 'w-general'])

    // Kept: it stays in Discord, comes back unsaved, and is not asked again.
    await removeFromBloombot('Remove channel general', 'Remove general?')
    await save.click()
    await expect(page.getByText('Saved', { exact: true })).toBeVisible()
    await sync.click()
    await expect(question).toBeVisible()
    await page.waitForTimeout(600)
    await question
      .getByRole('button', { name: 'Keep in Discord and sync' })
      .click()
    await runSyncJob(email, discordServer)
    await expect(page.getByLabel('Channel name')).toHaveValue('general', {
      timeout: 10_000,
    })
    expect(guildIds()).toEqual(['cat-week', 'w-general'])
    expect(deletionJobs(email)).toHaveLength(2)

    await page.reload()
    await page.getByRole('tab', { name: 'Discord' }).click()
    await sync.click()
    await runSyncJob(email, discordServer)
    await expect(question).toHaveCount(0)
  } finally {
    await discordServer.stop()
  }
})
