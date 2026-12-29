<script setup lang="ts">
import { computed } from 'vue'
import StatusMark from './StatusMark.vue'
import type { Issue } from '../domain.ts'
import { issueState } from '../domain.ts'
import { issueProject, labelColor, openEditor, state, tagName } from '../store.ts'

const props = defineProps<{ issue: Issue }>()
const projectId = computed(() => (state.data ? issueProject(props.issue) : 0))
const currentState = computed(() => issueState(state.data?.board ?? { states: [] }, props.issue))

function open(id: string): void {
  openEditor(id, 'comments')
}
</script>

<template>
  <div
    class="readrow"
    role="button"
    tabindex="0"
    :data-id="issue.id"
    :title="issue.title"
    @click="open(issue.id)"
    @keydown.enter.prevent="open(issue.id)"
    @keydown.space.prevent="open(issue.id)"
  >
    <span class="num">{{ issue.identifier }}</span>
    <span :style="{ color: currentState.color }" :data-state-id="currentState.id">
      <StatusMark :state="currentState" />
    </span>
    <span class="title">{{ issue.title }}</span>
    <span
      v-if="state.data?.tagLimit"
      class="tag"
      :title="tagName(projectId)"
      :style="{ '--c': labelColor(projectId) }"
    >
      <i class="dot"></i><span>{{ tagName(projectId) }}</span>
    </span>
  </div>
</template>
