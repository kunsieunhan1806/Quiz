<script setup lang="ts">
import type { CourseLessonStep } from '@hanzi/shared'
defineProps<{ steps: CourseLessonStep[]; activeId: string }>()
defineEmits<{ select: [stepId: string] }>()
</script>
<template>
  <nav class="step-nav" aria-label="Các bước bài học">
    <ol>
      <li v-for="(step, index) in steps" :key="step.id">
        <button type="button" :aria-current="step.id === activeId ? 'step' : undefined" :class="{ active: step.id === activeId }" @click="$emit('select', step.id)">
          <span>{{ index + 1 }}</span>{{ step.title }}
        </button>
      </li>
    </ol>
  </nav>
</template>
<style scoped>
.step-nav { overflow-x: auto; }.step-nav ol { display:flex; gap:.45rem; margin:0; padding:0; list-style:none; }.step-nav button { display:flex; gap:.4rem; align-items:center; white-space:nowrap; border:1px solid rgb(32 30 29 / 16%); border-radius:999px; background:var(--hz-surface); padding:.55rem .75rem; font:inherit; font-weight:700; cursor:pointer; }.step-nav button.active { border-color:var(--hz-clay); background:var(--hz-clay); color:white; }.step-nav span { font-size:.75rem; }
</style>
