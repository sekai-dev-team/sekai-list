import { isClosedStateType, type Board, type Comment, type Issue, type WorkflowState } from './domain.ts'
import { addDays, todayISO } from './dates.ts'
import type { LabelDef, WorkspaceData, WorkspaceId } from './model.ts'

interface TaskSpec {
  id: number
  title: string
  p: number
  state: string
  q: number
  type: number
  due: number | null
  started?: number | null
  details?: string
  parent?: number
  deps?: number[]
  extra?: number[]
  assignee?: 'me' | 'teammate'
  delegate?: 'cyrus'
}

/** Local test catalog. Real workspaces receive the exact states and colors from Linear. */
const SEED_STATES: WorkflowState[] = [
  { id: 'seed-triage', name: 'Triage', type: 'triage', color: '#f2994a' },
  { id: 'seed-backlog', name: 'Backlog', type: 'backlog', color: '#bec2c8' },
  { id: 'seed-todo', name: 'Todo', type: 'unstarted', color: '#aeb3c2' },
  { id: 'seed-in-progress', name: 'In Progress', type: 'started', color: '#e2a11e' },
  { id: 'seed-done', name: 'Done', type: 'completed', color: '#6e70d7' },
  { id: 'seed-canceled', name: 'Canceled', type: 'canceled', color: '#9aa0a6' },
  { id: 'seed-duplicate', name: 'Duplicate', type: 'duplicate', color: '#9aa0a6' },
]

const BASE_LABELS: LabelDef[] = [
  { id: 1, name: 'sekai list App', group: 'project', c: 0 },
  { id: 2, name: '云端服务', group: 'project', c: 1 },
  { id: 3, name: '个人网站', group: 'project', c: 2 },
  { id: 4, name: '生活计划', group: 'project', c: 3 },
  { id: -1, name: '重要', group: 'importance', c: 2 },
  { id: -2, name: '不重要', group: 'importance', c: 5 },
  { id: -3, name: '紧急', group: 'urgency', c: 4 },
  { id: -4, name: '不紧急', group: 'urgency', c: 5 },
  { id: -5, name: '交付', group: 'work', c: 0 },
  { id: -6, name: '运维', group: 'work', c: 1 },
  { id: -7, name: '其他', group: 'work', c: 5 },
  { id: 5, name: '待复盘', group: 'custom', c: 3 },
  { id: 6, name: '设计', group: 'custom', c: 1 },
]

// Offsets are relative to the day the workspace is first opened.
const TASKS: TaskSpec[] = [
  {
    id: 1,
    title: '完善移动端任务交互',
    p: 1,
    state: 'seed-in-progress',
    q: 1,
    type: 1,
    due: 0,
    started: -1,
    details: '在真机上检查左滑推进、右滑退回与长按排序。',
    extra: [6],
  },
  {
    id: 2,
    title: '排查 API 响应延迟',
    p: 2,
    state: 'seed-in-progress',
    q: 1,
    type: 2,
    due: 0,
    started: -1,
    details: '对比高峰时段的接口耗时，关注 P95。',
    extra: [5],
  },
  {
    id: 3,
    title: '整理首页设计稿',
    p: 3,
    state: 'seed-todo',
    q: 2,
    type: 1,
    due: 0,
    details: '补齐窄屏和深色模式的设计。',
    extra: [6],
  },
  { id: 4, title: '检查示例页面', p: 4, state: 'seed-todo', q: 3, type: 3, due: 0 },
  {
    id: 5,
    title: '接入语音快速录入',
    p: 1,
    state: 'seed-todo',
    q: 2,
    type: 1,
    due: 3,
    details: '先完成主列表的手势，再检查录音交互。',
    deps: [1],
  },
  {
    id: 6,
    title: '更新数据库备份策略',
    p: 2,
    state: 'seed-todo',
    q: 2,
    type: 2,
    due: 4,
    deps: [2],
  },
  { id: 7, title: '写一篇关于独立开发的文章', p: 3, state: 'seed-todo', q: 2, type: 1, due: 3 },
  { id: 8, title: '整理读书笔记', p: 0, state: 'seed-todo', q: 4, type: 3, due: null },
  { id: 9, title: '规划周末徒步路线', p: 4, state: 'seed-todo', q: 4, type: 3, due: 4 },
  {
    id: 10,
    title: '整理项目需求',
    p: 1,
    state: 'seed-done',
    q: 1,
    type: 1,
    due: 1,
    started: -2,
    details: '首版先支持个人清单、项目进度和自然语言录入。',
  },
  {
    id: 11,
    title: '确认线上备份可用',
    p: 2,
    state: 'seed-done',
    q: 3,
    type: 2,
    due: -1,
    started: -1,
    details: '已完成抽样恢复。记录见 docs/backup-check.md',
  },
  { id: 12, title: '更新作品集封面', p: 3, state: 'seed-done', q: 2, type: 1, due: 0, started: 0 },
  {
    id: 13,
    title: '完成状态滑动原型',
    p: 1,
    state: 'seed-done',
    q: 1,
    type: 1,
    due: 0,
    started: -2,
    parent: 1,
  },
  {
    id: 14,
    title: '检查长按后抽屉状态',
    p: 1,
    state: 'seed-in-progress',
    q: 2,
    type: 1,
    due: 0,
    started: 0,
    parent: 1,
  },
  { id: 15, title: '测试长按拖动排序', p: 1, state: 'seed-todo', q: 2, type: 1, due: 0, parent: 1 },
  { id: 16, title: '草拟文章大纲', p: 3, state: 'seed-todo', q: 2, type: 1, due: 1, parent: 7 },
  { id: 17, title: '整理插图', p: 3, state: 'seed-todo', q: 4, type: 1, due: 2, parent: 7 },
]

function labelsFor(spec: TaskSpec): number[] {
  const labels: number[] = []
  if (spec.p) labels.push(spec.p)
  labels.push(spec.q < 3 ? -1 : -2)
  labels.push(spec.q % 2 ? -3 : -4)
  if (spec.type) labels.push(-4 - spec.type)
  labels.push(...(spec.extra ?? []))
  return [...new Set(labels)]
}

function issueFromSpec(spec: TaskSpec, states: WorkflowState[], today: string): Issue {
  const state = states.find((item) => item.id === spec.state)
  if (!state) throw new Error(`未知种子状态：${spec.state}`)
  const started = spec.started == null ? null : addDays(today, spec.started)
  const finished = isClosedStateType(state.type) ? today : null
  return {
    id: String(spec.id),
    identifier: `#${800 + spec.id}`,
    title: spec.title,
    details: spec.details ?? '',
    status: state.id,
    stateType: state.type,
    labels: labelsFor(spec).map(String),
    parent: spec.parent ? String(spec.parent) : null,
    deps: (spec.deps ?? []).map(String),
    assignee: spec.assignee ?? null,
    delegate: spec.delegate ?? null,
    due: spec.due == null ? null : addDays(today, spec.due),
    started,
    finished,
    comments: [],
  }
}

function seedComments(todayAt: number): Comment[] {
  return [
    {
      id: 'seed-comment-1',
      author: 'teammate',
      text: '窄屏上七个图标放得下吗？',
      at: new Date(todayAt - 22 * 60_000).toISOString(),
    },
    {
      id: 'seed-comment-2',
      author: 'me',
      text: '先保留一行，试一下 320 像素宽的手机。',
      at: new Date(todayAt - 14 * 60_000).toISOString(),
    },
    {
      id: 'seed-comment-3',
      author: 'cyrus',
      text: '我来检查工具栏和保存按钮的间距。',
      at: new Date(todayAt - 6 * 60_000).toISOString(),
    },
  ]
}

export function createSeedData(workspace: WorkspaceId, account = 'ada'): WorkspaceData {
  const shared = workspace === 'studio'
  const today = todayISO()
  const now = Date.now()
  let labels = BASE_LABELS.map((label) => ({ ...label }))
  if (shared) {
    labels = labels
      .filter((label) => label.id !== 4)
      .map((label) => (label.id === 3 ? { ...label, name: '官网' } : label))
  } else {
    labels = labels.filter((label) => ![1, 2].includes(label.id))
  }

  const states = SEED_STATES.map((state) => ({ ...state }))
  let issues = TASKS.map((spec) => issueFromSpec(spec, states, today))
  if (shared) {
    for (const issue of issues) {
      if (issue.id === '1') {
        issue.assignee = 'teammate'
        issue.delegate = 'cyrus'
        issue.comments = seedComments(now)
      }
      if (issue.id === '2') {
        issue.assignee = 'me'
        issue.delegate = 'cyrus'
      }
      if (issue.id === '3') issue.assignee = 'teammate'
      if (issue.id === '5') issue.assignee = 'me'
      if (issue.id === '14') {
        issue.assignee = 'teammate'
        issue.parent = '15'
      }
      if (issue.id === '15') {
        issue.assignee = 'me'
        issue.parent = '1'
      }
    }
  }
  const personalIds = [4, 7, 8, 9, 12, 16, 17]
  issues = issues.filter((issue) => personalIds.includes(Number(issue.id)) !== shared)

  const board: Board = {
    account,
    workspace,
    team: shared ? 'sekai list 研发' : '个人待办',
    me: 'me',
    humans: shared ? ['me', 'teammate'] : ['me'],
    agents: shared ? ['cyrus'] : [],
    states,
    issues,
  }

  return {
    board,
    labels,
    filters: [],
    order: [0, 1, 2, 3],
    home: 0,
    nextViewId: 4,
    tagLimit: 2,
    profile: account === 'guest' ? { name: '访客', avatar: '访' } : { name: 'Ada', avatar: 'A' },
    orb: null,
  }
}
