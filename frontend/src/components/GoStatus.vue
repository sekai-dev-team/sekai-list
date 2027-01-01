<script lang="ts">
import { computed, shallowRef, onMounted, onUnmounted } from 'vue'
import { goActivity, LinearApiError, sessionToken } from '../linear-api.ts'
import { state, syncActivity } from '../store.ts'
const runs = shallowRef<Awaited<ReturnType<typeof goActivity>>>({})
const now = shallowRef(0)
let users = 0,
  generation = 0,
  timer: number | undefined,
  clock: number | undefined
let stream: AbortController | undefined
let busy = false,
  pending = false
const stale = shallowRef(false)
let account: string | null = null
const labels = {
  Queued: '等待执行',
  Preparing: '准备环境',
  Running: '正在执行',
  Delivering: '正在提交结果',
  Completed: '已完成',
  Failed: '执行失败',
}
async function listen(version: number, token: string, signal: AbortSignal) {
  try {
    const response = await fetch('/api/v1/linear/go/events', {
      signal,
      headers: { 'X-Shixu-Session': token, Accept: 'text/event-stream' },
    })
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.includes('text/event-stream')
    )
      return
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    let buffer = ''
    while (!signal.aborted) {
      const { value, done } = await reader.read()
      if (done) return
      buffer += value
      const parts = buffer.split('\n\n')
      buffer = parts.pop() ?? ''
      if (parts.includes('data: refresh') && version === generation && token === sessionToken())
        void refresh(version)
    }
  } catch {
    /* Snapshot polling remains available. */
  }
}
let anchor = 0
let synced = runs.value
function tick() {
  now.value = anchor + performance.now() / 1000
}
async function refresh(version: number) {
  const token = sessionToken()
  const valid = () => version === generation && token === sessionToken()
  if (document.hidden || !navigator.onLine || !token) return
  if (busy) {
    pending = true
    return
  }
  busy = true
  window.clearTimeout(timer)
  try {
    const snapshot = await goActivity()
    if (!valid()) return
    const stamp = Object.values(snapshot)[0]?.serverTime
    anchor = (stamp ?? Date.now() / 1000) - performance.now() / 1000
    tick()
    runs.value = snapshot
    stale.value = false
    const changed = Object.keys(snapshot).filter((id) => {
      const x = snapshot[id],
        y = synced[id]
      return (
        !y ||
        x.command !== y.command ||
        x.stage !== y.stage ||
        x.ended !== y.ended ||
        x.phase !== y.phase
      )
    })
    if ((await syncActivity(changed, valid)) && valid()) synced = snapshot
  } catch (error) {
    if (!valid()) return
    stale.value = true
    if (error instanceof LinearApiError && [401, 403, 404].includes(error.status)) {
      runs.value = {}
      stream?.abort()
      return
    }
  } finally {
    if (valid()) {
      busy = false
      timer = window.setTimeout(
        () => {
          if (!stream || stream.signal.aborted) resume()
          else void refresh(version)
        },
        pending ? 100 : 30000,
      )
      pending = false
    }
  }
}
function resume() {
  window.clearTimeout(timer)
  stream?.abort()
  busy = pending = false
  const version = ++generation
  const token = sessionToken()
  if (account !== token) {
    runs.value = {}
    synced = {}
    account = token
  }
  stale.value = true
  if (!token || document.hidden || !navigator.onLine) return
  stream = new AbortController()
  const current = stream
  void listen(version, token, current.signal).finally(() => current.abort())
  void refresh(version)
}
</script>
<script setup lang="ts">
const props = defineProps<{ id: string; replyId?: string; detail?: boolean }>()
const run = computed(() => runs.value[props.id])
const duration = computed(() => (props.replyId ? run.value?.receipts?.[props.replyId] : undefined))
const source = computed(() =>
  state.editor?.id === props.id
    ? state.data?.board.issues
        .find((i) => i.id === props.id)
        ?.comments?.find((c) => c.id === run.value?.command)
    : undefined,
)
function retry() {
  const editor = state.editor
  if (editor && editor.id === props.id && !editor.reply && source.value?.text.match(/^\/go(?:\s|$)/)) {
    editor.reply = source.value.text
    document.getElementById('reply')?.focus()
  }
}
onMounted(() => {
  if (props.replyId) return
  if (++users === 1) {
    clock = window.setInterval(tick, 1000)
    window.addEventListener('offline', resume)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
  }
  if (users === 1 || state.editor?.id === props.id) resume()
})
onUnmounted(() => {
  if (props.replyId) return
  if (--users === 0) {
    stream?.abort()
    window.removeEventListener('offline', resume)
    generation++
    window.clearTimeout(timer)
    synced = {}
    window.clearInterval(clock)
    window.removeEventListener('online', resume)
    window.removeEventListener('pageshow', resume)
    document.removeEventListener('visibilitychange', resume)
    runs.value = {}
  }
})
</script>
<template>
  <small v-if="replyId && typeof duration === 'number'" class="go-receipt"
    >总用时 {{ Math.floor(duration) }} 秒</small
  >
  <small v-else-if="!replyId && run?.stage && run.stage !== 'Completed'" class="go-status">
    {{ run.agent }} · {{ labels[run.stage] }}
    <template v-if="run.queued"> · 另有 {{ run.queued }} 单排队</template>
    <template v-if="run.origin">
      · {{ Math.max(0, Math.floor((run.ended ?? now) - run.origin)) }} 秒</template
    >
    <template v-if="stale"> · 待同步</template>
    <template v-if="run.uncertain"> · 结果待确认，请勿重复发送</template>
    <template v-else-if="run.stage === 'Failed'">
      {{ run.retryable ? '未能启动，请检查配置' : '请先核对执行记录，避免重复操作' }}
      <button
        v-if="detail && run.retryable && source"
        type="button"
        :disabled="!!state.editor?.reply || stale || state.saving"
        @click="retry"
      >
        重试（填入草稿）
      </button>
    </template>
    <template v-if="(run.percent ?? 0) >= 80"> · 上下文估算 {{ run.percent }}%，建议新工单</template>
  </small>
</template>
<style scoped>
.go-receipt {
  display: block;
  color: inherit;
}
.go-status {
  display: block;
  font-size: 12px;
  line-height: 1.5;
  color: #9d6918;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
