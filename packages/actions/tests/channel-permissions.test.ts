/** SRV-18/PORT-9: recorded permissions through the file, a save and a copy. */

import { accounts, courses, organizations, projects } from '@bloombot/db'
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  duplicateProjectAction,
  exportCourseAction,
  importCourseAction,
  saveCourseAction,
} from '../src/actions/index.js'
import { dispatch } from '../src/dispatch.js'
import { ActionInputError, ActionRefusedError } from '../src/errors.js'
import { seedOrganizationWithProject } from './helpers/seed.js'
import { createTestDatabase, type TestDatabase } from './helpers/test-db.js'

let testDb: TestDatabase

afterEach(() => {
  testDb.cleanup()
})

function setup() {
  testDb = createTestDatabase()
  const { organizationId, projectId } = seedOrganizationWithProject(testDb.db)
  const accountId = accounts.createAccount(
    organizationId,
    { email: 'a@example.edu', displayName: 'A', role: 'owner' },
    testDb.db
  ).id
  return {
    organizationId,
    projectId,
    context: { organizationId, accountId, db: testDb.db },
  }
}

function seedCourse(
  organizationId: string,
  projectId: string,
  categories: courses.NewCourseCategory[],
  discordEnabled = true
) {
  const result = courses.createCourse(
    organizationId,
    {
      projectId,
      title: 'Web',
      enabled: false,
      adminsRole: 'admins-web',
      studentsRole: 'students-web',
      discordEnabled,
      categories,
    },
    testDb.db
  )
  if (!result.ok) throw new Error(result.conflict.message)
  return result.course
}

const students = { allow: ['view_channel'], deny: ['send_messages'] }

/** An export file with `categories` as its channel list. */
function file(categories: unknown, notCarried: Record<string, unknown> = {}) {
  return stringifyYaml({
    bloombotCourseExport: 1,
    kind: 'bloombot.course',
    exportedAt: '2026-01-01T00:00:00.000Z',
    course: {
      title: 'Web',
      adminsRole: 'admins-web',
      studentsRole: 'students-web',
      model: null,
      instructions: null,
      maxRequestsPerDay: null,
      conversationScope: 'course',
      categories,
      websites: [],
    },
    notCarried: {
      vectorStore: false,
      storedPrompt: false,
      attachments: 0,
      discordServer: false,
      ...notCarried,
    },
  })
}

describe('courses.export (PORT-9)', () => {
  it('writes permissions only where there are some, and counts what stays behind', async () => {
    const { organizationId, projectId, context } = setup()
    const course = seedCourse(organizationId, projectId, [
      {
        name: 'Web',
        permissions: { students, otherRoles: 2, members: 3, dropped: 1 },
        channels: [
          { name: 'chat', adminsOnly: false, permissions: {} },
          { name: 'never', adminsOnly: false },
          { name: 'team', adminsOnly: false, private: true },
        ],
      },
    ])

    const { content, notCarried, unrecordedPermissions } = await dispatch(
      exportCourseAction,
      { courseId: course.id },
      context
    )
    expect(unrecordedPermissions).toBe(1)

    expect(notCarried).toMatchObject({
      otherRoleOverwrites: 2,
      memberOverwrites: 3,
      droppedPermissions: 1,
      unrecordedPermissions: 1,
    })
    const parsed = parseYaml(content) as {
      course: { categories: unknown }
    }
    expect(parsed.course.categories).toEqual([
      {
        name: 'Web',
        permissions: { students },
        channels: [
          { name: 'chat', adminsOnly: false },
          { name: 'never', adminsOnly: false },
        ],
      },
    ])
  })

  it('adds nothing to the file of a course with no Discord and nothing recorded', async () => {
    const { organizationId, projectId, context } = setup()
    const course = seedCourse(
      organizationId,
      projectId,
      [{ name: 'Web', channels: [] }],
      false
    )
    const { content, unrecordedPermissions } = await dispatch(
      exportCourseAction,
      { courseId: course.id },
      context
    )
    expect(unrecordedPermissions).toBe(0)
    expect(content).not.toMatch(/permissions|Overwrites|Permissions/)
  })

  it('refuses another organization’s course (TEN-2)', async () => {
    const { organizationId, projectId, context } = setup()
    const course = seedCourse(organizationId, projectId, [])
    organizations.createOrganization(
      'other',
      { name: 'Other', isPersonal: false },
      testDb.db
    )
    await expect(
      dispatch(
        exportCourseAction,
        { courseId: course.id },
        { ...context, organizationId: 'other' }
      )
    ).rejects.toThrow(ActionRefusedError)
  })
})

describe('courses.import (PORT-9)', () => {
  it('drops what a hostile file must not grant, and reports how much', async () => {
    const { projectId, context } = setup()
    const result = await dispatch(
      importCourseAction,
      {
        projectId,
        content: file(
          [
            {
              name: 'Web',
              permissions: {
                students: {
                  allow: ['manage_channels', 'view_channel'],
                  deny: [],
                },
                everyone: { allow: ['manage_roles'], deny: ['view_channel'] },
              },
              channels: [
                {
                  name: 'staff',
                  adminsOnly: true,
                  permissions: {
                    students: { allow: ['view_channel'], deny: [] },
                    everyone: { allow: ['view_channel'], deny: [] },
                  },
                },
              ],
            },
          ],
          { droppedPermissions: 1 }
        ),
      },
      context
    )

    expect(result.notCarried.droppedPermissions).toBe(5)
    const [category] = result.course.categories
    expect(category?.permissions).toEqual({
      students: { allow: ['view_channel'], deny: [] },
      everyone: { allow: [], deny: ['view_channel'] },
    })
    expect(category?.channels[0]?.permissions).toEqual({})
  })

  it.each([
    [
      'an unknown permission',
      { students: { allow: ['fly'], deny: [] } },
      /does not know: “fly”/,
    ],
    [
      'an unknown subject',
      { moderators: { allow: [], deny: [] } },
      /moderators/,
    ],
  ])('refuses %s, writing nothing', async (_, permissions, reason) => {
    const { organizationId, projectId, context } = setup()
    const attempt = dispatch(
      importCourseAction,
      {
        projectId,
        content: file([{ name: 'Web', permissions, channels: [] }]),
      },
      context
    )
    await expect(attempt).rejects.toThrow(ActionInputError)
    await attempt.catch((error: ActionInputError) => {
      expect(JSON.stringify(error.issues)).toMatch(reason)
    })
    expect(courses.listCourses(organizationId, testDb.db)).toEqual([])
  })

  it('shortens an unknown permission name it repeats back', async () => {
    const { projectId, context } = setup()
    const attempt = dispatch(
      importCourseAction,
      {
        projectId,
        content: file([
          {
            name: 'Web',
            permissions: {
              students: { allow: ['x'.repeat(100_000)], deny: [] },
            },
            channels: [],
          },
        ]),
      },
      context
    )
    const error = (await attempt.catch(
      (caught: unknown) => caught
    )) as ActionInputError
    const issues = JSON.stringify(error.issues)
    expect(issues).toContain('x'.repeat(40) + '…')
    expect(issues.length).toBeLessThan(300)
  })

  it('never lets a comment or tag in the file reach process warnings', async () => {
    const { projectId, context } = setup()
    const warned = vi.spyOn(process, 'emitWarning').mockImplementation(() => {})
    await dispatch(
      importCourseAction,
      {
        projectId,
        content: file([]).replace(
          'kind: bloombot.course',
          'kind: !mine bloombot.course # a private note'
        ),
      },
      context
    )
    expect(warned).not.toHaveBeenCalled()
    warned.mockRestore()
  })

  it('says how many categories and channels would be visible to everyone', async () => {
    const { projectId, context } = setup()
    const hidden = { allow: [], deny: ['view_channel'] }
    const open = { allow: ['view_channel'], deny: [] }
    const channel = (name: string, extra: object = {}) => ({
      name,
      adminsOnly: false,
      ...extra,
    })
    const result = await dispatch(
      importCourseAction,
      {
        projectId,
        content: file([
          {
            // Open itself, and so is the channel that inherits it.
            name: 'Public',
            permissions: { students: open },
            channels: [
              channel('inherits'),
              channel('closed', { permissions: { everyone: hidden } }),
              channel('staff', { adminsOnly: true }),
            ],
          },
          {
            // Private by default: only the one without an everyone deny.
            name: 'Private',
            channels: [
              channel('usual'),
              channel('opened', {
                permissions: {
                  students: { allow: [], deny: ['send_messages'] },
                },
              }),
            ],
          },
        ]),
      },
      context
    )
    expect(result.openToEveryone).toBe(3)

    const closed = await dispatch(
      importCourseAction,
      { projectId, content: file([{ name: 'Web', channels: [] }]) },
      context
    )
    expect(closed.openToEveryone).toBeUndefined()
  })

  it('counts no open places for a course that uses no Discord', async () => {
    const { projectId, context } = setup()
    const result = await dispatch(
      importCourseAction,
      {
        projectId,
        content: file([
          {
            name: 'Web',
            permissions: { everyone: { allow: ['view_channel'], deny: [] } },
            channels: [],
          },
        ]).replace('  title: Web', '  title: Web\n  discordEnabled: false'),
      },
      context
    )
    expect(result.openToEveryone).toBeUndefined()
  })

  it('fills a record with no @everyone entry from its closed category', async () => {
    const { projectId, context } = setup()
    const access = { allow: ['view_channel', 'send_messages'], deny: [] }
    const hidden = { allow: [], deny: ['view_channel'] }
    const category = { everyone: hidden, admins: access, students: access }
    const channels = [
      {
        name: 'news',
        adminsOnly: false,
        permissions: { students: { allow: [], deny: ['send_messages'] } },
      },
      {
        name: 'quiet',
        adminsOnly: false,
        permissions: { students: { allow: [], deny: ['view_channel'] } },
      },
    ]
    const filled = [
      {
        everyone: hidden,
        admins: access,
        students: { allow: ['view_channel'], deny: ['send_messages'] },
      },
      {
        everyone: hidden,
        admins: access,
        students: { allow: [], deny: ['view_channel'] },
      },
    ]

    const imported = await dispatch(
      importCourseAction,
      {
        projectId,
        content: file([{ name: 'Web', permissions: category, channels }]),
      },
      context
    )
    expect(
      imported.course.categories[0]?.channels.map((c) => c.permissions)
    ).toEqual(filled)
    expect(imported.openToEveryone).toBeUndefined()

    const saved = await dispatch(
      saveCourseAction,
      {
        projectId,
        title: 'Another',
        enabled: false,
        categories: [{ name: 'Other', permissions: category, channels }],
      },
      context
    )
    expect(saved).toMatchObject({
      categories: [
        { channels: filled.map((permissions) => ({ permissions })) },
      ],
    })
  })

  it('imports a file from before permissions, recording none', async () => {
    const { projectId, context } = setup()
    const result = await dispatch(
      importCourseAction,
      {
        projectId,
        content: file([
          { name: 'Web', channels: [{ name: 'chat', adminsOnly: false }] },
        ]),
      },
      context
    )
    expect(result.course.categories[0]?.permissions).toBeNull()
    expect(result.course.categories[0]?.channels[0]?.permissions).toBeNull()
    expect(result.notCarried.droppedPermissions).toBeUndefined()
  })
})

describe('saves and copies (SRV-18)', () => {
  it('makes a new row’s permissions safe on courses.save, and refuses unknown names', async () => {
    const { projectId, context } = setup()
    const save = (allow: string[]) =>
      dispatch(
        saveCourseAction,
        {
          projectId,
          title: 'Web',
          enabled: false,
          categories: [
            {
              name: 'Web',
              channels: [
                {
                  name: 'chat',
                  adminsOnly: false,
                  permissions: { students: { allow, deny: [] } },
                },
              ],
            },
          ],
        },
        context
      )
    const saved = await save(['manage_webhooks', 'view_channel'])
    expect(saved).toMatchObject({
      categories: [
        {
          channels: [
            {
              permissions: {
                students: { allow: ['view_channel'], deny: [] },
                dropped: 1,
              },
            },
          ],
        },
      ],
    })
    await expect(save(['fly'])).rejects.toThrow(ActionInputError)
  })

  it('keeps views for everyone off a new admins-only row on courses.save', async () => {
    const { projectId, context } = setup()
    const view = { allow: ['view_channel'], deny: [] }
    const saved = await dispatch(
      saveCourseAction,
      {
        projectId,
        title: 'Web',
        enabled: false,
        categories: [
          {
            name: 'Web',
            channels: [
              {
                name: 'staff',
                adminsOnly: true,
                permissions: { everyone: view, students: view, admins: view },
              },
            ],
          },
        ],
      },
      context
    )
    expect(saved).toMatchObject({
      categories: [
        { channels: [{ permissions: { admins: view, dropped: 2 } }] },
      ],
    })
    expect(JSON.stringify(saved)).not.toContain('everyone')
  })

  it('copies them when a project is duplicated', async () => {
    const { organizationId, projectId, context } = setup()
    seedCourse(organizationId, projectId, [
      {
        name: 'Web',
        permissions: { students },
        channels: [
          { name: 'chat', adminsOnly: false, permissions: { members: 1 } },
        ],
      },
    ])
    await dispatch(
      duplicateProjectAction,
      { projectId, name: 'Spring' },
      context
    )
    const project = projects
      .listProjects(organizationId, testDb.db)
      .find((entry) => entry.name === 'Spring')!
    const [copy] = courses.listCourses(organizationId, testDb.db, {
      projectId: project.id,
    })
    const full = courses.getCourse(organizationId, copy!.id, testDb.db)!
    expect(full.categories[0]?.permissions).toEqual({ students })
    expect(full.categories[0]?.channels[0]?.permissions).toEqual({ members: 1 })
  })
})
