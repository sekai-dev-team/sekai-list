import type { Comment, Issue } from './domain.ts'
import {
  COLORS,
  isExclusiveCategory,
  type LabelCategory,
  type LabelDef,
  type MemberLabel,
  type WorkspaceData,
} from './model.ts'
import type {
  LinearComment,
  LinearIssue,
  LinearLabel,
  LinearProject,
  LinearState,
  LinearTeam,
  LinearUser,
  LinearViewer,
} from './linear-api.ts'

const SELF_MEMBER_ID = -21
const UNASSIGNED_MEMBER_ID = -22
const OTHER_MEMBER_ID_START = -100
const MEMBER_ID_SPAN = 1_000_000
const LABEL_ID_SPAN = 1_000_000_000

export interface LinearRuntime {
  viewer: LinearViewer
  teams: LinearTeam[]
  team: LinearTeam
  states: LinearState[]
  users: LinearUser[]
  labels: LinearLabel[]
  categories: LabelCategory[]
  labelByRemote: Map<string, number>
  remoteByLabel: Map<number, string>
  memberByWho: Map<string, number>
  whoByMember: Map<number, string>
  labelDefs: LabelDef[]
  members: MemberLabel[]
}

function hashString(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

function memberColor(who: string): number {
  return hashString(who) % COLORS.length
}

function firstChar(value: string): string {
  return Array.from(value.trim())[0] ?? '?'
}

function displayName(user: LinearUser | undefined, fallback: string): string {
  return user?.name?.trim() || user?.email?.trim() || fallback
}

function parseHex(color: string | null | undefined): [number, number, number] | null {
  if (!color) return null
  const value = color.trim().replace(/^#/, '')
  if (!/^[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?$/.test(value)) return null
  const full =
    value.length === 3
      ? value
          .split('')
          .map((char) => char + char)
          .join('')
      : value
  return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)]
}

function labelColorIndex(color: string | null | undefined, fallback: string): number {
  const rgb = parseHex(color)
  if (!rgb) return hashString(fallback) % COLORS.length
  let best = 0
  let bestDistance = Number.POSITIVE_INFINITY
  for (let index = 0; index < COLORS.length; index++) {
    const target = parseHex(COLORS[index][0])
    if (!target) continue
    const distance = (rgb[0] - target[0]) ** 2 + (rgb[1] - target[1]) ** 2 + (rgb[2] - target[2]) ** 2
    if (distance < bestDistance) {
      best = index
      bestDistance = distance
    }
  }
  return best
}

function memberNumberFor(who: string, used: Set<number>): number {
  let id = OTHER_MEMBER_ID_START - (hashString(who) % MEMBER_ID_SPAN)
  while (used.has(id)) id -= MEMBER_ID_SPAN + 2
  used.add(id)
  return id
}

function labelNumberFor(remoteId: string, used: Set<number>): number {
  let id = 1 + (hashString(remoteId) % LABEL_ID_SPAN)
  while (used.has(id)) id += 1
  used.add(id)
  return id
}

function buildMemberLabels(
  viewer: LinearViewer,
  users: LinearUser[],
): { members: MemberLabel[]; memberByWho: Map<string, number>; whoByMember: Map<number, string> } {
  const members: MemberLabel[] = []
  const memberByWho = new Map<string, number>()
  const whoByMember = new Map<number, string>()
  const used = new Set<number>([SELF_MEMBER_ID, UNASSIGNED_MEMBER_ID])
  const viewerUser = users.find((user) => user.id === viewer.id)
  const selfName = displayName(viewerUser, viewer.name?.trim() || viewer.email?.trim() || '我')
  const self: MemberLabel = {
    id: SELF_MEMBER_ID,
    who: 'me',
    name: selfName,
    group: 'owner',
    c: 3,
    assignable: viewerUser ? viewerUser.is_assignable : true,
    app: false,
  }
  members.push(self)
  memberByWho.set('me', SELF_MEMBER_ID)
  whoByMember.set(SELF_MEMBER_ID, 'me')
  members.push({
    id: UNASSIGNED_MEMBER_ID,
    who: '',
    name: '未分配',
    group: 'owner',
    c: 5,
    assignable: false,
  })

  const others = users
    .filter((user) => user.id !== viewer.id)
    .sort((a, b) => displayName(a, a.id).localeCompare(displayName(b, b.id), 'zh-CN'))
  for (const user of others) {
    const id = memberNumberFor(user.id, used)
    const isAgent = user.supports_agent_sessions
    members.push({
      id,
      who: user.id,
      name: displayName(user, user.id),
      group: isAgent ? 'agent' : 'owner',
      c: memberColor(user.id),
      assignable: user.active && user.is_assignable && !user.app,
      app: user.app,
    })
    memberByWho.set(user.id, id)
    whoByMember.set(id, user.id)
  }
  return { members, memberByWho, whoByMember }
}

function buildLabelDefs(
  labels: LinearLabel[],
  categories: LabelCategory[],
): { defs: LabelDef[]; labelByRemote: Map<string, number>; remoteByLabel: Map<number, string> } {
  const defs: LabelDef[] = [
    { id: -1, name: '重要', group: 'importance', c: 2 },
    { id: -2, name: '不重要', group: 'importance', c: 5 },
    { id: -3, name: '紧急', group: 'urgency', c: 4 },
    { id: -4, name: '不紧急', group: 'urgency', c: 5 },
  ]
  const labelByRemote = new Map<string, number>()
  const remoteByLabel = new Map<number, string>()
  const used = new Set<number>()
  const sorted = [...labels].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  for (const label of sorted) {
    if (labelByRemote.has(label.id)) continue
    const quadrant = defs.find((def) => def.name === label.name && !def.remoteId)
    if (quadrant) {
      quadrant.remoteId = label.id
      quadrant.color = label.color ?? undefined
      labelByRemote.set(label.id, quadrant.id)
      remoteByLabel.set(quadrant.id, label.id)
      continue
    }
    const id = labelNumberFor(label.id, used)
    labelByRemote.set(label.id, id)
    remoteByLabel.set(id, label.id)
    const categoryId =
      label.parent_id && categories.some((category) => category.remoteId === label.parent_id)
        ? label.parent_id
        : null
    defs.push({
      id,
      name: label.name,
      group: 'custom',
      c: labelColorIndex(label.color, label.id),
      remoteId: label.id,
      color: label.color ?? undefined,
      categoryId,
      categoryExclusive: isExclusiveCategory(
        categories.find((category) => category.remoteId === categoryId),
      ),
      teamId: label.team_id ?? null,
    })
  }
  return { defs, labelByRemote, remoteByLabel }
}

export function buildLinearRuntime(input: {
  viewer: LinearViewer
  teams: LinearTeam[]
  team: LinearTeam
  states: LinearState[]
  users: LinearUser[]
  labels: LinearLabel[]
  projects?: LinearProject[]
  issues: LinearIssue[]
}): LinearRuntime {
  const visibleLabels = input.labels.filter((label) => !label.team_id || label.team_id === input.team.id)
  const categories: LabelCategory[] = visibleLabels
    .filter((label) => label.is_group && !label.archived_at)
    .map((label) => ({
      remoteId: label.id,
      name: label.name,
      color: label.color ?? undefined,
      teamId: label.team_id ?? null,
      groupType: label.group_type ?? null,
    }))
  const labelMap = new Map<string, LinearLabel>()
  for (const label of visibleLabels) {
    if (!label.is_group && !label.archived_at) labelMap.set(label.id, label)
  }
  for (const issue of input.issues) {
    for (const label of issue.labels) {
      if (label.is_group || label.archived_at) continue
      if (label.team_id && label.team_id !== input.team.id) continue
      if (!labelMap.has(label.id)) labelMap.set(label.id, label)
    }
  }
  const allLabels = [...labelMap.values()]
  const { members, memberByWho, whoByMember } = buildMemberLabels(input.viewer, input.users)
  const { defs, labelByRemote, remoteByLabel } = buildLabelDefs(allLabels, categories)
  const used = new Set(remoteByLabel.keys())
  const projects = new Map((input.projects ?? []).map((project) => [project.id, project]))
  for (const { project_id: id } of input.issues) {
    if (id && !projects.has(id))
      projects.set(id, { id, name: `未列出的项目 · ${id.slice(0, 8)}`, color: null })
  }
  for (const project of projects.values()) {
    defs.push({
      id: labelNumberFor(`project:${project.id}`, used),
      group: 'project',
      name: project.name,
      remoteId: project.id,
      color: project.color ?? undefined,
      c: labelColorIndex(project.color, project.id),
    })
  }
  for (const [priority, name] of [
    '无优先级',
    '紧急优先级',
    '高优先级',
    '中优先级',
    '低优先级',
  ].entries()) {
    defs.push({ id: -10 - priority, name, group: 'priority', priority, c: [5, 4, 2, 0, 3][priority] })
  }
  return {
    viewer: input.viewer,
    teams: input.teams,
    team: input.team,
    states: input.states,
    users: input.users,
    labels: allLabels,
    categories,
    labelByRemote,
    remoteByLabel,
    memberByWho,
    whoByMember,
    labelDefs: defs,
    members,
  }
}

export function addRuntimeProject(runtime: LinearRuntime, project: LinearProject): LabelDef {
  const existing = runtime.labelDefs.find(
    (def) => def.group === 'project' && def.remoteId === project.id,
  )
  if (existing) return existing
  const used = new Set(runtime.labelDefs.map((def) => def.id))
  const def: LabelDef = {
    id: labelNumberFor(`project:${project.id}`, used),
    group: 'project',
    name: project.name,
    remoteId: project.id,
    color: project.color ?? undefined,
    c: labelColorIndex(project.color, project.id),
  }
  runtime.labelDefs.push(def)
  return def
}

export function addRuntimeLabel(runtime: LinearRuntime, label: LinearLabel): LabelDef {
  const existing = runtime.labelByRemote.get(label.id)
  if (existing !== undefined) {
    return runtime.labelDefs.find((def) => def.id === existing)!
  }
  const quadrant = runtime.labelDefs.find(
    (def) =>
      !def.remoteId &&
      (def.group === 'importance' || def.group === 'urgency') &&
      def.name === label.name,
  )
  if (quadrant) {
    quadrant.remoteId = label.id
    quadrant.color = label.color ?? undefined
    runtime.labels.push(label)
    runtime.labelByRemote.set(label.id, quadrant.id)
    runtime.remoteByLabel.set(quadrant.id, label.id)
    return quadrant
  }
  const used = new Set(runtime.labelDefs.map((def) => def.id))
  const id = labelNumberFor(label.id, used)
  const categoryId =
    label.parent_id && runtime.categories.some((category) => category.remoteId === label.parent_id)
      ? label.parent_id
      : null
  const def: LabelDef = {
    id,
    name: label.name,
    group: 'custom',
    c: labelColorIndex(label.color, label.id),
    remoteId: label.id,
    color: label.color ?? undefined,
    categoryId,
    categoryExclusive: isExclusiveCategory(
      runtime.categories.find((category) => category.remoteId === categoryId),
    ),
    teamId: label.team_id ?? null,
  }
  runtime.labels.push(label)
  runtime.labelByRemote.set(label.id, id)
  runtime.remoteByLabel.set(id, label.id)
  runtime.labelDefs.push(def)
  return def
}

function datePart(value: string | null): string | null {
  if (!value) return null
  const match = value.match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : null
}

function memberWho(runtime: LinearRuntime, userId: string | null): string | null {
  if (!userId) return null
  return userId === runtime.viewer.id ? 'me' : userId
}

export function mapLinearComment(runtime: LinearRuntime, comment: LinearComment): Comment {
  const author = comment.user_id
    ? comment.user_id === runtime.viewer.id
      ? 'me'
      : comment.user_id
    : 'me'
  return {
    id: comment.id,
    author,
    text: comment.body,
    at: comment.created_at ?? '',
  }
}

/** Only the fields a workflow-state mutation owns, so status syncs cannot overwrite other edits. */
export function mapLinearStatus(
  runtime: LinearRuntime,
  issue: LinearIssue,
): Pick<Issue, 'status' | 'stateType' | 'started' | 'finished'> {
  return {
    status: issue.state_id ?? '',
    stateType: issue.state_type ?? runtime.states.find((item) => item.id === issue.state_id)?.type ?? '',
    started: datePart(issue.started_at),
    finished: datePart(issue.completed_at),
  }
}

export function mapLinearIssue(
  runtime: LinearRuntime,
  issue: LinearIssue,
  comments: Comment[] = [],
): Issue {
  const labels = issue.labels
    .filter((label) => !label.is_group && !label.archived_at)
    .map((label) => addRuntimeLabel(runtime, label).id)
  for (const def of runtime.labelDefs) {
    if (def.group === 'project' && def.remoteId === issue.project_id) labels.push(def.id)
    if (def.priority && def.priority === issue.priority) labels.push(def.id)
  }
  return {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    details: issue.description ?? '',
    ...mapLinearStatus(runtime, issue),
    labels: [...new Set(labels)].map(String),
    parent: issue.parent_id,
    deps: [...new Set(issue.blocked_by_ids)],
    assignee: memberWho(runtime, issue.assignee_id),
    delegate: memberWho(runtime, issue.delegate_id),
    due: issue.due_date,
    comments,
    sortOrder: issue.sort_order,
  }
}

export function mapLinearWorkspace(
  runtime: LinearRuntime,
  issues: LinearIssue[],
  commentsByIssue: Map<string, LinearComment[]>,
): WorkspaceData {
  const mapped = issues.map((issue, index) => {
    const comments = (commentsByIssue.get(issue.id) ?? [])
      .map((comment) => mapLinearComment(runtime, comment))
      .sort((a, b) => a.at.localeCompare(b.at))
    const mappedIssue = mapLinearIssue(runtime, issue, comments)
    return { issue: mappedIssue, index }
  })
  mapped.sort((a, b) => {
    const aOrder = a.issue.sortOrder ?? Number.POSITIVE_INFINITY
    const bOrder = b.issue.sortOrder ?? Number.POSITIVE_INFINITY
    if (aOrder !== bOrder) return aOrder - bOrder
    return a.index - b.index
  })
  const knownIds = new Set(mapped.map((entry) => entry.issue.id))
  for (const entry of mapped) {
    if (entry.issue.parent && !knownIds.has(entry.issue.parent)) entry.issue.parent = null
  }
  const otherUsers = runtime.users.filter((user) => !user.app && user.id !== runtime.viewer.id)
  const humans = ['me', ...otherUsers.map((user) => user.id)]
  const agents = otherUsers.filter((user) => user.supports_agent_sessions).map((user) => user.id)
  const viewerName = displayName(
    runtime.users.find((user) => user.id === runtime.viewer.id),
    runtime.viewer.name?.trim() || runtime.viewer.email?.trim() || '我',
  )
  return {
    board: {
      states: runtime.states.map((item) => ({ ...item, color: item.color || '#84918f' })),
      account: runtime.viewer.id,
      workspace: runtime.team.id,
      team: runtime.team.name,
      me: 'me',
      humans: [...new Set(humans)],
      agents: [...new Set(agents)],
      issues: mapped.map((entry) => entry.issue),
    },
    labels: runtime.labelDefs,
    categories: runtime.categories,
    members: runtime.members,
    filters: [],
    order: [0, 1, 2, 3],
    home: 0,
    nextViewId: 4,
    tagLimit: 3,
    profile: { name: viewerName, avatar: firstChar(viewerName) },
    orb: null,
  }
}

// Project and priority are rendered as tags, but never belong in Linear labelIds.
export function tagFields(defs: LabelDef[], ids: number[], previous: number[] = []) {
  function split(selected: number[]) {
    let project: string | null = null
    let priority = 0
    const labels: string[] = []
    for (const id of selected) {
      const def = defs.find((item) => item.id === id)
      if (def?.group === 'priority') priority = def.priority ?? 0
      else if (!def?.remoteId) throw new Error('标签未同步')
      else if (def.group === 'project') project = def.remoteId
      else labels.push(def.remoteId)
    }
    return { project, priority, labels: labels.sort() }
  }
  const next = split(ids)
  const old = split(previous)
  return {
    ...(next.project !== old.project ? { project_id: next.project } : {}),
    ...(next.priority !== old.priority ? { priority: next.priority } : {}),
    ...(next.labels.join() !== old.labels.join() ? { label_ids: next.labels } : {}),
  }
}
