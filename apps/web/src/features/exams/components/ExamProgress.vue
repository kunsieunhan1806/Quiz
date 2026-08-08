<script setup lang="ts">
import type { ExamSection } from '@hanzi/shared'
import HProgress from '../../../components/ui/HProgress.vue'

defineProps<{
  current: number
  total: number
  answered: number
  section: ExamSection
}>()
</script>

<template>
  <div data-testid="exam-progress" class="exam-progress" aria-live="polite" aria-atomic="true">
    <div class="exam-progress__copy">
      <span data-testid="question-section" class="exam-progress__section">{{ section === 'LISTENING' ? 'Nghe' : 'Đọc' }}</span>
      <strong>Câu {{ current }} / {{ total }}</strong>
      <span>{{ answered }} câu đã chọn</span>
    </div>
    <HProgress aria-label="Tiến độ bài luyện" :value="current" :max="Math.max(total, 1)">
      Câu {{ current }} trên {{ total }}
    </HProgress>
  </div>
</template>

<style scoped>
.exam-progress { display: grid; gap: .55rem; }
.exam-progress__copy { display: flex; align-items: center; gap: .7rem; color: rgb(32 30 29 / 68%); font-size: .82rem; }
.exam-progress__copy strong { color: var(--hz-ink); }
.exam-progress__section { border-radius: 999px; background: rgb(122 138 94 / 16%); color: var(--hz-olive-dark); padding: .3rem .65rem; font-weight: 800; }
.exam-progress__copy span:last-child { margin-left: auto; }
</style>
