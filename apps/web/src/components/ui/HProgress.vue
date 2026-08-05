<script setup lang="ts">
withDefaults(defineProps<{ value?: number; max?: number }>(), { value: 0, max: 100 })
</script>

<template>
  <progress class="h-progress" :value="value" :max="max"><slot>{{ value }}%</slot></progress>
</template>

<style scoped>
.h-progress { width: 100%; height: .65rem; accent-color: var(--hz-olive); }
</style>
