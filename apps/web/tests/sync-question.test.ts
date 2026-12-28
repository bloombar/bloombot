/** WEB-89: which saves ask about syncing with Discord, and what they mention. */

import { describe, expect, it } from 'vitest'

import { syncQuestion, type SyncFacts } from '../src/pages/sync-question.js'

/** A row as loaded: its stored name is its name. */
const channel = (name: string, more: object = {}) => ({
  name,
  stored: { name },
  ...more,
})
const category = (name: string, ...channels: ReturnType<typeof channel>[]) => ({
  name,
  stored: { name },
  channels,
})
const SAVED = {
  discordEnabled: true,
  adminsRole: 'admins',
  studentsRole: 'students',
  categories: [
    category('Week 1', channel('General Chat'), channel('labs')),
    category('Week 2'),
  ],
}
const [week1, week2] = SAVED.categories as [
  (typeof SAVED.categories)[number],
  (typeof SAVED.categories)[number],
]
const [general, labs] = week1.channels as [
  ReturnType<typeof channel>,
  ReturnType<typeof channel>,
]

const FACTS: SyncFacts = {
  serverBefore: 'guild-1',
  serverAfter: 'guild-1',
  syncBlocked: false,
  waiting: {},
}
const PLAIN = { renamed: false, roleMoved: false }

const ask = (
  form: Partial<typeof SAVED>,
  facts: Partial<SyncFacts> = {},
  saved: Partial<typeof SAVED> = {}
) =>
  syncQuestion(
    { ...SAVED, ...saved },
    { ...SAVED, ...saved, ...form },
    { ...FACTS, ...facts }
  )
const channels = (...list: ReturnType<typeof channel>[]) => [
  { ...week1, channels: list },
  week2,
]

describe('syncQuestion', () => {
  it('does not ask when nothing changed', () => {
    expect(ask({})).toBeUndefined()
  })

  it('asks about a new category, and a new channel', () => {
    expect(
      ask({
        categories: [...SAVED.categories, { name: 'Week 3', channels: [] }],
      } as never)
    ).toEqual(PLAIN)
    expect(
      ask({
        categories: channels(general, labs, { name: 'office' } as never),
      })
    ).toEqual(PLAIN)
  })

  it('asks about renamed rows, and says so', () => {
    const renamed = { renamed: true, roleMoved: false }
    expect(
      ask({ categories: [week1, { ...week2, name: 'Week two' }] })
    ).toEqual(renamed)
    expect(
      ask({ categories: channels(general, { ...labs, name: 'studio' }) })
    ).toEqual(renamed)
  })

  it('matches a renamed row by its stored name, not its position', () => {
    // The first row is removed and a new one added after the second.
    expect(
      ask({ categories: channels(labs, { name: 'office' } as never) })
    ).toEqual(PLAIN)
  })

  it('compares names as a sync does', () => {
    expect(
      ask({
        adminsRole: ' Admins ',
        categories: [
          {
            ...week1,
            name: 'WEEK1',
            channels: [{ ...general, name: ' general-chat' }, labs],
          },
          week2,
        ],
      })
    ).toBeUndefined()
  })

  it('asks about a channel added under another or a renamed category', () => {
    expect(
      ask({
        categories: [week1, { ...week2, channels: [{ name: 'labs' }] }],
      } as never)
    ).toEqual(PLAIN)
    expect(ask({ categories: [{ ...week1, name: 'Unit 1' }, week2] })).toEqual({
      renamed: true,
      roleMoved: false,
    })
  })

  it('does not ask about removals, private channels or swapped names', () => {
    expect(ask({ categories: [week2] })).toBeUndefined()
    expect(
      ask({
        categories: channels(
          general,
          labs,
          channel('team-a', {
            stored: undefined,
            private: true,
          })
        ),
      })
    ).toBeUndefined()
    expect(
      ask({
        categories: channels(
          { ...general, name: 'labs' },
          { ...labs, name: 'General Chat' }
        ),
      })
    ).toBeUndefined()
  })

  it('does not ask about a row left blank, which the server refuses', () => {
    expect(
      ask({
        categories: [...SAVED.categories, { name: ' ', channels: [] }],
      } as never)
    ).toBeUndefined()
  })

  it('does not ask about rows a sync brought, until one is renamed', () => {
    const brought = {
      name: 'office',
      discordName: 'office',
      discordCategory: 'Week 1',
    }
    const added = {
      name: 'Week 3',
      discordName: 'Week 3',
      channels: [
        { name: 'talk', discordName: 'talk', discordCategory: 'Week 3' },
      ],
    }
    const form = (row: typeof brought, extra: typeof added) => ({
      categories: [...channels(general, labs, row as never), extra],
    })
    expect(ask(form(brought, added) as never)).toBeUndefined()
    const renamed = { renamed: true, roleMoved: false }
    expect(ask(form({ ...brought, name: 'desk' }, added) as never)).toEqual(
      renamed
    )
    expect(
      ask(form(brought, { ...added, name: 'Week three' }) as never)
    ).toEqual(renamed)
  })

  it('asks about a changed role, not a cleared one', () => {
    expect(ask({ studentsRole: 'cohort' })).toEqual({
      renamed: false,
      roleMoved: true,
    })
    expect(ask({ studentsRole: '  ' })).toBeUndefined()
  })

  it('says access moves only where there was, or is waiting, an old role', () => {
    const none = { adminsRole: '' }
    expect(ask({ adminsRole: 'staff' }, {}, none)).toEqual(PLAIN)
    expect(
      ask({ adminsRole: 'staff' }, { waiting: { admins: ['tas'] } }, none)
    ).toEqual({ renamed: false, roleMoved: true })
  })

  it('says no access moves where no category keeps its saved name', () => {
    const staff = { adminsRole: 'staff' }
    expect(
      ask({ ...staff, categories: [{ ...week2, name: 'Unit 2' }] })
    ).toEqual({ renamed: true, roleMoved: false })
    expect(ask({ ...staff, categories: [] })).toEqual(PLAIN)
    // A new category is not one the old role has access to.
    expect(
      ask({ ...staff, categories: [{ name: 'Unit 2', channels: [] }] } as never)
    ).toEqual(PLAIN)
    expect(
      ask({ ...staff, categories: [{ ...week2, name: 'week 2' }] })
    ).toEqual({ renamed: false, roleMoved: true })
  })

  it('does not ask on going back to the one name still waiting', () => {
    const waiting = { waiting: { students: ['Cohort'] } }
    expect(ask({ studentsRole: 'cohort' }, waiting)).toBeUndefined()
    // Nor mention it beside a change that is asked about.
    expect(
      ask(
        {
          studentsRole: 'cohort',
          categories: [...SAVED.categories, { name: 'Week 3', channels: [] }],
        } as never,
        waiting
      )
    ).toEqual(PLAIN)
  })

  it('asks on going back to a waiting name while another still waits', () => {
    expect(
      ask(
        { studentsRole: 'cohort' },
        { waiting: { students: ['cohort', 'class'] } }
      )
    ).toEqual({ renamed: false, roleMoved: true })
  })

  it('asks when Discord is turned on or the server changes, with a category', () => {
    expect(ask({}, {}, { discordEnabled: false })).toBeUndefined()
    const off = { ...SAVED, discordEnabled: false }
    expect(
      syncQuestion(off, SAVED, { ...FACTS, serverBefore: undefined })
    ).toEqual(PLAIN)
    expect(ask({}, { serverAfter: 'guild-2' })).toEqual(PLAIN)
    // Nothing of the course is on the new server, so no old name or role.
    expect(
      ask(
        { adminsRole: 'staff', categories: [{ ...week2, name: 'Unit 2' }] },
        { serverAfter: 'guild-2' }
      )
    ).toEqual(PLAIN)
    expect(ask({ categories: [] }, { serverAfter: 'guild-2' })).toBeUndefined()
  })

  it('does not ask when a sync could not run after the save', () => {
    const change = { studentsRole: 'cohort' }
    expect(ask({ ...change, discordEnabled: false })).toBeUndefined()
    expect(ask(change, { serverAfter: undefined })).toBeUndefined()
    expect(ask(change, { syncBlocked: true })).toBeUndefined()
  })
})
