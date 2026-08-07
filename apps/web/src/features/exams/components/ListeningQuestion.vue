<script setup lang="ts">
import type { ExamQuestionPublic } from '@hanzi/shared'
import HButton from '../../../components/ui/HButton.vue'

defineProps<{
  question: ExamQuestionPublic
  selectedOptionId: string | null
  disabled: boolean
  playing: boolean
  speechSupported: boolean
}>()

const emit = defineEmits<{
  select: [optionId: string]
  play: []
}>()
</script>

<template>
  <article class="exam-question" :aria-labelledby="`question-${question.id}`">
    <div class="exam-question__heading">
      <div>
        <p class="exam-question__kind">Nghe và chọn đáp án</p>
        <h2 :id="`question-${question.id}`">{{ question.promptVi }}</h2>
      </div>
      <div class="exam-question__play">
        <HButton
          data-testid="play-question"
          type="button"
          variant="secondary"
          :aria-describedby="`play-count-${question.id}`"
          :disabled="disabled || playing || !speechSupported || question.playCount >= 2"
          @click="emit('play')"
        >{{ playing ? 'Đang lấy âm thanh…' : 'Phát câu hỏi' }}</HButton>
        <span :id="`play-count-${question.id}`" data-testid="play-count">Đã nghe {{ question.playCount }} / 2 lượt</span>
      </div>
    </div>
    <div class="exam-question__options" role="radiogroup" aria-label="Đáp án Câu nghe">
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
.exam-question__heading { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: end; gap: 1rem; }
.exam-question__kind { margin: 0 0 .4rem; color: var(--hz-clay-dark); font-size: .76rem; font-weight: 800; letter-spacing: .08em; text-transform: uppercase; }
h2 { margin: 0; font-size: clamp(1.45rem, 4vw, 2.2rem); line-height: 1.2; }
.exam-question__play { display: grid; justify-items: end; gap: .35rem; }
.exam-question__play span { color: var(--hz-olive-dark); font-size: .76rem; font-weight: 700; }
.exam-question__options { display: grid; gap: .7rem; }
.exam-question__options button { display: flex; align-items: center; gap: .8rem; width: 100%; border: 1px solid rgb(32 30 29 / 18%); border-radius: 1.1rem; background: var(--hz-paper); color: var(--hz-ink); cursor: pointer; padding: 1rem 1.1rem; text-align: left; }
.exam-question__options button > span { display: grid; width: 1.8rem; height: 1.8rem; flex: none; place-items: center; border-radius: 50%; background: var(--hz-surface); font-weight: 800; }
.exam-question__options button:hover:not(:disabled) { border-color: var(--hz-clay); }
.exam-question__options button.is-selected { border-color: var(--hz-clay-dark); background: var(--hz-clay); font-weight: 800; }
.exam-question__options button:disabled { cursor: not-allowed; opacity: .65; }
@media (max-width: 650px) { .exam-question__heading { grid-template-columns: 1fr; } .exam-question__play { justify-items: start; } }
</style>
