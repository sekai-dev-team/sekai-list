<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'
import Icon from './Icon.vue'
import { state, type MenuItem } from '../store.ts'

const popEl = ref<HTMLElement | null>(null)
const position = ref({ left: 0, top: 0 })

watch(
  () => state.menu,
  (menu) => {
    if (!menu) return
    nextTick(() => {
      const element = popEl.value
      if (!element) return
      const width = element.offsetWidth
      const height = element.offsetHeight
      const rect = menu.rect
      const left = Math.max(9, Math.min(window.innerWidth - width - 10, rect.right - width))
      const top =
        rect.bottom + height + 8 > window.innerHeight
          ? Math.max(9, rect.top - height - 4)
          : rect.bottom + 4
      position.value = { left, top }
    })
  },
  { immediate: true },
)

function run(item: MenuItem): void {
  state.menu = null
  item.action()
}
</script>

<template>
  <div
    v-if="state.menu"
    ref="popEl"
    class="pop"
    role="menu"
    :style="{ left: position.left + 'px', top: position.top + 'px' }"
    @click.stop
  >
    <template v-for="(item, index) in state.menu.items" :key="index">
      <hr v-if="!item" />
      <button v-else type="button" role="menuitem" :class="{ danger: item.danger }" @click="run(item)">
        <i
          v-if="item.color"
          class="menuStateDot"
          :style="{ '--state': item.color }"
          aria-hidden="true"
        ></i>
        <Icon v-else-if="item.icon" :name="item.icon" :n="16" />{{ item.label }}
      </button>
    </template>
  </div>
</template>
