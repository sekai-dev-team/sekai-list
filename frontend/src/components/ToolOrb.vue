<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import type { Issue } from '../domain.ts'
import {
  COLORS,
  GROUP_NAMES,
  isMemberLabelId,
  labelInGroup,
  projectOf,
  tagsOf,
  type LabelGroup,
  type PseudoTag,
} from '../model.ts'
import {
  applyLabelToIssue,
  faceClass,
  faceText,
  getIssue,
  lookupMember,
  openSheet,
  paletteItems,
  persist,
  setTool,
  state,
  tagInfo,
} from '../store.ts'
import { clearToolTip, toolFeedback } from '../toolFeedback.ts'

interface OrbPlace {
  x: number
  y: number
}

interface ArcGeo {
  width: number
  height: number
  left: number
  top: number
  mirror: boolean
  size: number
  offset: number
}

interface ArcDrag {
  pid: number
  x: number
  y: number
  base: number
  value: number | null
  axis: 'carry' | 'scroll' | null
  row: HTMLElement | null
}

interface OrbDrag {
  pid: number
  x: number
  y: number
  rect: DOMRect
  moved: boolean
  prev: OrbPlace | null
}

const floatEl = ref<HTMLElement | null>(null)
const orbEl = ref<HTMLButtonElement | null>(null)
const arcEl = ref<HTMLElement | null>(null)
const flyingEl = ref<HTMLElement | null>(null)

const flying = ref<{ text: string } | null>(null)
const flyingLeft = ref(0)
const flyingTop = ref(0)
const localHint = ref<string | null>(null)

const orbPlace = ref<OrbPlace | null>(null)
const orbPosStyle = ref<Record<string, string>>({})
const arcStart = ref(0)
const arcOffset = ref(0)
const arcGeo = ref<ArcGeo>({
  width: 155,
  height: 200,
  left: -9999,
  top: -9999,
  mirror: true,
  size: 0,
  offset: 0,
})

let arcDrag: ArcDrag | null = null
let orbDrag: OrbDrag | null = null
let ignoreClick = false
let ignoreTimer: ReturnType<typeof setTimeout> | undefined
let toolBarObserver: ResizeObserver | undefined
let observedBar: HTMLElement | null = null

const items = computed(() => paletteItems())
const paletteOpen = computed(() => state.tool === 'tags' && state.brush === null)
const showOrb = computed(() => state.tool === '' || state.tool === 'tags')
const orbTitle = computed(() =>
  paletteOpen.value ? '收起快捷工具' : state.tool ? '换标签' : '快捷标签、依赖与父子关系',
)
const orbStyle = computed(() => {
  if (state.tool !== 'tags' || state.brush === null) return {}
  const info = tagInfo(state.brush)
  if (!info) return {}
  const [ball, tint, ink] = COLORS[info.c]
  return { '--paint-ball': ball, '--paint-tint': tint, '--paint-ink': ink }
})

const baseHint = computed(() => {
  if (state.tool === 'tags') {
    if (state.brush === null) return '上下滑动 · 横拖贴标签 · 轻点多选'
    const info = tagInfo(state.brush)
    if (!info) return '点任务添加或移除'
    return `${GROUP_NAMES[info.group]} · ${info.name}　点任务添加或移除`
  }
  const roles = state.tool === 'deps' ? ['依赖方', '前置'] : ['子任务', '父任务']
  if (!state.pin) {
    return state.tool === 'deps' ? '左侧依赖方　→　右侧前置任务' : '左侧子任务　·　右侧父任务'
  }
  const issue = getIssue(state.pin.id)
  return `${issue?.identifier ?? ''} 是${roles[state.pin.side]}，点另一行选${roles[1 - state.pin.side]}`
})

const hint = computed(() => localHint.value || toolFeedback.tip?.text || baseHint.value)
const arcStyle = computed(() => ({
  width: `${arcGeo.value.width}px`,
  height: `${arcGeo.value.height}px`,
  left: `${arcGeo.value.left}px`,
  top: `${arcGeo.value.top}px`,
}))

interface ArcPetal {
  key: number
  item: PseudoTag
  style: Record<string, string | number>
}

const arcPetals = computed<ArcPetal[]>(() => {
  const all = items.value
  if (!all.length) return []
  const { size, width, offset, mirror } = arcGeo.value
  const result: ArcPetal[] = []
  for (let i = -1; i <= size; i++) {
    const pos = i + offset
    const opacity = clamp(Math.min(pos + 1, size - pos), 0, 1)
    if (!opacity) continue
    const item = all[wrapIndex(arcStart.value + i, all.length)]
    const curve = Math.sin(Math.PI * clamp(size > 1 ? pos / (size - 1) : 0, 0, 1))
    const edge = 5 + Math.round(curve * (width - 101))
    const style: Record<string, string | number> = {
      top: `${4 + pos * 46}px`,
      opacity,
      '--ball': COLORS[item.c][0],
      '--tint': COLORS[item.c][1],
      '--ink': COLORS[item.c][2],
    }
    style[mirror ? 'left' : 'right'] = `${edge}px`
    result.push({ key: i, item, style })
  }
  return result
})

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max))
}

function wrapIndex(value: number, length: number): number {
  return length > 0 ? ((value % length) + length) % length : 0
}

function reduced(): boolean {
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

function itemById(id: number | null): PseudoTag | null {
  if (id === null) return null
  return items.value.find((item) => item.id === id) ?? null
}

function paintVars(item: PseudoTag | null): void {
  const style = document.body.style
  if (!item) {
    style.removeProperty('--paint-ball')
    style.removeProperty('--paint-tint')
    style.removeProperty('--paint-ink')
    return
  }
  const [ball, tint, ink] = COLORS[item.c]
  style.setProperty('--paint-ball', ball)
  style.setProperty('--paint-tint', tint)
  style.setProperty('--paint-ink', ink)
}

function refreshPaintVars(): void {
  if (arcDrag?.axis === 'carry') {
    paintVars(itemById(arcDrag.value))
    return
  }
  if (state.tool === 'tags' && state.brush !== null) {
    paintVars(tagInfo(state.brush) ?? null)
    return
  }
  paintVars(null)
}

function suppressClick(): void {
  ignoreClick = true
  if (ignoreTimer) clearTimeout(ignoreTimer)
  ignoreTimer = setTimeout(() => {
    ignoreClick = false
  }, 350)
}

function orbBounds(): { x: number; y: number } {
  const bar = state.tool ? document.querySelector<HTMLElement>('#toolBar') : null
  const bottomEl = bar ?? document.querySelector<HTMLElement>('#bottom')
  const bottom = bottomEl ? bottomEl.getBoundingClientRect().top : window.innerHeight
  return { x: Math.max(1, window.innerWidth - 54), y: Math.max(1, bottom - 54) }
}

function placeOrb(): void {
  if (!floatEl.value) return
  const bounds = orbBounds()
  const pos = orbPlace.value
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    orbPosStyle.value = {
      left: `${6 + clamp(pos.x, 0, 1) * bounds.x}px`,
      top: `${6 + clamp(pos.y, 0, 1) * bounds.y}px`,
      bottom: 'auto',
      right: 'auto',
    }
  } else {
    orbPosStyle.value = {}
  }
  void nextTick(() => layoutArc())
}

function layoutArc(offset = 0): void {
  const arc = arcEl.value
  const orb = orbEl.value
  if (!arc || !orb) return
  const all = items.value
  if (!all.length) return
  const o = orb.getBoundingClientRect()
  const left = o.left + 21 < window.innerWidth / 2
  const bar = document.querySelector<HTMLElement>('#toolBar')
  const barRect = bar?.getBoundingClientRect()
  const bottom = (barRect && barRect.height > 0 ? barRect.top : window.innerHeight) - 6
  const above = o.top - 12
  const below = bottom - o.bottom - 6
  const side =
    Math.max(above, below) < Math.min(360, bottom * 0.71) &&
    Math.max(o.left, window.innerWidth - o.right) > 150
  const space = side ? bottom - 6 : Math.max(above, below)
  const size = clamp(Math.floor((space - 38) / 46), 2, Math.min(7, all.length))
  const height = size * 46 + 38
  const width = side ? Math.min(155, (left ? window.innerWidth - o.right : o.left) - 8) : 155
  const x = side ? (left ? o.right + 4 : o.left - width - 4) : left ? o.left : o.right - width
  const y = side ? o.top + 21 - height / 2 : above >= below ? o.top - 6 - height : o.bottom + 6
  arcGeo.value = {
    width,
    height,
    left: clamp(x, 4, Math.max(4, window.innerWidth - width - 4)),
    top: clamp(y, 5, Math.max(5, bottom - height)),
    mirror: left,
    size,
    offset,
  }
  arcStart.value = wrapIndex(arcStart.value, all.length)
}

function animatePetals(): void {
  if (reduced()) return
  const arc = arcEl.value
  const orb = orbEl.value
  if (!arc || !orb) return
  const o = orb.getBoundingClientRect()
  for (const el of arc.querySelectorAll<HTMLElement>('.petal')) {
    const r = el.getBoundingClientRect()
    el.animate(
      [
        { transform: `translate(${o.x - r.x}px,${o.y - r.y}px) scale(.24)`, opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 215, easing: 'ease-out' },
    )
  }
}

function clickOrb(): void {
  if (ignoreClick) return
  if (state.tool === '') setTool('tags')
  else if (state.tool === 'tags' && state.brush === null) setTool('')
  else setTool('tags')
}

function chooseBrush(id: number): void {
  const info = tagInfo(id)
  if (!info) return
  state.brush = id
  state.tool = 'tags'
  state.pin = null
}

function onCreatePaintClick(): void {
  if (ignoreClick) return
  openSheet({ type: 'newLabel' }, true)
}

function positionFlying(x: number, y: number): void {
  const el = flyingEl.value
  const width = el?.offsetWidth || 80
  const height = el?.offsetHeight || 30
  flyingLeft.value = Math.max(5, Math.min(window.innerWidth - width - 5, x - 40))
  flyingTop.value = Math.max(2, y - height - 19)
}

function isApplied(issue: Issue, item: PseudoTag): boolean {
  if (isMemberLabelId(item.id)) {
    const member = lookupMember(item.id)
    if (!member) return false
    return member.group === 'agent'
      ? issue.delegate === member.who
      : (issue.assignee ?? '') === member.who
  }
  return tagsOf(issue, state.data?.labels ?? []).includes(item.id)
}

function carryHint(issue: Issue, item: PseudoTag): string {
  if (isApplied(issue, item)) return `${issue.identifier}　已有 ${item.name}`
  let oldName: string | undefined
  if (!isMemberLabelId(item.id) && item.group !== 'custom') {
    const labels = state.data?.labels ?? []
    const group: LabelGroup = item.id === 0 ? 'project' : (item.group as LabelGroup)
    const oldId = group === 'project' ? projectOf(issue, labels) : labelInGroup(issue, group, labels)
    oldName = oldId === undefined ? undefined : tagInfo(oldId)?.name
  }
  return `${issue.identifier}　${oldName ? `${oldName} → ` : '松手添加 '}${item.name}`
}

function onOrbPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary) return
  const orb = orbEl.value
  if (!orb) return
  orbDrag = {
    pid: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    rect: orb.getBoundingClientRect(),
    moved: false,
    prev: orbPlace.value ? { ...orbPlace.value } : null,
  }
  try {
    orb.setPointerCapture(event.pointerId)
  } catch {
    // Pointer capture is best effort.
  }
}

function moveOrb(event: PointerEvent): void {
  const d = orbDrag
  if (!d || d.pid !== event.pointerId) return
  const dx = event.clientX - d.x
  const dy = event.clientY - d.y
  if (!d.moved && Math.hypot(dx, dy) < 6) return
  d.moved = true
  const bounds = orbBounds()
  orbPlace.value = {
    x: clamp((d.rect.left + dx - 6) / bounds.x, 0, 1),
    y: clamp((d.rect.top + dy - 6) / bounds.y, 0, 1),
  }
  placeOrb()
}

function endOrb(event: PointerEvent): void {
  const d = orbDrag
  if (!d || d.pid !== event.pointerId) return
  orbDrag = null
  if (!d.moved) return
  suppressClick()
  if (event.type !== 'pointerup') {
    orbPlace.value = d.prev
    placeOrb()
    return
  }
  if (state.data) {
    state.data.orb = orbPlace.value ? { ...orbPlace.value } : null
    void persist()
  }
}

function onArcPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary) return
  const target = event.target instanceof Element ? event.target : null
  const key = target?.closest<HTMLElement>('.petal')?.dataset.paint
  arcDrag = {
    pid: event.pointerId,
    x: event.clientX,
    y: event.clientY,
    base: arcStart.value,
    value: key === undefined ? null : Number(key),
    axis: null,
    row: null,
  }
}

function moveArc(event: PointerEvent): void {
  const d = arcDrag
  if (!d || d.pid !== event.pointerId) return
  const dx = event.clientX - d.x
  const dy = event.clientY - d.y
  if (!d.axis) {
    if (Math.hypot(dx, dy) < 9) return
    d.axis = d.value !== null && Math.abs(dx) >= Math.abs(dy) * 0.72 ? 'carry' : 'scroll'
    try {
      floatEl.value?.setPointerCapture(event.pointerId)
    } catch {
      // Pointer capture is best effort.
    }
    if (d.axis === 'carry') {
      const item = itemById(d.value)
      if (!item) {
        d.axis = 'scroll'
      } else {
        document.body.classList.add('carrying')
        paintVars(item)
        flying.value = { text: `${GROUP_NAMES[item.group]} · ${item.name}` }
        void nextTick(() => positionFlying(event.clientX, event.clientY))
      }
    }
  }
  if (d.axis === 'scroll') {
    const steps = Math.round(dy / 46)
    arcStart.value = wrapIndex(d.base - steps, items.value.length)
    arcOffset.value = reduced() ? 0 : dy / 46 - steps
    layoutArc(arcOffset.value)
    return
  }
  if (d.axis === 'carry') {
    positionFlying(event.clientX, event.clientY)
    const row =
      document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.task') ?? null
    if (d.row !== row) {
      d.row?.classList.remove('dropTarget')
      d.row = row
      row?.classList.add('dropTarget')
      const issue = row?.dataset.id ? getIssue(row.dataset.id) : undefined
      const item = itemById(d.value)
      localHint.value = issue && item ? carryHint(issue, item) : '拖到任务上松手，移出清单取消'
    }
  }
}

function endArc(event: PointerEvent): void {
  const d = arcDrag
  if (!d || d.pid !== event.pointerId) return
  arcDrag = null
  if (!d.axis) {
    if (event.type === 'pointerup' && d.value !== null && tagInfo(d.value) && state.tool === 'tags') {
      suppressClick()
      chooseBrush(d.value)
    }
    return
  }
  if (d.axis === 'scroll') {
    arcOffset.value = 0
    layoutArc()
  }
  suppressClick()
  const hit =
    document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('.task') ?? null
  document.body.classList.remove('carrying')
  flying.value = null
  d.row?.classList.remove('dropTarget')
  localHint.value = null
  refreshPaintVars()
  if (d.axis === 'carry' && event.type === 'pointerup' && hit && hit === d.row && d.value !== null) {
    const issueId = hit.dataset.id
    if (issueId) applyLabelToIssue(issueId, d.value, false)
  }
}

function onArcWheel(event: WheelEvent): void {
  if (!(event.target instanceof Element) || !event.target.closest('#arc')) return
  event.preventDefault()
  arcStart.value = wrapIndex(arcStart.value + Math.sign(event.deltaY), items.value.length)
  arcOffset.value = 0
  layoutArc()
}

function onWindowPointerMove(event: PointerEvent): void {
  if (orbDrag) {
    moveOrb(event)
    return
  }
  if (arcDrag) moveArc(event)
}

function onWindowPointerEnd(event: PointerEvent): void {
  if (orbDrag) endOrb(event)
  else if (arcDrag) endArc(event)
}

function onWindowResize(): void {
  placeOrb()
}

function observeToolBar(): void {
  if (!toolBarObserver) return
  const bar = document.querySelector<HTMLElement>('#toolBar')
  if (bar === observedBar) return
  if (observedBar) toolBarObserver.unobserve(observedBar)
  observedBar = bar
  if (bar) toolBarObserver.observe(bar)
}

watch(
  () => [state.tool, state.brush] as const,
  () => {
    refreshPaintVars()
    clearToolTip()
  },
  { immediate: true },
)

watch(paletteOpen, async (open) => {
  await nextTick()
  observeToolBar()
  placeOrb()
  await nextTick()
  layoutArc()
  if (open) animatePetals()
})

watch(
  () => state.tool,
  async () => {
    await nextTick()
    observeToolBar()
    placeOrb()
  },
)

watch(
  () => state.data?.orb,
  (value) => {
    orbPlace.value = value ? { ...value } : null
    void nextTick(() => placeOrb())
  },
  { deep: true },
)

watch(items, (next, previous) => {
  if (!previous) return
  const added = next.find((item) => !previous.some((old) => old.id === item.id))
  arcStart.value = added
    ? Math.max(
        0,
        next.findIndex((item) => item.id === added.id),
      )
    : wrapIndex(arcStart.value, next.length)
  void nextTick(() => layoutArc())
})

onMounted(() => {
  arcGeo.value = { ...arcGeo.value }
  window.addEventListener('pointermove', onWindowPointerMove, { passive: false })
  window.addEventListener('pointerup', onWindowPointerEnd)
  window.addEventListener('pointercancel', onWindowPointerEnd)
  window.addEventListener('resize', onWindowResize)
  if (typeof ResizeObserver !== 'undefined') {
    toolBarObserver = new ResizeObserver(() => placeOrb())
  }
  observeToolBar()
  orbPlace.value = state.data?.orb ? { ...state.data.orb } : null
  void nextTick(() => placeOrb())
})

onUnmounted(() => {
  window.removeEventListener('pointermove', onWindowPointerMove)
  window.removeEventListener('pointerup', onWindowPointerEnd)
  window.removeEventListener('pointercancel', onWindowPointerEnd)
  window.removeEventListener('resize', onWindowResize)
  toolBarObserver?.disconnect()
  toolBarObserver = undefined
  if (ignoreTimer) clearTimeout(ignoreTimer)
  orbDrag = null
  arcDrag = null
  document.body.classList.remove('carrying')
  document.querySelector<HTMLElement>('.task.dropTarget')?.classList.remove('dropTarget')
  paintVars(null)
  clearToolTip()
})
</script>

<template>
  <div v-if="showOrb" id="floatTools" ref="floatEl" :style="orbPosStyle">
    <button
      id="orb"
      ref="orbEl"
      type="button"
      :class="{ tinted: state.tool === 'tags' && state.brush !== null }"
      :style="orbStyle"
      :aria-label="orbTitle"
      :title="orbTitle"
      :aria-expanded="paletteOpen"
      @pointerdown="onOrbPointerDown"
      @click="clickOrb"
    >
      <Icon :name="paletteOpen ? 'x' : 'tag'" :n="21" />
      <i v-if="!paletteOpen && state.brush === null" class="spark"></i>
    </button>
    <div
      v-if="paletteOpen"
      id="arc"
      ref="arcEl"
      :class="{ mirror: arcGeo.mirror }"
      :style="arcStyle"
      @pointerdown="onArcPointerDown"
      @wheel="onArcWheel"
    >
      <button
        v-for="petal in arcPetals"
        :key="petal.key"
        class="petal"
        type="button"
        :data-paint="petal.item.id"
        :aria-label="`${GROUP_NAMES[petal.item.group]} · ${petal.item.name}`"
        :title="`${GROUP_NAMES[petal.item.group]} · ${petal.item.name}`"
        :style="petal.style"
      >
        <span
          v-if="isMemberLabelId(petal.item.id)"
          class="face"
          :class="faceClass(petal.item.who)"
          aria-hidden="true"
          >{{ faceText(petal.item.who) }}</span
        >
        <b v-else aria-hidden="true"></b>
        <span class="petalName">{{ petal.item.name }}</span>
      </button>
      <button id="createPaint" type="button" aria-label="新建自定义标签" @click="onCreatePaintClick">
        <Icon name="plus" :n="14" />新标签
      </button>
    </div>
  </div>

  <aside v-if="state.tool" id="toolBar">
    <output id="toolHint" aria-live="polite">{{ hint }}</output>
    <div class="modes">
      <button
        type="button"
        data-tool-id="tags"
        :aria-pressed="state.tool === 'tags'"
        @click="setTool('tags')"
      >
        <Icon name="tag" :n="16" />标签
      </button>
      <button
        type="button"
        data-tool-id="deps"
        :aria-pressed="state.tool === 'deps'"
        @click="setTool('deps')"
      >
        <Icon name="git-pull-request" :n="16" />依赖
      </button>
      <button
        type="button"
        data-tool-id="family"
        :aria-pressed="state.tool === 'family'"
        @click="setTool('family')"
      >
        <Icon name="list-tree" :n="16" />父子
      </button>
      <button class="finishTool" type="button" data-tool-id="finish" @click="setTool('')">完成</button>
    </div>
  </aside>

  <div
    id="flying"
    ref="flyingEl"
    :hidden="!flying"
    :style="flying ? { left: `${flyingLeft}px`, top: `${flyingTop}px` } : undefined"
  >
    {{ flying?.text ?? '' }}
  </div>
</template>
