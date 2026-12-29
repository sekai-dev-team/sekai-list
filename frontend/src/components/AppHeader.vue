<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { viewInfo } from '../model.ts'
import { isViewList, openFilter, openNew, openSheet, state } from '../store.ts'

const teamName = computed(() => state.data?.board.team ?? '工作区')
const isList = computed(() => isViewList(state.currentView))
const view = computed(() =>
  state.data
    ? viewInfo(state.data, state.currentView)
    : { name: '', icon: 'inbox', short: '', type: '' },
)
</script>

<template>
  <header class="between">
    <button
      class="spaceBtn"
      type="button"
      aria-label="切换工作区"
      :title="`${teamName} · 切换工作区`"
      @click="openSheet({ type: 'spaces' })"
    >
      <span class="spaceName">{{ teamName }}</span>
      <Icon name="chevron-down" :n="12" />
    </button>

    <div class="tools">
      <button
        v-if="isList"
        class="ico"
        :class="{ selected: state.filter.ids.length }"
        type="button"
        aria-label="筛选标签"
        title="筛选标签"
        @click="openFilter"
      >
        <Icon name="list-filter" :n="19" />
      </button>
      <button
        class="ico"
        type="button"
        aria-label="搜索任务"
        title="搜索任务"
        @click="openSheet({ type: 'search' })"
      >
        <Icon name="search" :n="19" />
      </button>
      <button
        class="ico"
        type="button"
        aria-label="设置"
        title="设置"
        @click="openSheet({ type: 'settings' })"
      >
        <Icon name="settings-2" :n="19" />
      </button>
      <button class="ico create" type="button" aria-label="新建任务" title="新建任务" @click="openNew()">
        <Icon name="square-pen" :n="19" />
      </button>
    </div>
  </header>
  <h1 class="viewName">{{ view.name }}</h1>
</template>
