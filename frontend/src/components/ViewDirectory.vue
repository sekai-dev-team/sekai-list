<script setup lang="ts">
import { computed } from 'vue'
import { viewInfo, PIN_LIMIT, mobileSlots } from '../model.ts'
import { state, gotoView, setMobileSlot, toggleFavorite, openFilter, openSheet } from '../store.ts'
import Icon from './Icon.vue'

const groups = computed(() => {
  const data = state.data
  if (!data) return []
  const views = data.order.map((id) => viewInfo(data, id))
  return ['清单', '筛选', '分析'].map((type) => ({
    title: type === '筛选' ? '已保存' : type,
    views: views.filter((view) => view.type === type),
  }))
})
const slots = computed(() => (state.data ? mobileSlots(state.data) : []))
const pins = computed(() => state.data?.favorites ?? [])

function select(id: number) {
  state.sheet = null
  if (state.currentView !== id) gotoView(id)
}

function create() {
  if (state.currentView !== 0) select(0)
  state.sheet = null
  openFilter()
}
</script>

<template>
  <nav class="directory viewRows" aria-label="视图目录">
    <fieldset class="mobilePicker">
      <legend>手机底栏 · 中间三项</legend>
      <small>选择视图替换，选择已有项可交换顺序。</small>
      <label v-for="(id, index) in slots" :key="index">
        第 {{ index + 1 }} 位
        <select
          :value="id"
          @change="setMobileSlot(index, Number(($event.target as HTMLSelectElement).value))"
        >
          <optgroup v-for="group in groups" :key="group.title" :label="group.title">
            <option v-for="item in group.views" :key="item.id" :value="item.id">{{ item.name }}</option>
          </optgroup>
        </select>
      </label>
    </fieldset>
    <section v-for="group in groups" :key="group.title">
      <h3>
        {{ group.title }}
        <small class="desktopPin" v-if="group.title === '已保存'"
          >底栏常用 {{ pins.length }}/{{ PIN_LIMIT }}</small
        >
      </h3>
      <div v-for="view in group.views" :key="view.id" class="directoryRow">
        <button
          type="button"
          :aria-current="state.currentView === view.id ? 'page' : undefined"
          :data-view="view.id"
          @click="select(view.id)"
        >
          <Icon :name="view.icon" :n="17" />{{ view.name }}
        </button>
        <button
          v-if="view.type === '筛选'"
          type="button"
          class="pinView"
          :aria-label="'固定到底栏 ' + view.name"
          :aria-pressed="pins.includes(view.id)"
          :disabled="!pins.includes(view.id) && pins.length >= PIN_LIMIT"
          @click="toggleFavorite(view.id)"
        >
          {{ pins.includes(view.id) ? '取消固定' : '固定' }}
        </button>
      </div>
      <template v-if="group.title === '已保存'">
        <small class="desktopPin" v-if="pins.length >= PIN_LIMIT">常用已满，取消固定后可换一个</small>
        <button type="button" class="green" @click="create">
          <Icon name="plus" :n="15" />新建筛选视图
        </button>
      </template>
    </section>
    <button type="button" @click="openSheet({ type: 'settings' })">
      <Icon name="settings-2" :n="16" />管理视图与设置
    </button>
  </nav>
</template>
