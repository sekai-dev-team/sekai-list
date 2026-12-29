import { reactive } from 'vue'
import { todayISO } from './dates.ts'
import { viewInfo } from './model.ts'
import {
  agentErrorMessage,
  archiveAgentSession as apiArchiveAgentSession,
  createAgentSession,
  fetchAgentMessages,
  listAgentSessions,
  renameAgentSession as apiRenameAgentSession,
  type AgentMessage,
  type AgentSession,
  type AgentStreamProgress,
  type AgentToolCall,
} from './linear-api.ts'
import { runAgentTurn } from './agent-turn.ts'
import { refreshCurrentTeam, state } from './store.ts'

export interface AgentChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  created_at: string
  tools: AgentToolCall[]
  pending?: boolean
  error?: boolean
}

interface AgentRunState {
  controller: AbortController
  progress: AgentStreamProgress
}

export const agent = reactive({
  open: false,
  sessions: [] as AgentSession[],
  sessionsLoaded: false,
  sessionsLoading: false,
  sessionsError: '',
  activeId: null as string | null,
  draft: false,
  messages: {} as Record<string, AgentChatMessage[]>,
  messagesLoading: {} as Record<string, boolean>,
  messagesLoaded: {} as Record<string, boolean>,
  messagesError: {} as Record<string, string>,
  streaming: {} as Record<string, boolean>,
  error: '',
})

const runs = new Map<string, AgentRunState>()
let sessionsRefreshQueued = false

function localId(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `${prefix}-${random}`
}

function sessionTitle(text: string): string {
  const clean = text
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return clean.length > 30 ? `${clean.slice(0, 30)}…` : clean
}

function mapMessage(message: AgentMessage): AgentChatMessage {
  return {
    id: message.id,
    role: message.role === 'user' ? 'user' : 'assistant',
    content: message.content,
    created_at: message.created_at,
    tools: [],
  }
}

function findMessage(sessionId: string, messageId: string): AgentChatMessage | undefined {
  return agent.messages[sessionId]?.find((message) => message.id === messageId)
}

function moveSessionToTop(sessionId: string): void {
  const index = agent.sessions.findIndex((session) => session.id === sessionId)
  if (index <= 0) return
  const [session] = agent.sessions.splice(index, 1)
  agent.sessions.unshift(session)
}

function isLocalSession(sessionId: string): boolean {
  return (
    !!agent.streaming[sessionId] ||
    (agent.messages[sessionId] ?? []).some((message) => message.id.startsWith('local-'))
  )
}

export async function refreshAgentSessions(): Promise<void> {
  if (agent.sessionsLoading) {
    sessionsRefreshQueued = true
    return
  }
  agent.sessionsLoading = true
  agent.sessionsError = ''
  try {
    const sessions = await listAgentSessions()
    const merged = [...sessions]
    for (const session of agent.sessions) {
      if (!merged.some((item) => item.id === session.id) && isLocalSession(session.id)) {
        merged.unshift(session)
      }
    }
    agent.sessions = merged
    agent.sessionsLoaded = true
    if (agent.activeId && !merged.some((session) => session.id === agent.activeId)) {
      agent.activeId = null
      agent.draft = false
      if (merged.length) await selectAgentSession(merged[0].id)
    }
  } catch (error) {
    agent.sessionsError = agentErrorMessage(error)
  } finally {
    agent.sessionsLoading = false
    if (sessionsRefreshQueued) {
      sessionsRefreshQueued = false
      void refreshAgentSessions()
    }
  }
}

export async function openAgentWorkspace(): Promise<void> {
  agent.open = true
  agent.error = ''
  await refreshAgentSessions()
  if (agent.activeId) {
    if (agent.sessions.some((session) => session.id === agent.activeId)) {
      await loadAgentMessages(agent.activeId)
    } else {
      agent.activeId = null
    }
  }
  if (!agent.activeId && !agent.draft && agent.sessions.length) {
    await selectAgentSession(agent.sessions[0].id)
  }
}

export function closeAgentWorkspace(): void {
  agent.open = false
}

export function newAgentSession(): void {
  agent.activeId = null
  agent.draft = true
  agent.error = ''
}

export async function selectAgentSession(sessionId: string): Promise<void> {
  if (!agent.sessions.some((session) => session.id === sessionId)) return
  agent.activeId = sessionId
  agent.draft = false
  agent.error = ''
  await loadAgentMessages(sessionId)
}

export async function loadAgentMessages(sessionId: string, force = false): Promise<void> {
  if (agent.messagesLoading[sessionId]) return
  if (!force && agent.messagesLoaded[sessionId]) return
  if (!force && agent.streaming[sessionId] && agent.messages[sessionId]?.length) {
    agent.messagesLoaded[sessionId] = true
    return
  }
  agent.messagesLoading[sessionId] = true
  delete agent.messagesError[sessionId]
  try {
    const items = await fetchAgentMessages(sessionId)
    if (!agent.sessions.some((session) => session.id === sessionId)) return
    if (agent.streaming[sessionId] && !force) return
    agent.messages[sessionId] = items.map(mapMessage)
    agent.messagesLoaded[sessionId] = true
  } catch (error) {
    agent.messagesError[sessionId] = agentErrorMessage(error)
  } finally {
    agent.messagesLoading[sessionId] = false
  }
}

async function autoTitleSession(sessionId: string, text: string): Promise<void> {
  const title = sessionTitle(text)
  if (!title) return
  try {
    const updated = await apiRenameAgentSession(sessionId, title)
    const index = agent.sessions.findIndex((session) => session.id === sessionId)
    if (index >= 0) agent.sessions[index] = updated
  } catch {
    // A title is cosmetic; never fail a conversation because of it.
  }
}

async function consumeAgentStream(
  sessionId: string,
  text: string,
  assistantId: string,
  progress: AgentStreamProgress,
  controller: AbortController,
): Promise<void> {
  const context = {
    teamId: state.data?.board.workspace,
    today: todayISO(),
    view: state.data ? viewInfo(state.data, state.currentView).name : undefined,
  }
  const result = await runAgentTurn({
    sessionId,
    message: text,
    context,
    progress,
    signal: controller.signal,
    onDelta: (delta) => {
      const assistant = findMessage(sessionId, assistantId)
      if (assistant) assistant.content += delta
    },
    onTool: (tool) => {
      const assistant = findMessage(sessionId, assistantId)
      if (assistant) assistant.tools.push(tool)
    },
  })
  const assistant = findMessage(sessionId, assistantId)
  if (!assistant || result.kind === 'aborted') return
  if (result.kind === 'done') {
    if (result.reply) assistant.content = result.reply
    assistant.pending = false
    if (result.changed) void refreshCurrentTeam({ resetUi: false })
    await loadAgentMessages(sessionId, true)
    void refreshAgentSessions()
    return
  }
  assistant.error = true
  assistant.pending = false
  agent.error = result.detail
}

export async function sendAgentMessage(raw: string): Promise<boolean> {
  const text = raw.trim()
  if (!text) return false
  if (text.length > 2000) {
    agent.error = '消息过长，请控制在 2000 字以内。'
    return false
  }
  if (state.offline) {
    agent.error = '离线时无法使用 Agent 对话，请连接网络后重试。'
    return false
  }
  if (agent.activeId && agent.streaming[agent.activeId]) return false
  agent.error = ''
  let sessionId = agent.activeId
  try {
    if (!sessionId) {
      const created = await createAgentSession(sessionTitle(text) || undefined)
      agent.sessions.unshift(created)
      sessionId = created.id
      agent.activeId = sessionId
      agent.draft = false
      agent.messages[sessionId] = agent.messages[sessionId] ?? []
      agent.messagesLoaded[sessionId] = true
    }
  } catch (error) {
    agent.error = agentErrorMessage(error)
    return false
  }
  if (!sessionId) return false

  const list = agent.messages[sessionId] ?? (agent.messages[sessionId] = [])
  const now = new Date().toISOString()
  list.push({
    id: localId('user'),
    role: 'user',
    content: text,
    created_at: now,
    tools: [],
  })
  const assistant: AgentChatMessage = {
    id: localId('assistant'),
    role: 'assistant',
    content: '',
    created_at: now,
    tools: [],
    pending: true,
  }
  list.push(assistant)
  agent.messagesLoaded[sessionId] = true
  agent.messagesError[sessionId] = ''
  agent.streaming[sessionId] = true

  const session = agent.sessions.find((item) => item.id === sessionId)
  if (session && (!session.title || session.title === '新对话')) {
    void autoTitleSession(sessionId, text)
  }

  const controller = new AbortController()
  const progress: AgentStreamProgress = { lastEventId: 0 }
  runs.set(sessionId, { controller, progress })
  void consumeAgentStream(sessionId, text, assistant.id, progress, controller)
    .catch(() => {
      agent.error = 'Agent 请求失败，请稍后重试。'
    })
    .finally(() => {
      if (runs.get(sessionId)?.controller === controller) runs.delete(sessionId)
      agent.streaming[sessionId] = false
      const message = findMessage(sessionId, assistant.id)
      if (message) message.pending = false
      const current = agent.sessions.find((item) => item.id === sessionId)
      if (current) {
        current.updated_at = new Date().toISOString()
        moveSessionToTop(sessionId)
      }
    })
  return true
}

export async function archiveAgentSession(sessionId: string): Promise<boolean> {
  try {
    await apiArchiveAgentSession(sessionId)
  } catch (error) {
    agent.error = agentErrorMessage(error)
    return false
  }
  const run = runs.get(sessionId)
  if (run) {
    run.controller.abort()
    runs.delete(sessionId)
  }
  agent.sessions = agent.sessions.filter((session) => session.id !== sessionId)
  delete agent.messages[sessionId]
  delete agent.messagesLoaded[sessionId]
  delete agent.messagesLoading[sessionId]
  delete agent.messagesError[sessionId]
  delete agent.streaming[sessionId]
  if (agent.activeId === sessionId) {
    agent.activeId = null
    agent.draft = false
    if (agent.sessions.length) await selectAgentSession(agent.sessions[0].id)
    else agent.draft = true
  }
  return true
}
