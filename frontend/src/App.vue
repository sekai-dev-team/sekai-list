<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import LinearLogin from './components/LinearLogin.vue'
import { logout, sessionToken } from './linear-api.ts'
import Icon from './components/Icon.vue'
import IconSprite from './components/IconSprite.vue'
import ViewDirectory from './components/ViewDirectory.vue'
import AppHeader from './components/AppHeader.vue'
import TaskList from './components/TaskList.vue'
import ToolOrb from './components/ToolOrb.vue'
import PopMenu from './components/PopMenu.vue'
import TaskEditor from './components/TaskEditor.vue'
import FilterSheet from './components/FilterSheet.vue'
import SheetDialogs from './components/SheetDialogs.vue'
import QuickCompose from './components/QuickCompose.vue'
import AgentWorkspace from './components/AgentWorkspace.vue'
import ProgressView from './components/ProgressView.vue'
import QuadrantView from './components/QuadrantView.vue'
import DistributionView from './components/DistributionView.vue'
import { BUILTIN_VIEWS, mobileSlots, viewInfo } from './model.ts'
import { agent, closeAgentWorkspace, openAgentWorkspace } from './agent.ts'
import {
  type QuickDraft,
  gotoView,
  init,
  isViewList,
  openQuick,
  openSheet,
  retryConnection,
  setTool,
  state,
  undoToast,
} from './store.ts'

const expanded = ref(true)
const phoneQuery = window.matchMedia('(max-width: 760px)')
const phone = ref(phoneQuery.matches)
function syncPhone() {
  phone.value = phoneQuery.matches
}

// Keep drafts in memory only for the lifetime of this conversation panel.
let pausedQuick: QuickDraft | null = null
const agentText = ref('')
function toAgent() {
  if (!state.quick || state.quick.busy) return
  pausedQuick = state.quick
  state.quick = null
  void openAgentWorkspace()
}
function toQuick(text: string) {
  agentText.value = text
  closeAgentWorkspace()
  if (pausedQuick) state.quick = pausedQuick
  else openQuick()
  pausedQuick = null
}
watch(
  () => !!state.quick || agent.open,
  (open) => {
    if (!open) {
      pausedQuick = null
      agentText.value = ''
    }
  },
)

const pagesRef = ref<HTMLElement | null>(null)
const quickHolding = ref(false)
let quickTimer: ReturnType<typeof setTimeout> | undefined
let quickPressed = false
let quickLong = false
let suppressQuickClick = false
let suppressTimer: ReturnType<typeof setTimeout> | undefined
const QUICK_LONG_PRESS_MS = 450

function suppressQuick(): void {
  suppressQuickClick = true
  if (suppressTimer) clearTimeout(suppressTimer)
  suppressTimer = setTimeout(() => {
    suppressQuickClick = false
    suppressTimer = undefined
  }, 350)
}

let pressX = 0
let pressY = 0
function onQuickMove(event: PointerEvent) {
  if (
    !quickPressed ||
    !event.isPrimary ||
    Math.hypot(event.clientX - pressX, event.clientY - pressY) < 10
  )
    return
  onQuickPointerCancel()
  suppressQuickClick = true
}

function onQuickPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary) return
  suppressQuickClick = false
  pressX = event.clientX
  pressY = event.clientY
  quickPressed = true
  quickLong = false
  quickHolding.value = true
  const target = event.currentTarget
  if (target instanceof HTMLElement) {
    try {
      target.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best effort.
    }
  }
  if (quickTimer) clearTimeout(quickTimer)
  quickTimer = setTimeout(() => {
    quickTimer = undefined
    if (!quickPressed) return
    quickLong = true
    quickHolding.value = false
    suppressQuick()
    void openAgentWorkspace()
  }, QUICK_LONG_PRESS_MS)
}

function onQuickPointerUp(): void {
  if (!quickPressed) return
  quickPressed = false
  quickHolding.value = false
  if (quickTimer) {
    clearTimeout(quickTimer)
    quickTimer = undefined
    return
  }
  if (quickLong) {
    quickLong = false
    suppressQuick()
  }
}

function onQuickPointerCancel(): void {
  quickPressed = false
  quickHolding.value = false
  if (quickTimer) {
    clearTimeout(quickTimer)
    quickTimer = undefined
  }
  if (quickLong) quickLong = false
}

function onQuickClick(event: MouseEvent): void {
  if (suppressQuickClick && event.detail !== 0) {
    suppressQuickClick = false
    if (suppressTimer) {
      clearTimeout(suppressTimer)
      suppressTimer = undefined
    }
    return
  }
  openQuick()
}

const ready = computed(() => state.ready && !!state.data)
const listView = computed(() => (state.data ? isViewList(state.currentView) : false))
const viewButtons = computed(() => {
  const data = state.data
  if (!data) return []
  if (phone.value) return mobileSlots(data).map((id) => viewInfo(data, id))
  return data.order
    .filter((id) => BUILTIN_VIEWS.some((view) => view.id === id) || data.favorites?.includes(id))
    .map((id) => viewInfo(data, id))
})
const currentViewInfo = computed(() => (state.data ? viewInfo(state.data, state.currentView) : null))

function centerTab(): void {
  const container = pagesRef.value
  if (!container) return
  const current = container.querySelector<HTMLElement>('[aria-current="page"]')
  if (current) {
    container.scrollLeft = current.offsetLeft + (current.offsetWidth - container.clientWidth) / 2
  }
}

function onDocPointerDown(event: PointerEvent): void {
  if (!state.menu) return
  const target = event.target
  if (target instanceof Element && target.closest('.pop')) return
  state.menu = null
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (state.sheet || state.editor || state.filterOpen || state.quick || agent.open) {
    if (state.menu) state.menu = null
    return
  }
  if (state.menu) {
    state.menu = null
    return
  }
  if (state.tool) {
    setTool('')
  }
}

function onContextMenu(event: MouseEvent): void {
  const target = event.target
  if (target instanceof Element && target.closest('.task, .quick, .grip, #track, #orb')) {
    event.preventDefault()
  }
}

watch(
  () => state.tool,
  (tool) => {
    if (tool) document.body.dataset.tool = tool
    else delete document.body.dataset.tool
  },
  { immediate: true },
)

watch(
  () => state.currentView,
  async () => {
    await nextTick()
    centerTab()
    window.scrollTo(0, 0)
  },
)

watch(
  () => [state.data?.board.team, currentViewInfo.value?.name],
  () => {
    if (state.data && currentViewInfo.value) {
      document.title = `${state.data.board.team} · ${currentViewInfo.value.name} · sekai list`
    }
  },
  { immediate: true },
)

function checkSession(event: Event): void {
  if (event instanceof PageTransitionEvent && event.persisted) {
    location.reload()
  } else if (!document.hidden && state.data && !sessionToken()) {
    location.reload()
  }
}

onMounted(async () => {
  phoneQuery.addEventListener('change', syncPhone)
  window.addEventListener('pageshow', checkSession)
  document.addEventListener('visibilitychange', checkSession)
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('pointerup', onQuickPointerUp)
  window.addEventListener('pointercancel', onQuickPointerCancel)
  document.addEventListener('pointerdown', onDocPointerDown)
  document.addEventListener('contextmenu', onContextMenu)
  await init()
  await nextTick()
  centerTab()
})

onUnmounted(() => {
  phoneQuery.removeEventListener('change', syncPhone)
  window.removeEventListener('pageshow', checkSession)
  document.removeEventListener('visibilitychange', checkSession)
  if (quickTimer) clearTimeout(quickTimer)
  if (suppressTimer) clearTimeout(suppressTimer)
  quickPressed = false
  quickLong = false
  quickHolding.value = false
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('pointerup', onQuickPointerUp)
  window.removeEventListener('pointercancel', onQuickPointerCancel)
  document.removeEventListener('pointerdown', onDocPointerDown)
  document.removeEventListener('contextmenu', onContextMenu)
  delete document.body.dataset.tool
})
</script>

<template>
  <IconSprite />
  <aside v-if="ready" class="viewRail">
    <button
      type="button"
      :aria-expanded="expanded"
      aria-controls="viewPanel"
      @click="expanded = !expanded"
    >
      <Icon name="list-tree" :n="18" />{{ expanded ? '收起侧栏' : '展开侧栏' }}
    </button>
    <div v-show="expanded" id="viewPanel"><ViewDirectory /></div>
  </aside>
  <main :class="{ withRail: ready && expanded }">
    <div class="wrap">
      <AppHeader v-if="ready" />
      <p v-if="state.storageError" class="storageWarning" role="status">
        {{ state.storageError }}
      </p>
      <p v-if="state.offline" class="storageWarning" role="status">
        离线：正在显示最近缓存，写入已停用。
        <button type="button" @click="retryConnection">重试连接</button>
      </p>
      <section id="body">
        <LinearLogin v-if="state.needsLogin" />
        <div v-else-if="state.bootError" class="empty bootError">
          <p>{{ state.bootError }}</p>
          <button class="green" type="button" @click="retryConnection">重试连接</button>
          <button class="ghost" type="button" @click="logout">退出登录</button>
        </div>
        <template v-else-if="ready">
          <TaskList v-if="listView" />
          <ProgressView v-else-if="state.currentView === 1" />
          <QuadrantView v-else-if="state.currentView === 2" />
          <DistributionView v-else />
        </template>
        <div v-else class="empty">正在连接 Linear 工作区…</div>
      </section>
    </div>
  </main>

  <ToolOrb v-if="ready && listView" />

  <footer v-if="ready" id="bottom">
    <div id="track">
      <button
        id="allViews"
        class="ico"
        type="button"
        aria-label="全部视图"
        title="全部视图"
        @click="openSheet({ type: 'allViews' })"
      >
        <svg class="i" width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
          <path d="m12 3 10 5-10 5L2 8Z M2 12l10 5 10-5M2 16l10 5 10-5" />
        </svg>
        <span v-if="phone">全部</span>
      </button>
      <nav id="pages" ref="pagesRef" aria-label="切换视图">
        <button
          v-for="view in viewButtons"
          :key="view.id"
          type="button"
          :data-view="view.id"
          :aria-label="view.name"
          :title="view.name"
          :aria-current="state.currentView === view.id ? 'page' : undefined"
          @click="state.currentView !== view.id && gotoView(view.id)"
        >
          <Icon :name="view.icon" :n="18" />
          <span class="title">{{ view.short }}</span>
        </button>
      </nav>
      <div id="dock">
        <button
          class="quick"
          :class="{ holding: quickHolding }"
          type="button"
          :aria-label="phone ? 'AI，快速对话，长按进入 Agent' : '快速对话，长按进入 Agent 对话'"
          title="轻点快速输入，长按进入 Agent 对话"
          @pointerdown="onQuickPointerDown"
          @pointermove="onQuickMove"
          @click="onQuickClick"
        >
          <Icon v-if="phone" name="message" :n="18" />
          {{ phone ? 'AI' : '快速对话' }}
        </button>
        <button
          v-if="!phone"
          type="button"
          class="agentEntry"
          aria-label="Agent 对话"
          @click="openAgentWorkspace"
        >
          Agent
        </button>
      </div>
    </div>
  </footer>

  <div id="toast" class="toast flex" role="status" :hidden="!state.toast">
    <span>{{ state.toast?.text }}</span>
    <button v-if="state.toast?.undo" type="button" @click="undoToast">撤销</button>
  </div>

  <PopMenu />
  <TaskEditor v-if="state.editor" />
  <FilterSheet v-if="state.filterOpen" />
  <SheetDialogs v-if="state.sheet" />
  <QuickCompose v-if="state.quick" :phone="phone" @agent="toAgent" />
  <AgentWorkspace v-if="agent.open" :phone="phone" :initial-text="agentText" @quick="toQuick" />
</template>
