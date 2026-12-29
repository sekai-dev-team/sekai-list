<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { agentToolLabel } from '../agent-labels.ts'
import {
  agent,
  archiveAgentSession,
  closeAgentWorkspace,
  loadAgentMessages,
  newAgentSession,
  refreshAgentSessions,
  selectAgentSession,
  sendAgentMessage,
} from '../agent.ts'
import type { AgentSession } from '../linear-api.ts'

interface SessionGroup {
  key: string
  label: string
  items: AgentSession[]
}

const SUGGESTIONS = [
  { icon: 'list-checks', text: '帮我整理今天最重要的三件事' },
  { icon: 'square-pen', text: '新建任务：明天带纸去公司' },
  { icon: 'search', text: '查看未完成任务' },
] as const

const dialogEl = ref<HTMLDialogElement | null>(null)
const messagesEl = ref<HTMLElement | null>(null)
const inputEl = ref<HTMLTextAreaElement | null>(null)
const historyButtonEl = ref<HTMLButtonElement | null>(null)
const drawerCloseEl = ref<HTMLButtonElement | null>(null)
const props = defineProps<{ phone: boolean; initialText: string }>()
defineEmits<{ quick: [text: string] }>()
const input = ref(props.initialText)
const stick = ref(true)
const historyOpen = ref(false)
const confirmingArchive = ref(false)
let backdropDown = false

const current = computed(() => agent.sessions.find((session) => session.id === agent.activeId) ?? null)
const messages = computed(() => (agent.activeId ? (agent.messages[agent.activeId] ?? []) : []))
const hasMessages = computed(() => messages.value.length > 0)
const streaming = computed(() => (agent.activeId ? !!agent.streaming[agent.activeId] : false))
const loadingMessages = computed(() =>
  agent.activeId ? !!agent.messagesLoading[agent.activeId] : false,
)
const messagesError = computed(() => (agent.activeId ? (agent.messagesError[agent.activeId] ?? '') : ''))
const notice = computed(() => agent.error || (hasMessages.value ? messagesError.value : ''))
const title = computed(() => current.value?.title || '新对话')
const busy = computed(() => streaming.value || loadingMessages.value || agent.sessionsLoading)
const canSend = computed(() => input.value.trim().length > 0 && !busy.value)
const sessionGroups = computed<SessionGroup[]>(() => groupSessions(agent.sessions))

function groupSessions(sessions: AgentSession[]): SessionGroup[] {
  const groups: SessionGroup[] = [
    { key: 'today', label: '今天', items: [] },
    { key: 'yesterday', label: '昨天', items: [] },
    { key: 'week', label: '最近 7 天', items: [] },
    { key: 'earlier', label: '更早', items: [] },
  ]
  const now = new Date()
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  for (const session of sessions) {
    const time = new Date(session.updated_at).getTime()
    let group = groups[3]
    if (Number.isFinite(time)) {
      if (time >= today) group = groups[0]
      else if (time >= today - 86400000) group = groups[1]
      else if (time >= today - 7 * 86400000) group = groups[2]
    }
    group.items.push(session)
  }
  return groups.filter((group) => group.items.length)
}

function formatSessionTime(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString('zh-CN', {
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
    month: 'short',
    day: 'numeric',
  })
}

function resizeInput(): void {
  const el = inputEl.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`
}

function scrollToBottom(force = false): void {
  const el = messagesEl.value
  if (!el) return
  if (!force && !stick.value) return
  el.scrollTop = el.scrollHeight
}

function onMessagesScroll(): void {
  const el = messagesEl.value
  if (!el) return
  stick.value = el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter' || event.shiftKey) return
  if (event.isComposing || event.keyCode === 229) return
  event.preventDefault()
  void submit()
}

async function submit(focus = true): Promise<void> {
  const text = input.value.trim()
  if (!text || !canSend.value) return
  input.value = ''
  stick.value = true
  await nextTick()
  resizeInput()
  const accepted = await sendAgentMessage(text)
  if (!accepted) {
    input.value = text
    await nextTick()
    resizeInput()
  }
  if (focus) inputEl.value?.focus()
}

async function sendSuggestion(text: string): Promise<void> {
  if (!text || busy.value) return
  input.value = text
  await nextTick()
  resizeInput()
  await submit(false)
}

function openHistory(): void {
  historyOpen.value = true
  confirmingArchive.value = false
  void nextTick(() => drawerCloseEl.value?.focus())
}

function closeHistory(): void {
  historyOpen.value = false
  confirmingArchive.value = false
  void nextTick(() => historyButtonEl.value?.focus())
}

async function openSession(sessionId: string): Promise<void> {
  historyOpen.value = false
  confirmingArchive.value = false
  if (sessionId === agent.activeId) return
  input.value = ''
  stick.value = true
  await selectAgentSession(sessionId)
  await nextTick()
  resizeInput()
}

async function startNewSession(): Promise<void> {
  historyOpen.value = false
  confirmingArchive.value = false
  input.value = ''
  stick.value = true
  newAgentSession()
  await nextTick()
  resizeInput()
  inputEl.value?.focus()
}

async function retryMessages(): Promise<void> {
  if (agent.activeId) await loadAgentMessages(agent.activeId, true)
}

async function doArchive(): Promise<void> {
  const session = current.value
  if (!session) return
  confirmingArchive.value = false
  const archived = await archiveAgentSession(session.id)
  if (archived) {
    input.value = ''
    historyOpen.value = false
    await nextTick()
    resizeInput()
  }
}

function onCancel(): void {
  if (historyOpen.value) closeHistory()
  else closeAgentWorkspace()
}

function onDialogPointerDown(event: PointerEvent): void {
  const dialog = dialogEl.value
  backdropDown = !!dialog && event.target === dialog
}

function onDialogClick(event: MouseEvent): void {
  const dialog = dialogEl.value
  const close = backdropDown
  backdropDown = false
  if (!dialog || event.target !== dialog || !close) return
  if (historyOpen.value) closeHistory()
  else closeAgentWorkspace()
}

onMounted(async () => {
  const dialog = dialogEl.value
  if (dialog && !dialog.open) dialog.showModal()
  await nextTick()
  resizeInput()
})

watch(
  () => agent.activeId,
  async () => {
    confirmingArchive.value = false
    stick.value = true
    await nextTick()
    scrollToBottom(true)
  },
)

watch(
  () => [
    messages.value.length,
    messages.value[messages.value.length - 1]?.content,
    messages.value[messages.value.length - 1]?.pending,
    messages.value[messages.value.length - 1]?.tools?.length,
    messages.value[messages.value.length - 1]?.error,
  ],
  async () => {
    await nextTick()
    scrollToBottom()
  },
)
</script>

<template>
  <dialog
    ref="dialogEl"
    class="agentWorkspace"
    aria-label="Agent 对话"
    @cancel.prevent="onCancel"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick"
  >
    <section class="agentChat">
      <header class="agentTopBar">
        <button
          class="agentIconButton"
          type="button"
          aria-label="关闭对话"
          title="关闭对话"
          @click="closeAgentWorkspace"
        >
          <Icon name="chevron-left" :n="22" />
        </button>
        <div class="agentTopTitle">
          <i v-if="streaming" class="agentLiveDot" aria-hidden="true"></i>
          <h1>{{ title }}</h1>
        </div>
        <div class="agentTopActions">
          <button
            ref="historyButtonEl"
            class="agentIconButton"
            type="button"
            aria-label="历史对话"
            title="历史对话"
            @click="openHistory"
          >
            <Icon name="clock" :n="20" />
          </button>
          <button
            class="agentIconButton"
            type="button"
            aria-label="新建对话"
            title="新建对话"
            @click="startNewSession"
          >
            <Icon name="square-pen" :n="19" />
          </button>
        </div>
      </header>
      <div v-if="phone" class="modeChoice" role="group" aria-label="对话模式">
        <button type="button" aria-pressed="false" @click="$emit('quick', input)">快速对话</button>
        <button type="button" aria-pressed="true" disabled>Agent</button>
      </div>

      <div ref="messagesEl" class="agentMessages" @scroll="onMessagesScroll">
        <div v-if="loadingMessages && !hasMessages" class="agentLoading">正在加载对话…</div>
        <div v-else-if="messagesError && !hasMessages" class="agentEmpty agentLoadError">
          <div class="agentEmptyMark"><Icon name="circle-help" :n="24" /></div>
          <p class="agentEmptyText">{{ messagesError }}</p>
          <button class="agentSecondaryButton" type="button" @click="retryMessages">重试加载</button>
        </div>
        <div v-else-if="!hasMessages && !streaming" class="agentEmpty">
          <div class="agentEmptyMark"><Icon name="message" :n="24" /></div>
          <h2>有什么可以帮你？</h2>
          <p class="agentEmptyText">
            可以查询、创建和整理 Linear 任务，也可以直接告诉我接下来要做什么。
          </p>
          <div class="agentSuggestions">
            <button
              v-for="suggestion in SUGGESTIONS"
              :key="suggestion.text"
              class="agentSuggestion"
              type="button"
              :disabled="busy"
              @click="sendSuggestion(suggestion.text)"
            >
              <span class="agentSuggestionIcon">
                <Icon :name="suggestion.icon" :n="16" />
              </span>
              <span class="agentSuggestionText">{{ suggestion.text }}</span>
              <Icon class="agentSuggestionArrow" name="arrow-right" :n="15" />
            </button>
          </div>
        </div>

        <div
          v-for="message in messages"
          :key="message.id"
          class="agentMessage"
          :data-role="message.role"
          :data-error="message.error ? 'true' : undefined"
        >
          <template v-if="message.role === 'user'">
            <div class="agentUserBubble">{{ message.content }}</div>
          </template>
          <template v-else>
            <div class="agentAssistantAvatar" aria-hidden="true">
              <Icon name="message" :n="14" />
            </div>
            <div class="agentAssistantBody">
              <div class="agentAssistantName">Agent</div>
              <div v-if="message.tools.length" class="agentTools">
                <span
                  v-for="(tool, index) in message.tools"
                  :key="`${tool.name}-${index}`"
                  class="agentTool"
                  :data-ok="tool.ok"
                >
                  <Icon :name="tool.ok ? 'check' : 'x'" :n="11" />{{ agentToolLabel(tool.name) }}
                </span>
              </div>
              <div class="agentMessageContent">
                <template v-if="message.content">{{ message.content }}</template>
                <span v-else-if="message.pending" class="agentThinkingText">
                  <i></i><i></i><i></i>正在思考
                </span>
                <span
                  v-if="message.pending && message.content"
                  class="agentCaret"
                  aria-hidden="true"
                ></span>
              </div>
              <span v-if="message.error" class="agentMessageError">回复中断</span>
            </div>
          </template>
        </div>
      </div>

      <div class="agentComposerArea">
        <div v-if="notice" class="agentNotice" role="alert">
          <span>{{ notice }}</span>
          <button v-if="messagesError" class="agentNoticeAction" type="button" @click="retryMessages">
            重试
          </button>
          <button
            v-else
            class="agentNoticeAction"
            type="button"
            aria-label="关闭提示"
            title="关闭"
            @click="agent.error = ''"
          >
            <Icon name="x" :n="14" />
          </button>
        </div>
        <form class="agentComposer" @submit.prevent="submit()">
          <textarea
            ref="inputEl"
            v-model="input"
            rows="1"
            maxlength="2000"
            :placeholder="streaming ? 'Agent 正在回复…' : '发消息给 Agent…'"
            aria-label="输入消息"
            @input="resizeInput"
            @keydown="onKeydown"
          ></textarea>
          <button
            class="agentSendButton"
            type="submit"
            :disabled="!canSend"
            aria-label="发送消息"
            title="发送消息"
          >
            <Icon name="arrow-up" :n="18" />
          </button>
        </form>
      </div>
    </section>

    <Transition name="agent-drawer">
      <div v-if="historyOpen" class="agentDrawerLayer">
        <button
          class="agentDrawerBackdrop"
          type="button"
          aria-label="关闭历史对话"
          tabindex="-1"
          @click="closeHistory"
        ></button>
        <aside class="agentDrawer" role="dialog" aria-modal="true" aria-label="历史对话">
          <header class="agentDrawerHeader">
            <button
              ref="drawerCloseEl"
              class="agentIconButton"
              type="button"
              aria-label="关闭历史对话"
              title="返回对话"
              @click="closeHistory"
            >
              <Icon name="chevron-left" :n="21" />
            </button>
            <h2>历史对话</h2>
          </header>

          <div class="agentDrawerTop">
            <button class="agentNewChatButton" type="button" @click="startNewSession">
              <Icon name="square-pen" :n="17" />新建对话
            </button>
          </div>

          <div class="agentDrawerScroll">
            <div v-if="agent.sessionsLoading && !agent.sessions.length" class="agentDrawerState">
              正在加载历史对话…
            </div>
            <div
              v-else-if="agent.sessionsError && !agent.sessions.length"
              class="agentDrawerState error"
            >
              <span>{{ agent.sessionsError }}</span>
              <button class="agentTextButton" type="button" @click="refreshAgentSessions()">重试</button>
            </div>
            <template v-else>
              <p v-if="agent.sessionsError" class="agentDrawerError">
                {{ agent.sessionsError }}
                <button class="agentTextButton" type="button" @click="refreshAgentSessions()">
                  重试
                </button>
              </p>
              <section v-for="group in sessionGroups" :key="group.key" class="agentHistoryGroup">
                <h3>{{ group.label }}</h3>
                <button
                  v-for="session in group.items"
                  :key="session.id"
                  class="agentHistoryRow"
                  :class="{ active: session.id === agent.activeId }"
                  type="button"
                  :aria-current="session.id === agent.activeId ? 'true' : undefined"
                  @click="openSession(session.id)"
                >
                  <span class="agentHistoryMain">
                    <strong>{{ session.title || '未命名对话' }}</strong>
                    <small>{{ formatSessionTime(session.updated_at) }}</small>
                  </span>
                  <span class="agentHistoryMeta">
                    <i v-if="agent.streaming[session.id]" class="agentLiveDot" aria-label="正在回复"></i>
                    <Icon v-else-if="session.id === agent.activeId" name="check" :n="16" />
                  </span>
                </button>
              </section>
              <div v-if="!agent.sessions.length" class="agentDrawerState">
                <Icon name="message" :n="22" />
                <span>还没有历史对话</span>
              </div>
            </template>
          </div>

          <footer class="agentDrawerFooter">
            <template v-if="current">
              <template v-if="confirmingArchive">
                <span class="agentArchiveHint">归档后不再显示</span>
                <button class="agentTextButton danger" type="button" @click="doArchive">确认归档</button>
                <button class="agentTextButton" type="button" @click="confirmingArchive = false">
                  取消
                </button>
              </template>
              <button v-else class="agentTextButton" type="button" @click="confirmingArchive = true">
                <Icon name="trash-2" :n="14" />归档当前对话
              </button>
            </template>
            <p v-else class="agentDrawerHint">每段对话都会自动保存</p>
          </footer>
        </aside>
      </div>
    </Transition>
  </dialog>
</template>
