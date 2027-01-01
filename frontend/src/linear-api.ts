import { SseParser, type SseMessage } from './sse.ts'

const BASE = '/api/v1/linear'
const AGENT_BASE = '/api/v1/agent'
const PAGE_SIZE = 100
const MAX_PAGES = 200

export interface LinearViewer {
  id: string
  name: string | null
  email: string | null
  workspace_id: string
}

export interface LinearTeam {
  id: string
  key: string
  name: string
}

export interface LinearState {
  id: string
  name: string
  type: string
  color?: string | null
}

export interface LinearLabel {
  team_id?: string | null
  id: string
  name: string
  color: string | null
  is_group?: boolean
  parent_id?: string | null
  archived_at?: string | null
  group_type?: 'singleSelect' | 'multiSelect' | null
}

export interface LinearUser {
  id: string
  name: string | null
  email: string | null
  active: boolean
  guest: boolean
  is_me: boolean
  is_assignable: boolean
  supports_agent_sessions: boolean
  app: boolean
}

export interface LinearIssue {
  id: string
  identifier: string
  title: string
  description: string | null
  state_id: string | null
  state_name: string | null
  state_type: string | null
  team_id: string | null
  assignee_id: string | null
  delegate_id: string | null
  parent_id: string | null
  project_id: string | null
  priority: number | null
  due_date: string | null
  created_at: string | null
  updated_at: string | null
  url: string | null
  labels: LinearLabel[]
  started_at: string | null
  completed_at: string | null
  sort_order: number | null
  blocked_by_ids: string[]
}

export interface LinearComment {
  id: string
  body: string
  issue_id: string | null
  user_id: string | null
  user_name: string | null
  created_at: string | null
  updated_at: string | null
}

interface PageResponse {
  has_next_page: boolean
  end_cursor: string | null
  [key: string]: unknown
}

export class LinearApiError extends Error {
  status: number
  detail: string

  constructor(status: number, detail: string) {
    super(detail)
    this.name = 'LinearApiError'
    this.status = status
    this.detail = detail
  }
}

const DEVICE = 'shixu.device.v1'
const TAB = 'shixu.tab.v1'
interface Session {
  token: string
  username: string
  expires: number
  viewer: string
}

function clearTab(): void {
  for (const key of Object.keys(sessionStorage)) {
    if (key.startsWith('shixu.')) sessionStorage.removeItem(key)
  }
}

function restoreSession(): Session | null {
  const temporary = sessionStorage.getItem(TAB)
  const raw = temporary ?? localStorage.getItem(DEVICE)
  let session: Session | null = null
  try {
    session = raw && JSON.parse(raw)
  } catch {
    /* Discard invalid records. */
  }
  if (!session?.token || !session.viewer || !(session.expires > Date.now())) {
    if (!temporary && raw) localStorage.removeItem(DEVICE)
    clearTab()
    return null
  }
  // A suspended tab can miss a logout or switch. Never reuse its old snapshot.
  if (sessionStorage.getItem('shixu.session') !== session.token) clearTab()
  if (temporary) sessionStorage.setItem(TAB, temporary)
  sessionStorage.setItem('shixu.session', session.token)
  sessionStorage.setItem('shixu.app.account', session.viewer)
  return session
}

let current = restoreSession()
function sessionChanged(): boolean {
  if (sessionStorage.getItem(TAB)) return false
  const raw = localStorage.getItem(DEVICE)
  try {
    return (raw ? JSON.parse(raw).token : undefined) !== current?.token
  } catch {
    return true
  }
}

window.addEventListener('storage', (event) => {
  if ((event.key === DEVICE || event.key === null) && sessionChanged()) {
    clearTab()
    location.reload()
  }
})

function clearSession(): void {
  if (!sessionStorage.getItem(TAB) && !sessionChanged()) localStorage.removeItem(DEVICE)
  current = null
  clearTab()
}

export function sessionToken(): string | null {
  if (!current) return null
  if (current.expires <= Date.now() || sessionChanged()) {
    clearSession()
    return null
  }
  return current.token
}

export function currentUsername(): string {
  return current?.username ?? ''
}
export function sessionExpiry(): number {
  return current?.expires ?? 0
}

export async function login(
  username: string,
  password: string,
  mode: 'login' | 'register' | 'rebind',
  apiKey: string,
  remember: boolean,
): Promise<void> {
  const body = mode === 'login' ? { username, password } : { username, password, api_key: apiKey }
  const result = await request<{
    token: string
    username: string
    viewer: LinearViewer
    expires_in: number
  }>(`/${mode}`, {
    method: 'POST',
    body: JSON.stringify(body),
  })
  clearTab()
  const session = {
    token: result.token,
    username: result.username,
    viewer: result.viewer.id,
    expires: Date.now() + result.expires_in * 1000,
  }
  if (remember) localStorage.setItem(DEVICE, JSON.stringify(session))
  else sessionStorage.setItem(TAB, JSON.stringify(session))
  current = restoreSession()
}

export function logout(): void {
  void request('/logout', { method: 'POST', keepalive: true }).catch(() => {})
  clearSession()
  location.reload()
}

async function request<T>(path: string, init?: RequestInit, retry = true): Promise<T> {
  return requestFrom<T>(BASE, path, init, retry)
}

async function requestFrom<T>(base: string, path: string, init?: RequestInit, retry = true): Promise<T> {
  const auth = base === BASE && ['/login', '/register', '/rebind'].includes(path)
  const token = auth ? null : sessionToken()
  if (!auth && !token) {
    location.reload()
    throw new LinearApiError(401, '')
  }
  let response: Response
  try {
    response = await fetch(`${base}${path}`, {
      ...init,
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        ...(token ? { 'X-Shixu-Session': token } : {}),
        Accept: 'application/json',
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    })
  } catch {
    throw new LinearApiError(0, '无法连接 sekai list 后端，请检查网络后重试。')
  }

  let payload: unknown = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }

  if (token && token !== sessionToken()) throw new LinearApiError(401, '')
  if (response.status === 401 && /^Basic\b/i.test(response.headers.get('WWW-Authenticate') ?? '')) {
    // Cancelling the outer site prompt does not invalidate the app session.
    throw new LinearApiError(401, 'Site authentication required.')
  }
  if (response.status === 401 && token && path !== '/logout') {
    clearSession()
    location.reload()
  }
  // Only retry transient read failures. A timed-out mutation may already have succeeded.
  if (retry && !init?.method && [502, 503, 504].includes(response.status)) {
    await new Promise((resolve) => setTimeout(resolve, 400))
    if (token === sessionToken()) return requestFrom<T>(base, path, init, false)
  }
  if (response.status === 204) return undefined as T
  if (!response.ok) {
    const detail =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { detail?: unknown }).detail === 'string'
        ? (payload as { detail: string }).detail
        : ''
    throw new LinearApiError(response.status, detail)
  }
  if (!payload || typeof payload !== 'object') {
    throw new LinearApiError(response.status, '后端返回了无法识别的内容。')
  }
  return payload as T
}

async function collect<T>(path: string, key: string, params: Record<string, string> = {}): Promise<T[]> {
  const result: T[] = []
  const seen = new Set<string>()
  let after: string | null = null
  for (let pageNumber = 0; pageNumber < MAX_PAGES; pageNumber++) {
    const query = new URLSearchParams({ page_size: String(PAGE_SIZE), ...params })
    if (after) query.set('after', after)
    const page = await request<PageResponse>(`${path}?${query.toString()}`)
    const nodes = page[key]
    if (!Array.isArray(nodes) || typeof page.has_next_page !== 'boolean') {
      throw new LinearApiError(200, '后端返回了无法识别的分页数据。')
    }
    result.push(...(nodes as T[]))
    if (!page.has_next_page) return result
    if (typeof page.end_cursor !== 'string' || !page.end_cursor || seen.has(page.end_cursor)) {
      throw new LinearApiError(200, '分页游标没有前进，已停止加载。')
    }
    seen.add(page.end_cursor)
    after = page.end_cursor
  }
  throw new LinearApiError(200, '分页数量超过安全上限，已停止加载。')
}

export async function fetchViewer(): Promise<LinearViewer> {
  return request<LinearViewer>('/viewer')
}

export async function fetchTeams(): Promise<LinearTeam[]> {
  return collect<LinearTeam>('/teams', 'teams')
}

export async function fetchTeamStates(teamId: string): Promise<LinearState[]> {
  return collect<LinearState>(`/teams/${encodeURIComponent(teamId)}/states`, 'states')
}

export async function fetchLabels(): Promise<LinearLabel[]> {
  return collect<LinearLabel>('/labels', 'labels')
}

export interface LinearProject {
  id: string
  name: string
  color: string | null
}

export function fetchProjects(teamId: string): Promise<LinearProject[]> {
  return collect<LinearProject>('/projects', 'projects', { team_id: teamId })
}

export async function createProject(name: string, teamId: string): Promise<LinearProject> {
  const response = await request<{ project: LinearProject }>('/projects', {
    method: 'POST',
    body: JSON.stringify({ name, team_id: teamId }),
  })
  return response.project
}

export async function fetchUsers(): Promise<LinearUser[]> {
  return collect<LinearUser>('/users', 'users')
}

export async function fetchIssues(teamId: string): Promise<LinearIssue[]> {
  return collect<LinearIssue>('/issues', 'issues', { team_id: teamId })
}

export async function fetchComments(issueId: string): Promise<LinearComment[]> {
  return collect<LinearComment>(`/issues/${encodeURIComponent(issueId)}/comments`, 'comments')
}

export interface CreateIssuePayload {
  title: string
  team_id: string
  description?: string
  state_id?: string
  assignee_id?: string
  delegate_id?: string
  project_id?: string
  priority?: number
  parent_id?: string
  label_ids?: string[]
  due_date?: string
}

export async function createIssue(payload: CreateIssuePayload): Promise<LinearIssue> {
  const response = await request<{ issue: LinearIssue }>('/issues', {
    method: 'POST',
    body: JSON.stringify(payload),
  })
  return response.issue
}

export interface UpdateIssuePayload {
  title?: string
  description?: string | null
  state_id?: string
  assignee_id?: string | null
  delegate_id?: string | null
  parent_id?: string | null
  project_id?: string | null
  priority?: number | null
  label_ids?: string[] | null
  due_date?: string | null
  sort_order?: number
}

export async function updateIssue(issueId: string, payload: UpdateIssuePayload): Promise<LinearIssue> {
  const response = await request<{ issue: LinearIssue }>(`/issues/${encodeURIComponent(issueId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
  return response.issue
}

export async function deleteIssue(issueId: string): Promise<void> {
  await request<{ success: boolean }>(`/issues/${encodeURIComponent(issueId)}`, {
    method: 'DELETE',
  })
}

export async function createComment(issueId: string, body: string, id?: string): Promise<LinearComment> {
  const response = await request<{ comment: LinearComment }>(
    `/issues/${encodeURIComponent(issueId)}/comments`,
    {
      method: 'POST',
      body: JSON.stringify(id ? { body, id } : { body }),
    },
  )
  return response.comment
}

export interface AgentToolCall {
  name: string
  ok: boolean
}

export interface AgentChatResult {
  reply: string
  changed: boolean
  tool_calls: AgentToolCall[]
}

export async function askAgent(
  message: string,
  context: { teamId?: string | null; today?: string; view?: string | null } = {},
): Promise<AgentChatResult> {
  const body: Record<string, string> = { message }
  if (context.teamId) body.team_id = context.teamId
  if (context.today) body.today = context.today
  if (context.view) body.view = context.view
  return requestFrom<AgentChatResult>(AGENT_BASE, '/chat', {
    method: 'POST',
    body: JSON.stringify(body),
  })
}

export interface AgentSession {
  id: string
  title: string
  created_at: string
  updated_at: string
  archived_at?: string | null
}

export interface AgentMessage {
  id: string
  role: string
  content: string
  created_at: string
}

export interface AgentStreamProgress {
  runId?: string
  lastEventId: number
}

export type AgentStreamEvent =
  | { type: 'open'; runId?: string }
  | { type: 'delta'; text: string }
  | { type: 'tool'; name: string; ok: boolean }
  | { type: 'done'; reply: string; changed: boolean }
  | { type: 'error'; detail: string }
  | { type: 'close' }

export async function listAgentSessions(): Promise<AgentSession[]> {
  return requestFrom<AgentSession[]>(AGENT_BASE, '/sessions')
}

export async function createAgentSession(title?: string): Promise<AgentSession> {
  return requestFrom<AgentSession>(AGENT_BASE, '/sessions', {
    method: 'POST',
    body: JSON.stringify(title ? { title } : {}),
  })
}

export async function renameAgentSession(sessionId: string, title: string): Promise<AgentSession> {
  return requestFrom<AgentSession>(AGENT_BASE, `/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ title }),
  })
}

export async function archiveAgentSession(sessionId: string): Promise<void> {
  await requestFrom<void>(AGENT_BASE, `/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  })
}

export async function fetchAgentMessages(sessionId: string): Promise<AgentMessage[]> {
  return requestFrom<AgentMessage[]>(AGENT_BASE, `/sessions/${encodeURIComponent(sessionId)}/messages`)
}

function parseAgentStreamEvent(value: unknown): AgentStreamEvent | null {
  if (!value || typeof value !== 'object') return null
  const event = value as {
    type?: unknown
    text?: unknown
    name?: unknown
    ok?: unknown
    reply?: unknown
    changed?: unknown
    detail?: unknown
  }
  switch (event.type) {
    case 'delta':
      return typeof event.text === 'string' ? { type: 'delta', text: event.text } : null
    case 'tool':
      return typeof event.name === 'string'
        ? { type: 'tool', name: event.name, ok: Boolean(event.ok) }
        : null
    case 'done':
      return {
        type: 'done',
        reply: typeof event.reply === 'string' ? event.reply : '',
        changed: Boolean(event.changed),
      }
    case 'error':
      return {
        type: 'error',
        detail:
          typeof event.detail === 'string' && event.detail
            ? event.detail
            : 'Agent 执行失败，请稍后重试。',
      }
    case 'close':
      return { type: 'close' }
    default:
      return null
  }
}

function agentFrameEvent(message: SseMessage, progress: AgentStreamProgress): AgentStreamEvent | null {
  if (message.id) {
    const id = Number(message.id)
    if (Number.isFinite(id) && id > progress.lastEventId) progress.lastEventId = id
  }
  let payload: unknown
  try {
    payload = JSON.parse(message.data)
  } catch {
    return null
  }
  return parseAgentStreamEvent(payload)
}

/**
 * Stream one agent turn over SSE.
 *
 * `progress` is updated in place so a caller can reconnect with the same run id
 * and Last-Event-ID after a transient failure. The async generator yields the
 * parsed server events plus an initial `open` event carrying the run id.
 */
export async function* streamAgentChat(
  sessionId: string,
  message: string,
  context: { teamId?: string | null; today?: string; view?: string | null } = {},
  progress: AgentStreamProgress = { lastEventId: 0 },
  signal?: AbortSignal,
): AsyncGenerator<AgentStreamEvent> {
  const token = sessionToken()
  if (!token) {
    location.reload()
    throw new LinearApiError(401, '')
  }
  const body: Record<string, string> = { message }
  if (context.teamId) body.team_id = context.teamId
  if (context.today) body.today = context.today
  if (context.view) body.view = context.view
  const headers: Record<string, string> = {
    'X-Shixu-Session': token,
    Accept: 'text/event-stream',
    'Content-Type': 'application/json',
  }
  if (progress.lastEventId > 0) headers['Last-Event-ID'] = String(progress.lastEventId)
  const query = progress.runId ? `?run_id=${encodeURIComponent(progress.runId)}` : ''

  let response: Response
  try {
    response = await fetch(`${AGENT_BASE}/sessions/${encodeURIComponent(sessionId)}/stream${query}`, {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers,
      body: JSON.stringify(body),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new LinearApiError(0, '无法连接 sekai list 后端，请检查网络后重试。')
  }
  if (token !== sessionToken()) throw new LinearApiError(401, '')
  if (response.status === 401 && /^Basic\b/i.test(response.headers.get('WWW-Authenticate') ?? '')) {
    throw new LinearApiError(401, 'Site authentication required.')
  }
  if (response.status === 401) {
    clearSession()
    location.reload()
    throw new LinearApiError(401, '')
  }
  if (!response.ok) {
    let payload: unknown = null
    try {
      payload = await response.json()
    } catch {
      payload = null
    }
    const detail =
      payload &&
      typeof payload === 'object' &&
      typeof (payload as { detail?: unknown }).detail === 'string'
        ? (payload as { detail: string }).detail
        : ''
    throw new LinearApiError(response.status, detail)
  }

  const runId = response.headers.get('X-Agent-Run-ID') || undefined
  if (runId) progress.runId = runId
  yield { type: 'open', runId }
  if (!response.body) {
    throw new LinearApiError(0, 'Agent 流式响应不可用。')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  const parser = new SseParser()
  let completed = false
  const handle = (message: SseMessage): AgentStreamEvent | null => agentFrameEvent(message, progress)
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
        const event = handle(frame)
        if (!event) continue
        yield event
        if (event.type === 'close') {
          completed = true
          return
        }
      }
    }
    const frames = [...parser.push(decoder.decode()), ...parser.flush()]
    for (const frame of frames) {
      const event = handle(frame)
      if (!event) continue
      yield event
      if (event.type === 'close') {
        completed = true
        return
      }
    }
  } finally {
    if (!completed) {
      try {
        await reader.cancel()
      } catch {
        // The stream may already be closed.
      }
    }
    reader.releaseLock()
  }
}

export function agentErrorMessage(error: unknown): string {
  if (!(error instanceof LinearApiError)) return 'Agent 请求失败，请稍后重试。'
  if (error.status === 0) return error.detail
  if (error.status === 404) return '该对话不存在或已归档。'
  if (error.detail === 'Agent 执行失败，请稍后重试。') return error.detail
  if (error.status >= 500 && !error.detail) return 'Agent 服务暂时不可用，请稍后再试。'
  return linearErrorMessage(error)
}

export async function setDependencies(issueId: string, blockedByIds: string[]): Promise<LinearIssue> {
  const response = await request<{ issue: LinearIssue }>(
    `/issues/${encodeURIComponent(issueId)}/dependencies`,
    {
      method: 'PUT',
      body: JSON.stringify({ blocked_by_ids: blockedByIds }),
    },
  )
  return response.issue
}

export async function createLabel(
  name: string,
  teamId?: string | null,
  parentId?: string | null,
  isGroup = false,
  groupType?: 'singleSelect' | 'multiSelect',
): Promise<LinearLabel> {
  const body: Record<string, unknown> = { name }
  if (teamId) body.team_id = teamId
  if (parentId) body.parent_id = parentId
  if (isGroup) body.is_group = true
  if (groupType) body.group_type = groupType
  const response = await request<{ label: LinearLabel }>('/labels', {
    method: 'POST',
    body: JSON.stringify(body),
  })
  return response.label
}

export async function updateLabel(
  labelId: string,
  payload: { name?: string; parent_id?: string | null },
): Promise<LinearLabel> {
  const response = await request<{ label: LinearLabel }>(`/labels/${encodeURIComponent(labelId)}`, {
    method: 'PATCH',
    body: JSON.stringify(payload),
  })
  return response.label
}

export async function archiveLabel(labelId: string): Promise<LinearLabel> {
  const response = await request<{ label: LinearLabel }>(
    `/labels/${encodeURIComponent(labelId)}/archive`,
    { method: 'POST' },
  )
  return response.label
}

export function linearErrorMessage(error: unknown): string {
  if (!(error instanceof LinearApiError)) {
    return 'Linear 请求失败，请稍后重试。'
  }
  if (error.status === 0) return error.detail
  if (error.detail === 'Invalid username or password.') return 'sekai list 用户名或密码不正确。'
  if (error.detail === 'Invalid Linear API key.') return 'Linear 密钥无效或已撤销，请检查或更新密钥。'
  if (error.detail === 'Invalid login request.') return '请检查用户名、密码和密钥格式。'
  if (error.detail === 'Site authentication required.')
    return '请刷新并完成浏览器的站点认证，你的 sekai list 账号登录仍会保留。'
  if (error.status === 401) return '登录已失效，请重新登录。'
  if (error.status === 409)
    return '用户名或 Linear 账号已绑定。更新密钥时请使用原账号对应的 Linear 用户。'
  if (error.status === 429) return '尝试次数过多，请稍等一分钟再试。'
  if (error.detail === 'Linear workspace validation failed.')
    return '请使用已加入当前工作区的 Linear 账号。'
  if (error.status === 403) return '当前账号没有访问该 Linear 数据的权限。'
  switch (error.detail) {
    case 'Linear is not configured.':
      return '后端尚未配置 Linear 工作区。'
    case 'Linear is not configured correctly.':
      return '后端 Linear 配置有误。'
    case 'Linear authentication failed or access was denied.':
      return 'Linear 认证失败或无权访问。'
    case 'Linear API rate limit reached; try again later.':
      return 'Linear 限流中，请稍后再试。'
    case 'Linear API is unreachable.':
      return '无法连接 Linear，请稍后再试。'
    case 'Linear API rejected the request.':
      return 'Linear 拒绝了这次请求。'
    case 'Linear workspace validation failed.':
      return 'Linear 工作区校验失败。'
  }
  if (error.status === 422 && error.detail) return error.detail
  switch (error.detail) {
    case 'Agent is not configured.':
      return '应用内 Agent 尚未配置。'
    case 'Agent timed out.':
      return 'Agent 响应超时，请稍后再试。'
    case 'Agent model is unreachable.':
      return '无法连接 Agent 模型服务，请稍后再试。'
    case 'Agent model authentication failed.':
    case 'Agent model request failed.':
    case 'Agent model returned an invalid response.':
    case 'Task MCP is unavailable.':
      return 'Agent 服务暂时不可用，请稍后再试。'
    case 'Agent model rate limit reached; try again later.':
      return 'Agent 模型限流中，请稍后再试。'
  }
  if (error.status === 503) return 'Linear 服务暂时不可用。'
  if (error.status >= 500) return 'Linear 服务暂时不可用。'
  return 'Linear 请求失败，请稍后重试。'
}

export interface ProjectBinding {
  kind: string
  source: string
  branch: string
}
export function projectBinding(id: string, value?: ProjectBinding) {
  return request<ProjectBinding>(
    '/go/projects/' + encodeURIComponent(id),
    value ? { method: 'PUT', body: JSON.stringify(value) } : undefined,
  )
}
interface RunInfo {
  stage?: 'Queued' | 'Preparing' | 'Running' | 'Delivering' | 'Completed' | 'Failed'
  command?: string
  origin?: number
  serverTime?: number
  receipts?: Record<string, number>
  retryable?: boolean
  uncertain?: boolean
  queued: number
  state: string
  agent: string | null
  started: number | null
  ended: number | null
  percent: number | null
  phase: string | null
}
export function goActivity() {
  return request<Record<string, RunInfo>>('/go/activity')
}
