<script setup lang="ts">
import type { ExamQuestionPublic } from '@hanzi/shared'

defineProps<{
  question: ExamQuestionPublic
  selectedOptionId: string | null
  disabled: boolean
}>()

const emit = defineEmits<{ select: [optionId: string] }>()
</script>

<template>
  <article class="exam-question" :aria-labelledby="`question-${question.id}`">
    <p class="exam-question__kind">Chọn một đáp án</p>
    <h2 :id="`question-${question.id}`">{{ question.promptVi }}</h2>
    <div class="exam-question__options" role="radiogroup" aria-label="Đáp án Câu đọc">
      <button
        v-for="(option, optionIndex) in question.options"
        :key="option.id"
        type="button"
        role="radio"
        :data-testid="`question-option-${optionIndex}`"
        :aria-checked="selectedOptionId === option.id"
        :aria-pressed="selectedOptionId === option.id"
        :class="{ 'is-selected': selectedOptionId === option.id }"
        :disabled="disabled"
        @click="emit('select', option.id)"
      >
        <span aria-hidden="true">{{ optionIndex + 1 }}</span>
        {{ option.text }}
      </button>
    </div>
  </article>
</template>

<style scoped>
.exam-question { display: grid; gap: 1.25rem; }
.exam-question__kind { margin: 0; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
h2 { margin: 0; font-size: clamp(1.55rem, 4vw, 2.35rem); line-height: 1.2; }
.exam-question__options { display: grid; gap: .7rem; }
.exam-question__options button { display: flex; align-items: center; gap: .8rem; width: 100%; border: 1px solid rgb(32 30 29 / 18%); border-radius: 1.1rem; background: var(--hz-paper); color: var(--hz-ink); cursor: pointer; padding: 1rem 1.1rem; text-align: left; }
.exam-question__options button > span { display: grid; width: 1.8rem; height: 1.8rem; flex: none; place-items: center; border-radius: 50%; background: var(--hz-surface); font-weight: 800; }
.exam-question__options button:hover:not(:disabled) { border-color: var(--hz-clay); }
.exam-question__options button.is-selected { border-color: var(--hz-clay-dark); background: var(--hz-clay); font-weight: 800; }
.exam-question__options button:disabled { cursor: not-allowed; opacity: .65; }
</style>
