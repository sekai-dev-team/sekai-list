<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import ReadonlyRow from './ReadonlyRow.vue'
import { RANGE_OPTIONS, sampleIssues } from '../analytics.ts'
import { issueQuad, state } from '../store.ts'

const quadNames = ['未判断', '重要且紧急', '重要不紧急', '紧急不重要', '不重要不紧急']
const quadColors = [
  ['#aa493d', '#fff0eb'],
  ['#11765f', '#e1f4ec'],
  ['#9f631d', '#fff3dc'],
  ['#596780', '#edf1f9'],
]

const tasks = computed(() => {
  const data = state.data
  if (!data) return []
  return sampleIssues(data.board.issues, state.range)
})
const counts = computed(() => {
  const result = [0, 0, 0, 0, 0]
  for (const issue of tasks.value) result[issueQuad(issue)]++
  return result
})
const focused = computed(() => tasks.value.filter((issue) => issueQuad(issue) === state.focusQuad))

function percent(count: number): number {
  return Math.round((count * 100) / (tasks.value.length || 1))
}
</script>

<template>
  <div class="between subhead">
    <h2>工作结构</h2>
    <select v-model.number="state.range" aria-label="统计口径">
      <option v-for="option in RANGE_OPTIONS" :key="option.value" :value="option.value">
        {{ option.label }}
      </option>
    </select>
  </div>
  <p class="muted" style="margin-bottom: 15px">
    {{ tasks.length }} 项 · 按每条任务计数，不能把这个数字当成独立工作量
  </p>
  <div class="matrix">
    <button
      v-for="(name, index) in quadNames.slice(1)"
      :key="name"
      class="quad"
      :class="{ on: state.focusQuad === index + 1 }"
      :style="{ '--pale': quadColors[index][1], '--ink': quadColors[index][0] }"
      type="button"
      @click="state.focusQuad = index + 1"
    >
      <b>{{ name }}</b>
      <i :style="{ height: Math.sqrt(percent(counts[index + 1])) * 10 + '%' }"></i>
      <span>
        <strong>{{ counts[index + 1] }}</strong>
        项 · {{ percent(counts[index + 1]) }}%
      </span>
    </button>
  </div>
  <div class="between subhead">
    <h3>{{ quadNames[state.focusQuad] }}</h3>
    <button class="green" type="button" @click="state.focusQuad = 0">
      未判断 {{ counts[0] }}<Icon name="chevron-right" :n="14" />
    </button>
  </div>
  <ReadonlyRow v-for="issue in focused" :key="issue.id" :issue="issue" />
  <div v-if="!focused.length" class="empty"><Icon name="inbox" :n="30" />这里暂时没有任务</div>
</template>
