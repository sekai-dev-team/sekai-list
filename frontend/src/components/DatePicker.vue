<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { addDays, dateOf, isoDate, todayISO } from '../dates.ts'

interface DayCell {
  iso: string
  day: number
  outside: boolean
  today: boolean
  selected: boolean
}

const props = defineProps<{
  modelValue: string | null
  label?: string
}>()

const emit = defineEmits<{
  (event: 'update:modelValue', value: string | null): void
}>()

const rootEl = ref<HTMLElement | null>(null)
const open = ref(false)
const today = todayISO()
const initial = dateOf(props.modelValue ?? today)
const viewYear = ref(initial.getFullYear())
const viewMonth = ref(initial.getMonth())

const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const quick = computed(() => [
  { label: '今天', iso: today },
  { label: '明天', iso: addDays(today, 1) },
  { label: '一周后', iso: addDays(today, 7) },
])

const display = computed(() => {
  const value = props.modelValue
  if (!value) return '选择日期'
  const date = dateOf(value)
  const weekday = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][date.getDay()]
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${weekday}`
})

const monthLabel = computed(() => `${viewYear.value}年${viewMonth.value + 1}月`)

const days = computed<DayCell[]>(() => {
  const first = new Date(viewYear.value, viewMonth.value, 1, 12)
  const offset = (first.getDay() + 6) % 7
  const start = new Date(viewYear.value, viewMonth.value, 1 - offset, 12)
  const result: DayCell[] = []
  for (let index = 0; index < 42; index++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index, 12)
    const iso = isoDate(date)
    result.push({
      iso,
      day: date.getDate(),
      outside: date.getMonth() !== viewMonth.value,
      today: iso === today,
      selected: iso === props.modelValue,
    })
  }
  return result
})

function syncView(): void {
  const date = dateOf(props.modelValue ?? todayISO())
  viewYear.value = date.getFullYear()
  viewMonth.value = date.getMonth()
}

function toggle(): void {
  if (!open.value) syncView()
  open.value = !open.value
}

function shiftMonth(delta: number): void {
  const date = new Date(viewYear.value, viewMonth.value + delta, 1, 12)
  viewYear.value = date.getFullYear()
  viewMonth.value = date.getMonth()
}

function choose(iso: string): void {
  emit('update:modelValue', iso)
  open.value = false
}

function clear(): void {
  emit('update:modelValue', null)
  open.value = false
}

function onDocPointerDown(event: PointerEvent): void {
  if (!open.value) return
  const target = event.target
  if (target instanceof Node && rootEl.value?.contains(target)) return
  open.value = false
}

watch(
  () => props.modelValue,
  () => {
    if (open.value) syncView()
  },
)

onMounted(() => document.addEventListener('pointerdown', onDocPointerDown))
onUnmounted(() => document.removeEventListener('pointerdown', onDocPointerDown))
</script>

<template>
  <div ref="rootEl" class="dateField">
    <span class="dateLabel">{{ label ?? '计划截止时间' }}</span>
    <button
      type="button"
      class="dateTrigger"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :aria-label="modelValue ? `计划截止时间 ${display}` : '选择计划截止时间'"
      @click="toggle"
    >
      <Icon name="calendar-days" :n="17" />
      <span class="dateText" :class="{ empty: !modelValue }">{{ display }}</span>
      <Icon name="chevron-down" :n="15" />
    </button>
    <div v-if="open" class="calendar" role="dialog" aria-label="选择计划截止时间">
      <div class="calHead">
        <button class="ico" type="button" aria-label="上个月" title="上个月" @click="shiftMonth(-1)">
          <Icon name="chevron-left" :n="17" />
        </button>
        <strong>{{ monthLabel }}</strong>
        <button class="ico" type="button" aria-label="下个月" title="下个月" @click="shiftMonth(1)">
          <Icon name="chevron-right" :n="17" />
        </button>
      </div>
      <div class="calWeek" aria-hidden="true">
        <span v-for="weekday in weekdays" :key="weekday">{{ weekday }}</span>
      </div>
      <div class="calDays">
        <button
          v-for="day in days"
          :key="day.iso"
          type="button"
          class="calDay"
          :class="{ outside: day.outside, today: day.today, selected: day.selected }"
          :aria-label="day.iso"
          :aria-pressed="day.selected"
          @click="choose(day.iso)"
        >
          {{ day.day }}
        </button>
      </div>
      <div class="calFoot">
        <button
          v-for="item in quick"
          :key="item.label"
          type="button"
          class="calQuick"
          @click="choose(item.iso)"
        >
          {{ item.label }}
        </button>
        <button v-if="modelValue" type="button" class="calClear" @click="clear">清除</button>
      </div>
    </div>
  </div>
</template>
