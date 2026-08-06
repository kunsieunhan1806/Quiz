<script setup lang="ts">
import type { QuizAnswerResult, QuizQuestionPublic } from '@hanzi/shared'
import { computed, ref } from 'vue'

const props = withDefaults(defineProps<{
  question: QuizQuestionPublic
  selectedOptionId?: string | null
  result?: QuizAnswerResult | null
  pending?: boolean
}>(), {
  selectedOptionId: null,
  result: null,
  pending: false,
})

const emit = defineEmits<{ select: [optionId: string] }>()
const prompt = ref<HTMLElement | null>(null)

const typeLabel = computed(() => ({
  HANZI_TO_MEANING: 'Hán tự → Nghĩa',
  MEANING_TO_HANZI: 'Nghĩa → Hán tự',
  PINYIN_TO_HANZI: 'Pinyin → Hán tự',
}[props.question.type]))

function optionState(optionId: string): 'neutral' | 'selected' | 'correct' | 'incorrect' {
  if (props.result) {
    if (optionId === props.result.correctOptionId) return 'correct'
    if (optionId === props.selectedOptionId) return 'incorrect'
    return 'neutral'
  }
  return optionId === props.selectedOptionId ? 'selected' : 'neutral'
}

function select(optionId: string): void {
  if (props.pending || props.result || props.selectedOptionId) return
  emit('select', optionId)
}

function focusPrompt(): void {
  prompt.value?.focus()
}

defineExpose({ focusPrompt })
</script>

<template>
  <article class="quiz-question" :aria-busy="pending || undefined">
    <p class="quiz-question__type">{{ typeLabel }}</p>
    <h2 ref="prompt" data-testid="quiz-prompt" tabindex="-1">{{ question.prompt }}</h2>

    <fieldset>
      <legend>Chọn một đáp án</legend>
      <button
        v-for="(option, index) in question.options"
        :key="option.id"
        type="button"
        data-testid="quiz-option"
        :data-option-id="option.id"
        :data-state="optionState(option.id)"
        :disabled="pending || Boolean(result) || Boolean(selectedOptionId)"
        :aria-pressed="selectedOptionId === option.id"
        @click="select(option.id)"
      >
        <span aria-hidden="true" class="quiz-question__letter">{{ String.fromCharCode(65 + index) }}</span>
        <span>{{ option.label }}</span>
        <span v-if="optionState(option.id) === 'correct'" class="quiz-question__mark">Đúng</span>
        <span v-else-if="optionState(option.id) === 'incorrect'" class="quiz-question__mark">Đã chọn</span>
      </button>
    </fieldset>

    <div
      v-if="result"
      data-testid="quiz-feedback"
      class="quiz-question__feedback"
      :class="result.isCorrect ? 'quiz-question__feedback--correct' : 'quiz-question__feedback--incorrect'"
      role="status"
      aria-live="polite"
      aria-atomic="true"
    >
      <strong>{{ result.isCorrect ? 'Chính xác!' : 'Chưa đúng.' }}</strong>
      <span>{{ result.explanation }}</span>
    </div>
  </article>
</template>

<style scoped>
.quiz-question { display: grid; gap: 1.25rem; border: 1px solid rgb(32 30 29 / 12%); border-radius: var(--hz-radius-lg); background: linear-gradient(145deg, #fff9ee, var(--hz-surface)); box-shadow: var(--hz-shadow-lg); padding: clamp(1.4rem, 5vw, 3rem); }
.quiz-question__type { margin: 0; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h2 { max-width: 28ch; margin: 0 auto; font-family: var(--hz-font-heading); font-size: clamp(1.8rem, 5vw, 3.25rem); line-height: 1.16; text-align: center; }
fieldset { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .75rem; margin: 0; padding: 0; border: 0; }
legend { width: 100%; margin-bottom: .75rem; color: var(--hz-olive-dark); font-weight: 700; text-align: center; }
button { display: grid; min-height: 4.4rem; grid-template-columns: auto 1fr auto; align-items: center; gap: .75rem; border: 1px solid rgb(32 30 29 / 18%); border-radius: var(--hz-radius-md); background: rgb(255 250 242 / 80%); color: var(--hz-ink); cursor: pointer; padding: .8rem; text-align: left; }
button:hover:not(:disabled) { border-color: var(--hz-clay); transform: translateY(-1px); }
button:disabled { cursor: default; opacity: 1; }
button[data-state="selected"] { border-color: var(--hz-clay); background: rgb(198 113 57 / 13%); }
button[data-state="correct"] { border-color: var(--hz-olive-dark); background: rgb(122 138 94 / 18%); }
button[data-state="incorrect"] { border-color: #a84c3c; background: #fff1eb; }
.quiz-question__letter { display: grid; width: 2rem; height: 2rem; place-items: center; border-radius: 50%; background: var(--hz-paper); color: var(--hz-clay-dark); font-weight: 800; }
.quiz-question__mark { color: var(--hz-olive-dark); font-size: .76rem; font-weight: 800; text-transform: uppercase; }
.quiz-question__feedback { display: grid; gap: .25rem; border-left: 4px solid; border-radius: var(--hz-radius-sm); padding: .9rem 1rem; }
.quiz-question__feedback--correct { border-color: var(--hz-olive); background: rgb(122 138 94 / 15%); }
.quiz-question__feedback--incorrect { border-color: #a84c3c; background: #fff1eb; }
@media (max-width: 620px) { fieldset { grid-template-columns: 1fr; } }
</style>
