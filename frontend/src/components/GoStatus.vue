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
let synced = runs.value
function tick() {
  now.value = Date.now() / 1000
}
async function refresh(version: number) {
  const token = sessionToken()
  const valid = () => version === generation && token === sessionToken()
  if (document.hidden || !navigator.onLine || !token) return
  let delay = 5000
  try {
    const snapshot = await goActivity()
    if (!valid()) return
    const changed = Object.keys(snapshot).filter(
      (id) => JSON.stringify(snapshot[id]) !== JSON.stringify(synced[id]),
    )
    if (await syncActivity(changed, valid)) {
      synced = snapshot
      runs.value = snapshot
    }
    if (!state.editor && !Object.values(snapshot).some((r) => !r.ended)) delay = 15000
  } catch (error) {
    if (!valid()) return
    if (error instanceof LinearApiError && [401, 403, 404].includes(error.status)) {
      runs.value = {}
      if (!state.editor || error.status !== 404) return
    }
    await syncActivity([], valid).catch(() => false)
  }
  if (valid()) timer = window.setTimeout(() => refresh(version), delay)
}
function resume() {
  window.clearTimeout(timer)
  tick()
  void refresh(++generation)
}
</script>
<script setup lang="ts">
const props = defineProps<{ id: string }>()
const run = computed(() => runs.value[props.id])
onMounted(() => {
  if (++users === 1) {
    clock = window.setInterval(tick, 1000)
    window.addEventListener('online', resume)
    window.addEventListener('pageshow', resume)
    document.addEventListener('visibilitychange', resume)
  }
  if (users === 1 || state.editor?.id === props.id) resume()
})
onUnmounted(() => {
  if (--users === 0) {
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
  <small v-if="run" class="go-status"
    >{{ run.agent }} · {{ run.phase || run.state }}
    <template v-if="run.queued"> · 另有 {{ run.queued }} 单排队</template>
    <template v-if="run.started">
      · {{ Math.max(0, Math.floor((run.ended || now) - run.started)) }} 秒</template
    >
    <template v-if="(run.percent ?? 0) >= 80"> · 上下文估算 {{ run.percent }}%，建议新工单</template>
  </small>
</template>
<style scoped>
.go-status {
  display: block;
  font-size: 12px;
  line-height: 1.5;
  color: #9d6918;
  white-space: normal;
  overflow-wrap: anywhere;
}
</style>
