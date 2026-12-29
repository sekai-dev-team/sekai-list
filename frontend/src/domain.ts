// One board per account/workspace. Only the adapter knows how IDs map to Linear.
export type Id = string

/** A real workflow state from Linear, including its exact display name and color. */
export interface WorkflowState {
  id: Id
  name: string
  /** Linear workflow state type: triage/backlog/unstarted/started/completed/canceled/duplicate. */
  type: string
  color: string
}

export interface Comment {
  id: Id
  author: Id
  text: string
  at: string
}
export interface Issue {
  id: Id
  identifier: string
  title: string
  details: string
  /** Exact Linear workflow state ID, not a three-bucket summary. */
  status: Id
  /** Linear workflow state type for status/statistics decisions. */
  stateType: string
  labels: Id[]
  parent: Id | null
  deps: Id[]
  assignee: Id | null
  delegate: Id | null
  due: string | null
  /** Actual start and end timestamps returned by Linear. */
  started: string | null
  finished: string | null
  comments: Comment[]
  /** Linear's manual order; undefined for the local seed board. */
  sortOrder?: number | null
}
export interface Board {
  account: Id
  workspace: Id
  team: Id
  me: Id
  humans: Id[]
  agents: Id[]
  /** Every workflow state available in this team. Order is preserved within a type. */
  states: WorkflowState[]
  issues: Issue[]
}
export type Action =
  | { type: 'create'; issue: Issue }
  | {
      type: 'edit'
      id: Id
      patch: Partial<Pick<Issue, 'title' | 'details' | 'due' | 'labels' | 'parent' | 'deps'>>
    }
  | { type: 'status'; id: Id; status: Id; at: string }
  | { type: 'assign'; id: Id; assignee: Id | null }
  | { type: 'delegate'; id: Id; delegate: Id | null }
  | { type: 'comment'; id: Id; comment: Comment }
  | { type: 'move'; id: Id; anchor: Id; after: boolean }
  | { type: 'remove'; id: Id }

/** Special values for the status filter alongside exact workflow state IDs. */
export const FILTER_OPEN = '__open__'
export const FILTER_ALL = '__all__'

const STATE_TYPE_ORDER = [
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  'duplicate',
]

export function isCompletedStateType(type: string): boolean {
  return type === 'completed'
}

/** Completed, canceled and duplicate are all closed, but only completed is done. */
export function isClosedStateType(type: string): boolean {
  return type === 'completed' || type === 'canceled' || type === 'duplicate'
}

export function isOpenStateType(type: string): boolean {
  return !isClosedStateType(type)
}

export function isStartedStateType(type: string): boolean {
  return type === 'started'
}

export function isQueueStateType(type: string): boolean {
  return type === 'triage' || type === 'backlog' || type === 'unstarted'
}

export function stateById(
  board: Pick<Board, 'states'>,
  stateId: Id | null | undefined,
): WorkflowState | undefined {
  if (!stateId) return undefined
  return board.states.find((state) => state.id === stateId)
}

export function orderedStates(board: Pick<Board, 'states'>): WorkflowState[] {
  return board.states
    .map((state, index) => ({
      state,
      index,
      rank: STATE_TYPE_ORDER.indexOf(state.type),
    }))
    .sort((a, b) => {
      const aRank = a.rank < 0 ? STATE_TYPE_ORDER.length : a.rank
      const bRank = b.rank < 0 ? STATE_TYPE_ORDER.length : b.rank
      return aRank - bRank || a.index - b.index
    })
    .map((entry) => entry.state)
}

export function defaultStateFor(board: Pick<Board, 'states'>): WorkflowState | undefined {
  const states = orderedStates(board)
  return (
    states.find((state) => state.type === 'backlog') ??
    states.find((state) => state.type === 'triage') ??
    states.find((state) => state.type === 'unstarted') ??
    states[0]
  )
}

export type QuickStatusAction = 'done' | 'doing' | 'todo'

/** Map a quick-input semantic action to the first real state of that kind. */
export function stateForAction(
  board: Pick<Board, 'states'>,
  action: QuickStatusAction,
): WorkflowState | undefined {
  const states = orderedStates(board)
  if (action === 'done') return states.find((state) => state.type === 'completed')
  if (action === 'doing') return states.find((state) => state.type === 'started')
  return (
    states.find((state) => state.type === 'unstarted') ??
    states.find((state) => state.type === 'backlog') ??
    states.find((state) => state.type === 'triage')
  )
}

/**
 * States available to row swipes. Canceled and duplicate remain selectable in
 * the explicit status menu, but never become an accidental swipe target.
 */
export function swipeStates(board: Pick<Board, 'states'>): WorkflowState[] {
  return orderedStates(board).filter((state) => state.type !== 'canceled' && state.type !== 'duplicate')
}

const DARK_INK = '#1f2328'
const LIGHT_INK = '#ffffff'
const MIN_ICON_CONTRAST = 3

type Rgb = [number, number, number]

function parseHexColor(value: string | null | undefined): Rgb | null {
  if (!value) return null
  const raw = value.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(raw)) return null
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((char) => char + char)
          .join('')
      : raw
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function linearChannel(channel: number): number {
  const value = channel / 255
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b)
}

function contrastOnWhite(luminance: number): number {
  return 1.05 / (luminance + 0.05)
}

function mixRgb(a: Rgb, b: Rgb, amount: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * amount),
    Math.round(a[1] + (b[1] - a[1]) * amount),
    Math.round(a[2] + (b[2] - a[2]) * amount),
  ]
}

function rgbHex([r, g, b]: Rgb): string {
  return '#' + [r, g, b].map((value) => value.toString(16).padStart(2, '0')).join('')
}

/** Text color that stays readable on a Linear state color background. */
export function stateTextColor(color: string | null | undefined): string {
  const rgb = parseHexColor(color)
  if (!rgb) return LIGHT_INK
  // Mid-dark saturated Linear colors (Done purple, delete red) still read
  // better with white ink; light grays and yellows need the dark ink.
  return relativeLuminance(rgb) <= 0.32 ? LIGHT_INK : DARK_INK
}

/**
 * Keep exact Linear state colors when they read on white, and darken only
 * near-white states (such as the default #e2e2e2 Todo color) for icons.
 */
export function stateMarkColor(color: string | null | undefined): string {
  const rgb = parseHexColor(color)
  if (!rgb) return color || '#84918f'
  if (contrastOnWhite(relativeLuminance(rgb)) >= MIN_ICON_CONTRAST) return color!
  const ink = parseHexColor(DARK_INK)!
  let low = 0
  let high = 1
  let best = ink
  for (let step = 0; step < 16; step++) {
    const amount = (low + high) / 2
    const mixed = mixRgb(rgb, ink, amount)
    if (contrastOnWhite(relativeLuminance(mixed)) >= MIN_ICON_CONTRAST) {
      high = amount
      best = mixed
    } else {
      low = amount
    }
  }
  return rgbHex(best)
}

/** Best display state for an issue; falls back safely if an old cache lacks the catalog. */
export function issueState(
  board: Pick<Board, 'states'>,
  issue: Pick<Issue, 'status' | 'stateType'>,
): WorkflowState {
  return (
    stateById(board, issue.status) ?? {
      id: issue.status,
      name: issue.status || '未知状态',
      type: issue.stateType || 'unstarted',
      color: '#8b8d98',
    }
  )
}

function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message)
}

// Traverse each relation separately. An issue may depend on its own child.
function checkLinks(issue: Issue, index: Map<Id, Issue>, kind: 'parent' | 'deps') {
  const links = (item: Issue) =>
    kind === 'deps' ? item.deps : item.parent === null ? [] : [item.parent]
  const stack = [...links(issue)]
  const seen = new Set<Id>()
  while (stack.length) {
    const id = stack.pop()!
    requireValue(id !== issue.id, kind === 'deps' ? '前置依赖不能成环' : '父子关系不能成环')
    if (seen.has(id)) continue
    seen.add(id)
    const target = index.get(id)
    requireValue(target, '关联任务不在当前工作区')
    for (const next of links(target)) stack.push(next)
  }
}

function validate(board: Board, issue: Issue, index: Map<Id, Issue>) {
  requireValue(issue.id && issue.title.trim(), '请填写任务标题')
  const state = stateById(board, issue.status)
  requireValue(state, '任务状态不在当前团队')
  requireValue(issue.assignee === null || board.humans.includes(issue.assignee), '负责人不可用')
  requireValue(
    issue.delegate === null || (issue.assignee && board.agents.includes(issue.delegate)),
    '请检查负责人和 Agent',
  )
  checkLinks(issue, index, 'parent')
  checkLinks(issue, index, 'deps')
  return {
    ...issue,
    stateType: state.type,
    title: issue.title.trim(),
    labels: [...new Set(issue.labels)],
    deps: [...new Set(issue.deps)],
  }
}

// Scope actions before asynchronous persistence. A failed batch leaves its input intact.
export function apply<B extends Board>(board: B, action: Action): B {
  const index = new Map(board.issues.map((item) => [item.id, item]))
  if (action.type === 'create') {
    requireValue(!index.has(action.issue.id), '任务 ID 已存在')
    return { ...board, issues: [validate(board, action.issue, index), ...board.issues] }
  }
  const old = index.get(action.id)
  requireValue(old, '任务已不存在')
  if (action.type === 'remove') {
    const issues = board.issues
      .filter((i) => i.id !== old.id)
      .map((i) => {
        if (i.parent !== old.id && !i.deps.includes(old.id)) return i
        return {
          ...i,
          parent: i.parent === old.id ? null : i.parent,
          deps: i.deps.filter((id) => id !== old.id),
        }
      })
    return { ...board, issues }
  }
  if (action.type === 'move') {
    if (action.anchor === old.id) return board
    const issues = board.issues.filter((i) => i.id !== old.id)
    const pos = issues.findIndex((i) => i.id === action.anchor)
    requireValue(pos >= 0, '排序目标已不存在')
    issues.splice(pos + Number(action.after), 0, old)
    return { ...board, issues }
  }
  let next = { ...old }
  switch (action.type) {
    case 'edit': {
      const fields = ['title', 'details', 'due', 'labels', 'parent', 'deps'] as const
      for (const key of fields) {
        const value = action.patch[key]
        if (value !== undefined) Object.assign(next, { [key]: value })
      }
      break
    }
    case 'status': {
      const state = stateById(board, action.status)
      requireValue(state, '任务状态不在当前团队')
      if (state.id === old.status) return board
      next.status = state.id
      next.stateType = state.type
      if (isQueueStateType(state.type)) {
        next.started = null
        next.finished = null
      } else if (isStartedStateType(state.type)) {
        next.started = old.started ?? action.at
        next.finished = null
      } else if (isClosedStateType(state.type)) {
        next.started = old.started
        next.finished = old.finished ?? action.at
      }
      break
    }
    case 'assign':
      next.assignee = action.assignee
      if (action.assignee === null) next.delegate = null
      break
    case 'delegate':
      next.delegate = action.delegate
      if (action.delegate) next.assignee ??= board.me
      break
    case 'comment': {
      const c = action.comment
      requireValue(c.id && c.author === board.me && c.text.trim(), '请检查评论内容和作者')
      const previous = old.comments.find((item) => item.id === c.id)
      if (previous) {
        requireValue(previous.author === c.author && previous.text === c.text.trim(), '评论 ID 冲突')
        return board
      }
      next.comments = [...old.comments, { ...c, text: c.text.trim() }]
      break
    }
  }
  next = validate(board, next, index)
  return { ...board, issues: board.issues.map((i) => (i.id === old.id ? next : i)) }
}

/**
 * Install a Linear issue while keeping the visible order stable.
 * Updated issues keep their current row even when Linear assigns a new sortOrder
 * (for example after a status change). New issues are inserted by sortOrder
 * without moving any existing row.
 */
export function replaceIssueKeepingOrder(issues: Issue[], issue: Issue): Issue[] {
  const current = issues.findIndex((item) => item.id === issue.id)
  if (current >= 0) {
    const next = [...issues]
    next[current] = issue
    return next
  }
  const order = issue.sortOrder ?? Number.POSITIVE_INFINITY
  const insertAt = issues.findIndex((item) => (item.sortOrder ?? Number.POSITIVE_INFINITY) > order)
  const next = [...issues]
  next.splice(insertAt < 0 ? next.length : insertAt, 0, issue)
  return next
}
