<script setup lang="ts">
defineProps<{ tool: 'deps' | 'family'; side: 0 | 1 }>()
</script>

<template>
  <svg
    width="21"
    height="21"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <g v-if="tool === 'deps' && side === 0">
      <circle cx="6" cy="12" r="3.5" />
      <path d="M10 12h11m-4-4 4 4-4 4" />
    </g>
    <g v-else-if="tool === 'deps'">
      <circle cx="18" cy="12" r="3.5" />
      <path d="M3 12h11m-4-4 4 4-4 4" />
    </g>
    <g v-else-if="side === 0">
      <path d="M5 3v9q0 4 4 4h4" />
      <rect x="13" y="12" width="8" height="8" rx="2" />
    </g>
    <g v-else>
      <rect x="8" y="2" width="8" height="7" rx="2" />
      <path d="M12 9v5m-7 6v-4q0-2 2-2h10q2 0 2 2v4" />
    </g>
  </svg>
</template>
