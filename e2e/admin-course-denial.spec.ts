/**
 * ADMIN-16, end to end: a platform administrator denies a pending course from
 * the Courses screen, finds it on the archived list and approves it there; and
 * denies another from its own screen. Real browser, `apps/api` and throwaway
 * database; the two courses are seeded directly, since creating a course
 * through the panel is `admin-course-approval.spec.ts`'s own subject.
 */

import { randomUUID } from 'node:crypto'

import { expect, test, type Page } from '@playwright/test'

import {
  accounts,
  closeDatabase,
  courses,
  openDatabase,
  organizations,
  projects,
} from '@bloombot/db'

import { E2E_ADMIN_EMAIL, E2E_DATABASE_PATH } from './support/env.js'
import { signIn } from './support/sign-in.js'

/** A pending course in a new organization of its own. */
function seedPendingCourse(title: string): string {
  const db = openDatabase(E2E_DATABASE_PATH)
  try {
    const organizationId = randomUUID()
    organizations.createOrganization(
      organizationId,
      { name: `Org for ${title}`, isPersonal: false },
      db
    )
    accounts.createAccount(
      organizationId,
      {
        email: `admin16-${organizationId}@example.edu`,
        displayName: 'Owner',
        role: 'owner',
      },
      db
    )
    const project = projects.createProject(
      organizationId,
      { name: 'Fall 2026' },
      db
    )
    const result = courses.createCourse(
      organizationId,
      {
        projectId: project.id,
        title,
        enabled: true,
        adminsRole: null,
        studentsRole: null,
        categories: [],
      },
      db
    )
    if (!result.ok) throw new Error('setup failed: unexpected conflict')
    return result.course.id
  } finally {
    closeDatabase(db)
  }
}

/** Press Deny inside `scope`, check what the confirmation says, and confirm it. */
async function deny(
  page: Page,
  scope: ReturnType<Page['getByTestId']>,
  title: string
) {
  await scope.getByRole('button', { name: 'Deny', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText(title)
  await expect(dialog).toContainText('archived courses')
  await dialog.getByRole('button', { name: 'Deny', exact: true }).click()
}

async function confirmApprove(page: Page) {
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Approve', exact: true })
    .click()
}

test('denying a course from the pending list archives it, and it can be approved from the archived list (ADMIN-16)', async ({
  page,
}) => {
  const title = `Deny from list — ${randomUUID().slice(0, 8)}`
  const courseId = seedPendingCourse(title)
  await signIn(page, E2E_ADMIN_EMAIL)
  await expect(page.getByTestId('organization-switcher')).toBeVisible()
  await page.goto('/platform-admin/courses')
  const row = page.getByTestId(`admin-course-${courseId}`)

  // Both buttons fit a phone-width screen without a sideways scroll.
  await page.setViewportSize({ width: 390, height: 800 })
  await expect(row.getByRole('button', { name: 'Deny' })).toBeVisible()
  expect(
    await page.evaluate<boolean>(
      'document.documentElement.scrollWidth <= window.innerWidth'
    )
  ).toBe(true)

  await deny(page, row, title)
  await expect(row).toHaveCount(0)

  await page.getByRole('link', { name: /View archived courses/ }).click()
  await expect(page).toHaveURL(/\/platform-admin\/courses\/archived$/)
  // A reload proves the address is bookmarkable.
  await page.reload()
  await expect(row).toContainText(`by ${E2E_ADMIN_EMAIL}`)

  await row.getByRole('link', { name: title, exact: true }).click()
  const detail = page.getByTestId(`admin-course-detail-${courseId}`)
  await expect(detail).toContainText(/Denied .* by /)
  await expect(detail.getByRole('button', { name: 'Deny' })).toHaveCount(0)

  await page.goBack()
  await row.getByRole('button', { name: 'Approve', exact: true }).click()
  await confirmApprove(page)
  await expect(row).toHaveCount(0)

  await page.goto('/platform-admin/courses')
  await expect(row.getByRole('button', { name: 'Unapprove' })).toBeVisible()
})

test('denying a course from its own screen marks it denied and takes it off the pending list (ADMIN-16)', async ({
  page,
}) => {
  const title = `Deny from screen — ${randomUUID().slice(0, 8)}`
  const courseId = seedPendingCourse(title)
  await signIn(page, E2E_ADMIN_EMAIL)
  await expect(page.getByTestId('organization-switcher')).toBeVisible()
  await page.goto(`/platform-admin/courses/${courseId}`)
  const detail = page.getByTestId(`admin-course-detail-${courseId}`)

  await deny(page, detail, title)

  await expect(detail).toContainText(/Denied .* by /)
  await expect(
    detail.getByRole('region', { name: 'Approval history' })
  ).toContainText('Denied')
  await page.goto('/platform-admin/courses')
  await expect(
    page.getByRole('link', { name: /View archived courses/ })
  ).toBeVisible()
  await expect(page.getByTestId(`admin-course-${courseId}`)).toHaveCount(0)
})
