import { FILTER_OPEN, FILTER_ALL, defaultStateFor, orderedStates, stateForAction } from './domain.ts'
import { nextTick, reactive } from 'vue'
import { apply, replaceIssueKeepingOrder, type Action, type Comment, type Issue } from './domain.ts'
import { DB_NAME, IndexedDbAdapter } from './adapter.ts'
import { addDays, todayISO } from './dates.ts'
import { DAY_WORDS, parseQuickInput } from './nl.ts'
import { clearToolTip, showToolTip } from './toolFeedback.ts'
import { flashLink } from './linkFlash.ts'
import {
  agentErrorMessage,
  archiveAgentSession as apiArchiveAgentSession,
  archiveLabel as apiArchiveLabel,
  createAgentSession,
  createComment as apiCreateComment,
  createIssue as apiCreateIssue,
  createLabel as apiCreateLabel,
  createProject as apiCreateProject,
  deleteIssue as apiDeleteIssue,
  fetchComments,
  fetchIssues,
  fetchLabels,
  fetchProjects,
  sessionToken,
  sessionExpiry,
  LinearApiError,
  fetchTeamStates,
  fetchTeams,
  fetchUsers,
  fetchViewer,
  linearErrorMessage,
  setDependencies as apiSetDependencies,
  updateIssue as apiUpdateIssue,
  updateLabel as apiUpdateLabel,
  type AgentToolCall,
  type LinearComment,
  type LinearIssue,
  type LinearState,
  type LinearTeam,
} from './linear-api.ts'
import { runAgentTurn } from './agent-turn.ts'
import { Typewriter } from './typewriter.ts'
import {
  addRuntimeLabel,
  addRuntimeProject,
  tagFields,
  buildLinearRuntime,
  mapLinearComment,
  mapLinearIssue,
  mapLinearStatus,
  mapLinearWorkspace,
  type LinearRuntime,
} from './linear-map.ts'
import {
  BUILTIN_VIEWS,
  PIN_LIMIT,
  validFavorites,
  mobileSlots,
  replaceMobileSlot,
  COLORS,
  POCKET,
  addLabelId,
  assignLabelIds,
  depsWouldCycle,
  isExclusiveCategory,
  findSavedView,
  isListView,
  isMemberLabelId,
  labelGroupInfos,
  issueById,
  issueLabelIds,
  labelDefById,
  labelInGroup,
  matchesFilter,
  memberLabel,
  parentWouldCycle,
  peopleOf,
  projectOf,
  removeSavedView,
  tagsOf,
  quadOf,
  viewInfo,
  type FilterState,
  type LabelCategory,
  type LabelDef,
  type LabelGroup,
  type MemberLabel,
  type PseudoTag,
  type SavedView,
  type WorkspaceData,
  type WorkspaceId,
} from './model.ts'

export type ToolMode = '' | 'tags' | 'deps' | 'family'

const ACCOUNT_KEY = 'shixu.app.account'
const WORKSPACE_KEY = 'shixu.app.workspace'
const TEAMS_KEY = 'shixu.app.teams'

export interface ChildDraft {
  key: number
  title: string
}

export interface EditorSession {
  id: string | null
  identifier: string
  title: string
  details: string
  stateId: string
  due: string | null
  labels: number[]
  parent: string | null
  deps: string[]
  assignee: string | null
  delegate: string | null
  newChildren: ChildDraft[]
  reply: string
  active: string
  error: string
  childKey: number
}

export interface QuickMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  /** Typewriter-visible prefix of `content`. */
  display: string
  created_at: string
  tools: AgentToolCall[]
  pending?: boolean
  error?: boolean
}

export interface QuickDraft {
  value: string
  message: string
  busy?: boolean
  status?: 'info' | 'error'
  sessionId?: string
  messages: QuickMessage[]
}

export interface SheetMenuState {
  items: MenuEntry[]
  rect: { left: number; right: number; top: number; bottom: number; width: number; height: number }
}

export interface MenuItem {
  color?: string
  label: string
  icon?: string
  danger?: boolean
  action: () => void
}

export type MenuEntry = MenuItem | null

export type Sheet =
  | { type: 'spaces' }
  | { type: 'team' }
  | { type: 'profile' }
  | { type: 'allViews' }
  | { type: 'settings' }
  | { type: 'viewForm' }
  | { type: 'search'; q?: string }
  | { type: 'newLabel' }
  | { type: 'labels' }
  | {
      type: 'confirm'
      title: string
      text: string
      label: string
      run: () => void | Promise<void>
    }

export const state = reactive({
  ready: false,
  needsLogin: false,
  storageError: '',
  account: '',
  data: null as WorkspaceData | null,
  linear: null as LinearRuntime | null,
  teams: [] as LinearTeam[],
  offline: false,
  bootError: '',
  saving: false,
  currentView: 0,
  filter: { tab: FILTER_OPEN, ids: [] as number[] } as FilterState,
  listFilter: { tab: FILTER_OPEN, ids: [] as number[] } as FilterState,
  tool: '' as ToolMode,
  brush: null as number | null,
  pin: null as { id: string; side: 0 | 1 } | null,
  editor: null as EditorSession | null,
  quick: null as QuickDraft | null,
  filterOpen: false,
  sheet: null as Sheet | null,
  toast: null as { text: string; undo?: () => void } | null,
  menu: null as SheetMenuState | null,
  projectFilter: -1,
  range: 0,
  focusQuad: 1,
})

const adapter = new IndexedDbAdapter<Preferences>(DB_NAME)
let queue: Promise<void> = Promise.resolve()
let toastTimer: ReturnType<typeof setTimeout> | undefined
let saveErrorShown = false

interface PendingTagState {
  labels: number[]
  assignee: string | null
  delegate: string | null
}

interface PendingTagEdit {
  issueId: string
  base: PendingTagState
  current: PendingTagState
}

const pendingTagEdits = new Map<string, PendingTagEdit>()
let tagFlush: Promise<boolean> | null = null

interface PendingStatusState {
  status: string
  stateType: string
  started: string | null
  finished: string | null
}

interface PendingStatusEdit {
  issueId: string
  base: PendingStatusState
  current: PendingStatusState
}

const pendingStatusEdits = new Map<string, PendingStatusEdit>()
let statusFlush: Promise<boolean> | null = null
let statusFlushTimer: ReturnType<typeof setTimeout> | undefined
const STATUS_FLUSH_DELAY = 220

function cloneData<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function getIssue(id: string | null | undefined): Issue | undefined {
  return state.data?.board.issues.find((issue) => issue.id === id)
}

export function editorIssue(): Issue | undefined {
  return getIssue(state.editor?.id)
}

export function isShared(): boolean {
  return state.data?.board.workspace !== 'personal'
}

export function memberLabels(): MemberLabel[] {
  return state.data ? peopleOf(state.data) : []
}

export function lookupMember(id: number): MemberLabel | undefined {
  return memberLabel(id, memberLabels())
}

export function lookupMemberByWho(who: string | null | undefined): MemberLabel | undefined {
  if (!who) return undefined
  return memberLabels().find((member) => member.who === who)
}

/** Members that can be chosen as owner or agent in the editor and palette. */
export function assignableMembers(): MemberLabel[] {
  return memberLabels().filter(
    (member) => member.who !== '' && !member.app && member.assignable !== false,
  )
}

export function whoName(who: string | null | undefined): string {
  if (!who) return '未分配'
  const member = lookupMemberByWho(who)
  if (member) return member.name
  if (who === 'me') return state.data?.profile.name || '我'
  return who
}

export function faceText(who: string | null | undefined): string {
  if (!who) return '+'
  const member = lookupMemberByWho(who)
  const name = member?.name || (who === 'me' ? state.data?.profile.name : who)
  return Array.from(name || '?')[0] ?? '?'
}

export function faceClass(who: string | null | undefined): string {
  if (!who) return 'vacant'
  const member = lookupMemberByWho(who)
  if (member?.group === 'agent') return 'cyrus'
  return who
}

export function tagInfo(id: number): PseudoTag | undefined {
  if (isMemberLabelId(id)) {
    const member = lookupMember(id)
    return member ? { ...member, member, color: COLORS[member.c][0] } : undefined
  }
  if (id === 0) return { ...POCKET, color: COLORS[5][0] }
  const def = state.data?.labels.find((label) => label.id === id)
  if (!def) return undefined
  return { ...def, color: def.color || COLORS[def.c][0] }
}

export function tagName(id: number): string {
  return tagInfo(id)?.name ?? '未知标签'
}

export function labelColor(id: number): string {
  return tagInfo(id)?.color ?? COLORS[5][0]
}

export function paletteItems(): PseudoTag[] {
  const data = state.data
  if (!data) return []
  const items: PseudoTag[] = []
  if (isShared()) {
    for (const person of memberLabels()) {
      if (!person.who || person.app) continue
      if (!(person.assignable ?? true)) continue
      items.push({ ...person, color: COLORS[person.c][0] })
    }
  }
  const custom = data.labels.filter((label) => label.group === 'custom')
  const single = data.labels.filter((label) => label.group !== 'custom' && label.group !== 'project')
  const projects = data.labels.filter((label) => label.group === 'project')
  for (const label of [...custom, ...single, ...projects]) {
    const info = tagInfo(label.id)
    if (info) items.push(info)
  }
  const pocket = tagInfo(0)
  if (pocket && data.labels.some((label) => label.group === 'project')) items.push(pocket)
  return items
}

export function visibleIssues(): Issue[] {
  const data = state.data
  if (!data) return []
  return data.board.issues.filter((issue) =>
    matchesFilter(issue, state.filter, data.labels, isShared(), memberLabels()),
  )
}

export function issueTagList(issue: Issue): number[] {
  return state.data ? tagsOf(issue, state.data.labels) : []
}

export function issueQuad(issue: Issue): number {
  return state.data ? quadOf(issue, state.data.labels) : 0
}

export function issueProject(issue: Issue): number {
  return state.data ? projectOf(issue, state.data.labels) : 0
}

export function listTagsForRow(issue: Issue): { visible: number[]; hidden: number } {
  const data = state.data
  if (!data) return { visible: [], hidden: 0 }
  const all = tagsOf(issue, data.labels)
  if (!data.tagLimit) return { visible: [], hidden: all.length }
  return { visible: all.slice(0, data.tagLimit), hidden: Math.max(0, all.length - data.tagLimit) }
}

export function currentSavedView(): SavedView | undefined {
  return state.data ? findSavedView(state.data, state.currentView) : undefined
}

export function viewChangedFromSaved(): boolean {
  const saved = currentSavedView()
  if (!saved) return false
  return (
    saved.tab !== state.filter.tab ||
    saved.ids.length !== state.filter.ids.length ||
    state.filter.ids.some((id) => !saved.ids.includes(id))
  )
}

export function showCriteria(): boolean {
  return state.filter.ids.length > 0 || state.filter.tab !== FILTER_OPEN || !!currentSavedView()
}

export function notify(text: string, undo?: () => void): void {
  if (state.tool && !undo) {
    showToolTip(text)
    return
  }
  if (toastTimer) clearTimeout(toastTimer)
  state.toast = { text, undo }
  toastTimer = setTimeout(
    () => {
      state.toast = null
      toastTimer = undefined
    },
    undo ? 6200 : 2900,
  )
}

export function clearToast(): void {
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = undefined
  state.toast = null
}

export function undoToast(): void {
  const undo = state.toast?.undo
  clearToast()
  undo?.()
}

export function persist(): Promise<void> {
  const snapshot = state.data ? cloneData(state.data) : null
  if (!snapshot) return queue
  const account = snapshot.board.account
  const workspace = snapshot.board.workspace
  const token = sessionToken()
  queue = queue
    .then(async () => {
      try {
        // Task snapshots are scoped to the signed-in tab. Only UI preferences persist.
        const { filters, order, favorites, mobileViews, home, nextViewId, tagLimit, orb } = snapshot
        await adapter.save(account, workspace, {
          filters,
          order,
          favorites,
          mobileViews,
          home,
          nextViewId,
          tagLimit,
          orb,
        })
        if (!token || token !== sessionToken()) return
        sessionStorage.setItem(`shixu.cache.${account}.${workspace}`, JSON.stringify(snapshot))
        state.storageError = ''
        saveErrorShown = false
      } catch (error) {
        state.storageError = '本地缓存暂时无法保存；Linear 数据仍以服务端为准。'
        if (!saveErrorShown) {
          saveErrorShown = true
          notify('本地缓存写入失败，界面偏好可能不会保留')
        }
        console.warn(error)
      }
    })
    .catch(() => undefined)
  return queue
}

export async function flush(): Promise<void> {
  await queue
}

function requireOnline(): LinearRuntime | null {
  const runtime = state.linear
  if (!runtime || state.offline) {
    notify('当前为离线缓存，只能查看；请连接网络后重试')
    return null
  }
  return runtime
}

async function fieldsForTags(ids: number[], issue?: Issue, previous?: number[]) {
  const runtime = state.linear
  if (!runtime) return null
  try {
    for (const id of ids) {
      const def = runtime.labelDefs.find((item) => item.id === id)
      if (def && !def.remoteId && (def.group === 'importance' || def.group === 'urgency')) {
        // Only create a missing team label when a user actually saves it.
        addRuntimeLabel(runtime, await apiCreateLabel(def.name, runtime.team.id))
      }
    }
    if (runtime !== state.linear) return null
    return tagFields(runtime.labelDefs, ids, previous ?? (issue ? issueLabelIds(issue) : []))
  } catch (error) {
    notify(linearErrorMessage(error))
    return null
  }
}

function userIdForRemote(who: string | null): string | null {
  if (!who) return null
  return who === 'me' ? (state.linear?.viewer.id ?? null) : who
}

function stateForStatus(status: Issue['status']): LinearState | undefined {
  return state.linear?.states.find((item) => item.id === status)
}

function installApiIssue(apiIssue: LinearIssue, comments?: Comment[]): Issue | null {
  const runtime = state.linear
  if (!runtime || !state.data || apiIssue.team_id !== runtime.team.id) return null
  const existing = state.data.board.issues.find((issue) => issue.id === apiIssue.id)
  const mapped = mapLinearIssue(runtime, apiIssue, comments ?? existing?.comments ?? [])
  if (
    mapped.parent &&
    !state.data.board.issues.some((issue) => issue.id === mapped.parent) &&
    mapped.parent !== mapped.id
  ) {
    mapped.parent = null
  }
  applyPendingTagState(mapped)
  applyPendingStatusState(mapped)
  state.data.labels = runtime.labelDefs
  state.data.board.issues = replaceIssueKeepingOrder(state.data.board.issues, mapped)
  void persist()
  return mapped
}

function nextUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const text = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
    return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(16, 20)}-${text.slice(20)}`
  }
  return '00000000-0000-4000-8000-000000000000'
}

export function runActions(actions: Action[]): { ok: boolean; error?: string } {
  const data = state.data
  if (!data) return { ok: false, error: '数据尚未载入' }
  let board = data.board
  try {
    for (const action of actions) board = apply(board, action)
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
  data.board = board
  void persist()
  return { ok: true }
}

function cleanupAfterRestore(): void {
  const data = state.data
  if (!data) return
  if (!data.order.includes(state.currentView)) state.currentView = 0
  if (!findSavedView(data, state.currentView) && state.currentView !== 0) {
    state.currentView = 0
  }
  state.filter.ids = state.filter.ids.filter((id) => tagInfo(id))
  if (state.currentView === 0) {
    state.filter = { tab: state.filter.tab, ids: [...state.filter.ids] }
    state.listFilter = state.filter
  }
}

function storedJson<T>(key: string, fallback: T): T {
  try {
    const raw = sessionStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function storeJson(key: string, value: unknown): void {
  try {
    sessionStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Browser preferences are optional.
  }
}

function validFilterId(data: WorkspaceData, id: number): boolean {
  return (
    id === 0 ||
    data.labels.some((label) => label.id === id) ||
    (data.members ?? []).some((member) => member.id === id)
  )
}

type Preferences = Pick<
  WorkspaceData,
  'filters' | 'favorites' | 'mobileViews' | 'order' | 'home' | 'nextViewId' | 'tagLimit' | 'orb'
>

export function mergePreferences(remote: WorkspaceData, source: Preferences | null): WorkspaceData {
  if (!source) return remote
  const data = cloneData(remote)
  const memberIds = new Set((data.members ?? []).map((member) => member.id))
  function restoreTab(tab: string | number): string {
    if (tab === -1 || tab === FILTER_ALL) return FILTER_ALL
    const item = data.board.states.find((state) =>
      typeof tab === 'number'
        ? state.type === ['unstarted', 'started', 'completed'][tab]
        : state.id === tab,
    )
    return item?.id ?? FILTER_OPEN
  }
  const filters = (source.filters ?? [])
    .map((filter) => ({
      ...filter,
      tab: restoreTab(filter.tab),
      ids: filter.ids.filter(
        (id) => validFilterId(data, id) || (isMemberLabelId(id) && memberIds.has(id)),
      ),
    }))
    .filter((filter) => typeof filter.name === 'string')
  data.filters = filters
  const order = (source.order ?? []).filter(
    (id) => BUILTIN_VIEWS.some((view) => view.id === id) || filters.some((filter) => filter.id === id),
  )
  for (const builtin of BUILTIN_VIEWS) {
    if (!order.includes(builtin.id)) order.push(builtin.id)
  }
  for (const filter of filters) {
    if (!order.includes(filter.id)) order.push(filter.id)
  }
  data.favorites = validFavorites(data, source.favorites)
  data.order = order
  data.mobileViews = source.mobileViews
  data.mobileViews = mobileSlots(data)
  data.home = order.includes(source.home) ? source.home : 0
  data.nextViewId = Math.max(data.nextViewId, ...filters.map((filter) => filter.id + 1))
  data.tagLimit = source.tagLimit
  data.orb = source.orb ?? null
  return data
}

async function fetchCommentsByIssue(issues: LinearIssue[]): Promise<Map<string, LinearComment[]>> {
  const result = new Map<string, LinearComment[]>()
  let cursor = 0
  const workers = Array.from({ length: Math.min(4, issues.length) }, async () => {
    while (cursor < issues.length) {
      const issue = issues[cursor++]
      result.set(issue.id, await fetchComments(issue.id))
    }
  })
  await Promise.all(workers)
  return result
}

async function fetchRemoteTeamData(
  preferredTeamId: string | null,
  preferences: WorkspaceData | null,
): Promise<{ data: WorkspaceData; runtime: LinearRuntime; teams: LinearTeam[] }> {
  const viewer = await fetchViewer()
  const teams = await fetchTeams()
  if (!teams.length) throw new Error('当前 Linear 工作区没有可访问的团队。')
  const team = teams.find((item) => item.id === preferredTeamId) ?? teams[0]
  const [states, labels, users, issues, projects] = await Promise.all([
    fetchTeamStates(team.id),
    fetchLabels(),
    fetchUsers(),
    fetchIssues(team.id),
    fetchProjects(team.id),
  ])
  const commentMap = await fetchCommentsByIssue(issues)
  const runtime = buildLinearRuntime({ viewer, teams, team, states, users, labels, issues, projects })
  const remote = mapLinearWorkspace(runtime, issues, commentMap)
  const source = preferences ?? (await adapter.load(viewer.id, team.id).catch(() => null))
  return { data: mergePreferences(remote, source), runtime, teams }
}
const emptyFilter = (): FilterState => ({ tab: FILTER_OPEN, ids: [] })

function resetUiForData(data: WorkspaceData): void {
  state.currentView = data.order.includes(data.home) ? data.home : 0
  const saved = findSavedView(data, state.currentView)
  state.listFilter = emptyFilter()
  if (state.currentView === 0) {
    state.filter = emptyFilter()
  } else if (saved) {
    state.filter = { tab: saved.tab, ids: [...saved.ids] }
  } else {
    state.filter = emptyFilter()
  }
  state.tool = ''
  state.brush = null
  state.pin = null
  state.editor = null
  closeQuick()
  state.filterOpen = false
  state.sheet = null
  state.menu = null
  state.projectFilter = -1
  state.range = 0
  state.focusQuad = 1
  clearToast()
}

function applyLoaded(data: WorkspaceData, options: { resetUi: boolean }): void {
  for (const issue of data.board.issues) {
    const pending = pendingStatusEdits.get(issue.id)
    if (pending) applyStatusState(issue, pending.current)
  }
  state.data = data
  if (options.resetUi) {
    resetUiForData(data)
  } else {
    if (!data.order.includes(state.currentView)) state.currentView = data.home
    cleanupAfterRestore()
    if (state.currentView === 0) {
      state.listFilter = { tab: state.filter.tab, ids: [...state.filter.ids] }
    }
  }
  state.account = data.board.account
  try {
    sessionStorage.setItem(ACCOUNT_KEY, data.board.account)
    sessionStorage.setItem(WORKSPACE_KEY, data.board.workspace)
  } catch {
    // Optional preferences.
  }
  void persist()
}

function applyOfflineData(
  data: WorkspaceData,
  teams: LinearTeam[],
  options: { resetUi: boolean },
): void {
  state.linear = null
  state.offline = true
  state.teams = teams
  applyLoaded(data, options)
  state.account = data.board.account
  notify('离线：正在显示最近缓存，写入已停用')
}

let expiryTimer: number | undefined
export async function init(): Promise<void> {
  void adapter.migrateLinearCache().catch(() => {
    state.storageError = '旧版缓存清理失败'
  })
  try {
    for (const key of [ACCOUNT_KEY, WORKSPACE_KEY, TEAMS_KEY]) localStorage.removeItem(key)
  } catch {
    /* Storage may be disabled. */
  }
  state.needsLogin = !sessionToken()
  if (state.needsLogin) return
  window.clearTimeout(expiryTimer)
  function checkExpiry(): void {
    if (!sessionToken()) return location.reload()
    // Browsers clamp a single timeout at roughly 24.8 days.
    expiryTimer = window.setTimeout(
      checkExpiry,
      Math.min(2_000_000_000, sessionExpiry() - Date.now() + 100),
    )
  }
  checkExpiry()
  state.bootError = ''
  state.storageError = ''
  let savedTeam: string | null = null
  let savedViewer: string | null = null
  try {
    savedTeam = sessionStorage.getItem(WORKSPACE_KEY)
    savedViewer = sessionStorage.getItem(ACCOUNT_KEY)
  } catch {
    // Browser storage is optional.
  }
  const cachedTeams = storedJson<LinearTeam[]>(TEAMS_KEY, [])

  try {
    const result = await fetchRemoteTeamData(savedTeam, null)
    state.linear = result.runtime
    state.teams = result.teams
    state.offline = false
    state.bootError = ''
    applyLoaded(result.data, { resetUi: true })
    storeJson(TEAMS_KEY, result.teams)
    state.ready = true
    return
  } catch (error) {
    console.warn(error)
    const fallbackTeam = savedTeam ?? cachedTeams[0]?.id ?? null
    if (error instanceof LinearApiError && error.status === 0 && savedViewer && fallbackTeam) {
      try {
        const cached = storedJson<WorkspaceData | null>(
          `shixu.cache.${savedViewer}.${fallbackTeam}`,
          null,
        )
        if (cached) {
          applyOfflineData(cached, cachedTeams, { resetUi: true })
          state.ready = true
          return
        }
      } catch (cacheError) {
        console.warn(cacheError)
      }
    }
    state.linear = null
    state.offline = false
    state.data = null
    state.teams = cachedTeams
    state.bootError = linearErrorMessage(error)
    state.ready = true
  }
}

export async function switchWorkspace(workspace: WorkspaceId): Promise<void> {
  if (state.data?.board.workspace === workspace) {
    state.sheet = null
    return
  }
  await flushPendingTagEdits()
  await flushPendingStatusEdits()
  await flush()
  state.sheet = null
  if (state.offline) {
    try {
      const cached = storedJson<WorkspaceData | null>(`shixu.cache.${state.account}.${workspace}`, null)
      if (!cached) {
        notify('该团队还没有离线缓存，请连接网络后打开')
        return
      }
      applyOfflineData(cached, state.teams, { resetUi: true })
    } catch (error) {
      notify(`无法切换团队：${errorMessage(error)}`)
    }
    return
  }
  try {
    const result = await fetchRemoteTeamData(workspace, null)
    state.linear = result.runtime
    state.teams = result.teams
    state.offline = false
    applyLoaded(result.data, { resetUi: true })
    storeJson(TEAMS_KEY, result.teams)
    state.ready = true
  } catch (error) {
    notify(`无法切换团队：${linearErrorMessage(error)}`)
    if (!(error instanceof LinearApiError) || error.status !== 0) return
    try {
      const cached = storedJson<WorkspaceData | null>(`shixu.cache.${state.account}.${workspace}`, null)
      if (cached) applyOfflineData(cached, state.teams, { resetUi: true })
    } catch {
      // Keep the current team when there is no fallback.
    }
  }
}

export async function refreshCurrentTeam(options: { resetUi?: boolean } = {}): Promise<boolean> {
  const current = state.data
  if (!current) {
    await init()
    return !state.bootError
  }
  await flushPendingTagEdits()
  await flushPendingStatusEdits()
  try {
    const result = await fetchRemoteTeamData(current.board.workspace, current)
    state.linear = result.runtime
    state.teams = result.teams
    state.offline = false
    state.bootError = ''
    applyLoaded(result.data, { resetUi: options.resetUi ?? false })
    storeJson(TEAMS_KEY, result.teams)
    return true
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
}

export async function retryConnection(): Promise<void> {
  if (state.data) {
    await refreshCurrentTeam({ resetUi: false })
    return
  }
  await init()
}

export function setTool(mode: ToolMode): void {
  state.tool = mode
  state.pin = null
  state.brush = null
  state.menu = null
  clearToolTip()
  if (mode === '') void flushPendingTagEdits()
}

export function openSheet(sheet: Sheet, keepTool = false): void {
  closeQuick()
  state.menu = null
  if (!keepTool) {
    state.tool = ''
    clearToolTip()
    state.brush = null
    state.pin = null
    void flushPendingTagEdits()
  }
  state.filterOpen = false
  state.sheet = sheet
}

export function closeSheet(): void {
  state.sheet = null
}

export function openFilter(): void {
  closeQuick()
  state.menu = null
  state.tool = ''
  state.brush = null
  state.pin = null
  state.filterOpen = true
  void flushPendingTagEdits()
}

export function closeFilter(): void {
  state.filterOpen = false
}

export function setFilterTab(tab: string): void {
  state.filter.tab = tab
  if (state.currentView === 0) {
    state.listFilter = { tab: state.filter.tab, ids: [...state.filter.ids] }
  }
}

export function toggleFilterLabel(id: number): void {
  const index = state.filter.ids.indexOf(id)
  if (index >= 0) state.filter.ids.splice(index, 1)
  else state.filter.ids.push(id)
  if (state.currentView === 0) {
    state.listFilter = { tab: state.filter.tab, ids: [...state.filter.ids] }
  }
}

export function removeFilterLabel(id: number): void {
  state.filter.ids = state.filter.ids.filter((item) => item !== id)
  if (state.currentView === 0) {
    state.listFilter = { tab: state.filter.tab, ids: [...state.filter.ids] }
  }
}

export function resetCurrentFilter(): void {
  const saved = currentSavedView()
  if (!saved) {
    state.filter = emptyFilter()
    state.listFilter = emptyFilter()
    return
  }
  state.filter = { tab: saved.tab, ids: [...saved.ids] }
}

export function confirmFilterUpdate(): void {
  const saved = currentSavedView()
  if (!saved) return
  openSheet({
    type: 'confirm',
    title: '更新已保存条件？',
    text: `当前临时筛选将替换「${saved.name}」的原条件。要保留两套条件，请取消并另存。`,
    label: '确认更新',
    run: () => {
      if (currentSavedView() === saved) updateCurrentSavedFilter()
    },
  })
}

export function updateCurrentSavedFilter(): void {
  const saved = currentSavedView()
  if (!saved) return
  saved.tab = state.filter.tab
  saved.ids = [...state.filter.ids]
  void persist()
  notify('已更新筛选视图')
}

export function openViewForm(): void {
  state.filterOpen = false
  openSheet({ type: 'viewForm' })
}

export function createSavedView(name: string): string | null {
  const data = state.data
  if (!data) return '数据尚未载入'
  const trimmed = name.trim()
  if (!trimmed) return '请填写视图名称'
  const existing = [
    ...BUILTIN_VIEWS.flatMap((view) => [view.name, view.short]),
    ...data.filters.map((filter) => filter.name),
  ]
  if (existing.some((item) => item.toLowerCase() === trimmed.toLowerCase())) {
    return '名称已使用，请换一个名称'
  }
  const id = data.nextViewId++
  const saved: SavedView = {
    id,
    name: trimmed,
    tab: state.filter.tab,
    ids: [...state.filter.ids],
  }
  data.filters.push(saved)
  data.order.push(id)
  if (state.currentView === 0) {
    state.listFilter = { tab: FILTER_OPEN, ids: [] }
  }
  state.currentView = id
  state.filter = { tab: saved.tab, ids: [...saved.ids] }
  state.filterOpen = false
  void persist()
  return null
}

export function deleteSavedView(id: number): boolean {
  const data = state.data
  if (!data || !findSavedView(data, id)) return false
  if (state.currentView === id) gotoView(0)
  const removed = removeSavedView(data, id)
  if (!removed) return false
  void persist()
  notify(`已删除视图「${removed.name}」`)
  return true
}

export function openDeleteViewConfirm(id: number): void {
  const data = state.data
  const saved = data ? findSavedView(data, id) : undefined
  if (!saved) return
  openSheet({
    type: 'confirm',
    title: '删除筛选视图？',
    text: `仅移除「${saved.name}」，所有任务和标签都会保留。`,
    label: '删除视图',
    run: () => {
      deleteSavedView(id)
    },
  })
}

export function setHomeView(id: number): void {
  const data = state.data
  if (!data || !data.order.includes(id)) return
  data.home = id
  void persist()
}

export function setTagLimit(limit: number): void {
  if (!state.data) return
  state.data.tagLimit = limit
  void persist()
}

export function setMobileSlot(index: number, id: number): void {
  if (!state.data) return
  replaceMobileSlot(state.data, index, id)
  void persist()
}

export function toggleFavorite(id: number): void {
  const data = state.data
  if (!data || !findSavedView(data, id)) return
  data.mobileViews ??= mobileSlots(data)
  const pins = validFavorites(data, data.favorites)
  if (!pins.includes(id) && pins.length >= PIN_LIMIT) return
  data.favorites = pins.includes(id) ? pins.filter((item) => item !== id) : [...pins, id]
  void persist()
}

export function shiftView(id: number, step: number): void {
  const data = state.data
  if (!data) return
  const index = data.order.indexOf(id)
  const target = index + step
  if (index < 0 || target < 0 || target >= data.order.length) return
  const [moved] = data.order.splice(index, 1)
  data.order.splice(target, 0, moved)
  void persist()
}

export function gotoView(id: number): void {
  const data = state.data
  if (!data || !data.order.includes(id)) return
  if (state.currentView === 0) {
    state.listFilter = { tab: state.filter.tab, ids: [...state.filter.ids] }
  }
  state.currentView = id
  closeQuick()
  state.menu = null
  state.pin = null
  state.brush = null
  state.filterOpen = false
  if (!isListView(data, id)) {
    state.tool = ''
    clearToolTip()
    void flushPendingTagEdits()
    return
  }
  if (id === 0) {
    state.filter = { tab: state.listFilter.tab, ids: [...state.listFilter.ids] }
  } else {
    const saved = findSavedView(data, id)
    state.filter = saved ? { tab: saved.tab, ids: [...saved.ids] } : { tab: FILTER_OPEN, ids: [] }
  }
}

export function openMenu(anchor: HTMLElement, items: MenuEntry[]): void {
  const rect = anchor.getBoundingClientRect()
  state.menu = {
    items,
    rect: {
      left: rect.left,
      right: rect.right,
      top: rect.top,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    },
  }
}

export function closeMenu(): void {
  state.menu = null
}

export function openListStatusMenu(anchor: HTMLElement): void {
  if (!state.data) return
  const entries = [
    { id: FILTER_OPEN, name: '未关闭', color: '' },
    ...orderedStates(state.data.board),
    { id: FILTER_ALL, name: '全部', color: '' },
  ]
  openMenu(
    anchor,
    entries.map(({ id, name, color }) => ({
      label: name + (state.filter.tab === id ? ' ✓' : ''),
      color,
      icon: id === FILTER_ALL ? 'inbox' : 'list-checks',
      action: () => setFilterTab(id),
    })),
  )
}

export function openIssueStatusMenu(id: string, anchor: HTMLElement): void {
  const issue = getIssue(id)
  if (!issue || !state.data) return
  openMenu(
    anchor,
    orderedStates(state.data.board).map((item) => ({
      label: item.name + (issue.status === item.id ? ' ✓' : ''),
      color: item.color,
      icon: 'circle-dot',
      action: () => updateStatus(id, item.id),
    })),
  )
}

export function openTaskMenu(id: string, anchor: HTMLElement): void {
  const issue = getIssue(id)
  if (!issue) return
  const hasChildren = !!state.data?.board.issues.some((item) => item.parent === id)
  openMenu(anchor, [
    { label: '编辑任务', icon: 'pencil', action: () => openEditor(id) },
    { label: '添加子任务', icon: 'list-plus', action: () => openNew(id) },
    { label: '上移', icon: 'arrow-up', action: () => shiftIssue(id, -1) },
    { label: '下移', icon: 'arrow-down', action: () => shiftIssue(id, 1) },
    null,
    {
      label: '删除任务',
      icon: 'trash-2',
      danger: true,
      action: () =>
        openSheet({
          type: 'confirm',
          title: '删除任务？',
          text: issue.title + (hasChildren ? '（子任务会保留）' : ''),
          label: '删除',
          run: () => {
            void removeIssue(id)
          },
        }),
    },
  ])
}

export async function updateStatus(id: string, status: string): Promise<boolean> {
  const issue = getIssue(id)
  if (!issue || !status || issue.status === status) return false
  if (!requireOnline()) return false
  const target = stateForStatus(status)
  if (!target) {
    notify('当前团队没有可用的 Linear 状态')
    return false
  }
  const pending = pendingStatusEditFor(issue)
  const result = runActions([{ type: 'status', id: issue.id, status, at: todayISO() }])
  if (!result.ok) {
    if (sameStatusState(pending.current, pending.base)) pendingStatusEdits.delete(issue.id)
    notify(result.error ?? '状态修改失败')
    return false
  }
  const updated = getIssue(issue.id)
  if (updated) syncPendingStatusEdit(pending, updated)
  notify(`${issue.identifier} · ${target.name}`)
  scheduleStatusFlush()
  return true
}

export async function moveIssue(id: string, anchor: string, after: boolean): Promise<boolean> {
  if (id === anchor) return false
  const runtime = requireOnline()
  const data = state.data
  if (!runtime || !data) return false
  const current = data.board.issues.find((issue) => issue.id === id)
  const target = data.board.issues.find((issue) => issue.id === anchor)
  if (!current || !target) return false

  const rest = data.board.issues.filter((issue) => issue.id !== id)
  const anchorIndex = rest.findIndex((issue) => issue.id === anchor)
  if (anchorIndex < 0) return false
  const insertAt = anchorIndex + (after ? 1 : 0)
  const previous = rest[insertAt - 1]
  const following = rest[insertAt]
  const orderOf = (issue: Issue, fallback: number): number => issue.sortOrder ?? fallback * 1000
  const previousOrder = previous ? orderOf(previous, rest.indexOf(previous)) : null
  const followingOrder = following ? orderOf(following, rest.indexOf(following)) : null
  let newOrder: number
  if (previousOrder !== null && followingOrder !== null) {
    newOrder = (previousOrder + followingOrder) / 2
  } else if (previousOrder !== null) {
    newOrder = previousOrder + 1000
  } else if (followingOrder !== null) {
    newOrder = followingOrder - 1000
  } else {
    newOrder = current.sortOrder ?? 0
  }

  try {
    const updated = await apiUpdateIssue(current.id, { sort_order: newOrder })
    const moved = runActions([{ type: 'move', id, anchor, after }])
    if (!moved.ok) {
      notify(moved.error ?? '排序失败')
      return false
    }
    const issue = getIssue(id)
    if (issue) {
      issue.sortOrder = updated.sort_order ?? newOrder
      void persist()
    }
    return true
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
}

export async function shiftIssue(id: string, step: number): Promise<boolean> {
  const list = visibleIssues()
  const index = list.findIndex((issue) => issue.id === id)
  const target = list[index + step]
  if (index < 0) return false
  if (!target) {
    notify('已在边界')
    return false
  }
  return moveIssue(id, target.id, step > 0)
}

export async function removeIssue(id: string): Promise<boolean> {
  const issue = getIssue(id)
  if (!issue) return false
  if (!requireOnline()) return false
  await flushPendingStatusEdits()
  const children = state.data?.board.issues.filter((item) => item.parent === id) ?? []
  for (const child of children) {
    try {
      const updated = await apiUpdateIssue(child.id, { parent_id: null })
      installApiIssue(updated)
    } catch (error) {
      notify(`无法解除子任务 ${child.identifier} 的父引用，任务未删除：${linearErrorMessage(error)}`)
      return false
    }
  }
  try {
    await apiDeleteIssue(issue.id)
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
  const result = runActions([{ type: 'remove', id }])
  if (!result.ok) {
    notify(result.error ?? '删除失败')
    return false
  }
  notify('已删除任务')
  return true
}

export function openEditor(id: string, active = 'comments'): void {
  const data = state.data
  const issue = getIssue(id)
  if (!data || !issue) return
  state.menu = null
  state.tool = ''
  state.brush = null
  state.pin = null
  closeQuick()
  state.filterOpen = false
  state.sheet = null
  void flushPendingTagEdits()
  void flushPendingStatusEdits()
  state.editor = {
    id: issue.id,
    identifier: issue.identifier,
    title: issue.title,
    details: issue.details,
    stateId: issue.status,
    due: issue.due,
    labels: issueLabelIds(issue),
    parent: issue.parent,
    deps: [...issue.deps],
    assignee: issue.assignee,
    delegate: issue.delegate,
    newChildren: [],
    reply: '',
    active,
    error: '',
    childKey: 1,
  }
}

export function openNew(parentId?: string | null): void {
  const data = state.data
  if (!data) return
  const parent = parentId ? getIssue(parentId) : undefined
  const labels: number[] = []
  if (parent) {
    const project = projectOf(parent, data.labels)
    if (project) labels.push(project)
  }
  state.menu = null
  state.tool = ''
  state.brush = null
  state.pin = null
  closeQuick()
  state.filterOpen = false
  state.sheet = null
  void flushPendingTagEdits()
  state.editor = {
    id: null,
    identifier: '',
    title: '',
    details: '',
    stateId: defaultStateFor(data.board)?.id ?? '',
    due: null,
    labels,
    parent: parent?.id ?? null,
    deps: [],
    assignee: null,
    delegate: null,
    newChildren: [],
    reply: '',
    active: '',
    error: '',
    childKey: 1,
  }
}

export function closeEditor(): void {
  state.editor = null
}

interface QuickTurn {
  controller: AbortController
  draft: QuickDraft
  assistantId: string
}

let quickTurn: QuickTurn | null = null
const quickTypewriters = new Map<string, Typewriter>()

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches === true
}

function stopQuickActivity(): void {
  quickTurn?.controller.abort()
  quickTurn = null
  for (const writer of quickTypewriters.values()) writer.stop()
  quickTypewriters.clear()
}

function quickLocalId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${random}`
}

function quickSessionTitle(text: string): string {
  const clean = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > 30 ? `${clean.slice(0, 30)}…` : clean
}

function quickMessageFor(role: 'user' | 'assistant', content: string): QuickMessage {
  return {
    id: quickLocalId(role === 'user' ? 'quick-user' : 'quick-assistant'),
    role,
    content,
    display: content,
    created_at: new Date().toISOString(),
    tools: [],
  }
}

function findQuickMessage(draft: QuickDraft, id: string): QuickMessage | undefined {
  return draft.messages.find((message) => message.id === id)
}

export function openQuick(): void {
  if (!state.data) return
  state.menu = null
  state.tool = ''
  state.brush = null
  state.pin = null
  state.filterOpen = false
  state.sheet = null
  stopQuickActivity()
  state.quick = {
    value: '',
    message: '',
    busy: false,
    messages: [],
  }
  void flushPendingTagEdits()
}

export function closeQuick(): void {
  stopQuickActivity()
  state.quick = null
}

function findIssueByRef(raw: string): Issue | undefined {
  const board = state.data?.board
  if (!board) return undefined
  const text = raw
    .trim()
    .replace(/^任务\s*/u, '')
    .replace(/^#/u, '')
    .toLowerCase()
  if (!text) return undefined
  const exact = board.issues.find(
    (issue) => issue.identifier.toLowerCase() === text || issue.identifier.toLowerCase() === `#${text}`,
  )
  if (exact) return exact
  if (/^\d+$/u.test(text)) {
    const number = Number(text)
    return board.issues.find(
      (issue) => issue.identifier.endsWith(`-${text}`) || Number(issue.id) + 800 === number,
    )
  }
  return undefined
}

function findQuickTargets(raw: string): Issue[] {
  const data = state.data
  if (!data) return []
  const text = raw.trim()
  const numeric = text.replace(/^任务\s*/u, '').replace(/^#/u, '')
  if (/^\d+$/u.test(numeric) || /^[a-z]+-\d+$/iu.test(numeric)) {
    const issue = findIssueByRef(numeric)
    return issue ? [issue] : []
  }
  const needle = text.toLowerCase()
  if (!needle) return []
  return data.board.issues.filter(
    (issue) =>
      issue.title.toLowerCase().includes(needle) || issue.identifier.toLowerCase().includes(needle),
  )
}

function quickTarget(raw: string): Issue | null {
  const targets = findQuickTargets(raw)
  if (targets.length === 1) return targets[0]
  notify(targets.length ? '匹配多项，请选择具体任务' : '没有找到该任务，可点右上角新建')
  openSheet({ type: 'search', q: raw.trim() })
  return null
}

function quickError(message: string): void {
  if (!state.quick) return
  state.quick.busy = false
  state.quick.status = 'error'
  state.quick.message = message
}

function quickMessage(issue: Issue, suffix: string): void {
  notify(`${issue.identifier} · ${suffix}`)
  closeQuick()
}

async function createRemoteIssue(
  title: string,
  options: {
    details?: string
    status?: Issue['status']
    parent?: string | null
    labels?: number[]
    assignee?: string | null
    delegate?: string | null
    due?: string | null
  } = {},
): Promise<Issue | null> {
  const runtime = requireOnline()
  const data = state.data
  if (!runtime || !data) return null
  const fields = await fieldsForTags(options.labels ?? [])
  if (!fields) return null
  const stateItem = options.status ? stateForStatus(options.status) : defaultStateFor(data.board)
  const payload: Parameters<typeof apiCreateIssue>[0] = {
    title,
    team_id: data.board.workspace,
  }
  if (options.details) payload.description = options.details
  if (stateItem) payload.state_id = stateItem.id
  if (options.parent) payload.parent_id = options.parent
  Object.assign(payload, fields)
  const assignee = userIdForRemote(options.assignee ?? null)
  if (assignee) payload.assignee_id = assignee
  const delegate = userIdForRemote(options.delegate ?? null)
  if (delegate) payload.delegate_id = delegate
  if (options.due) payload.due_date = options.due
  try {
    const created = await apiCreateIssue(payload)
    return installApiIssue(created)
  } catch (error) {
    notify(linearErrorMessage(error))
    return null
  }
}

export async function submitQuickInput(raw: string): Promise<boolean> {
  const data = state.data
  const draft = state.quick
  if (!data || !draft || draft.busy) return false
  const text = raw.trim()
  if (!text) return false
  const command = parseQuickInput(text)

  if (command.kind === 'search') {
    closeQuick()
    openSheet({ type: 'search', q: command.query })
    return true
  }

  if (!state.linear || state.offline) {
    quickError('当前离线，只能搜索；连接网络后再修改')
    return false
  }

  draft.busy = true
  draft.status = undefined
  draft.message = ''
  draft.value = ''
  let sessionId = draft.sessionId
  let createdSession = false
  if (!sessionId) {
    try {
      const created = await createAgentSession(quickSessionTitle(text) || undefined)
      if (state.quick !== draft) {
        void apiArchiveAgentSession(created.id).catch(() => {})
        return false
      }
      sessionId = created.id
      createdSession = true
      draft.sessionId = sessionId
    } catch (error) {
      if (state.quick === draft) {
        if (!draft.value) draft.value = text
        draft.busy = false
        draft.status = 'error'
        draft.message = agentErrorMessage(error)
      }
      return false
    }
  }
  if (!sessionId) return false
  if (state.quick !== draft) return false

  const user = quickMessageFor('user', text)
  const assistant = quickMessageFor('assistant', '')
  assistant.pending = true
  draft.messages.push(user, assistant)
  void runQuickTurn(draft, text, user.id, assistant.id, sessionId, createdSession)
  return true
}

async function runQuickTurn(
  draft: QuickDraft,
  text: string,
  userId: string,
  assistantId: string,
  sessionId: string,
  createdSession: boolean,
): Promise<void> {
  const controller = new AbortController()
  quickTurn = { controller, draft, assistantId }
  const writer = new Typewriter({
    immediate: prefersReducedMotion(),
    onUpdate: (visible) => {
      if (state.quick !== draft) return
      const message = findQuickMessage(draft, assistantId)
      if (message) message.display = visible
    },
    onDrained: () => {
      quickTypewriters.delete(assistantId)
    },
  })
  quickTypewriters.set(assistantId, writer)
  try {
    const result = await runAgentTurn({
      sessionId,
      message: text,
      context: {
        teamId: state.data?.board.workspace,
        today: todayISO(),
        view: state.data ? viewInfo(state.data, state.currentView).name : undefined,
      },
      signal: controller.signal,
      onDelta: (delta) => {
        if (state.quick !== draft) return
        const message = findQuickMessage(draft, assistantId)
        if (!message) return
        message.content += delta
        writer.push(delta)
      },
      onTool: (tool) => {
        if (state.quick !== draft) return
        findQuickMessage(draft, assistantId)?.tools.push(tool)
      },
    })
    if (state.quick !== draft || result.kind === 'aborted') return
    const assistant = findQuickMessage(draft, assistantId)
    if (result.kind === 'done') {
      if (assistant) {
        if (result.reply && result.reply !== assistant.content) {
          if (result.reply.startsWith(assistant.content)) {
            const suffix = result.reply.slice(assistant.content.length)
            assistant.content = result.reply
            writer.push(suffix)
          } else {
            writer.stop()
            quickTypewriters.delete(assistantId)
            assistant.content = result.reply
            assistant.display = result.reply
          }
        }
        assistant.pending = false
        writer.finish()
      }
      if (result.changed) void refreshCurrentTeam({ resetUi: false })
      return
    }
    if (result.rawDetail === 'Agent is not configured.') {
      writer.stop()
      quickTypewriters.delete(assistantId)
      draft.messages = draft.messages.filter(
        (message) => message.id !== userId && message.id !== assistantId,
      )
      if (createdSession) {
        draft.sessionId = undefined
        void apiArchiveAgentSession(sessionId).catch(() => {})
      }
      draft.status = undefined
      draft.message = ''
      await submitLocalQuickInput(text)
      if (state.quick === draft && draft.status === 'error' && !draft.value) {
        draft.value = text
      }
      return
    }
    if (assistant) {
      assistant.pending = false
      assistant.error = true
      if (!assistant.content) {
        writer.stop()
        quickTypewriters.delete(assistantId)
        assistant.content = result.detail
        assistant.display = result.detail
      } else {
        writer.finish()
      }
    }
    draft.status = 'error'
    draft.message = result.detail
  } catch (error) {
    if (state.quick !== draft) return
    const assistant = findQuickMessage(draft, assistantId)
    if (assistant) {
      assistant.pending = false
      assistant.error = true
      if (!assistant.content) {
        writer.stop()
        quickTypewriters.delete(assistantId)
        const detail = agentErrorMessage(error)
        assistant.content = detail
        assistant.display = detail
      } else {
        writer.finish()
      }
    }
    draft.status = 'error'
    draft.message = agentErrorMessage(error)
  } finally {
    if (quickTurn?.controller === controller) quickTurn = null
    if (state.quick === draft) draft.busy = false
  }
}

async function submitLocalQuickInput(raw: string): Promise<void> {
  const data = state.data
  const draft = state.quick
  if (!data || !draft) return
  const command = parseQuickInput(raw)

  if (command.kind === 'search') {
    closeQuick()
    openSheet({ type: 'search', q: command.query })
    return
  }

  if (!state.linear || state.offline) {
    quickError('当前离线，只能搜索；连接网络后再修改')
    return
  }

  if (command.kind === 'create') {
    let title = command.title
    if (!title) {
      quickError('请输入任务标题')
      return
    }
    let labels: number[] = []
    const applied = new Set<number>()
    for (const rawName of command.tags) {
      const name = rawName.trim()
      if (!name) continue
      const existing = data.labels.find((label) => label.name.toLowerCase() === name.toLowerCase())
      const id = existing?.id ?? (await newLabel(name, 'custom'))
      if (!id || applied.has(id)) continue
      applied.add(id)
      labels = assignLabelIds(labels, id, data.labels)
    }
    const due = command.dueWord ? addDays(todayISO(), DAY_WORDS.indexOf(command.dueWord)) : null
    const created = await createRemoteIssue(title, { labels, due })
    if (!created) {
      quickError('创建失败，请检查后端连接')
      return
    }
    closeQuick()
    return
  }

  if (command.kind === 'tags') {
    const names = command.tags.map((name) => name.trim()).filter(Boolean)
    if (!command.numbers.length) {
      quickError('请指定任务')
      return
    }
    if (!names.length) {
      quickError('请指定任务和标签')
      return
    }
    const numbers = [...new Set(command.numbers)]
    const targets: Issue[] = []
    for (const number of numbers) {
      const issue = findIssueByRef(String(number))
      if (!issue) {
        quickError(`找不到任务 #${number}`)
        return
      }
      targets.push(issue)
    }
    const normalize = (name: string) => name.trim().toLowerCase()
    const findLabel = (name: string) =>
      data.labels.find((label) => label.name.toLowerCase() === normalize(name))
    if (command.mode === 'remove') {
      for (const name of names) {
        if (!findLabel(name)) {
          quickError(`找不到标签「${name}」`)
          return
        }
      }
    } else {
      const groups = new Set<string>()
      for (const name of names) {
        const def = findLabel(name)
        const group =
          def?.group === 'custom' && def.categoryExclusive && def.categoryId
            ? `category:${def.categoryId}`
            : def?.group
        if (!group || group === 'custom') continue
        if (groups.has(group)) {
          quickError('同一单选分组只能选一个标签')
          return
        }
        groups.add(group)
      }
    }
    const uniqueAdds =
      command.mode === 'add' ? [...new Map(names.map((name) => [normalize(name), name])).values()] : []
    const addIds: number[] = []
    for (const name of uniqueAdds) {
      const existing = findLabel(name)
      const id = existing?.id ?? (await newLabel(name, 'custom'))
      if (id) addIds.push(id)
    }
    const removals = new Set(command.mode === 'remove' ? names.map((name) => normalize(name)) : [])
    try {
      for (const issue of targets) {
        let labels = issueLabelIds(issue)
        if (removals.size) {
          labels = labels.filter((id) => !removals.has(normalize(tagInfo(id)?.name ?? '')))
        }
        for (const id of addIds) {
          if (labels.includes(id)) continue
          labels = assignLabelIds(labels, id, data.labels)
        }
        const remote = await fieldsForTags(labels, issue)
        if (remote === null) {
          quickError('标签同步失败')
          return
        }
        if (!Object.keys(remote).length) continue
        const updated = await apiUpdateIssue(issue.id, remote)
        installApiIssue(updated)
      }
    } catch (error) {
      quickError(linearErrorMessage(error))
      return
    }
    notify(
      `已${command.mode === 'add' ? '添加' : '移除'}标签 · ${targets
        .map((issue) => issue.identifier)
        .join('、')}`,
    )
    closeQuick()
    return
  }

  if (command.kind === 'reorder') {
    const issue = findIssueByRef(String(command.number))
    if (!issue) {
      quickError(`找不到任务 #${command.number}`)
      return
    }
    const anchor = findIssueByRef(String(command.anchor))
    if (!anchor) {
      quickError(`找不到任务 #${command.anchor}`)
      return
    }
    if (issue.id === anchor.id) {
      quickError('请选择两条不同任务')
      return
    }
    if (!(await moveIssue(issue.id, anchor.id, command.position === 'after'))) {
      quickError('排序失败')
      return
    }
    closeQuick()
    return
  }

  if (command.kind === 'status') {
    const issue = quickTarget(command.target)
    if (!issue) return
    const target = stateForAction(data.board, command.action)
    if (!target) return quickError('团队中没有对应的工作流状态')
    if (await updateStatus(issue.id, target.id)) closeQuick()
    return
  }

  if (command.kind === 'delete') {
    const issue = quickTarget(command.target)
    if (!issue) return
    const hasChildren = data.board.issues.some((item) => item.parent === issue.id)
    closeQuick()
    openSheet({
      type: 'confirm',
      title: '删除任务？',
      text: issue.title + (hasChildren ? '（子任务会保留）' : ''),
      label: '删除',
      run: async () => {
        await removeIssue(issue.id)
      },
    })
    return
  }

  if (command.kind === 'due') {
    const issue = quickTarget(command.target)
    if (!issue) return
    const due = addDays(todayISO(), DAY_WORDS.indexOf(command.day))
    try {
      const updated = await apiUpdateIssue(issue.id, { due_date: due })
      installApiIssue(updated)
    } catch (error) {
      quickError(linearErrorMessage(error))
      return
    }
    quickMessage(issue, `计划截止时间 ${due}`)
  }
}

export function editorToggleLabel(id: number): void {
  const session = state.editor
  const data = state.data
  if (!session || !data) return
  session.labels = assignLabelIds(session.labels, id, data.labels)
  session.error = ''
}

export function editorToggleMember(memberId: number): void {
  const session = state.editor
  if (!session || !isShared()) return
  const member = lookupMember(memberId)
  if (!member || member.who === '') return
  if (member.group === 'owner') {
    if (session.assignee === member.who) {
      session.assignee = null
      session.delegate = null
    } else {
      session.assignee = member.who
    }
  } else if (session.delegate === member.who) {
    session.delegate = null
  } else {
    session.delegate = member.who
    if (!session.assignee) session.assignee = 'me'
  }
  session.error = ''
}

export async function saveEditor(): Promise<boolean> {
  const session = state.editor
  const data = state.data
  if (!session || !data) return false
  if (state.saving) return false
  const fail = (message: string, panel?: string): false => {
    session.error = message
    if (panel) session.active = panel
    return false
  }
  const title = session.title.trim()
  if (!title) return fail('请填写任务标题')
  if (!requireOnline()) {
    session.error = '离线缓存只读，请连接网络后再保存'
    return false
  }
  const shared = isShared()
  const assignee = shared ? session.assignee : null
  const delegate = assignee && shared ? session.delegate : null
  const labels = [...new Set(session.labels)]
  const deps = [...new Set(session.deps)]
  const selfId = session.id

  if (selfId) {
    if (session.reply.trim()) {
      return fail('评论尚未发送，请先发送或清空草稿', 'comments')
    }
    if (session.parent && parentWouldCycle(data.board, selfId, session.parent)) {
      return fail('父子关系不能成环', 'parent')
    }
    if (session.deps.some((dep) => depsWouldCycle(data.board, selfId, dep))) {
      return fail('前置依赖不能成环', 'deps')
    }
  }

  const childTitles = session.newChildren.map((child) => child.title.trim()).filter(Boolean)

  state.saving = true
  try {
    await flushPendingStatusEdits()
    const fields = await fieldsForTags(labels, getIssue(selfId))
    if (!fields) return fail('标签同步失败，请检查权限或刷新重试', 'tags')
    let issueId = selfId
    if (selfId) {
      const old = getIssue(selfId)
      if (!old) return fail('任务已不存在')
      const patch: Parameters<typeof apiUpdateIssue>[1] = {}
      if (old.title !== title) patch.title = title
      if (old.details !== session.details) patch.description = session.details
      if (old.due !== session.due) patch.due_date = session.due
      if (old.parent !== session.parent) patch.parent_id = session.parent
      Object.assign(patch, fields)
      if (old.status !== session.stateId) {
        const target = stateForStatus(session.stateId)
        if (!target) return fail('当前团队没有可用的 Linear 状态')
        patch.state_id = target.id
      }
      if (old.assignee !== assignee) {
        const id = userIdForRemote(assignee)
        patch.assignee_id = id
        if (!id) patch.delegate_id = null
      }
      if (old.delegate !== delegate) {
        patch.delegate_id = userIdForRemote(delegate)
      }
      if (Object.keys(patch).length) {
        const updated = await apiUpdateIssue(selfId, patch)
        installApiIssue(updated)
      }
      const oldDeps = [...old.deps].sort()
      const nextDeps = [...deps].sort()
      if (oldDeps.length !== nextDeps.length || oldDeps.some((id, index) => id !== nextDeps[index])) {
        const updated = await apiSetDependencies(selfId, deps)
        installApiIssue(updated)
      }
    } else {
      const target = stateForStatus(session.stateId)
      if (!target) return fail('当前团队没有可用的 Linear 状态')
      const payload: Parameters<typeof apiCreateIssue>[0] = {
        title,
        team_id: data.board.workspace,
        state_id: target.id,
      }
      if (session.details) payload.description = session.details
      if (session.parent) payload.parent_id = session.parent
      Object.assign(payload, fields)
      const assigneeId = userIdForRemote(assignee)
      if (assigneeId) payload.assignee_id = assigneeId
      const delegateId = userIdForRemote(delegate)
      if (delegateId) payload.delegate_id = delegateId
      if (session.due) payload.due_date = session.due
      const created = await apiCreateIssue(payload)
      const mapped = installApiIssue(created)
      if (!mapped) return fail('创建失败，请刷新后重试')
      issueId = mapped.id
      if (deps.length) {
        const updated = await apiSetDependencies(issueId, deps)
        installApiIssue(updated)
      }
      if (session.reply.trim()) {
        const comment = await apiCreateComment(issueId, session.reply.trim(), nextUuid())
        const current = getIssue(issueId)
        if (current && state.linear) {
          current.comments = [...current.comments, mapLinearComment(state.linear, comment)]
          void persist()
        }
      }
    }

    if (childTitles.length && issueId) {
      for (const childTitle of childTitles) {
        const createdChild = await createRemoteIssue(childTitle, { parent: issueId })
        if (!createdChild) return fail('子任务创建失败，部分改动已写入 Linear', 'kids')
      }
    }

    state.editor = null
    state.tool = ''
    state.brush = null
    state.pin = null
    return true
  } catch (error) {
    session.error = linearErrorMessage(error)
    return false
  } finally {
    state.saving = false
  }
}

// Apply only remote workflow fields and the thread. The editor owns all drafts.
export async function syncActivity(changed: string[], valid: () => boolean) {
  const runtime = state.linear
  const editor = state.editor
  const id = editor?.id
  if (!runtime || state.saving) return false
  const targets = new Map(changed.map((key) => [key, getIssue(key)?.status]))
  const current = () => valid() && runtime === state.linear && !state.saving
  const thread = id && getIssue(id)?.comments
  const [comments, issues] = await Promise.all([
    id && thread ? fetchComments(id) : [],
    targets.size ? fetchIssues(runtime.team.id) : [],
  ])
  if (!current() || editor !== state.editor) return false
  if (id && thread) {
    const issue = getIssue(id)
    if (issue?.comments !== thread) return false
    const unique = new Map(comments.map((item) => [item.id, mapLinearComment(runtime, item)]))
    issue.comments = [...unique.values()].sort((a, b) => a.at.localeCompare(b.at))
  }
  for (const item of issues) {
    const issue = getIssue(item.id)
    if (!issue || targets.get(item.id) !== issue.status || pendingStatusEdits.has(item.id)) continue
    const status = mapLinearStatus(runtime, item)
    if (editor?.id === item.id && editor.stateId === issue.status) editor.stateId = status.status
    applyStatusState(issue, status)
  }
  return true
}

export async function sendEditorComment(): Promise<boolean> {
  const session = state.editor
  const data = state.data
  if (!session || !data) return false
  if (!session.id) return false
  if (state.saving) return false
  const text = session.reply.trim()
  if (!text) {
    session.error = '请填写评论'
    return false
  }
  if (!requireOnline()) {
    session.error = '离线缓存只读，请连接网络后再发送评论'
    return false
  }
  state.saving = true
  try {
    const created = await apiCreateComment(session.id, text, nextUuid())
    if (!state.linear) throw new Error('Linear 未连接')
    const mapped = mapLinearComment(state.linear, created)
    const issue = getIssue(session.id)
    if (issue) {
      issue.comments = [...issue.comments, mapped]
      void persist()
    }
    session.reply = ''
    session.error = ''
    return true
  } catch (error) {
    session.error = linearErrorMessage(error)
    return false
  } finally {
    state.saving = false
  }
}

interface PendingTagState {
  labels: number[]
  assignee: string | null
  delegate: string | null
}

function cloneTagState(value: PendingTagState): PendingTagState {
  return { labels: [...value.labels], assignee: value.assignee, delegate: value.delegate }
}

function tagStateOf(issue: Issue): PendingTagState {
  return { labels: issueLabelIds(issue), assignee: issue.assignee, delegate: issue.delegate }
}

function sameIdSet(left: number[], right: number[]): boolean {
  if (left.length !== right.length) return false
  const a = [...left].sort((x, y) => x - y)
  const b = [...right].sort((x, y) => x - y)
  return a.every((id, index) => id === b[index])
}

function sameTagState(left: PendingTagState, right: PendingTagState): boolean {
  return (
    left.assignee === right.assignee &&
    left.delegate === right.delegate &&
    sameIdSet(left.labels, right.labels)
  )
}

function pendingTagEditFor(issue: Issue): PendingTagEdit {
  let pending = pendingTagEdits.get(issue.id)
  if (!pending) {
    const initial = tagStateOf(issue)
    pending = {
      issueId: issue.id,
      base: cloneTagState(initial),
      current: cloneTagState(initial),
    }
    pendingTagEdits.set(issue.id, pending)
  }
  return pending
}

function syncPendingTagEdit(pending: PendingTagEdit, issue: Issue): void {
  pending.current = tagStateOf(issue)
}

function applyPendingTagState(issue: Issue): void {
  const pending = pendingTagEdits.get(issue.id)
  if (!pending) return
  issue.labels = pending.current.labels.map(String)
  issue.assignee = pending.current.assignee
  issue.delegate = pending.current.delegate
}

function rollbackPendingTagEdit(pending: PendingTagEdit): void {
  const issue = getIssue(pending.issueId)
  if (!issue) return
  issue.labels = pending.base.labels.map(String)
  issue.assignee = pending.base.assignee
  issue.delegate = pending.base.delegate
  void persist()
}

async function runTagFlush(): Promise<boolean> {
  if (!state.data) {
    pendingTagEdits.clear()
    return false
  }
  let saved = 0
  let failed = 0
  let lastError = ''
  for (const issueId of [...pendingTagEdits.keys()]) {
    const pending = pendingTagEdits.get(issueId)
    if (!pending) continue
    const issue = getIssue(issueId)
    if (!issue) {
      pendingTagEdits.delete(issueId)
      continue
    }
    const patch: Parameters<typeof apiUpdateIssue>[1] = {}
    if (!sameIdSet(pending.current.labels, pending.base.labels)) {
      const remote = await fieldsForTags(pending.current.labels, undefined, pending.base.labels)
      if (remote === null) {
        failed += 1
        lastError = lastError || '标签同步失败'
        rollbackPendingTagEdit(pending)
        pendingTagEdits.delete(issueId)
        continue
      }
      Object.assign(patch, remote)
    }
    if (pending.current.assignee !== pending.base.assignee) {
      patch.assignee_id = userIdForRemote(pending.current.assignee)
    }
    if (pending.current.delegate !== pending.base.delegate) {
      patch.delegate_id = userIdForRemote(pending.current.delegate)
    }
    if (!Object.keys(patch).length) {
      pendingTagEdits.delete(issueId)
      continue
    }
    const snapshot = cloneTagState(pending.current)
    try {
      const updated = await apiUpdateIssue(issueId, patch)
      const latest = pendingTagEdits.get(issueId)
      if (latest === pending) {
        if (sameTagState(pending.current, snapshot)) pendingTagEdits.delete(issueId)
        else pending.base = snapshot
      }
      installApiIssue(updated)
      saved += 1
    } catch (error) {
      failed += 1
      lastError = linearErrorMessage(error)
      const latest = pendingTagEdits.get(issueId)
      if (latest === pending && sameTagState(pending.current, snapshot)) {
        rollbackPendingTagEdit(pending)
        pendingTagEdits.delete(issueId)
      }
    }
  }
  if (failed) {
    clearToolTip()
    notify(lastError || '标签批量保存失败')
  } else if (saved) {
    clearToolTip()
    notify(`已保存 ${saved} 个任务的标签修改`)
  }
  return failed === 0
}

export function flushPendingTagEdits(): Promise<boolean> {
  if (tagFlush) return tagFlush
  if (!pendingTagEdits.size) return Promise.resolve(true)
  const pending = runTagFlush()
  tagFlush = pending
  void pending.finally(() => {
    if (tagFlush === pending) tagFlush = null
    if (pendingTagEdits.size) void flushPendingTagEdits()
  })
  return pending
}

export function pendingTagEditCount(): number {
  return pendingTagEdits.size
}

function cloneStatusState(value: PendingStatusState): PendingStatusState {
  return { ...value }
}

function statusStateOf(issue: Issue): PendingStatusState {
  return {
    status: issue.status,
    stateType: issue.stateType,
    started: issue.started,
    finished: issue.finished,
  }
}

function sameStatusState(left: PendingStatusState, right: PendingStatusState): boolean {
  return (
    left.status === right.status &&
    left.stateType === right.stateType &&
    left.started === right.started &&
    left.finished === right.finished
  )
}

function applyStatusState(issue: Issue, value: PendingStatusState): void {
  issue.status = value.status
  issue.stateType = value.stateType
  issue.started = value.started
  issue.finished = value.finished
}

function pendingStatusEditFor(issue: Issue): PendingStatusEdit {
  let pending = pendingStatusEdits.get(issue.id)
  if (!pending) {
    const initial = statusStateOf(issue)
    pending = {
      issueId: issue.id,
      base: cloneStatusState(initial),
      current: cloneStatusState(initial),
    }
    pendingStatusEdits.set(issue.id, pending)
  }
  return pending
}

function syncPendingStatusEdit(pending: PendingStatusEdit, issue: Issue): void {
  pending.current = statusStateOf(issue)
}

function applyPendingStatusState(issue: Issue): void {
  const pending = pendingStatusEdits.get(issue.id)
  if (pending) applyStatusState(issue, pending.current)
}

function rollbackPendingStatusEdit(pending: PendingStatusEdit): void {
  const issue = getIssue(pending.issueId)
  if (!issue) return
  applyStatusState(issue, pending.base)
  void persist()
}

function remoteStatusState(apiIssue: LinearIssue): PendingStatusState | null {
  const runtime = state.linear
  if (!runtime) return null
  const mapped = mapLinearStatus(runtime, apiIssue)
  return {
    status: mapped.status,
    stateType: mapped.stateType,
    started: mapped.started,
    finished: mapped.finished,
  }
}

async function runStatusFlush(): Promise<boolean> {
  if (!state.data) {
    pendingStatusEdits.clear()
    return false
  }
  let rollbackError = ''
  while (pendingStatusEdits.size) {
    const batch: PendingStatusEdit[] = []
    for (const pending of [...pendingStatusEdits.values()]) {
      const issue = getIssue(pending.issueId)
      if (!issue) {
        pendingStatusEdits.delete(pending.issueId)
        continue
      }
      if (pending.current.status === pending.base.status) {
        applyStatusState(issue, pending.base)
        void persist()
        pendingStatusEdits.delete(pending.issueId)
        continue
      }
      batch.push(pending)
    }
    if (!batch.length) break
    if (!state.linear || state.offline) {
      for (const pending of batch) {
        rollbackPendingStatusEdit(pending)
        pendingStatusEdits.delete(pending.issueId)
      }
      rollbackError = rollbackError || '当前为离线缓存，只能查看；状态修改已恢复'
      break
    }
    const sent = batch.map((pending) => ({
      pending,
      snapshot: cloneStatusState(pending.current),
    }))
    const results = await Promise.all(
      sent.map(async (item) => {
        try {
          const updated = await apiUpdateIssue(item.pending.issueId, {
            state_id: item.snapshot.status,
          })
          return { ...item, updated }
        } catch (error) {
          return { ...item, error }
        }
      }),
    )
    for (const result of results) {
      const { pending, snapshot } = result
      const latest = pendingStatusEdits.get(pending.issueId)
      if (latest !== pending) continue
      const issue = getIssue(pending.issueId)
      if ('updated' in result) {
        const remote = remoteStatusState(result.updated)
        if (!issue) {
          pendingStatusEdits.delete(pending.issueId)
          continue
        }
        if (sameStatusState(pending.current, snapshot)) {
          pendingStatusEdits.delete(pending.issueId)
          if (remote) {
            applyStatusState(issue, remote)
            void persist()
          }
        } else if (remote) {
          pending.base = cloneStatusState(remote)
        }
      } else if (sameStatusState(pending.current, snapshot)) {
        rollbackError = rollbackError || linearErrorMessage(result.error)
        rollbackPendingStatusEdit(pending)
        pendingStatusEdits.delete(pending.issueId)
      }
    }
  }
  if (rollbackError) notify(rollbackError)
  return rollbackError === ''
}

function scheduleStatusFlush(): void {
  if (statusFlushTimer) clearTimeout(statusFlushTimer)
  statusFlushTimer = setTimeout(() => {
    statusFlushTimer = undefined
    void flushPendingStatusEdits()
  }, STATUS_FLUSH_DELAY)
}

export function flushPendingStatusEdits(): Promise<boolean> {
  if (statusFlushTimer) {
    clearTimeout(statusFlushTimer)
    statusFlushTimer = undefined
  }
  if (statusFlush) {
    return statusFlush.then((ok) => (pendingStatusEdits.size ? flushPendingStatusEdits() : ok))
  }
  if (!pendingStatusEdits.size) return Promise.resolve(true)
  const task = runStatusFlush()
  statusFlush = task
  void task.finally(() => {
    if (statusFlush === task) statusFlush = null
    if (pendingStatusEdits.size) scheduleStatusFlush()
  })
  return task
}

export function pendingStatusEditCount(): number {
  return pendingStatusEdits.size
}

export async function applyLabelToIssue(
  issueId: string,
  labelId: number,
  toggle: boolean,
): Promise<boolean> {
  const data = state.data
  if (!data) return false
  const issue = getIssue(issueId)
  const info = tagInfo(labelId)
  if (!issue || !info) return false
  if (!requireOnline()) return false

  if (isMemberLabelId(labelId)) {
    if (!isShared()) {
      notify('个人工作区隐藏了成员分配')
      return false
    }
    const member = lookupMember(labelId)
    if (!member || member.app) return false
    const selected =
      member.group === 'agent'
        ? issue.delegate === member.who
        : member.who === ''
          ? issue.assignee === null
          : issue.assignee === member.who
    if (selected && !toggle) {
      notify(`已选择 ${info.name}`)
      return false
    }
    if (selected && member.who === '') {
      notify(`${issue.identifier} · 未分配`)
      return false
    }
    const pending = pendingTagEditFor(issue)
    let message: string
    if (member.group === 'agent') {
      if (selected) {
        issue.delegate = null
        message = `${issue.identifier} · ${whoName(issue.assignee)}`
      } else {
        issue.delegate = member.who
        if (!issue.assignee) issue.assignee = 'me'
        message = `${issue.identifier} · ${whoName(issue.assignee)} · 委托 ${whoName(member.who)}`
      }
    } else if (selected || member.who === '') {
      issue.assignee = null
      issue.delegate = null
      message = `${issue.identifier} · 未分配`
    } else {
      issue.assignee = member.who
      message = `${issue.identifier} · ${whoName(member.who)}${issue.delegate ? ` · 委托 ${whoName(issue.delegate)}` : ''}`
    }
    syncPendingTagEdit(pending, issue)
    void persist()
    notify(message)
    if (state.tool !== 'tags') await flushPendingTagEdits()
    return true
  }

  const def = labelDefById(data.labels, labelId)
  if (labelId !== 0 && !def) return false
  const currentProject = projectOf(issue, data.labels)
  const currentIds = issueLabelIds(issue)
  const removingExact = labelId === 0 ? currentProject === 0 : currentIds.includes(labelId)
  if (!toggle && removingExact) {
    notify(`${issue.identifier} 已有「${info.name}」`)
    return false
  }
  if (toggle && labelId === 0 && currentProject === 0) {
    notify('未分类项目，选择项目即可归类')
    return false
  }
  const next = toggle
    ? assignLabelIds(currentIds, labelId, data.labels)
    : addLabelId(currentIds, labelId, data.labels)
  if (next.length === currentIds.length && next.every((id, index) => id === currentIds[index])) {
    return false
  }
  const group: LabelGroup | undefined = labelId === 0 ? 'project' : def?.group
  const oldId =
    group === 'project'
      ? currentProject
      : group && group !== 'custom'
        ? labelInGroup(issue, group, data.labels)
        : undefined
  const oldName = oldId ? tagInfo(oldId)?.name : undefined
  const message = removingExact
    ? `${issue.identifier}　已移除 ${info.name}`
    : `${issue.identifier}　${oldName ? `${oldName} → ` : '已添加 '}${info.name}`
  const pending = pendingTagEditFor(issue)
  issue.labels = next.map(String)
  syncPendingTagEdit(pending, issue)
  void persist()
  notify(message)
  if (state.tool !== 'tags') await flushPendingTagEdits()
  return true
}

export async function newLabel(name: string, groupId = 'custom'): Promise<number> {
  const data = state.data
  if (!data) return 0
  const trimmed = name.trim()
  if (!trimmed) return 0
  const existing = data.labels.find((label) => label.name.toLowerCase() === trimmed.toLowerCase())
  if (existing) return existing.id
  const group = labelGroupInfos(data).find((item) => item.id === groupId)
  if (!group) {
    notify('所选标签组已不存在，请刷新后重试')
    return 0
  }
  if (!group.creatable) {
    notify(`「${group.name}」标签组由 Linear 提供，不能新建标签`)
    return 0
  }
  if (!state.linear || state.offline) {
    notify('离线缓存只读，无法新建标签或项目')
    return 0
  }
  const category =
    group.kind === 'category' ? data.categories?.find((item) => item.remoteId === group.id) : undefined
  if (group.kind === 'category' && !category) {
    notify('所选标签组已不存在，请刷新后重试')
    return 0
  }
  const teamId = category ? (category.teamId ?? null) : data.board.workspace
  try {
    if (group.kind === 'project') {
      const created = await apiCreateProject(trimmed, data.board.workspace)
      if (!state.linear || state.data !== data) return 0
      const def = { ...addRuntimeProject(state.linear, created) }
      if (!data.labels.some((label) => label.id === def.id)) data.labels.push(def)
      void persist()
      return def.id
    }
    const created = await apiCreateLabel(trimmed, teamId, category?.remoteId ?? null)
    if (!state.linear || state.data !== data) return 0
    const runtimeDef = addRuntimeLabel(state.linear, created)
    const def = { ...runtimeDef }
    if (!data.labels.some((label) => label.id === def.id)) data.labels.push(def)
    void persist()
    return def.id
  } catch (error) {
    notify(linearErrorMessage(error))
    return 0
  }
}

export async function createLabelCategory(
  name: string,
  teamId: string | null,
  groupType: 'singleSelect' | 'multiSelect' = 'singleSelect',
): Promise<string | null> {
  const data = state.data
  const trimmed = name.trim()
  if (!data) return null
  if (!trimmed) {
    notify('请填写标签组名称')
    return null
  }
  if (!state.linear || state.offline) {
    notify('离线缓存只读，无法新建 Linear 标签组')
    return null
  }
  if (
    (data.categories ?? []).some(
      (category) =>
        (category.teamId ?? null) === teamId && category.name.toLowerCase() === trimmed.toLowerCase(),
    )
  ) {
    notify(`标签组「${trimmed}」已存在`)
    return null
  }
  try {
    const created = await apiCreateLabel(trimmed, teamId, null, true, groupType)
    if (!state.linear || state.data !== data) return null
    const runtime = state.linear
    const category: LabelCategory = {
      remoteId: created.id,
      name: created.name,
      color: created.color ?? undefined,
      teamId: created.team_id ?? null,
      groupType: created.group_type ?? groupType,
    }
    runtime.categories = [...runtime.categories, category]
    runtime.labels = [...runtime.labels, created]
    data.categories = runtime.categories
    void persist()
    return category.remoteId
  } catch (error) {
    notify(linearErrorMessage(error))
    return null
  }
}

export async function renameLabelCategory(remoteId: string, name: string): Promise<boolean> {
  const data = state.data
  const runtime = state.linear
  const trimmed = name.trim()
  if (!data || !runtime) return false
  const category = runtime.categories.find((item) => item.remoteId === remoteId)
  if (!category) return false
  if (!trimmed) {
    notify('请填写标签组名称')
    return false
  }
  if (!requireOnline()) return false
  if (trimmed === category.name) return true
  if (
    runtime.categories.some(
      (item) =>
        item.remoteId !== remoteId &&
        (item.teamId ?? null) === (category.teamId ?? null) &&
        item.name.toLowerCase() === trimmed.toLowerCase(),
    )
  ) {
    notify(`标签组「${trimmed}」已存在`)
    return false
  }
  try {
    const updated = await apiUpdateLabel(remoteId, { name: trimmed })
    if (!state.linear || state.data !== data) return false
    const current = state.linear
    current.categories = current.categories.map((item) =>
      item.remoteId === remoteId
        ? { ...item, name: updated.name, color: updated.color ?? item.color }
        : item,
    )
    current.labels = current.labels.map((label) =>
      label.id === remoteId ? { ...label, name: updated.name } : label,
    )
    data.categories = current.categories
    void persist()
    return true
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
}

function removeLabelLocally(data: WorkspaceData, runtime: LinearRuntime, def: LabelDef): void {
  runtime.labelDefs = runtime.labelDefs.filter((label) => label.id !== def.id)
  if (def.remoteId) {
    runtime.labels = runtime.labels.filter((label) => label.id !== def.remoteId)
    runtime.labelByRemote.delete(def.remoteId)
  }
  runtime.remoteByLabel.delete(def.id)
  data.labels = runtime.labelDefs
  for (const issue of data.board.issues) {
    issue.labels = issue.labels.filter((labelId) => Number(labelId) !== def.id)
  }
  if (state.editor) state.editor.labels = state.editor.labels.filter((item) => item !== def.id)
  if (state.brush === def.id) state.brush = null
  for (const filter of data.filters) {
    filter.ids = filter.ids.filter((item) => item !== def.id)
  }
  state.filter.ids = state.filter.ids.filter((item) => item !== def.id)
  state.listFilter.ids = state.listFilter.ids.filter((item) => item !== def.id)
  void persist()
}

async function convertLabelToProject(
  data: WorkspaceData,
  runtime: LinearRuntime,
  def: LabelDef,
  name: string,
): Promise<boolean> {
  if (!def.remoteId) return false
  try {
    const project = await apiCreateProject(name, data.board.workspace)
    if (!state.linear || state.data !== data) return false
    const projectDef = addRuntimeProject(runtime, project)
    if (!data.labels.some((label) => label.id === projectDef.id)) {
      data.labels.push(projectDef)
    }
    const targets = data.board.issues.filter((issue) => issueLabelIds(issue).includes(def.id))
    for (const issue of targets) {
      const currentIds = issueLabelIds(issue)
      const nextIds = [...currentIds.filter((id) => id !== def.id), projectDef.id]
      const patch = tagFields(runtime.labelDefs, nextIds, currentIds)
      const updated = await apiUpdateIssue(issue.id, patch)
      if (!state.linear || state.data !== data) return false
      installApiIssue(updated)
    }
    await apiArchiveLabel(def.remoteId)
    if (!state.linear || state.data !== data) return false
    removeLabelLocally(data, state.linear, def)
    notify(`标签「${def.name}」已转为项目「${name}」`)
    return true
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
}

export async function updateLabel(id: number, name: string, groupId: string): Promise<boolean> {
  const data = state.data
  const runtime = state.linear
  if (!data || !runtime) return false
  const def = data.labels.find((label) => label.id === id)
  if (!def?.remoteId || def.group !== 'custom') {
    notify('只有自定义标签可以编辑')
    return false
  }
  const trimmed = name.trim()
  if (!trimmed) {
    notify('请填写标签名称')
    return false
  }
  const group = labelGroupInfos(data).find((item) => item.id === groupId)
  if (!group) {
    notify('所选标签组已不存在，请刷新后重试')
    return false
  }
  if (!group.creatable && group.kind !== 'project') {
    notify(`「${group.name}」标签组由 Linear 固定提供，不能移动标签`)
    return false
  }
  if (!requireOnline()) return false
  if (group.kind === 'project') {
    if (
      data.labels.some(
        (label) =>
          label.id !== id &&
          label.group === 'project' &&
          label.name.toLowerCase() === trimmed.toLowerCase(),
      )
    ) {
      notify(`项目「${trimmed}」已存在`)
      return false
    }
    return convertLabelToProject(data, runtime, def, trimmed)
  }
  const category =
    group.kind === 'category' ? runtime.categories.find((item) => item.remoteId === group.id) : undefined
  if (group.kind === 'category' && !category) {
    notify('所选标签组已不存在，请刷新后重试')
    return false
  }
  if (category && (category.teamId ?? null) !== (def.teamId ?? null)) {
    notify('标签只能移动到同范围的标签组')
    return false
  }
  if (
    data.labels.some(
      (label) =>
        label.id !== id &&
        label.group === 'custom' &&
        label.name.toLowerCase() === trimmed.toLowerCase() &&
        (label.teamId ?? null) === (def.teamId ?? null),
    )
  ) {
    notify(`标签「${trimmed}」已存在`)
    return false
  }
  const nextCategory = category?.remoteId ?? null
  const changes: { name?: string; parent_id?: string | null } = {}
  if (trimmed !== def.name) changes.name = trimmed
  if (nextCategory !== (def.categoryId ?? null)) changes.parent_id = nextCategory
  if (!Object.keys(changes).length) return true
  try {
    const updated = await apiUpdateLabel(def.remoteId, changes)
    if (!state.linear || state.data !== data) return false
    const current = state.linear
    const runtimeDef = current.labelDefs.find((item) => item.id === id)
    if (runtimeDef) {
      runtimeDef.name = updated.name
      runtimeDef.color = updated.color ?? runtimeDef.color
      runtimeDef.categoryId =
        updated.parent_id && current.categories.some((item) => item.remoteId === updated.parent_id)
          ? updated.parent_id
          : null
      runtimeDef.categoryExclusive = isExclusiveCategory(
        current.categories.find((item) => item.remoteId === runtimeDef.categoryId),
      )
      runtimeDef.teamId = updated.team_id ?? null
    }
    current.labels = current.labels.map((label) =>
      label.id === def.remoteId
        ? {
            ...label,
            name: updated.name,
            color: updated.color ?? label.color,
            parent_id: updated.parent_id ?? null,
            team_id: updated.team_id ?? null,
          }
        : label,
    )
    void persist()
    return true
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
}

export async function archiveLabel(id: number): Promise<boolean> {
  const data = state.data
  const runtime = state.linear
  if (!data || !runtime) return false
  const def = data.labels.find((label) => label.id === id)
  if (!def?.remoteId || def.group !== 'custom') {
    notify('只有自定义标签可以归档')
    return false
  }
  if (!requireOnline()) return false
  try {
    await apiArchiveLabel(def.remoteId)
  } catch (error) {
    notify(linearErrorMessage(error))
    return false
  }
  if (!state.linear || state.data !== data) return false
  removeLabelLocally(data, state.linear, def)
  notify(`已归档标签「${def.name}」`)
  return true
}

export async function pickPort(id: string, side?: 0 | 1): Promise<void> {
  const data = state.data
  if (!data || (state.tool !== 'deps' && state.tool !== 'family')) return
  if (!getIssue(id)) return
  state.menu = null
  if (!state.pin || state.pin.id === id) {
    clearToolTip()
    if (state.pin?.id === id && (side === undefined || state.pin.side === side)) {
      state.pin = null
    } else {
      state.pin = { id, side: side ?? 0 }
    }
    return
  }
  const pin = state.pin
  const a = getIssue(pin.side ? id : pin.id)
  const b = getIssue(pin.side ? pin.id : id)
  if (!a || !b) {
    state.pin = null
    return
  }
  if (!requireOnline()) return
  const deps = state.tool === 'deps'
  const linked = deps ? a.deps.includes(b.id) : a.parent === b.id
  if (linked) {
    const remove = async (): Promise<void> => {
      state.pin = null
      const currentA = getIssue(a.id)
      const currentB = getIssue(b.id)
      if (!currentA || !currentB) return
      const connected = deps ? currentA.deps.includes(b.id) : currentA.parent === b.id
      if (!connected) return
      clearToolTip()
      try {
        const updated = deps
          ? await apiSetDependencies(
              currentA.id,
              currentA.deps.filter((dep) => dep !== b.id),
            )
          : await apiUpdateIssue(currentA.id, { parent_id: null })
        installApiIssue(updated)
        notify(`已解除 · ${currentA.identifier} ${deps ? '依赖' : '属于'} ${currentB.identifier}`)
      } catch (error) {
        notify(linearErrorMessage(error))
      }
    }
    openSheet(
      {
        type: 'confirm',
        title: '解除关系？',
        text: `${a.identifier} ${deps ? '依赖' : '属于'} ${b.identifier}。两条任务都会保留。`,
        label: '解除',
        run: remove,
      },
      true,
    )
    return
  }
  const addLink = async (): Promise<void> => {
    if (deps) {
      if (depsWouldCycle(data.board, a.id, b.id)) {
        notify('这会形成循环依赖，请换一条任务')
        return
      }
      state.pin = null
      clearToolTip()
      try {
        const updated = await apiSetDependencies(a.id, [...a.deps, b.id])
        installApiIssue(updated)
        notify(`${a.identifier} 依赖 ${b.identifier}`)
        void nextTick(() => flashLink(a.id, b.id))
      } catch (error) {
        notify(linearErrorMessage(error))
      }
      return
    }
    if (parentWouldCycle(data.board, a.id, b.id)) {
      notify('不能把后代设为父任务')
      return
    }
    state.pin = null
    clearToolTip()
    try {
      const updated = await apiUpdateIssue(a.id, { parent_id: b.id })
      installApiIssue(updated)
      notify(`${a.identifier} 属于 ${b.identifier}`)
      void nextTick(() => flashLink(a.id, b.id))
    } catch (error) {
      notify(linearErrorMessage(error))
    }
  }
  if (!deps && a.parent && a.parent !== b.id) {
    const previous = issueById(data.board, a.parent)
    openSheet(
      {
        type: 'confirm',
        title: '更换父任务？',
        text: `将 ${a.identifier} 的父任务由 ${previous?.identifier ?? '原来的任务'} 改为 ${b.identifier}，清单位置不变。`,
        label: '更换',
        run: addLink,
      },
      true,
    )
    return
  }
  void addLink()
}

export function viewFiltersForSettings(): Array<{ id: number; name: string }> {
  if (!state.data) return []
  return state.data.order.map((id) => ({ id, name: viewInfo(state.data!, id).name }))
}

export function filterTabName(): string {
  if (state.filter.tab === FILTER_OPEN) return '未关闭'
  if (state.filter.tab === FILTER_ALL) return '全部'
  return state.data?.board.states.find((item) => item.id === state.filter.tab)?.name ?? '筛选'
}

export function isViewList(id: number): boolean {
  return state.data ? isListView(state.data, id) : false
}

export function openTaskEditor(id: string, active?: string): void {
  openEditor(id, active)
}

export function sortLabelsForDisplay(issue: Issue): number[] {
  return state.data ? tagsOf(issue, state.data.labels) : []
}

export type { MemberLabel, SavedView }
