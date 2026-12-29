<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Icon from './Icon.vue'
import ReadonlyRow from './ReadonlyRow.vue'
import {
  isCompletedStateType,
  isQueueStateType,
  issueState,
  orderedStates,
  type Issue,
} from '../domain.ts'
import { addDays, dateOf, diffDays, todayISO } from '../dates.ts'
import { projectOptions } from '../model.ts'
import { getIssue, issueProject, openEditor, state } from '../store.ts'
import '../styles/status-precision.css'

interface Bar {
  left: number
  width?: number
  point: boolean
  kind: 'deadline' | 'actual'
  color: string
  text: string
  current?: boolean
}

const DAYS = 24
const today = todayISO()
const week = '日一二三四五六'
const offset = ref(0)
const ganttEl = ref<HTMLElement | null>(null)

const data = computed(() => state.data)
const from = computed(() => addDays(today, offset.value - 4))
const projects = computed(() => (data.value ? projectOptions(data.value.labels) : []))
const tasks = computed(() => {
  const current = data.value
  if (!current) return []
  return current.board.issues.filter(
    (issue) => state.projectFilter < 0 || issueProject(issue) === state.projectFilter,
  )
})
const completed = computed(
  () => tasks.value.filter((issue) => isCompletedStateType(issue.stateType)).length,
)
const daysList = computed(() =>
  Array.from({ length: DAYS }, (_, index) => {
    const date = addDays(from.value, index)
    const parsed = dateOf(date)
    return {
      date,
      label: `${parsed.getMonth() + 1}/${parsed.getDate()}`,
      week: `周${week[parsed.getDay()]}`,
      today: date === today,
    }
  }),
)
const gridStyle = computed(() => ({
  gridTemplateColumns: `var(--labelw) repeat(${DAYS}, 50px)`,
  width: `calc(var(--labelw) + ${DAYS * 50}px)`,
}))
const todayInRange = computed(() => {
  const point = x(today)
  return point >= 0 && point < DAYS * 50
})
const usedStates = computed(() =>
  orderedStates(data.value?.board ?? { states: [] }).filter((item) =>
    tasks.value.some((issue) => issue.status === item.id && (issue.started || issue.finished)),
  ),
)
const nextTasks = computed(() =>
  tasks.value.filter(
    (issue) =>
      isQueueStateType(issue.stateType) &&
      issue.deps.every((dep) => {
        const blocker = getIssue(dep)
        return !!blocker && isCompletedStateType(blocker.stateType)
      }),
  ),
)
const links = computed(() =>
  tasks.value.flatMap((to) =>
    to.deps.flatMap((dep) => {
      const fromIssue = getIssue(dep)
      return fromIssue ? [{ from: fromIssue, to }] : []
    }),
  ),
)

function x(date: string): number {
  return diffDays(date, from.value) * 50
}

function colorOf(issue: Issue): string {
  return issueState(state.data?.board ?? { states: [] }, issue).color
}

function deadlineBar(issue: Issue): Bar | null {
  if (!issue.due) return null
  const leftX = x(issue.due)
  if (leftX >= DAYS * 50 || leftX < 0) return null
  return {
    left: leftX + 20,
    point: true,
    kind: 'deadline',
    color: '#cf5d50',
    text: `截止 ${issue.due}`,
  }
}

function actualBar(issue: Issue): Bar | null {
  const color = colorOf(issue)
  if (!issue.started && !issue.finished) return null
  if (!issue.started && issue.finished) {
    const pointX = x(issue.finished)
    if (pointX >= DAYS * 50 || pointX < 0) return null
    return {
      left: pointX + 20,
      point: true,
      kind: 'actual',
      color,
      text: `实际结束 ${issue.finished}`,
    }
  }
  const start = issue.started as string
  if (!issue.finished && issue.stateType !== 'started') {
    const startX = x(start)
    if (startX >= DAYS * 50 || startX < 0) return null
    return {
      left: startX + 20,
      point: true,
      kind: 'actual',
      color,
      text: `实际开始 ${start}`,
    }
  }
  const end = issue.finished ?? today
  if (end < start) return null
  const leftX = x(start)
  const rightX = x(end)
  if (leftX >= DAYS * 50 || rightX < 0) return null
  const label = issue.finished ? '实际' : '进行中'
  return {
    left: Math.max(0, leftX) + 4,
    width: Math.max(4, Math.min(DAYS * 50, rightX + 50) - Math.max(leftX, 0) - 8),
    point: false,
    kind: 'actual',
    color,
    text: `${label} ${start} 至 ${end}`,
    current: !issue.finished,
  }
}

function bars(issue: Issue): Bar[] {
  const result: Bar[] = []
  const deadline = deadlineBar(issue)
  if (deadline) result.push(deadline)
  const actual = actualBar(issue)
  if (actual) result.push(actual)
  return result
}

function noDates(issue: Issue): boolean {
  return !issue.due && !issue.started && !issue.finished
}

function barStyle(bar: Bar): Record<string, string> {
  const style: Record<string, string> = { left: `${bar.left}px`, background: bar.color }
  if (bar.width !== undefined) style.width = `${bar.width}px`
  return style
}

onMounted(() => {
  if (ganttEl.value) ganttEl.value.scrollLeft = window.innerWidth < 620 ? 150 : 100
})
</script>

<template>
  <div class="between subhead">
    <h2>{{ completed }} / {{ tasks.length }} 已完成</h2>
    <select v-model.number="state.projectFilter" id="gp" aria-label="切换项目">
      <option :value="-1">全部项目</option>
      <option v-for="project in projects" :key="project.id" :value="project.id">
        {{ project.name }}
      </option>
    </select>
  </div>
  <div class="between barhead">
    <div class="flex">
      <button class="ico" type="button" aria-label="前一周" title="前一周" @click="offset -= 7">
        <Icon name="chevron-left" :n="18" />
      </button>
      <button class="green" type="button" @click="offset = 0">今天</button>
      <button class="ico" type="button" aria-label="后一周" title="后一周" @click="offset += 7">
        <Icon name="chevron-right" :n="18" />
      </button>
    </div>
    <small>
      <span class="legend" style="margin: 0">
        <span><i class="samplebar deadline"></i>截止</span>
        <span><i class="samplebar"></i>实际</span>
      </span>
    </small>
  </div>
  <template v-if="tasks.length">
    <div class="gantt" ref="ganttEl">
      <div class="grid" :style="gridStyle">
        <div class="day dayLabel">任务 / 日期</div>
        <div v-for="day in daysList" :key="day.date" class="day" :class="{ today: day.today }">
          {{ day.label }}<br />{{ day.week }}
        </div>
        <template v-for="issue in tasks" :key="issue.id">
          <button
            class="glabel"
            type="button"
            :title="`${issue.identifier} ${issue.title}`"
            @click="openEditor(issue.id, 'comments')"
          >
            <span class="num">{{ issue.identifier }}</span>
            <span class="title" :class="{ done: issue.stateType === 'completed' }">{{
              issue.title
            }}</span>
          </button>
          <div class="gbar">
            <b
              v-for="(bar, index) in bars(issue)"
              :key="index"
              :class="[bar.kind, { point: bar.point, current: bar.current }]"
              :style="barStyle(bar)"
              :title="bar.text"
              :aria-label="bar.text"
            ></b>
            <small v-if="noDates(issue)" class="unscheduled">未排期</small>
          </div>
        </template>
        <div
          v-if="todayInRange"
          class="highlight"
          :style="{ left: `calc(var(--labelw) + ${x(today)}px)` }"
        ></div>
      </div>
    </div>
    <div class="legend">
      <span v-for="item in usedStates" :key="item.id">
        <i class="dot" :style="{ '--c': item.color }"></i>{{ item.name }}
      </span>
      <span>◆ 单日节点</span>
      <span>实际条从开始到完成，进行中的任务延伸至今天</span>
    </div>
    <div class="panel">
      <h3>接下来可以做</h3>
      <small>按手动顺序列出前置已满足的待办步骤</small>
      <ReadonlyRow v-for="issue in nextTasks" :key="issue.id" :issue="issue" />
      <p v-if="!nextTasks.length" class="muted">暂无符合条件的步骤</p>
    </div>
    <div class="panel">
      <h3>前置关系</h3>
      <div v-for="(link, index) in links" :key="index" class="depRow">
        <span class="num">{{ link.from.identifier }}</span>
        <span class="title">{{ link.from.title }}</span>
        <Icon name="arrow-right" :n="16" />
        <span class="num">{{ link.to.identifier }}</span>
        <span class="title">{{ link.to.title }}</span>
      </div>
      <small v-if="!links.length">未设置前置任务</small>
    </div>
  </template>
  <div v-else class="empty"><Icon name="inbox" :n="30" />这里暂时没有任务</div>
</template>
