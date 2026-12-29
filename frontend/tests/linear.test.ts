import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildLinearRuntime,
  mapLinearWorkspace,
  tagFields,
  addRuntimeLabel,
  type LinearRuntime,
} from '../src/linear-map.ts'
import type {
  LinearComment,
  LinearIssue,
  LinearLabel,
  LinearState,
  LinearTeam,
  LinearUser,
  LinearViewer,
} from '../src/linear-api.ts'
import { FILTER_OPEN } from '../src/domain.ts'
import {
  matchesFilter,
  assignLabelIds,
  labelGroupInfos,
  labelGroupOptionLabel,
  quadOf,
} from '../src/model.ts'

const viewer: LinearViewer = {
  id: 'user-me',
  name: 'Ada',
  email: 'ada@example.test',
  workspace_id: 'workspace-1',
}
const team: LinearTeam = { id: 'team-1', key: 'DEMO', name: 'Linear 测试团队' }
const users: LinearUser[] = [
  {
    id: 'user-me',
    name: 'Ada',
    email: 'ada@example.test',
    active: true,
    guest: false,
    is_me: true,
    is_assignable: true,
    supports_agent_sessions: false,
    app: false,
  },
  {
    id: 'user-agent',
    name: 'Cyrus',
    email: null,
    active: true,
    guest: false,
    is_me: false,
    is_assignable: true,
    supports_agent_sessions: true,
    app: false,
  },
  {
    id: 'user-app',
    name: 'Linear',
    email: null,
    active: true,
    guest: false,
    is_me: false,
    is_assignable: false,
    supports_agent_sessions: false,
    app: true,
  },
]
const states: LinearState[] = [
  { id: 'state-todo', name: 'Todo', type: 'unstarted' },
  { id: 'state-doing', name: 'In Progress', type: 'started' },
  { id: 'state-done', name: 'Done', type: 'completed' },
]
const labels: LinearLabel[] = [
  { id: 'label-bug', name: 'Bug', color: '#eb5757' },
  { id: 'label-ops', name: 'Ops', color: null },
]
const issues: LinearIssue[] = [
  {
    id: 'issue-1',
    identifier: 'DEMO-1',
    title: '真实任务',
    description: '来自 Linear 的详情',
    state_id: 'state-doing',
    state_name: 'In Progress',
    state_type: 'started',
    team_id: 'team-1',
    assignee_id: 'user-me',
    delegate_id: 'user-agent',
    parent_id: null,
    project_id: null,
    priority: 0,
    due_date: '2026-12-31',
    created_at: '2026-12-18T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
    url: null,
    labels: [labels[0]],
    started_at: '2026-12-18T00:00:00.000Z',
    completed_at: null,
    sort_order: -10,
    blocked_by_ids: ['issue-blocker'],
  },
  {
    id: 'issue-2',
    identifier: 'DEMO-2',
    title: '子任务',
    description: null,
    state_id: 'state-done',
    state_name: 'Done',
    state_type: 'completed',
    team_id: 'team-1',
    assignee_id: 'user-me',
    delegate_id: null,
    parent_id: 'issue-1',
    project_id: null,
    priority: 0,
    due_date: null,
    created_at: null,
    updated_at: null,
    url: null,
    labels: [labels[1]],
    started_at: null,
    completed_at: '2026-12-19T00:00:00.000Z',
    sort_order: 10,
    blocked_by_ids: [],
  },
]
const comments: LinearComment[] = [
  {
    id: 'comment-1',
    body: '真实评论',
    issue_id: 'issue-1',
    user_id: 'user-me',
    user_name: 'Ada',
    created_at: '2026-12-19T01:00:00.000Z',
    updated_at: null,
  },
]

function runtime(): LinearRuntime {
  return buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels,
    issues,
  })
}

test('maps Linear issues, states, labels, authors and exact workflow IDs', () => {
  const ctx = runtime()
  const commentsByIssue = new Map([['issue-1', comments]])
  const data = mapLinearWorkspace(ctx, issues, commentsByIssue)
  const first = data.board.issues.find((issue) => issue.id === 'issue-1')!
  const second = data.board.issues.find((issue) => issue.id === 'issue-2')!

  assert.equal(data.board.team, 'Linear 测试团队')
  assert.equal(data.board.workspace, 'team-1')
  assert.equal(first.identifier, 'DEMO-1')
  assert.equal(first.status, 'state-doing')
  assert.equal(first.assignee, 'me')
  assert.equal(first.delegate, 'user-agent')
  assert.equal(first.started, '2026-12-18')
  assert.deepEqual(first.deps, ['issue-blocker'])
  assert.equal(first.details, '来自 Linear 的详情')
  assert.equal(first.comments[0].author, 'me')
  assert.equal(first.comments[0].text, '真实评论')
  assert.equal(second.status, 'state-done')
  assert.equal(second.parent, 'issue-1')
  assert.equal(second.finished, '2026-12-19')
  assert.equal(second.details, '')
  assert.equal(data.labels.filter((def) => def.group === 'custom').length, 2)
  assert.deepEqual(data.categories, [])
  assert.equal('start' in first, false)
  assert.ok(first.labels.every((label) => data.labels.some((item) => String(item.id) === label)))
  assert.equal(ctx.users.length, 3)
  assert.ok(ctx.memberByWho.get('user-agent')! <= -21)
  assert.equal(ctx.memberByWho.get('user-agent'), ctx.memberByWho.get('user-agent'))
  assert.equal(data.board.agents.includes('user-agent'), true)
  assert.equal(data.board.humans.includes('me'), true)
  assert.equal(
    data.members?.some((member) => member.app),
    true,
  )
})

test('maps workflow state types and keeps deterministic IDs', () => {
  const first = runtime()
  const second = runtime()
  assert.deepEqual(
    first.labelDefs.map((label) => [label.id, label.remoteId]),
    second.labelDefs.map((label) => [label.id, label.remoteId]),
  )
  assert.deepEqual(
    first.members.map((member) => [member.id, member.who]),
    second.members.map((member) => [member.id, member.who]),
  )
})

test('maps orphaned Linear parent references to null', () => {
  const ctx = runtime()
  const orphan: LinearIssue = {
    ...issues[0],
    id: 'issue-orphan',
    identifier: 'DEMO-3',
    parent_id: 'deleted-parent',
    sort_order: 20,
    blocked_by_ids: [],
    labels: [],
  }
  const data = mapLinearWorkspace(ctx, [...issues, orphan], new Map())
  const mapped = data.board.issues.find((issue) => issue.id === 'issue-orphan')!
  assert.equal(mapped.parent, null)
})

test('member label filters apply to mapped Linear members', () => {
  const ctx = runtime()
  const data = mapLinearWorkspace(ctx, issues, new Map())
  const ownerLabel = data.members!.find((member) => member.who === 'me')!
  const issue = data.board.issues.find((item) => item.id === 'issue-1')!
  assert.equal(
    matchesFilter(issue, { tab: FILTER_OPEN, ids: [ownerLabel.id] }, data.labels, true, data.members),
    true,
  )
  assert.equal(
    matchesFilter(issue, { tab: 'state-done', ids: [] }, data.labels, true, data.members),
    false,
  )
})

test('projects and priorities write only the changed Linear fields', () => {
  const projects = [
    { id: 'p1', name: 'Alpha', color: null },
    { id: 'p2', name: 'Beta', color: null },
  ]
  const ctx = buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels,
    issues,
    projects,
  })
  const data = mapLinearWorkspace(ctx, [{ ...issues[0], project_id: 'p1', priority: 1 }], new Map())
  const issue = data.board.issues[0]
  const ids = issue.labels.map(Number)
  const defs = data.labels
  const change = (name: string) => assignLabelIds(ids, defs.find((d) => d.name === name)!.id, defs)
  assert.deepEqual(tagFields(defs, change('Beta'), ids), { project_id: 'p2' })
  assert.deepEqual(tagFields(defs, change('Alpha'), ids), { project_id: null })
  assert.deepEqual(tagFields(defs, change('无优先级'), ids), { priority: 0 })
  assert.deepEqual(tagFields(defs, change('高优先级'), ids), { priority: 2 })
  assert.deepEqual(tagFields(defs, ids), { priority: 1, project_id: 'p1', label_ids: ['label-bug'] })
  assert.equal(quadOf(issue, defs), 0)
  addRuntimeLabel(ctx, { id: 'q1', name: '重要', color: null })
  addRuntimeLabel(ctx, { id: 'q2', name: '紧急', color: null })
  const tagged = [...ids, -1, -3]
  assert.deepEqual(tagFields(defs, tagged, ids), { label_ids: ['label-bug', 'q1', 'q2'] })
  assert.equal(quadOf({ ...issue, labels: tagged.map(String) }, defs), 1)
})

test('same-type workflow states are separately filterable and canceled is closed', () => {
  const other = { ...issues[0], state_id: 'review', state_type: 'started' }
  const data = mapLinearWorkspace(runtime(), [other], new Map())
  const issue = data.board.issues[0]
  const check = (tab: string) => matchesFilter(issue, { tab, ids: [] }, data.labels, true)
  assert.equal(check('state-doing'), false)
  assert.equal(check('review'), true)
  issue.stateType = 'canceled'
  assert.equal(check(FILTER_OPEN), false)
})

test('maps Linear label groups and hides archived labels from catalogs and issues', () => {
  const groupedLabels: LinearLabel[] = [
    {
      id: 'group-type',
      name: 'Type',
      color: '#111111',
      team_id: null,
      is_group: true,
      group_type: 'singleSelect',
    },
    {
      id: 'label-bug',
      name: 'Bug',
      color: '#eb5757',
      team_id: null,
      parent_id: 'group-type',
    },
    {
      id: 'label-feature',
      name: 'Feature',
      color: '#4ea7fc',
      team_id: null,
      parent_id: 'group-type',
    },
    {
      id: 'label-old',
      name: 'Old',
      color: null,
      team_id: null,
      archived_at: '2026-12-19T00:00:00.000Z',
    },
  ]
  const issueWithArchived: LinearIssue = {
    ...issues[0],
    labels: [groupedLabels[0], groupedLabels[1], groupedLabels[3]],
  }
  const ctx = buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels: groupedLabels,
    issues: [issueWithArchived],
  })
  const data = mapLinearWorkspace(ctx, [issueWithArchived], new Map())
  assert.deepEqual(data.categories, [
    {
      remoteId: 'group-type',
      name: 'Type',
      color: '#111111',
      teamId: null,
      groupType: 'singleSelect',
    },
  ])
  const defs = data.labels.filter((def) => def.group === 'custom')
  const bug = defs.find((def) => def.name === 'Bug')!
  const feature = defs.find((def) => def.name === 'Feature')!
  assert.equal(bug.categoryId, 'group-type')
  assert.equal(bug.categoryExclusive, true)
  assert.equal(feature.categoryId, 'group-type')
  assert.equal(
    defs.some((def) => def.name === 'Old'),
    false,
  )
  const mapped = data.board.issues[0]
  assert.deepEqual(mapped.labels, [String(bug.id)])
  assert.deepEqual(assignLabelIds([bug.id], feature.id, data.labels), [feature.id])
  assert.deepEqual(assignLabelIds([feature.id], feature.id, data.labels), [])
})

test('unified label groups expose built-in modes, Linear groups and uncategorized labels', () => {
  const groupLabels: LinearLabel[] = [
    {
      id: 'group-type',
      name: '类型',
      color: null,
      team_id: null,
      is_group: true,
      group_type: 'singleSelect',
    },
    {
      id: 'label-type-bug',
      name: 'Type Bug',
      color: null,
      team_id: null,
      parent_id: 'group-type',
    },
    {
      id: 'group-scene',
      name: '场景',
      color: null,
      team_id: 'team-1',
      is_group: true,
      group_type: 'multiSelect',
    },
    {
      id: 'label-scene-phone',
      name: '电话',
      color: null,
      team_id: 'team-1',
      parent_id: 'group-scene',
    },
    {
      id: 'group-legacy',
      name: '旧组',
      color: null,
      team_id: null,
      is_group: true,
    },
    {
      id: 'label-legacy-a',
      name: '旧组 A',
      color: null,
      team_id: null,
      parent_id: 'group-legacy',
    },
  ]
  const ctx = buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels: groupLabels,
    issues: [],
  })
  const data = mapLinearWorkspace(ctx, [], new Map())
  const groups = new Map(labelGroupInfos(data).map((group) => [group.id, group]))
  for (const id of ['project', 'priority', 'importance', 'urgency', 'owner', 'agent']) {
    assert.equal(groups.get(id)?.groupType, 'singleSelect')
    assert.equal(groups.get(id)?.builtin, true)
  }
  assert.equal(groups.get('project')?.creatable, true)
  assert.equal(groups.get('priority')?.creatable, false)
  assert.equal(groups.get('custom')?.groupType, 'multiSelect')
  assert.equal(groups.get('custom')?.creatable, true)
  assert.match(labelGroupOptionLabel(groups.get('priority')!), /Linear 固定值/)
  assert.match(labelGroupOptionLabel(groups.get('custom')!), /未分类 · 可多选/)
  assert.match(labelGroupOptionLabel(groups.get('project')!), /项目 · 互斥/)
  assert.equal(groups.get('group-type')?.groupType, 'singleSelect')
  assert.equal(groups.get('group-type')?.teamId, null)
  assert.equal(groups.get('group-type')?.creatable, true)
  assert.equal(groups.get('group-scene')?.groupType, 'multiSelect')
  assert.equal(groups.get('group-scene')?.teamId, 'team-1')
  assert.equal(groups.get('group-legacy')?.groupType, 'singleSelect')
  assert.equal(groups.get('label-type-bug'), undefined)
  assert.equal(data.labels.find((label) => label.name === 'Type Bug')?.categoryExclusive, true)
  assert.equal(data.labels.find((label) => label.name === '电话')?.categoryExclusive, false)
  assert.equal(data.labels.find((label) => label.name === '旧组 A')?.categoryExclusive, true)
})

test('multi-select label groups keep several labels on one issue', () => {
  const multi: LinearLabel[] = [
    {
      id: 'group-scene',
      name: '场景',
      color: null,
      team_id: null,
      is_group: true,
      group_type: 'multiSelect',
    },
    { id: 'label-phone', name: '电话', color: null, team_id: null, parent_id: 'group-scene' },
    { id: 'label-chat', name: '聊天', color: null, team_id: null, parent_id: 'group-scene' },
  ]
  const ctx = buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels: multi,
    issues: [],
  })
  const phone = ctx.labelDefs.find((def) => def.name === '电话')!
  const chat = ctx.labelDefs.find((def) => def.name === '聊天')!
  assert.equal(phone.categoryExclusive, false)
  assert.deepEqual(assignLabelIds([phone.id], chat.id, ctx.labelDefs), [phone.id, chat.id])
})
