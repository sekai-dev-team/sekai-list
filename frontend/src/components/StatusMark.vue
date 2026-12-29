<script setup lang="ts">
import { computed } from 'vue'
import { stateMarkColor, stateTextColor, type WorkflowState } from '../domain.ts'

const props = defineProps<{ state: Pick<WorkflowState, 'type' | 'color'> }>()
const paint = computed(() => stateMarkColor(props.state.color))
const ink = computed(() => stateTextColor(props.state.color))
</script>

<template>
  <svg
    v-if="state.type === 'completed'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <circle cx="12" cy="12" r="10" fill="none" stroke="currentColor" stroke-width="1.8" />
    <path
      d="m16 9-5.5 5.5L8 12"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
  <svg
    v-else-if="state.type === 'started'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="2" />
    <path d="M12 5.3a6.7 6.7 0 0 1 0 13.4" fill="currentColor" />
  </svg>
  <svg
    v-else-if="state.type === 'canceled'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9" />
    <path
      d="m8.8 8.8 6.4 6.4m0-6.4-6.4 6.4"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
    />
  </svg>
  <svg
    v-else-if="state.type === 'duplicate'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <rect x="9" y="9" width="9" height="9" rx="2" fill="none" stroke="currentColor" stroke-width="1.8" />
    <path
      d="M6.5 15V7.5A2.5 2.5 0 0 1 9 5h7.5"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
    />
  </svg>
  <svg
    v-else-if="state.type === 'triage'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <circle cx="12" cy="12" r="9.5" fill="currentColor" />
    <path d="M12 7.2v6" fill="none" :stroke="ink" stroke-width="2" stroke-linecap="round" />
    <circle cx="12" cy="16.4" r="1.15" :fill="ink" />
  </svg>
  <svg
    v-else-if="state.type === 'backlog'"
    viewBox="0 0 24 24"
    width="21"
    height="21"
    aria-hidden="true"
    :style="{ color: paint }"
  >
    <circle
      cx="12"
      cy="12"
      r="9.5"
      fill="none"
      stroke="currentColor"
      stroke-width="1.9"
      stroke-dasharray="3.1 3.55"
      stroke-linecap="round"
    />
  </svg>
  <svg v-else viewBox="0 0 24 24" width="21" height="21" aria-hidden="true" :style="{ color: paint }">
    <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" stroke-width="1.9" />
  </svg>
</template>
