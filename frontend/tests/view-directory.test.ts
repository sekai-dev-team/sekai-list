import test from 'node:test'
import assert from 'node:assert/strict'
import { createSeedData } from '../src/seed.ts'
import { removeSavedView, validFavorites } from '../src/model.ts'

test('workspace favorites ignore missing, built-in and duplicate IDs and stay bounded', () => {
  const data = createSeedData('personal')
  data.filters = [4, 5, 6].map((id) => ({ id, name: String(id), tab: 'seed-todo', ids: [] }))
  assert.deepEqual(validFavorites(data), [])
  assert.deepEqual(validFavorites(data, [0, 9, 5, 5, 4, 6]), [5, 4])
  assert.deepEqual(validFavorites(createSeedData('studio'), [5, 4]), [])
})

test('deleting a pinned home view releases its slot and restores the list', () => {
  const data = createSeedData('personal')
  data.filters = [4, 5].map((id) => ({ id, name: String(id), tab: 'seed-todo', ids: [] }))
  data.order.push(4, 5)
  data.home = 5
  data.favorites = [4, 5]
  removeSavedView(data, 5)
  assert.deepEqual(data.favorites, [4])
  assert.equal(data.home, 0)
  assert.deepEqual(data.order, [0, 1, 2, 3, 4])
})

import { mobileSlots, replaceMobileSlot } from '../src/model.ts'

test('phone defaults and legacy favorites migrate independently of desktop order', () => {
  const data = createSeedData('personal')
  assert.deepEqual(mobileSlots(data), [0, 1, 2])
  data.order = [5, 3, 1, 2, 4, 0]
  data.favorites = [4, 5]
  assert.deepEqual(mobileSlots(data), [0, 5, 4])
  replaceMobileSlot(data, 0, 4)
  assert.deepEqual(mobileSlots(data), [4, 5, 0])
  replaceMobileSlot(data, 1, 3)
  assert.deepEqual(mobileSlots(data), [4, 3, 0])
  assert.deepEqual(data.favorites, [4, 5])
})

test('phone repairs duplicates and deleted slots without shifting surviving items', () => {
  const data = createSeedData('personal')
  data.filters = [{ id: 4, name: 'saved', tab: 'seed-todo', ids: [] }]
  data.order.push(4)
  data.mobileViews = [4, 4, 0]
  assert.deepEqual(mobileSlots(data), [4, 1, 0])
  replaceMobileSlot(data, 1, 3)
  removeSavedView(data, 4)
  assert.deepEqual(data.mobileViews, [1, 3, 0])
  assert.deepEqual(mobileSlots(createSeedData('studio')), [0, 1, 2])
})

test('slot changes stay local to one account', () => {
  const a = createSeedData('personal', 'ada'),
    b = createSeedData('personal', 'bob')
  const before = [...mobileSlots(b)]
  replaceMobileSlot(a, 0, before[1])
  assert.deepEqual(mobileSlots(b), before)
  assert.notDeepEqual(mobileSlots(a), before)
})
