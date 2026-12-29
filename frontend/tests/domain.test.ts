import test from 'node:test'
import assert from 'node:assert/strict'
import {
  apply,
  defaultStateFor,
  isClosedStateType,
  isCompletedStateType,
  isOpenStateType,
  orderedStates,
  replaceIssueKeepingOrder,
  stateForAction,
  stateMarkColor,
  stateTextColor,
  swipeStates,
} from '../src/domain.ts'
import type { Board, Issue, WorkflowState } from '../src/domain.ts'

const STATES: WorkflowState[] = [
  { id: 'state-done', name: 'Done', type: 'completed', color: '#6e70d7' },
  { id: 'state-canceled', name: 'Canceled', type: 'canceled', color: '#9aa0a6' },
  { id: 'state-progress', name: 'In Progress', type: 'started', color: '#e2a11e' },
  { id: 'state-backlog', name: 'Backlog', type: 'backlog', color: '#bec2c8' },
  { id: 'state-todo', name: 'Todo', type: 'unstarted', color: '#aeb3c2' },
  { id: 'state-duplicate', name: 'Duplicate', type: 'duplicate', color: '#9aa0a6' },
]

function issue(id: string, overrides: Partial<Issue> = {}): Issue {
  return {
    id,
    identifier: `#${800 + Number(id)}`,
    title: `任务 ${id}`,
    details: '',
    status: 'state-todo',
    stateType: 'unstarted',
    labels: [],
    parent: null,
    deps: [],
    assignee: null,
    delegate: null,
    due: null,
    started: null,
    finished: null,
    comments: [],
    ...overrides,
  }
}

function board(issues: Issue[], humans = ['me', 'teammate'], agents = ['cyrus']): Board {
  return {
    account: 'ada',
    workspace: 'studio',
    team: '测试团队',
    me: 'me',
    humans,
    agents,
    states: STATES.map((state) => ({ ...state })),
    issues,
  }
}

function at(b: Board, id: string): Issue {
  const found = b.issues.find((item) => item.id === id)
  assert.ok(found, `missing issue ${id}`)
  return found
}

test('create trims, deduplicates and puts the issue first without mutating the input', () => {
  const initial = board([])
  const created = issue('1', { title: '  新任务  ', labels: ['1', '1'], deps: [] })
  const next = apply(initial, { type: 'create', issue: created })
  assert.equal(next.issues.length, 1)
  assert.equal(next.issues[0].title, '新任务')
  assert.deepEqual(next.issues[0].labels, ['1'])
  assert.equal(initial.issues.length, 0)
  assert.equal(created.title, '  新任务  ')

  const next2 = apply(next, { type: 'create', issue: issue('2') })
  assert.deepEqual(
    next2.issues.map((item) => item.id),
    ['2', '1'],
  )
  assert.throws(() => apply(next2, { type: 'create', issue: issue('1') }), /任务 ID 已存在/)
  assert.throws(
    () => apply(next2, { type: 'create', issue: issue('3', { title: '  ' }) }),
    /请填写任务标题/,
  )
})

test('create and edit reject unknown relations and unknown workflow states', () => {
  const b = board([issue('1')])
  assert.throws(
    () => apply(b, { type: 'create', issue: issue('2', { parent: '404' }) }),
    /关联任务不在当前工作区/,
  )
  assert.throws(
    () => apply(b, { type: 'edit', id: '1', patch: { deps: ['404'] } }),
    /关联任务不在当前工作区/,
  )
  assert.throws(
    () => apply(b, { type: 'create', issue: issue('3', { status: 'state-missing' }) }),
    /任务状态不在当前团队/,
  )
  assert.throws(
    () => apply(b, { type: 'status', id: '1', status: 'state-missing', at: '2026-01-01' }),
    /任务状态不在当前团队/,
  )
  const dated = apply(b, {
    type: 'edit',
    id: '1',
    patch: { due: '2026-02-01' },
  })
  assert.equal(dated.issues[0].due, '2026-02-01')
})

test('parent and dependency edits each prevent cycles independently', () => {
  const b = board([
    issue('1'),
    issue('2', { parent: '1' }),
    issue('3', { parent: '2' }),
    issue('4', { deps: ['1'] }),
  ])
  assert.throws(() => apply(b, { type: 'edit', id: '1', patch: { parent: '1' } }), /父子关系不能成环/)
  assert.throws(() => apply(b, { type: 'edit', id: '1', patch: { parent: '3' } }), /父子关系不能成环/)
  assert.throws(() => apply(b, { type: 'edit', id: '1', patch: { deps: ['4'] } }), /前置依赖不能成环/)
  assert.throws(() => apply(b, { type: 'edit', id: '4', patch: { deps: ['4'] } }), /前置依赖不能成环/)

  // A dependency on one's own child is not a cycle: parent and deps are separate graphs.
  const allowed = apply(b, { type: 'edit', id: '1', patch: { deps: ['2'] } })
  assert.deepEqual(at(allowed, '1').deps, ['2'])
  // Changing the parent of 1 to a sibling branch is fine.
  const reparented = apply(b, { type: 'edit', id: '2', patch: { parent: null } })
  assert.equal(at(reparented, '2').parent, null)
})

test('status changes select exact state IDs and maintain actual timestamps', () => {
  let b = board([issue('1')])
  b = apply(b, { type: 'status', id: '1', status: 'state-progress', at: '2026-01-01' })
  assert.equal(at(b, '1').status, 'state-progress')
  assert.equal(at(b, '1').stateType, 'started')
  assert.equal(at(b, '1').started, '2026-01-01')
  assert.equal(at(b, '1').finished, null)

  b = apply(b, { type: 'status', id: '1', status: 'state-done', at: '2026-01-03' })
  assert.equal(at(b, '1').status, 'state-done')
  assert.equal(at(b, '1').stateType, 'completed')
  assert.equal(at(b, '1').started, '2026-01-01')
  assert.equal(at(b, '1').finished, '2026-01-03')

  b = apply(b, { type: 'status', id: '1', status: 'state-progress', at: '2026-01-04' })
  assert.equal(at(b, '1').status, 'state-progress')
  assert.equal(at(b, '1').started, '2026-01-01')
  assert.equal(at(b, '1').finished, null)

  b = apply(b, { type: 'status', id: '1', status: 'state-todo', at: '2026-01-05' })
  assert.equal(at(b, '1').status, 'state-todo')
  assert.equal(at(b, '1').stateType, 'unstarted')
  assert.equal(at(b, '1').started, null)
  assert.equal(at(b, '1').finished, null)

  const same = apply(b, { type: 'status', id: '1', status: 'state-todo', at: '2026-01-06' })
  assert.equal(same, b)
})

test('canceled and duplicate are closed but never completed', () => {
  let b = board([issue('1')])
  b = apply(b, { type: 'status', id: '1', status: 'state-progress', at: '2026-01-01' })
  b = apply(b, { type: 'status', id: '1', status: 'state-canceled', at: '2026-01-02' })
  assert.equal(at(b, '1').stateType, 'canceled')
  assert.equal(at(b, '1').started, '2026-01-01')
  assert.equal(at(b, '1').finished, '2026-01-02')
  assert.equal(isCompletedStateType(at(b, '1').stateType), false)
  assert.equal(isClosedStateType(at(b, '1').stateType), true)
  assert.equal(isOpenStateType(at(b, '1').stateType), false)

  b = apply(b, { type: 'status', id: '1', status: 'state-duplicate', at: '2026-01-03' })
  assert.equal(at(b, '1').stateType, 'duplicate')
  assert.equal(at(b, '1').finished, '2026-01-02')
  assert.equal(isCompletedStateType(at(b, '1').stateType), false)
})

test('state catalog helpers preserve exact names, colors and workflow order', () => {
  const b = board([])
  const ordered = orderedStates(b)
  assert.deepEqual(
    ordered.map((state) => state.id),
    ['state-backlog', 'state-todo', 'state-progress', 'state-done', 'state-canceled', 'state-duplicate'],
  )
  assert.deepEqual(
    ordered.map((state) => state.color),
    ['#bec2c8', '#aeb3c2', '#e2a11e', '#6e70d7', '#9aa0a6', '#9aa0a6'],
  )
  assert.deepEqual(
    ordered.map((state) => state.name),
    ['Backlog', 'Todo', 'In Progress', 'Done', 'Canceled', 'Duplicate'],
  )
  assert.equal(stateForAction(b, 'todo')?.id, 'state-todo')
  assert.equal(stateForAction(b, 'doing')?.id, 'state-progress')
  assert.equal(stateForAction(b, 'done')?.id, 'state-done')
  assert.equal(defaultStateFor(b)?.id, 'state-backlog')
  assert.deepEqual(
    swipeStates(b).map((state) => state.id),
    ['state-backlog', 'state-todo', 'state-progress', 'state-done'],
  )
})

test('default state prefers backlog, then triage and unstarted', () => {
  const states = board([]).states
  assert.equal(
    defaultStateFor({ states: states.filter((state) => state.type !== 'backlog') })?.id,
    'state-todo',
  )
  assert.equal(
    defaultStateFor({
      states: [
        ...states.filter((state) => state.type !== 'backlog'),
        { id: 'state-triage', name: 'Triage', type: 'triage', color: '#f2c94c' },
      ],
    })?.id,
    'state-triage',
  )
})

test('state colors keep labels and icons readable on light Linear colors', () => {
  assert.equal(stateTextColor('#e2e2e2'), '#1f2328')
  assert.equal(stateTextColor('#bec2c8'), '#1f2328')
  assert.equal(stateTextColor('#f2c94c'), '#1f2328')
  assert.equal(stateTextColor('#5e6ad2'), '#ffffff')
  assert.equal(stateTextColor('#cf5d50'), '#ffffff')
  assert.equal(stateMarkColor('#5e6ad2'), '#5e6ad2')
  assert.notEqual(stateMarkColor('#e2e2e2'), '#e2e2e2')
  assert.match(stateMarkColor('#e2e2e2'), /^#[0-9a-f]{6}$/)
})

test('assignment keeps delegation when the owner is replaced', () => {
  let b = board([issue('1')])
  b = apply(b, { type: 'delegate', id: '1', delegate: 'cyrus' })
  assert.equal(at(b, '1').assignee, 'me')
  assert.equal(at(b, '1').delegate, 'cyrus')

  b = apply(b, { type: 'assign', id: '1', assignee: 'teammate' })
  assert.equal(at(b, '1').assignee, 'teammate')
  assert.equal(at(b, '1').delegate, 'cyrus')

  const cleared = apply(b, { type: 'assign', id: '1', assignee: null })
  assert.equal(at(cleared, '1').assignee, null)
  assert.equal(at(cleared, '1').delegate, null)

  const undelegated = apply(b, { type: 'delegate', id: '1', delegate: null })
  assert.equal(at(undelegated, '1').assignee, 'teammate')
  assert.equal(at(undelegated, '1').delegate, null)

  assert.throws(() => apply(b, { type: 'assign', id: '1', assignee: 'nobody' }), /负责人不可用/)
  assert.throws(
    () => apply(b, { type: 'delegate', id: '1', delegate: 'teammate' }),
    /请检查负责人和 Agent/,
  )
  assert.throws(
    () => apply(board([issue('1')], ['me'], []), { type: 'delegate', id: '1', delegate: 'cyrus' }),
    /请检查负责人和 Agent/,
  )
})

test('remove only removes the selected issue and cleans direct relations', () => {
  const b = board([
    issue('1'),
    issue('2', { parent: '1' }),
    issue('3', { parent: '2' }),
    issue('4', { deps: ['1', '2'] }),
  ])
  const next = apply(b, { type: 'remove', id: '2' })
  assert.deepEqual(
    next.issues.map((item) => item.id),
    ['1', '3', '4'],
  )
  // Direct children lose the parent link; deeper parent links are preserved.
  assert.equal(at(next, '3').parent, null)
  assert.deepEqual(at(next, '4').deps, ['1'])
  assert.equal(
    next.issues.some((item) => item.id === '2'),
    false,
  )
})

test('manual order moves before or after an anchor', () => {
  const b = board([issue('1'), issue('2'), issue('3'), issue('4')])
  const before = apply(b, { type: 'move', id: '1', anchor: '3', after: false })
  assert.deepEqual(
    before.issues.map((item) => item.id),
    ['2', '1', '3', '4'],
  )
  const after = apply(b, { type: 'move', id: '1', anchor: '3', after: true })
  assert.deepEqual(
    after.issues.map((item) => item.id),
    ['2', '3', '1', '4'],
  )
  assert.equal(apply(b, { type: 'move', id: '1', anchor: '1', after: true }), b)
  assert.throws(
    () => apply(b, { type: 'move', id: '1', anchor: '404', after: true }),
    /排序目标已不存在/,
  )
})

test('comments are idempotent by id and only accept the workspace owner', () => {
  let b = board([issue('1')])
  const comment = { id: 'c1', author: 'me', text: '  第一行\n第二行  ', at: '2026-01-01T00:00:00.000Z' }
  b = apply(b, { type: 'comment', id: '1', comment })
  assert.equal(at(b, '1').comments.length, 1)
  assert.equal(at(b, '1').comments[0].text, '第一行\n第二行')

  const duplicate = apply(b, { type: 'comment', id: '1', comment })
  assert.equal(duplicate, b)
  assert.throws(
    () => apply(b, { type: 'comment', id: '1', comment: { ...comment, text: '被篡改' } }),
    /评论 ID 冲突/,
  )
  assert.throws(
    () => apply(b, { type: 'comment', id: '1', comment: { ...comment, id: 'c2', author: 'teammate' } }),
    /请检查评论内容和作者/,
  )
  assert.throws(
    () => apply(b, { type: 'comment', id: '1', comment: { ...comment, id: 'c3', text: '   ' } }),
    /请检查评论内容和作者/,
  )
})

test('apply is pure with respect to input arrays and nested objects', () => {
  const original = issue('1', { labels: ['1'], deps: [] })
  const b = board([original])
  const next = apply(b, { type: 'edit', id: '1', patch: { labels: ['1', '2'] } })
  assert.deepEqual(b.issues[0].labels, ['1'])
  assert.deepEqual(original.labels, ['1'])
  assert.deepEqual(next.issues[0].labels, ['1', '2'])

  // A failed edit must not mutate the source board either.
  assert.throws(() => apply(b, { type: 'edit', id: '1', patch: { deps: ['1'] } }), /前置依赖不能成环/)
  assert.deepEqual(b.issues[0].deps, [])
})

test('updating an issue keeps its row even when Linear assigns a new sortOrder', () => {
  const list = [
    issue('1', { sortOrder: 10 }),
    issue('2', { sortOrder: 20, status: 'state-progress', stateType: 'started' }),
    issue('3', { sortOrder: 30 }),
  ]
  const moved = issue('2', {
    sortOrder: 100,
    status: 'state-done',
    stateType: 'completed',
  })
  const next = replaceIssueKeepingOrder(list, moved)
  assert.deepEqual(
    next.map((item) => item.id),
    ['1', '2', '3'],
  )
  assert.equal(next[1].status, 'state-done')
  assert.equal(next[1].sortOrder, 100)
  assert.deepEqual(
    list.map((item) => item.id),
    ['1', '2', '3'],
  )
  assert.equal(list[1].status, 'state-progress')
})

test('a new issue is inserted without disturbing existing rows', () => {
  const list = [issue('1', { sortOrder: 10 }), issue('2', { sortOrder: 20 })]
  const inserted = replaceIssueKeepingOrder(list, issue('3', { sortOrder: 15 }))
  assert.deepEqual(
    inserted.map((item) => item.id),
    ['1', '3', '2'],
  )
  assert.deepEqual(
    list.map((item) => item.id),
    ['1', '2'],
  )
})

test('an unordered list keeps its visible order when a new issue is added', () => {
  const list = [issue('1', { sortOrder: 30 }), issue('2', { sortOrder: 10 })]
  const inserted = replaceIssueKeepingOrder(list, issue('3', { sortOrder: 20 }))
  assert.deepEqual(
    inserted.map((item) => item.id),
    ['3', '1', '2'],
  )
  const appended = replaceIssueKeepingOrder(list, issue('4', { sortOrder: null }))
  assert.deepEqual(
    appended.map((item) => item.id),
    ['1', '2', '4'],
  )
})
