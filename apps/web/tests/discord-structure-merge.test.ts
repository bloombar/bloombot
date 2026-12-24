/** SRV-14/WEB-84: merging what a Discord sync found into the editor's list. */

import { describe, expect, it } from 'vitest'

import { mergeDiscordStructure } from '../src/pages/discord-structure-merge.js'

const channel = (key: string, name: string, adminsOnly = false) => ({
  key,
  name,
  adminsOnly,
})
const category = (
  key: string,
  name: string,
  channels: ReturnType<typeof channel>[] = []
) => ({ key, name, channels })
const found = (name: string, ...channels: string[]) => ({
  name,
  channels: channels.map((entry) => ({ name: entry, adminsOnly: false })),
})

let next = 0
const newKey = () => `new-${++next}`
const names = (categories: { name: string; channels: { name: string }[] }[]) =>
  categories.map((c) => [c.name, c.channels.map((ch) => ch.name)])

describe('mergeDiscordStructure', () => {
  it('adds new categories and channels, keeping every existing row', () => {
    const current = [category('a', 'Week 1', [channel('b', 'General Chat')])]
    const merged = mergeDiscordStructure(
      current,
      current,
      [found('week1', 'general-chat', 'office'), found('Week 2', 'reading')],
      newKey
    )
    expect(names(merged.categories)).toEqual([
      ['Week 1', ['General Chat', 'office']],
      ['Week 2', ['reading']],
    ])
    expect(merged).toMatchObject({ addedCategories: 1, addedChannels: 2 })
    expect(merged.categories[0]!.channels[0]).toBe(current[0]!.channels[0])
  })

  it('keeps edits made since asking, without listing anything twice', () => {
    const asked = [category('a', 'Week 1')]
    const current = [
      // Renamed meanwhile, and a channel typed by hand.
      category('a', 'Week one', [channel('c', 'Office')]),
      category('d', 'week 2', [channel('e', 'reading')]),
    ]
    const merged = mergeDiscordStructure(
      current,
      asked,
      [found('Week 1', 'office', 'labs'), found('Week 2', 'reading')],
      newKey
    )
    expect(names(merged.categories)).toEqual([
      ['Week one', ['Office', 'labs']],
      ['week 2', ['reading']],
    ])
    expect(merged).toMatchObject({ addedCategories: 0, addedChannels: 1 })
  })

  it('follows a row by name after a save gave it a new key', () => {
    const merged = mergeDiscordStructure(
      [category('new-key', 'Week 1')],
      [category('old-key', 'Week 1')],
      [found('Week 1', 'labs')],
      newKey
    )
    expect(names(merged.categories)).toEqual([['Week 1', ['labs']]])
  })

  it('does not bring back a category removed since asking', () => {
    const merged = mergeDiscordStructure(
      [],
      [category('a', 'Week 1')],
      [found('Week 1', 'labs')],
      newKey
    )
    expect(merged.categories).toEqual([])
    expect(merged.addedChannels).toBe(0)
    expect(merged.skipped).toBe(true)
  })
})
