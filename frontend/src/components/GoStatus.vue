<script lang="ts">
import { computed, shallowRef, onMounted, onUnmounted } from 'vue'
import { goActivity, LinearApiError, sessionToken } from '../linear-api.ts'
const runs = shallowRef<Awaited<ReturnType<typeof goActivity>>>({})
const now = shallowRef(0)
let users = 0,
  generation = 0,
  timer: number | undefined
async function refresh(version: number) {
  let delay = 5000
  if (!document.hidden && navigator.onLine && sessionToken()) {
    try {
      const snapshot = await goActivity()
      if (version !== generation) return
      runs.value = snapshot
      now.value = Date.now() / 1000
      if (!Object.values(snapshot).some((r) => !r.ended)) delay = 15000
    } catch (error) {
      if (version !== generation) return
      runs.value = {}
      if (error instanceof LinearApiError && [401, 403, 404].includes(error.status)) return
      delay = 30000
    }
  }
  timer = window.setTimeout(() => refresh(version), delay)
}
function resume() {
  window.clearTimeout(timer)
  void refresh(++generation)
}
</script>
<script setup lang="ts">
const props = defineProps<{ id: string }>()
const run = computed(() => runs.value[props.id])
onMounted(() => {
  if (++users === 1) {
    document.addEventListener('visibilitychange', resume)
    resume()
  }
})
onUnmounted(() => {
  if (--users === 0) {
    generation++
    window.clearTimeout(timer)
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
