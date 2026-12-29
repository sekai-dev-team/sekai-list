<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import LabelChooser from './LabelChooser.vue'
import { FILTER_ALL, FILTER_OPEN, orderedStates } from '../domain.ts'
import { closeFilter, isShared, openViewForm, setFilterTab, state, toggleFilterLabel } from '../store.ts'

const dialogEl = ref<HTMLDialogElement | null>(null)
const shared = computed(() => isShared())
const hasCriteria = computed(() => state.filter.ids.length > 0 || state.filter.tab !== FILTER_OPEN)
const statusOptions = computed(() => {
  const states = state.data
    ? orderedStates(state.data.board).map((item) => ({
        id: item.id,
        label: item.name,
        color: item.color,
      }))
    : []
  return [
    { id: FILTER_OPEN, label: '未关闭', color: '' },
    ...states,
    { id: FILTER_ALL, label: '全部', color: '' },
  ]
})

function close(): void {
  closeFilter()
}

function onDialogClose(): void {
  if (state.filterOpen) closeFilter()
}

function onDialogClick(event: MouseEvent): void {
  const dialog = dialogEl.value
  if (!dialog || event.target !== dialog) return
  const rect = dialog.getBoundingClientRect()
  if (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  ) {
    close()
  }
}

function saveAsView(): void {
  if (!hasCriteria.value) return
  openViewForm()
}

onMounted(() => {
  dialogEl.value?.showModal()
})
</script>

<template>
  <dialog
    ref="dialogEl"
    class="selector filter"
    aria-label="筛选标签"
    @close="onDialogClose"
    @click="onDialogClick"
  >
    <div class="between">
      <h2>筛选</h2>
      <button class="ico green" type="button" aria-label="关闭筛选" title="关闭" @click="close">
        <Icon name="x" :n="18" />
      </button>
    </div>
    <div class="filterBody">
      <div class="groupname filterStatusGroup">状态</div>
      <div class="pickgroup filterStatusGroup">
        <button
          v-for="item in statusOptions"
          :key="item.id"
          type="button"
          :data-state-id="item.color ? item.id : undefined"
          :aria-pressed="state.filter.tab === item.id"
          @click="setFilterTab(item.id)"
        >
          <i
            v-if="item.color"
            class="stateDot"
            :style="{ '--state': item.color }"
            aria-hidden="true"
          ></i>
          {{ item.label }}
        </button>
      </div>
      <LabelChooser
        :selected="state.filter.ids"
        mode="filter"
        :shared="shared"
        @toggle="toggleFilterLabel"
      />
    </div>
    <p class="hint">完成仅应用临时条件。保存为视图会创建新视图。</p>
    <div class="between filterActions">
      <button class="green" type="button" :disabled="!hasCriteria" @click="saveAsView">
        <Icon name="plus" :n="16" />保存为视图
      </button>
      <button class="green" type="button" @click="close">完成</button>
    </div>
  </dialog>
</template>
