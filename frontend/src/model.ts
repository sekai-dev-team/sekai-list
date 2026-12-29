import { type Board, type Issue, FILTER_ALL, FILTER_OPEN, isOpenStateType } from './domain.ts'

export type WorkspaceId = string
export type LabelGroup = 'priority' | 'project' | 'importance' | 'urgency' | 'work' | 'custom'
export type MemberGroup = 'owner' | 'agent'
export type AnyGroup = LabelGroup | MemberGroup

export interface LabelCategory {
  remoteId: string
  name: string
  color?: string
  teamId?: string | null
  groupType?: 'singleSelect' | 'multiSelect' | null
}

export interface LabelDef {
  id: number
  name: string
  group: LabelGroup
  c: number
  /** Linear's issue label ID; absent for the local seed catalog. */
  remoteId?: string
  priority?: number
  /** Linear's label color, when available. */
  color?: string
  /** Linear label group ID, when the label is in a category. */
  categoryId?: string | null
  /** Whether the label's Linear group allows only one selection per issue. */
  categoryExclusive?: boolean
  /** Linear label scope: team ID, or null/undefined for workspace labels. */
  teamId?: string | null
}

export interface MemberLabel {
  id: number
  who: string
  name: string
  group: MemberGroup
  c: number
  /** Whether Linear lets this user receive issue assignments. */
  assignable?: boolean
  /** Linear integration/app users are shown for comment attribution only. */
  app?: boolean
}

export interface PseudoLabel {
  id: number
  name: string
  group: AnyGroup
  c: number
  who?: string
}

export interface PseudoTag extends PseudoLabel {
  member?: MemberLabel
  color?: string
}

export interface SavedView {
  id: number
  name: string
  tab: string
  ids: number[]
}

export interface Profile {
  name: string
  avatar: string
}

export interface WorkspaceData {
  board: Board
  labels: LabelDef[]
  categories?: LabelCategory[]
  filters: SavedView[]
  favorites?: number[]
  mobileViews?: number[]
  order: number[]
  home: number
  nextViewId: number
  tagLimit: number
  profile: Profile
  orb: { x: number; y: number } | null
  members?: MemberLabel[]
}

export interface FilterState {
  tab: string
  ids: number[]
}

export interface BuiltinView {
  id: number
  name: string
  icon: string
  short: string
  type: string
}

export const COLORS = [
  ['#3084d9', '#e9f3fe', '#266bb2'],
  ['#9972d6', '#f3edff', '#7853b3'],
  ['#ec9250', '#fff1e4', '#b56126'],
  ['#3ba687', '#e1f5ee', '#19846b'],
  ['#df7386', '#fdeaee', '#b54960'],
  ['#84918f', '#edf1f1', '#697775'],
] as const

export const GROUP_NAMES: Record<AnyGroup, string> = {
  owner: '负责人',
  agent: '委托执行',
  project: '项目',
  priority: 'Linear 优先级',
  importance: '重要性',
  urgency: '紧急性',
  work: '工作类型',
  custom: '未分类',
}

export type LabelGroupType = 'singleSelect' | 'multiSelect'
export type LabelGroupKind =
  'project' | 'priority' | 'importance' | 'urgency' | 'owner' | 'agent' | 'work' | 'custom' | 'category'

/** A selectable label group: built-in Linear fields/quadrants or a Linear label group. */
export interface LabelGroupInfo {
  id: string
  kind: LabelGroupKind
  name: string
  groupType: LabelGroupType
  builtin: boolean
  creatable: boolean
  color?: string
  teamId?: string | null
}

export function labelGroupTypeOf(groupType?: string | null): LabelGroupType {
  return groupType === 'multiSelect' ? 'multiSelect' : 'singleSelect'
}

export function labelGroupModeLabel(groupType?: string | null): string {
  return labelGroupTypeOf(groupType) === 'multiSelect' ? '可多选' : '互斥'
}

export function isExclusiveCategory(category?: LabelCategory): boolean {
  return !!category && labelGroupTypeOf(category.groupType) === 'singleSelect'
}

export function labelGroupFixedReason(group: LabelGroupInfo): string {
  switch (group.kind) {
    case 'priority':
      return 'Linear 固定值'
    case 'importance':
    case 'urgency':
      return '固定象限标签'
    case 'owner':
    case 'agent':
      return 'Linear 成员'
    default:
      return '固定标签组'
  }
}

export function labelGroupDetail(group: LabelGroupInfo): string {
  const parts = [labelGroupModeLabel(group.groupType)]
  if (group.kind === 'category' && !group.teamId) parts.push('工作区')
  if (!group.creatable) parts.push(labelGroupFixedReason(group))
  return parts.join(' · ')
}

export function labelGroupOptionLabel(group: LabelGroupInfo): string {
  return `${group.name} · ${labelGroupDetail(group)}`
}

export function labelGroupInfos(data: WorkspaceData): LabelGroupInfo[] {
  const groups: LabelGroupInfo[] = [
    {
      id: 'project',
      kind: 'project',
      name: GROUP_NAMES.project,
      groupType: 'singleSelect',
      builtin: true,
      creatable: true,
    },
    {
      id: 'priority',
      kind: 'priority',
      name: GROUP_NAMES.priority,
      groupType: 'singleSelect',
      builtin: true,
      creatable: false,
    },
    {
      id: 'importance',
      kind: 'importance',
      name: GROUP_NAMES.importance,
      groupType: 'singleSelect',
      builtin: true,
      creatable: false,
    },
    {
      id: 'urgency',
      kind: 'urgency',
      name: GROUP_NAMES.urgency,
      groupType: 'singleSelect',
      builtin: true,
      creatable: false,
    },
  ]
  if (data.board.workspace !== 'personal') {
    groups.push(
      {
        id: 'owner',
        kind: 'owner',
        name: GROUP_NAMES.owner,
        groupType: 'singleSelect',
        builtin: true,
        creatable: false,
      },
      {
        id: 'agent',
        kind: 'agent',
        name: GROUP_NAMES.agent,
        groupType: 'singleSelect',
        builtin: true,
        creatable: false,
      },
    )
  }
  if (data.labels.some((label) => label.group === 'work')) {
    groups.push({
      id: 'work',
      kind: 'work',
      name: GROUP_NAMES.work,
      groupType: 'singleSelect',
      builtin: true,
      creatable: false,
    })
  }
  for (const category of data.categories ?? []) {
    groups.push({
      id: category.remoteId,
      kind: 'category',
      name: category.name,
      groupType: labelGroupTypeOf(category.groupType),
      builtin: false,
      creatable: true,
      color: category.color,
      teamId: category.teamId ?? null,
    })
  }
  groups.push({
    id: 'custom',
    kind: 'custom',
    name: GROUP_NAMES.custom,
    groupType: 'multiSelect',
    builtin: true,
    creatable: true,
  })
  return groups
}

export const BUILTIN_VIEWS: BuiltinView[] = [
  { id: 0, name: '任务清单', icon: 'list-checks', short: '清单', type: '清单' },
  { id: 1, name: '项目进度', icon: 'chart-gantt', short: '进度', type: '分析' },
  { id: 2, name: '四象限', icon: 'grid-2x2', short: '四象限', type: '分析' },
  { id: 3, name: '项目分布', icon: 'chart-pie', short: '分布', type: '分析' },
]

export const POCKET: PseudoTag = { id: 0, name: '未分类', group: 'project', c: 5, color: COLORS[5][0] }

// Negative person IDs stay clear of label IDs, including the negative
// importance/urgency/work labels used by the seed.
export const PEOPLE: MemberLabel[] = [
  { id: -21, who: 'me', name: '我', group: 'owner', c: 3 },
  { id: -22, who: 'teammate', name: 'Teammate', group: 'owner', c: 1 },
  { id: -23, who: '', name: '未分配', group: 'owner', c: 5 },
  { id: -24, who: 'cyrus', name: 'Cyrus', group: 'agent', c: 0 },
]

export function isMemberLabelId(id: number): boolean {
  return id <= -21
}

export function memberLabel(id: number, people: MemberLabel[] = PEOPLE): MemberLabel | undefined {
  return people.find((person) => person.id === id)
}

export function peopleOf(data: WorkspaceData): MemberLabel[] {
  return data.members ?? PEOPLE
}

export function labelDefById(labels: LabelDef[], id: number): LabelDef | undefined {
  return labels.find((label) => label.id === id)
}

export function labelGroup(id: number, labels: LabelDef[]): AnyGroup | undefined {
  if (id === 0) return 'project'
  if (isMemberLabelId(id)) return memberLabel(id)?.group
  return labelDefById(labels, id)?.group
}

// Seed/domain issue labels are string IDs; the UI keeps the numeric catalog.
export function issueLabelIds(issue: Issue): number[] {
  return issue.labels.map(Number).filter(Number.isFinite)
}

export function projectOf(issue: Issue, labels: LabelDef[]): number {
  return issueLabelIds(issue).find((id) => labelDefById(labels, id)?.group === 'project') ?? 0
}

export function labelInGroup(issue: Issue, group: LabelGroup, labels: LabelDef[]): number | undefined {
  return issueLabelIds(issue).find((id) => labelDefById(labels, id)?.group === group)
}

export function tagOrder(id: number, labels: LabelDef[]): number {
  if (id > 0) return 0
  if (id === -3) return 1
  if (id === -1) return 2
  return labelDefById(labels, id)?.group === 'work' ? 3 : 4
}

export function tagsOf(issue: Issue, labels: LabelDef[]): number[] {
  const project = projectOf(issue, labels)
  const others = issueLabelIds(issue)
    .filter(
      (id) => labelDefById(labels, id)?.group !== 'project' && labelDefById(labels, id)?.priority !== 0,
    )
    .sort((a, b) => tagOrder(a, labels) - tagOrder(b, labels))
  const hasProjectLabels = labels.some((label) => label.group === 'project')
  return hasProjectLabels ? [project, ...others] : others
}

export function quadOf(issue: Issue, labels: LabelDef[]): number {
  const importance = labelInGroup(issue, 'importance', labels)
  const urgency = labelInGroup(issue, 'urgency', labels)
  if (!importance || !urgency) return 0
  return 1 + (importance === -2 ? 2 : 0) + (urgency === -4 ? 1 : 0)
}

export function visibleByTab(issue: Issue, tab: string): boolean {
  if (tab === FILTER_OPEN) return isOpenStateType(issue.stateType)
  return tab === FILTER_ALL || tab === issue.status
}

/**
 * Owner labels in the same group are OR-ed, as are agent labels in the same
 * group. Different groups are AND-ed. Label conditions stay AND-ed.
 */
export function matchesFilter(
  issue: Issue,
  filter: FilterState,
  labels: LabelDef[],
  shared: boolean,
  people: MemberLabel[] = PEOPLE,
): boolean {
  if (!visibleByTab(issue, filter.tab)) return false
  if (!filter.ids.length) return true

  const members = shared ? filter.ids.filter(isMemberLabelId) : []
  const owners = members.filter((id) => memberLabel(id, people)?.group === 'owner')
  const agents = members.filter((id) => memberLabel(id, people)?.group === 'agent')
  if (owners.length) {
    const match = owners.some((id) => {
      const person = memberLabel(id, people)
      return person?.who === '' ? issue.assignee === null : issue.assignee === person?.who
    })
    if (!match) return false
  }
  if (agents.length) {
    const match = agents.some((id) => issue.delegate === memberLabel(id, people)?.who)
    if (!match) return false
  }

  for (const id of filter.ids) {
    if (isMemberLabelId(id)) continue
    const group = id === 0 ? 'project' : labelDefById(labels, id)?.group
    if (!group) continue
    if (group === 'custom') {
      if (!issueLabelIds(issue).includes(id)) return false
    } else if (group === 'priority' && labelDefById(labels, id)?.priority === 0) {
      if (labelInGroup(issue, group, labels) !== undefined) return false
    } else if (group === 'project') {
      if (projectOf(issue, labels) !== id) return false
    } else if (labelInGroup(issue, group, labels) !== id) {
      return false
    }
  }
  return true
}

// Replace the current label in a single-choice group, toggle a custom label,
// and use the pocket to clear a project.
export function assignLabelIds(issueLabels: number[], labelId: number, labels: LabelDef[]): number[] {
  if (labelId === 0) {
    return issueLabels.filter((id) => labelDefById(labels, id)?.group !== 'project')
  }
  const def = labelDefById(labels, labelId)
  if (!def) return issueLabels
  if (def.group === 'custom') {
    if (def.categoryExclusive && def.categoryId) {
      const removing = issueLabels.includes(labelId)
      const rest = issueLabels.filter(
        (id) => id !== labelId && labelDefById(labels, id)?.categoryId !== def.categoryId,
      )
      return removing ? rest : [...rest, labelId]
    }
    return issueLabels.includes(labelId)
      ? issueLabels.filter((id) => id !== labelId)
      : [...issueLabels, labelId]
  }
  const removing = issueLabels.includes(labelId)
  const rest = issueLabels.filter(
    (id) => id !== labelId && labelDefById(labels, id)?.group !== def.group,
  )
  return removing || def.priority === 0 ? rest : [...rest, labelId]
}

// Drag adds or replaces, but never removes an existing exact label.
export function addLabelId(issueLabels: number[], labelId: number, labels: LabelDef[]): number[] {
  if (labelId === 0) return assignLabelIds(issueLabels, 0, labels)
  const def = labelDefById(labels, labelId)
  if (!def) return issueLabels
  if (issueLabels.includes(labelId)) return issueLabels
  return assignLabelIds(issueLabels, labelId, labels)
}

export function issueById(board: Board, id: string | null | undefined): Issue | undefined {
  if (!id) return undefined
  return board.issues.find((issue) => issue.id === id)
}

export function isDescendantOf(board: Board, nodeId: string, ancestorId: string): boolean {
  const seen = new Set<string>()
  let current = issueById(board, nodeId)?.parent ?? null
  while (current) {
    if (current === ancestorId) return true
    if (seen.has(current)) return false
    seen.add(current)
    current = issueById(board, current)?.parent ?? null
  }
  return false
}

export function parentWouldCycle(board: Board, childId: string, parentId: string): boolean {
  if (childId === parentId) return true
  return isDescendantOf(board, parentId, childId)
}

export function dependsOn(
  board: Board,
  fromId: string,
  targetId: string,
  seen = new Set<string>(),
): boolean {
  if (fromId === targetId) return true
  if (seen.has(fromId)) return false
  seen.add(fromId)
  const issue = issueById(board, fromId)
  return !!issue && issue.deps.some((id) => dependsOn(board, id, targetId, seen))
}

export function depsWouldCycle(board: Board, issueId: string, depId: string): boolean {
  return issueId === depId || dependsOn(board, depId, issueId)
}

export function findSavedView(data: WorkspaceData, id: number): SavedView | undefined {
  return data.filters.find((filter) => filter.id === id)
}

/** Remove a user-created filter view. Built-in views are never removable. */
export const PIN_LIMIT = 2

export function validFavorites(data: WorkspaceData, ids: number[] = []): number[] {
  return [...new Set(ids)].filter((id) => findSavedView(data, id)).slice(0, PIN_LIMIT)
}

// Preserve slot positions on deletion, filling gaps only after reserving surviving views.
export function mobileSlots(data: WorkspaceData): number[] {
  const defaults = [0, 1, 2]
  const legacy = data.order.filter((id) => data.favorites?.includes(id))
  const source = data.mobileViews ?? [0, ...legacy, ...defaults.slice(1)]
  const slots = defaults.map((_, index) => {
    const id = source[index]
    return data.order.includes(id) && source.indexOf(id) === index ? id : -1
  })
  for (const [index, id] of slots.entries()) {
    if (id === -1) slots[index] = defaults.find((item) => !slots.includes(item))!
  }
  return slots
}

export function replaceMobileSlot(data: WorkspaceData, index: number, id: number): void {
  const slots = mobileSlots(data)
  if (!data.order.includes(id) || !Number.isInteger(index) || index < 0 || index >= slots.length) return
  const previous = slots.indexOf(id)
  if (previous >= 0) slots[previous] = slots[index]
  slots[index] = id
  data.mobileViews = slots
}

export function removeSavedView(data: WorkspaceData, id: number): SavedView | undefined {
  const saved = findSavedView(data, id)
  if (!saved) return undefined
  data.mobileViews = mobileSlots(data)
  data.filters = data.filters.filter((filter) => filter.id !== id)
  data.favorites = data.favorites?.filter((item) => item !== id)
  data.order = data.order.filter((viewId) => viewId !== id)
  data.mobileViews = mobileSlots(data)
  if (data.home === id) data.home = 0
  return saved
}

export function viewInfo(data: WorkspaceData, id: number): BuiltinView {
  const builtin = BUILTIN_VIEWS.find((view) => view.id === id)
  if (builtin) return builtin
  const saved = findSavedView(data, id)
  return {
    id,
    name: saved?.name ?? '未知视图',
    icon: 'list-filter',
    short: saved?.name ?? '视图',
    type: '筛选',
  }
}

export function isBuiltinList(id: number): boolean {
  return id === 0
}

export function isListView(data: WorkspaceData, id: number): boolean {
  return id === 0 || !!findSavedView(data, id)
}

export function projectOptions(labels: LabelDef[]): Array<{ id: number; name: string; c: number }> {
  return [
    ...labels
      .filter((label) => label.group === 'project')
      .map((label) => ({ id: label.id, name: label.name, c: label.c })),
    { id: 0, name: '未分类', c: 5 },
  ]
}

export function nextIssueNumber(board: Board): number {
  return Math.max(0, ...board.issues.map((issue) => Number(issue.id)).filter(Number.isFinite)) + 1
}

export function issueIdentifier(id: string): string {
  return `#${800 + Number(id)}`
}
