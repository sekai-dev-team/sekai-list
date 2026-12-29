import test from 'node:test'
import assert from 'node:assert/strict'
import { createSeedData } from '../src/seed.ts'
import { apply, FILTER_ALL, FILTER_OPEN, isCompletedStateType, isOpenStateType } from '../src/domain.ts'
import {
  assignLabelIds,
  depsWouldCycle,
  matchesFilter,
  parentWouldCycle,
  quadOf,
  removeSavedView,
  tagsOf,
  type WorkspaceData,
} from '../src/model.ts'

function ids(data: WorkspaceData, filter: { tab: string; ids: number[] }): string[] {
  return data.board.issues
    .filter((issue) => matchesFilter(issue, filter, data.labels, true))
    .map((issue) => issue.id)
}

test('seed keeps collaborative and personal task sets and catalogs separate', () => {
  const studio = createSeedData('studio', 'ada')
  const personal = createSeedData('personal', 'ada')
  assert.deepEqual(
    studio.board.issues.map((issue) => issue.id),
    ['1', '2', '3', '5', '6', '10', '11', '13', '14', '15'],
  )
  assert.deepEqual(
    personal.board.issues.map((issue) => issue.id),
    ['4', '7', '8', '9', '12', '16', '17'],
  )
  assert.equal(studio.board.team, 'sekai list 研发')
  assert.equal(personal.board.team, '个人待办')
  assert.deepEqual(studio.board.humans, ['me', 'teammate'])
  assert.deepEqual(personal.board.humans, ['me'])
  assert.equal(personal.board.agents.length, 0)
  assert.ok(!studio.labels.some((label) => label.id === 4))
  assert.equal(studio.labels.find((label) => label.id === 3)?.name, '官网')
  assert.ok(!personal.labels.some((label) => label.id === 1))
  assert.ok(!personal.labels.some((label) => label.id === 2))
  // Issue labels are encoded as string IDs so they can be passed straight to apply().
  assert.ok(studio.board.issues.every((issue) => issue.labels.every((id) => typeof id === 'string')))
})

test('row tags put custom labels before single-choice groups and keep project first', () => {
  const studio = createSeedData('studio', 'ada')
  const first = studio.board.issues.find((issue) => issue.id === '1')
  assert.ok(first)
  assert.deepEqual(tagsOf(first, studio.labels), [1, 6, -3, -1, -5])
})

test('member filters take the union inside one group and intersect across groups', () => {
  const studio = createSeedData('studio', 'ada')
  // Teammate owns 1, 3 and 14; only 1 is also delegated to Cyrus.
  assert.deepEqual(ids(studio, { tab: FILTER_OPEN, ids: [-22, -24] }), ['1'])
  // The same owner group is a union: either me or Teammate.
  assert.deepEqual(ids(studio, { tab: FILTER_OPEN, ids: [-21, -22] }), ['1', '2', '3', '5', '14', '15'])
  // Selecting two labels from different groups intersects them.
  assert.deepEqual(ids(studio, { tab: FILTER_OPEN, ids: [-1, -3] }), ['1', '2'])
  assert.deepEqual(ids(studio, { tab: FILTER_OPEN, ids: [6] }), ['1', '3'])
  // The pocket represents tasks without a project label.
  assert.deepEqual(ids(createSeedData('studio', 'ada'), { tab: FILTER_OPEN, ids: [0] }), [])
})

test('filter status uses exact state IDs and only counts completed as completed', () => {
  const studio = createSeedData('studio', 'ada')
  assert.equal(ids(studio, { tab: FILTER_OPEN, ids: [] }).length, 7)
  assert.equal(ids(studio, { tab: 'seed-done', ids: [] }).length, 3)
  assert.equal(ids(studio, { tab: FILTER_ALL, ids: [] }).length, 10)
  assert.deepEqual(ids(studio, { tab: 'seed-done', ids: [-1] }), ['10', '13'])

  const withClosed = apply(
    apply(studio.board, { type: 'status', id: '3', status: 'seed-canceled', at: '2026-01-01' }),
    { type: 'status', id: '5', status: 'seed-duplicate', at: '2026-01-02' },
  )
  const changed: WorkspaceData = { ...studio, board: withClosed }
  assert.equal(ids(changed, { tab: FILTER_OPEN, ids: [] }).length, 5)
  assert.equal(ids(changed, { tab: 'seed-done', ids: [] }).length, 3)
  assert.equal(ids(changed, { tab: 'seed-canceled', ids: [] }).length, 1)
  assert.equal(ids(changed, { tab: 'seed-duplicate', ids: [] }).length, 1)
  const canceled = withClosed.issues.find((issue) => issue.id === '3')!
  assert.equal(isCompletedStateType(canceled.stateType), false)
  assert.equal(isOpenStateType(canceled.stateType), false)
})

test('quadrant membership is derived from importance and urgency labels', () => {
  const studio = createSeedData('studio', 'ada')
  const personal = createSeedData('personal', 'ada')
  const q = (data: WorkspaceData, id: string): number => {
    const issue = data.board.issues.find((item) => item.id === id)
    assert.ok(issue)
    return quadOf(issue, data.labels)
  }
  assert.equal(q(studio, '1'), 1)
  assert.equal(q(studio, '3'), 2)
  assert.equal(q(personal, '4'), 3)
  assert.equal(q(personal, '8'), 4)
  assert.equal(q(studio, '6'), 2)
})

test('label assignment replaces single-choice groups, toggles custom labels and clears projects', () => {
  const studio = createSeedData('studio', 'ada')
  const labels = studio.labels
  assert.deepEqual(assignLabelIds([1, -1, -3, -5, 6], 2, labels), [-1, -3, -5, 6, 2])
  assert.deepEqual(assignLabelIds([1, -1], -1, labels), [1])
  assert.deepEqual(assignLabelIds([1, 6], 6, labels), [1])
  assert.deepEqual(assignLabelIds([1, 6], 0, labels), [6])
  assert.deepEqual(assignLabelIds([], 0, labels), [])
})

test('only saved filter views can be removed, and removing one clears its order and home entry', () => {
  const studio = createSeedData('studio', 'ada')
  studio.filters = [{ id: 100, name: '重要', tab: FILTER_OPEN, ids: [-1] }]
  studio.order = [0, 1, 2, 3, 100]
  studio.home = 100
  assert.equal(removeSavedView(studio, 0), undefined)
  assert.deepEqual(studio.order, [0, 1, 2, 3, 100])
  assert.equal(studio.home, 100)
  const removed = removeSavedView(studio, 100)
  assert.equal(removed?.name, '重要')
  assert.deepEqual(studio.filters, [])
  assert.deepEqual(studio.order, [0, 1, 2, 3])
  assert.equal(studio.home, 0)
})

test('cycle helpers respect parent and dependency graphs separately', () => {
  const studio = createSeedData('studio', 'ada')
  const board = studio.board
  // 14 -> 15 -> 1.
  assert.equal(parentWouldCycle(board, '1', '14'), true)
  assert.equal(parentWouldCycle(board, '1', '2'), false)
  assert.equal(parentWouldCycle(board, '1', '1'), true)
  // 5 depends on 1, so 1 depending on 5 would close a dependency loop.
  assert.equal(depsWouldCycle(board, '1', '5'), true)
  // 13 is a child of 1, but depends on nothing: a dependency is a separate graph.
  assert.equal(depsWouldCycle(board, '1', '13'), false)
  assert.equal(depsWouldCycle(board, '5', '1'), false)
})
