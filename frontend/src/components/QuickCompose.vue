<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { agentToolLabel } from '../agent-labels.ts'
import { closeQuick, state, submitQuickInput } from '../store.ts'

defineProps<{ phone: boolean }>()
defineEmits<{ agent: [] }>()
const dialogEl = ref<HTMLDialogElement | null>(null)
const inputEl = ref<HTMLInputElement | null>(null)
const messagesEl = ref<HTMLElement | null>(null)
const value = computed({
  get: () => state.quick?.value ?? '',
  set: (text) => {
    if (state.quick) state.quick.value = text
  },
})
const busy = computed(() => state.quick?.busy ?? false)
const message = computed(() => state.quick?.message ?? '')
const status = computed(() => state.quick?.status ?? 'info')
const messages = computed(() => state.quick?.messages ?? [])
const hasMessages = computed(() => messages.value.length > 0)
const notice = computed(() => message.value)
let backdropDown = false

function reducedMotion(): boolean {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false
}

function onInput(): void {
  if (!state.quick || state.quick.busy) return
  state.quick.message = ''
  state.quick.status = undefined
}

function scrollToBottom(): void {
  const el = messagesEl.value
  if (el) el.scrollTop = el.scrollHeight
}

onMounted(async () => {
  const dialog = dialogEl.value
  if (!dialog) return
  const quick = document.querySelector<HTMLElement>('.quick')
  const from = quick?.getBoundingClientRect()
  dialog.showModal()
  await nextTick()
  const input = inputEl.value
  if (input) {
    input.focus()
    input.setSelectionRange(value.value.length, value.value.length)
  }
  if (!from || reducedMotion()) return
  const target = dialog.getBoundingClientRect()
  const dx = from.left + from.width / 2 - (target.left + target.width / 2)
  const dy = from.top + from.height / 2 - (target.top + target.height / 2)
  dialog.animate(
    [
      {
        transform: `translate(${dx}px, ${dy}px) scale(.1)`,
        borderRadius: '50px',
        opacity: 0.4,
      },
      { transform: 'translate(0) scale(1)', opacity: 1 },
    ],
    { duration: 260, easing: 'cubic-bezier(.19,.77,.22,1)' },
  )
})

async function submit(): Promise<void> {
  if (!state.quick || state.quick.busy) return
  const text = value.value.trim()
  if (!text) return
  await submitQuickInput(text)
  if (state.quick) inputEl.value?.focus()
}

function onClose(): void {
  if (state.quick) closeQuick()
}

function outsideDialog(event: MouseEvent, dialog: HTMLDialogElement): boolean {
  const rect = dialog.getBoundingClientRect()
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  )
}

function onDialogPointerDown(event: PointerEvent): void {
  const dialog = dialogEl.value
  backdropDown = !!dialog && event.target === dialog && outsideDialog(event, dialog)
}

function onDialogClick(event: MouseEvent): void {
  const dialog = dialogEl.value
  const close = backdropDown
  backdropDown = false
  if (!dialog || event.target !== dialog || !close) return
  if (outsideDialog(event, dialog)) closeQuick()
}

watch(
  () => [
    messages.value.length,
    messages.value[messages.value.length - 1]?.content,
    messages.value[messages.value.length - 1]?.display,
    messages.value[messages.value.length - 1]?.pending,
    messages.value[messages.value.length - 1]?.tools?.length,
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
    class="launcher quickChat"
    aria-label="快速对话"
    @close="onClose"
    @pointerdown="onDialogPointerDown"
    @click="onDialogClick"
  >
    <section class="quickChatBody">
      <header v-if="phone || hasMessages" class="quickChatHeader">
        <div v-if="phone" class="modeChoice" role="group" aria-label="对话模式">
          <button type="button" aria-pressed="true" disabled>快速对话</button>
          <button type="button" aria-pressed="false" :disabled="busy" @click="$emit('agent')">
            Agent
          </button>
        </div>
        <div v-else class="quickChatTitle">
          <i v-if="busy" class="quickLiveDot" aria-hidden="true"></i>
          <span>快速对话</span>
        </div>
        <button
          class="quickChatClose"
          type="button"
          aria-label="关闭快速对话"
          title="关闭"
          @click="closeQuick"
        >
          <Icon name="x" :n="18" />
        </button>
      </header>

      <div v-if="hasMessages" ref="messagesEl" class="quickMessages" aria-label="对话消息">
        <div
          v-for="item in messages"
          :key="item.id"
          class="quickMessage"
          :data-role="item.role"
          :data-error="item.error ? 'true' : undefined"
        >
          <template v-if="item.role === 'user'">
            <div class="quickUserBubble">{{ item.content }}</div>
          </template>
          <template v-else>
            <div class="quickAssistantAvatar" aria-hidden="true">
              <Icon name="message" :n="13" />
            </div>
            <div class="quickAssistantBody">
              <div class="quickAssistantName">Agent</div>
              <div v-if="item.tools.length" class="quickTools">
                <span
                  v-for="(tool, index) in item.tools"
                  :key="`${tool.name}-${index}`"
                  class="quickTool"
                  :data-ok="tool.ok"
                >
                  <Icon :name="tool.ok ? 'check' : 'x'" :n="10" />{{ agentToolLabel(tool.name) }}
                </span>
              </div>
              <div class="quickMessageContent">
                <template v-if="item.display">{{ item.display }}</template>
                <span v-else-if="item.pending" class="quickThinking">
                  <i></i><i></i><i></i>正在思考
                </span>
                <span
                  v-if="item.pending || item.display.length < item.content.length"
                  class="quickCaret"
                  aria-hidden="true"
                ></span>
              </div>
              <span v-if="item.error" class="quickMessageError">回复中断</span>
            </div>
          </template>
        </div>
      </div>

      <form id="command" class="quickComposer" :aria-busy="busy" @submit.prevent="submit">
        <div class="flex quickComposerRow">
          <Icon name="audio-lines" :n="18" />
          <input
            ref="inputEl"
            v-model="value"
            name="cmd"
            aria-label="快速对话输入"
            required
            autofocus
            autocomplete="off"
            maxlength="2000"
            :placeholder="busy ? 'Agent 正在回复…' : '用自然语言记录或管理任务…'"
            @input="onInput"
          />
          <button class="primary" type="submit" aria-label="发送" :disabled="busy || !value.trim()">
            <Icon name="arrow-up" :n="18" />
          </button>
        </div>
      </form>

      <div v-if="notice" class="quickNotice" :data-status="status" role="status">
        {{ notice }}
      </div>
    </section>
  </dialog>
</template>
