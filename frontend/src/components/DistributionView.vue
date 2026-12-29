<script setup lang="ts">
import { computed } from 'vue'
import Icon from './Icon.vue'
import { RANGE_OPTIONS, sampleIssues } from '../analytics.ts'
import { COLORS, issueLabelIds, projectOptions } from '../model.ts'
import { issueProject, state } from '../store.ts'

const typeColors = ['#b4c1bd', '#218d78', '#eda84c', '#8493d6']

const tasks = computed(() => {
  const data = state.data
  if (!data) return []
  return sampleIssues(data.board.issues, state.range)
})

const workLabels = computed(() => state.data?.labels.filter((label) => label.group === 'work') ?? [])
const typeNames = computed(() => ['未分类', ...workLabels.value.map((label) => label.name)])

const projectEntries = computed(() => {
  const data = state.data
  if (!data) return []
  return projectOptions(data.labels)
    .map((project) => ({
      ...project,
      items: tasks.value.filter((issue) => issueProject(issue) === project.id),
    }))
    .sort((a, b) => b.items.length - a.items.length)
})

const gradient = computed(() => {
  const total = tasks.value.length || 1
  let cursor = 0
  return projectEntries.value
    .map((project) => {
      const start = cursor
      cursor += (project.items.length * 100) / total
      return `${COLORS[project.c][0]} ${start}% ${cursor}%`
    })
    .join(', ')
})

function workIndex(issue: Parameters<typeof issueProject>[0]): number {
  const data = state.data
  if (!data) return 0
  const label = issueLabelIds(issue).find((id) =>
    data.labels.some((def) => def.id === id && def.group === 'work'),
  )
  if (label === undefined) return 0
  return workLabels.value.findIndex((def) => def.id === label) + 1
}

const typeCounts = computed(() => {
  const result = typeColors.map(() => 0)
  for (const issue of tasks.value) result[workIndex(issue)]++
  return result
})

const stacks = computed(() => {
  const list = projectEntries.value.filter((project) => project.items.length > 0)
  const max = list[0]?.items.length ?? 1
  return list.map((project) => {
    const counts = typeColors.map(() => 0)
    for (const issue of project.items) counts[workIndex(issue)]++
    return { ...project, counts, max }
  })
})

function typeSummary(project: { counts: number[] }): string {
  return project.counts
    .map((count, index) => (count ? `${typeNames.value[index]} ${count}` : ''))
    .filter(Boolean)
    .join(' · ')
}
</script>

<template>
  <div class="between subhead">
    <h2>项目占比</h2>
    <select v-model.number="state.range" aria-label="统计口径">
      <option v-for="option in RANGE_OPTIONS" :key="option.value" :value="option.value">
        {{ option.label }}
      </option>
    </select>
  </div>
  <p class="muted" style="margin-bottom: 15px">{{ tasks.length }} 项 · 包含各层任务，按当前分类汇总</p>
  <template v-if="tasks.length">
    <div class="panel pie">
      <div class="donut" :style="{ background: `conic-gradient(${gradient})` }">
        <div>
          <strong>{{ tasks.length }}</strong><small>项任务</small>
        </div>
      </div>
      <div class="leg">
        <div v-for="project in projectEntries" :key="project.id" class="legItem">
          <i class="dot" :style="{ '--c': COLORS[project.c][0] }"></i>
          <span>{{ project.name }}</span>
          <b>{{ project.items.length }}</b>
          <small>{{ Math.round((project.items.length * 100) / (tasks.length || 1)) }}%</small>
        </div>
      </div>
    </div>
    <div class="panel">
      <h3>各项目的工作类型</h3>
      <div class="legend">
        <span v-for="(name, index) in typeNames" :key="name">
          <i class="dot" :style="{ '--c': typeColors[index] }"></i>{{ name }}
          {{ typeCounts[index] }}
        </span>
      </div>
      <template v-for="project in stacks" :key="project.id">
        <div class="between" style="margin: 14px 0 6px">
          <b>{{ project.name }}</b>
          <small>{{ typeSummary(project) }}</small>
        </div>
        <div
          class="stack"
          :style="{ width: Math.max(1, (project.items.length * 100) / project.max) + '%' }"
        >
          <i
            v-for="(color, index) in typeColors"
            :key="index"
            :style="{
              width: (project.counts[index] * 100) / project.items.length + '%',
              background: color,
            }"
          ></i>
        </div>
      </template>
    </div>
  </template>
  <div v-else class="empty"><Icon name="inbox" :n="30" />这里暂时没有任务</div>
</template>
