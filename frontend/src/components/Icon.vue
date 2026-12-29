<script setup lang="ts">
withDefaults(defineProps<{ name: string; n?: number }>(), { n: 18 })
</script>

<template>
  <svg class="i" :width="n" :height="n" viewBox="0 0 24 24" aria-hidden="true">
    <use :href="'#i-' + name" />
  </svg>
</template>
