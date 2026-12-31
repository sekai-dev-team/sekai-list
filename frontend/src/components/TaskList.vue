<script setup lang="ts">
import GoStatus from './GoStatus.vue'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import Icon from './Icon.vue'
import PortIcon from './PortIcon.vue'
import StatusMark from './StatusMark.vue'
import { isMemberLabelId } from '../model.ts'
import { issueState, stateTextColor, swipeStates, type Issue } from '../domain.ts'
import '../styles/status-precision.css'
import { clearWire } from '../linkFlash.ts'
import {
  applyLabelToIssue,
  currentSavedView,
  faceClass,
  faceText,
  filterTabName,
  getIssue,
  isShared,
  issueProject,
  issueTagList,
  labelColor,
  lookupMember,
  listTagsForRow,
  moveIssue,
  openEditor,
  openFilter,
  openIssueStatusMenu,
  openListStatusMenu,
  openTaskMenu,
  openViewForm,
  pickPort,
  removeFilterLabel,
  removeIssue,
  resetCurrentFilter,
  setTool,
  showCriteria,
  state,
  tagName,
  confirmFilterUpdate,
  updateStatus,
  viewChangedFromSaved,
  visibleIssues,
  whoName,
} from '../store.ts'

type GestureMode = 'idle' | 'swipe' | 'reorder'

interface DragRow {
  unit: HTMLElement
  id: string
  top: number
  height: number
}

interface Gesture {
  el: HTMLElement
  id: string
  startX: number
  startY: number
  pid: number
  mode: GestureMode
  stateIndex: number
  dx: number
  dy: number
  timer: ReturnType<typeof setTimeout> | undefined
  ghostWrap?: HTMLElement
  ghost?: HTMLElement
  slotEl?: HTMLElement
  unit?: HTMLElement
  rect?: DOMRect
  rows?: DragRow[]
  fromIndex?: number
  insertIndex?: number
  lastY?: number
  raf?: number
  settling?: boolean
}

const rowsEl = ref<HTMLElement | null>(null)
let gesture: Gesture | null = null
let activeDrag: Gesture | null = null
let settleTimer: ReturnType<typeof setTimeout> | undefined
let suppressClick = false

const issues = computed(() => visibleIssues())
const swipableStates = computed(() => (state.data ? swipeStates(state.data.board) : []))
const shared = computed(() => isShared())
const saved = computed(() => currentSavedView())
const criteriaVisible = computed(() => showCriteria())
const filterChanged = computed(() => viewChangedFromSaved())
const linking = computed(() => state.tool === 'deps' || state.tool === 'family')
const connectTool = computed<'deps' | 'family'>(() => (state.tool === 'deps' ? 'deps' : 'family'))
const tagging = computed(() => state.tool === 'tags')
const rowTagsVisible = computed(() => !!state.data?.tagLimit)
const emptyMessage = computed(() => {
  if (linking.value) return '当前没有可连接的任务'
  return state.filter.ids.length ? '没有符合条件的任务' : '这里暂时没有任务'
})

function showStatusMenu(event: MouseEvent): void {
  openListStatusMenu(event.currentTarget as HTMLElement)
}

function statusOf(issue: Issue) {
  return issueState(state.data?.board ?? { states: [] }, issue)
}

function statusLabel(issue: Issue): string {
  return `修改状态，当前${statusOf(issue).name}`
}

function ownerLabel(issue: { assignee: string | null; delegate: string | null }): string {
  return `负责人 ${whoName(issue.assignee)}${issue.delegate ? `，委托 ${whoName(issue.delegate)}` : ''}`
}

function rowTagTitle(issue: Parameters<typeof issueTagList>[0]): string {
  return issueTagList(issue)
    .map((id) => tagName(id))
    .join('、')
}

function hasPaint(issue: Parameters<typeof issueTagList>[0]): boolean {
  if (!tagging.value || state.brush === null) return false
  if (isMemberLabelId(state.brush)) {
    if (!isShared()) return false
    const member = lookupMember(state.brush)
    if (!member) return false
    return member.group === 'agent'
      ? issue.delegate === member.who
      : (issue.assignee ?? '') === member.who
  }
  if (state.brush === 0) return issueProject(issue) === 0
  return issueTagList(issue).includes(state.brush)
}

function isLinked(a: { parent: string | null; deps: string[] }, b: { id: string }): boolean {
  return state.tool === 'deps' ? a.deps.includes(b.id) : a.parent === b.id
}

function isRelated(issue: { id: string; parent: string | null; deps: string[] }): boolean {
  const pin = state.pin
  if (!pin) return false
  const other = getIssue(pin.id)
  if (!other || other.id === issue.id) return false
  return pin.side ? isLinked(issue, other) : isLinked(other, issue)
}

function isPinnedSide(issue: { id: string }, side: 0 | 1): boolean {
  return !!state.pin && state.pin.id === issue.id && state.pin.side === side
}

function portDisabled(issue: { id: string }, side: 0 | 1): boolean {
  return !!state.pin && state.pin.id !== issue.id && state.pin.side === side
}

function portLabel(issue: { identifier: string }, side: 0 | 1): string {
  const names = state.tool === 'deps' ? (side === 0 ? '依赖' : '前置') : side === 0 ? '子' : '父'
  return `${issue.identifier} ${names}`
}

function depText(issue: { deps: string[] }): string {
  return issue.deps.map((id) => getIssue(id)?.identifier ?? '#?').join(' · ')
}

function parentText(issue: { parent: string | null }): string {
  return issue.parent ? (getIssue(issue.parent)?.identifier ?? '#?') : ''
}

function countFor(issue: { id: string }): number {
  const board = state.data?.board
  if (!board) return 0
  return state.tool === 'deps'
    ? board.issues.filter((item) => item.deps.includes(issue.id)).length
    : board.issues.filter((item) => item.parent === issue.id).length
}

function resetSwipeRow(g: Gesture): void {
  const rail = g.el.previousElementSibling as HTMLElement | null
  if (rail) {
    rail.innerHTML = ''
    rail.style.background = ''
    rail.style.color = ''
  }
  g.el.style.transition = ''
  g.el.style.transform = ''
}

function updateSwipe(g: Gesture, dx: number): void {
  const next = g.stateIndex + (dx < 0 ? 1 : -1)
  const target = swipableStates.value[next]
  const rail = g.el.previousElementSibling as HTMLElement | null
  if (rail) {
    const background = next < 0 ? '#cf5d50' : target ? target.color : '#a7b4b0'
    rail.style.background = background
    rail.style.color = stateTextColor(background)
    const rightLabel = dx > 0 ? (next < 0 ? '删除' : (target?.name ?? '')) : ''
    const leftLabel = dx < 0 ? (target?.name ?? '') : ''
    rail.replaceChildren()
    const right = document.createElement('span')
    right.textContent = rightLabel
    const left = document.createElement('span')
    left.textContent = leftLabel
    rail.append(right, left)
  }
  g.el.style.transform = `translateX(${Math.max(-128, Math.min(128, dx))}px)`
}

function motionDuration(ms: number): number {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
    ? 0
    : ms
}

function targetGapTop(g: Gesture): number {
  const rows = g.rows
  const fromIndex = g.fromIndex
  const insertIndex = g.insertIndex
  if (!rows || fromIndex === undefined || insertIndex === undefined) return 0
  const dragHeight = rows[fromIndex].height
  if (insertIndex === fromIndex) return rows[fromIndex].top - window.scrollY
  const others = rows.filter((_, index) => index !== fromIndex)
  if (!others.length) return rows[fromIndex].top - window.scrollY
  if (insertIndex >= others.length) {
    const last = others[others.length - 1]
    return last.top + last.height - dragHeight - window.scrollY
  }
  if (insertIndex > fromIndex) {
    return others[insertIndex].top - dragHeight - window.scrollY
  }
  return others[insertIndex].top - window.scrollY
}

function layoutReorder(g: Gesture): void {
  if (g.settling) return
  const rows = g.rows
  const fromIndex = g.fromIndex
  const rect = g.rect
  if (!rows || fromIndex === undefined || !rect) return
  const scrollY = window.scrollY
  const others = rows.filter((_, index) => index !== fromIndex)
  const center = rect.top + g.dy + rect.height / 2
  let insertIndex = 0
  while (insertIndex < others.length) {
    const row = others[insertIndex]
    const rowCenter = row.top - scrollY + row.height / 2
    if (rowCenter >= center) break
    insertIndex++
  }
  g.insertIndex = insertIndex
  const dragHeight = rows[fromIndex].height
  for (let index = 0; index < rows.length; index++) {
    if (index === fromIndex) continue
    const entry = rows[index]
    const indexWithout = index < fromIndex ? index : index - 1
    let offset = 0
    if (insertIndex > fromIndex && indexWithout >= fromIndex && indexWithout < insertIndex) {
      offset = -dragHeight
    } else if (insertIndex < fromIndex && indexWithout >= insertIndex && indexWithout < fromIndex) {
      offset = dragHeight
    }
    const transform = offset ? `translate3d(0, ${offset}px, 0)` : ''
    if (entry.unit.style.transform !== transform) entry.unit.style.transform = transform
  }
  if (g.slotEl) {
    g.slotEl.style.transform = `translate3d(0, ${targetGapTop(g)}px, 0)`
  }
}

function updateReorder(g: Gesture, event: PointerEvent): void {
  if (!g.ghostWrap || !g.rect) return
  const dx = event.clientX - g.startX
  const dy = event.clientY - g.startY
  g.dx = dx
  g.dy = dy
  g.lastY = event.clientY
  g.ghostWrap.style.transform = `translate3d(${dx}px, ${dy}px, 0)`
  layoutReorder(g)
}

function beginReorder(g: Gesture): void {
  if (activeDrag || g.mode === 'reorder') return
  const row = rowsEl.value
  const unit = g.el.closest<HTMLElement>('.unit')
  if (!row || !unit) return
  const units = Array.from(row.querySelectorAll<HTMLElement>('.unit'))
  const fromIndex = units.indexOf(unit)
  if (fromIndex < 0) return
  g.mode = 'reorder'
  try {
    g.el.setPointerCapture(g.pid)
  } catch {
    // Pointer capture is best effort.
  }
  const rect = g.el.getBoundingClientRect()
  const scrollY = window.scrollY
  const rows: DragRow[] = units.map((element) => {
    const box = element.getBoundingClientRect()
    return {
      unit: element,
      id: element.dataset.unit ?? '',
      top: box.top + scrollY,
      height: box.height,
    }
  })

  const slot = document.createElement('div')
  slot.className = 'dragSlot'
  slot.setAttribute('aria-hidden', 'true')
  const sourceBox = unit.getBoundingClientRect()
  slot.style.left = `${sourceBox.left}px`
  slot.style.width = `${sourceBox.width}px`
  slot.style.height = `${rows[fromIndex].height}px`
  slot.style.transform = `translate3d(0, ${sourceBox.top}px, 0)`
  document.body.appendChild(slot)

  const wrap = document.createElement('div')
  wrap.className = 'dragGhostWrap'
  wrap.setAttribute('aria-hidden', 'true')
  wrap.style.left = `${rect.left}px`
  wrap.style.top = `${rect.top}px`
  wrap.style.width = `${rect.width}px`
  wrap.style.height = `${rect.height}px`
  wrap.style.transform = `translate3d(${g.dx}px, ${g.dy}px, 0)`
  const clone = g.el.cloneNode(true) as HTMLElement
  clone.classList.add('dragGhost')
  clone.removeAttribute('data-id')
  clone.setAttribute('aria-hidden', 'true')
  clone.querySelectorAll<HTMLElement>('[id]').forEach((element) => element.removeAttribute('id'))
  clone.querySelectorAll<HTMLButtonElement>('button').forEach((button) => {
    button.tabIndex = -1
  })
  wrap.appendChild(clone)
  document.body.appendChild(wrap)

  g.ghostWrap = wrap
  g.ghost = clone
  g.slotEl = slot
  g.unit = unit
  g.rect = rect
  g.rows = rows
  g.fromIndex = fromIndex
  g.insertIndex = fromIndex
  g.lastY = g.startY
  unit.classList.add('dragging')
  row.classList.add('sorting')
  document.body.classList.add('reordering')
  activeDrag = g
  navigator.vibrate?.(10)
  requestAnimationFrame(() => {
    if (activeDrag !== g || g.settling) return
    wrap.classList.add('lifted')
    slot.classList.add('visible')
  })
  g.raf = requestAnimationFrame(() => autoScroll(g))
}

function autoScroll(g: Gesture): void {
  g.raf = undefined
  if (activeDrag !== g || g.mode !== 'reorder' || g.settling) return
  const y = g.lastY ?? g.startY
  const edge = 64
  const speed = 16
  let delta = 0
  if (y < edge) delta = -Math.ceil(((edge - y) / edge) * speed)
  else if (y > window.innerHeight - edge) {
    delta = Math.ceil(((y - (window.innerHeight - edge)) / edge) * speed)
  }
  if (delta && !state.editor && !state.sheet && !state.filterOpen) {
    const before = window.scrollY
    window.scrollBy(0, delta)
    if (window.scrollY !== before) layoutReorder(g)
  }
  g.raf = requestAnimationFrame(() => autoScroll(g))
}

function stopDragMotion(g: Gesture): void {
  if (g.raf !== undefined) {
    cancelAnimationFrame(g.raf)
    g.raf = undefined
  }
  if (settleTimer) {
    clearTimeout(settleTimer)
    settleTimer = undefined
  }
}

function finalizeDrag(g: Gesture): void {
  stopDragMotion(g)
  const rows = g.rows ?? []
  for (const row of rows) {
    row.unit.style.transition = 'none'
    row.unit.style.transform = ''
  }
  g.unit?.classList.remove('dragging')
  rowsEl.value?.classList.remove('sorting')
  document.body.classList.remove('reordering')
  g.slotEl?.remove()
  g.ghostWrap?.remove()
  requestAnimationFrame(() => {
    for (const row of rows) row.unit.style.transition = ''
  })
  if (activeDrag === g) activeDrag = null
}

function cancelReorderDrag(g: Gesture): void {
  stopDragMotion(g)
  g.settling = true
  const rows = g.rows ?? []
  for (const row of rows) row.unit.style.transform = ''
  if (g.slotEl && g.fromIndex !== undefined && rows[g.fromIndex]) {
    g.slotEl.style.transform = `translate3d(0, ${rows[g.fromIndex].top - window.scrollY}px, 0)`
  }
  if (!g.ghostWrap) {
    finalizeDrag(g)
    return
  }
  g.ghostWrap.classList.remove('lifted')
  g.ghostWrap.classList.add('settling')
  g.ghostWrap.style.transform = 'translate3d(0, 0, 0)'
  const duration = motionDuration(180)
  if (!duration) {
    finalizeDrag(g)
    return
  }
  settleTimer = setTimeout(() => {
    settleTimer = undefined
    finalizeDrag(g)
  }, duration)
}

function settleReorder(g: Gesture): void {
  stopDragMotion(g)
  const rows = g.rows
  const fromIndex = g.fromIndex
  const insertIndex = g.insertIndex
  const rect = g.rect
  if (!rows || fromIndex === undefined || insertIndex === undefined || !rect || !g.ghostWrap) {
    finalizeDrag(g)
    return
  }
  const others = rows.filter((_, index) => index !== fromIndex)
  if (!others.length) {
    cancelReorderDrag(g)
    return
  }
  const anchor =
    insertIndex < others.length
      ? { id: others[insertIndex].id, after: false }
      : { id: others[others.length - 1].id, after: true }
  const gapTop = targetGapTop(g)
  g.settling = true
  g.ghostWrap.classList.remove('lifted')
  g.ghostWrap.classList.add('settling')
  g.ghostWrap.style.transform = `translate3d(0, ${gapTop - rect.top}px, 0)`
  const duration = motionDuration(180)
  if (!duration) {
    void commitReorder(g, anchor)
    return
  }
  settleTimer = setTimeout(() => {
    settleTimer = undefined
    void commitReorder(g, anchor)
  }, duration)
}

async function commitReorder(g: Gesture, anchor: { id: string; after: boolean }): Promise<void> {
  let moved = false
  try {
    moved = await moveIssue(g.id, anchor.id, anchor.after)
  } catch {
    moved = false
  }
  if (activeDrag !== g) return
  if (moved) {
    await nextTick()
    finalizeDrag(g)
    return
  }
  cancelReorderDrag(g)
}

function onScroll(): void {
  clearWire()
  if (activeDrag && activeDrag.mode === 'reorder' && !activeDrag.settling) {
    layoutReorder(activeDrag)
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !event.isPrimary || state.tool || activeDrag) return
  if (gesture) return
  if (state.editor || state.sheet || state.filterOpen) return
  const target = event.target as HTMLElement
  const taskEl = target.closest<HTMLElement>('.task')
  if (!taskEl || taskEl.classList.contains('connectRow')) return
  if (target.closest('.port')) return
  const id = taskEl.dataset.id
  if (!id) return
  const issue = getIssue(id)
  if (!issue) return
  suppressClick = false
  const g: Gesture = {
    el: taskEl,
    id,
    startX: event.clientX,
    startY: event.clientY,
    pid: event.pointerId,
    mode: 'idle',
    stateIndex: swipableStates.value.findIndex((item) => item.id === issue.status),
    dx: 0,
    dy: 0,
    timer: undefined,
  }
  g.timer = setTimeout(() => {
    if (!gesture || gesture !== g || g.mode !== 'idle' || state.editor || state.tool) return
    beginReorder(g)
  }, 390)
  gesture = g
}

function onPointerMove(event: PointerEvent): void {
  const g = gesture
  if (!g || g.pid !== event.pointerId) return
  const dx = event.clientX - g.startX
  const dy = event.clientY - g.startY
  g.dx = dx
  g.dy = dy
  if (g.mode === 'idle') {
    if (Math.hypot(dx, dy) <= 7) return
    if (g.timer) clearTimeout(g.timer)
    g.timer = undefined
    if (Math.abs(dx) > Math.abs(dy)) {
      if (g.stateIndex < 0) {
        gesture = null
        return
      }
      g.mode = 'swipe'
      try {
        g.el.setPointerCapture(g.pid)
      } catch {
        // Pointer capture is best effort.
      }
      g.el.style.transition = 'none'
    } else if (event.pointerType === 'mouse') {
      beginReorder(g)
    } else {
      gesture = null
      return
    }
  }
  if (g.mode === 'swipe') {
    if (event.cancelable) event.preventDefault()
    updateSwipe(g, dx)
  } else if (g.mode === 'reorder') {
    if (event.cancelable) event.preventDefault()
    updateReorder(g, event)
  }
}

function finish(event: PointerEvent): void {
  const g = gesture
  if (!g || g.pid !== event.pointerId) return
  if (g.timer) clearTimeout(g.timer)
  g.timer = undefined
  gesture = null
  const ok = event.type === 'pointerup'
  if (g.mode === 'idle') return
  suppressClick = true
  setTimeout(() => {
    suppressClick = false
  }, 350)
  if (g.mode === 'swipe') {
    const next = g.stateIndex + (g.dx < 0 ? 1 : -1)
    const threshold = next < 0 ? 96 : 56
    resetSwipeRow(g)
    if (ok && Math.abs(g.dx) >= threshold) {
      if (next < 0) void removeIssue(g.id)
      else {
        const target = swipableStates.value[next]
        if (target) void updateStatus(g.id, target.id)
      }
    }
    return
  }
  const fromIndex = g.fromIndex ?? 0
  const insertIndex = g.insertIndex ?? fromIndex
  if (!ok || insertIndex === fromIndex) {
    cancelReorderDrag(g)
    return
  }
  settleReorder(g)
}

function onTouchMove(event: TouchEvent): void {
  if (gesture?.mode === 'reorder' && event.cancelable) event.preventDefault()
}

function onRowsClick(event: MouseEvent): void {
  if (suppressClick) {
    event.preventDefault()
    event.stopPropagation()
    return
  }
  const target = event.target as HTMLElement
  const taskEl = target.closest<HTMLElement>('.task')
  if (!taskEl) return
  const id = taskEl.dataset.id
  if (!id) return
  if (linking.value) {
    const port = target.closest<HTMLElement>('.port')
    if (port) {
      event.stopPropagation()
      pickPort(id, port.dataset.side === '1' ? 1 : 0)
      return
    }
    pickPort(id)
    return
  }
  if (state.tool === 'tags') {
    if (state.brush !== null) applyLabelToIssue(id, state.brush, true)
    else setTool('')
    return
  }
  const button = target.closest<HTMLElement>('button')
  if (button) {
    if (button.dataset.act === 'status') {
      openIssueStatusMenu(id, button)
      return
    }
    if (button.dataset.act === 'more') {
      openTaskMenu(id, button)
      return
    }
    if (button.dataset.act === 'tags') {
      openEditor(id, 'tags')
      return
    }
    if (button.dataset.act === 'owner') {
      openEditor(id, '')
      return
    }
    if (button.dataset.act === 'title') {
      openEditor(id)
      return
    }
  }
  openEditor(id)
}

onMounted(() => {
  window.addEventListener('pointermove', onPointerMove, { passive: false })
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  window.addEventListener('touchmove', onTouchMove, { passive: false })
  window.addEventListener('scroll', onScroll, { passive: true })
})

onUnmounted(() => {
  if (gesture?.timer) clearTimeout(gesture.timer)
  gesture = null
  if (activeDrag) finalizeDrag(activeDrag)
  if (settleTimer) {
    clearTimeout(settleTimer)
    settleTimer = undefined
  }
  document.body.classList.remove('reordering')
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', finish)
  window.removeEventListener('pointercancel', finish)
  window.removeEventListener('touchmove', onTouchMove)
  window.removeEventListener('scroll', onScroll)
})
</script>

<template>
  <div v-if="criteriaVisible" class="conditionBar">
    <span role="status">{{ saved && !filterChanged ? '已保存条件' : '临时筛选 · 未保存' }}</span>
    <button v-if="!saved || filterChanged" type="button" @click="resetCurrentFilter">
      {{ saved ? '还原已保存条件' : '重置' }}
    </button>
    <button v-if="saved && filterChanged" type="button" @click="openViewForm">另存</button>
  </div>
  <div v-if="criteriaVisible" class="filters">
    <button
      class="ico"
      :class="{ selected: state.filter.ids.length }"
      type="button"
      aria-label="筛选标签"
      title="筛选标签"
      @click="openFilter"
    >
      <Icon name="list-filter" :n="19" />
    </button>
    <div class="criteria">
      <button class="filterStatus" type="button" @click="showStatusMenu">
        <span>{{ filterTabName() }}</span>
        <Icon name="chevron-down" :n="12" />
      </button>
      <button
        v-for="id in state.filter.ids"
        :key="id"
        type="button"
        :aria-label="'移除筛选 ' + tagName(id)"
        :title="'移除筛选 ' + tagName(id)"
        @click="removeFilterLabel(id)"
      >
        <span class="tag" :title="tagName(id)" :style="{ '--c': labelColor(id) }">
          <i class="dot"></i><span>{{ tagName(id) }}</span>
        </span>
        <Icon name="x" :n="12" />
      </button>
    </div>
    <button v-if="!saved" class="saveView green" type="button" @click="openViewForm">保存视图</button>
    <template v-else-if="filterChanged">
      <button class="saveView green" type="button" @click="confirmFilterUpdate">更新视图</button>
    </template>
  </div>

  <div id="rows" ref="rowsEl" @pointerdown="onPointerDown" @click="onRowsClick" @contextmenu.prevent>
    <template v-if="linking">
      <div v-for="issue in issues" :key="issue.id" class="line">
        <div
          class="task connectRow"
          :class="{
            pinned: state.pin?.id === issue.id,
            related: isRelated(issue),
          }"
          :data-id="issue.id"
        >
          <button
            class="port"
            type="button"
            data-side="0"
            :aria-label="portLabel(issue, 0)"
            :title="portLabel(issue, 0)"
            :aria-pressed="isPinnedSide(issue, 0)"
            :disabled="portDisabled(issue, 0)"
            @click.stop="pickPort(issue.id, 0)"
          >
            <span><PortIcon :tool="connectTool" :side="0" /></span>
          </button>
          <div class="summary">
            <strong>{{ issue.title }}</strong>
            <small>
              <span>{{ issue.identifier }}</span>
              <i v-if="isRelated(issue)"><Icon name="check" :n="13" />已连接</i>
              <template v-else>
                <i v-if="state.tool === 'deps' && issue.deps.length">
                  <Icon name="arrow-right" :n="13" />{{ depText(issue) }}
                </i>
                <i v-if="state.tool === 'family' && issue.parent">
                  <Icon name="corner-left-up" :n="13" />{{ parentText(issue) }}
                </i>
                <i v-if="countFor(issue)">
                  <Icon :name="state.tool === 'deps' ? 'git-pull-request' : 'list-tree'" :n="13" />{{
                    countFor(issue)
                  }}
                </i>
              </template>
            </small>
          </div>
          <button
            class="port"
            type="button"
            data-side="1"
            :aria-label="portLabel(issue, 1)"
            :title="portLabel(issue, 1)"
            :aria-pressed="isPinnedSide(issue, 1)"
            :disabled="portDisabled(issue, 1)"
            @click.stop="pickPort(issue.id, 1)"
          >
            <span><PortIcon :tool="connectTool" :side="1" /></span>
          </button>
        </div>
      </div>
    </template>
    <template v-else>
      <div v-for="issue in issues" :key="issue.id" class="unit" :data-unit="issue.id">
        <div class="line">
          <div class="railbg"></div>
          <div
            class="task"
            :class="{
              complete: issue.stateType === 'completed',
              hasPaint: hasPaint(issue),
            }"
            :data-id="issue.id"
          >
            <button
              class="status"
              type="button"
              data-act="status"
              :data-state-id="issue.status"
              :style="{ color: statusOf(issue).color }"
              :aria-label="statusLabel(issue)"
              :title="statusOf(issue).name"
            >
              <StatusMark :state="statusOf(issue)" />
            </button>
            <div class="summary">
              <button class="title" type="button" data-act="title">
                {{ issue.title }}<GoStatus :id="issue.id" />
              </button>
              <button
                v-if="shared"
                class="ownerBtn"
                type="button"
                data-act="owner"
                :aria-label="ownerLabel(issue)"
                :title="ownerLabel(issue)"
              >
                <span class="face" :class="faceClass(issue.assignee)">{{
                  faceText(issue.assignee)
                }}</span>
                <span v-if="issue.delegate" class="face cyrus">{{ faceText(issue.delegate) }}</span>
              </button>
            </div>
            <button
              class="serial"
              type="button"
              data-act="more"
              :aria-label="`任务 ${issue.identifier} 更多操作`"
              title="更多操作"
            >
              <span class="num">{{ issue.identifier }}</span>
            </button>
            <button
              v-if="rowTagsVisible"
              class="rowtags"
              type="button"
              data-act="tags"
              :title="rowTagTitle(issue) || '修改标签'"
              :aria-label="'修改标签 ' + (rowTagTitle(issue) || '')"
            >
              <template v-for="tagId in listTagsForRow(issue).visible" :key="tagId">
                <span class="tag" :title="tagName(tagId)" :style="{ '--c': labelColor(tagId) }">
                  <i class="dot"></i><span>{{ tagName(tagId) }}</span>
                </span>
              </template>
              <span v-if="listTagsForRow(issue).hidden" class="plus"
                >+{{ listTagsForRow(issue).hidden }}</span
              >
            </button>
          </div>
        </div>
      </div>
    </template>
    <div v-if="!issues.length" class="empty"><Icon name="inbox" :n="30" />{{ emptyMessage }}</div>
  </div>
  <svg id="wire" aria-hidden="true"></svg>
</template>
