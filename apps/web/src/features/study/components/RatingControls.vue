<script setup lang="ts">
import type { ReviewRating } from '@hanzi/shared'
import HButton from '../../../components/ui/HButton.vue'

withDefaults(defineProps<{
  revealed?: boolean
  pending?: boolean
  disabled?: boolean
}>(), {
  revealed: false,
  pending: false,
  disabled: false,
})

const emit = defineEmits<{ rate: [rating: ReviewRating] }>()

const ratings: Array<{ value: ReviewRating; label: string; shortcut: string; hint: string }> = [
  { value: 'AGAIN', label: 'Quên', shortcut: '1', hint: 'Ôn lại sớm' },
  { value: 'HARD', label: 'Khó', shortcut: '2', hint: 'Cần thêm luyện tập' },
  { value: 'GOOD', label: 'Tốt', shortcut: '3', hint: 'Nhớ đúng' },
  { value: 'EASY', label: 'Dễ', shortcut: '4', hint: 'Nhớ rất chắc' },
]
</script>

<template>
  <fieldset
    class="rating-controls"
    :disabled="!revealed || pending || disabled"
    :aria-busy="pending || undefined"
    aria-label="Đánh giá mức độ ghi nhớ"
  >
    <legend class="rating-controls__legend">Bạn nhớ thẻ này thế nào?</legend>
    <HButton
      v-for="rating in ratings"
      :key="rating.value"
      type="button"
      variant="secondary"
      data-testid="rating-control"
      :disabled="!revealed || pending || disabled"
      :aria-label="`${rating.label}: ${rating.hint}. Phím ${rating.shortcut}`"
      @click="emit('rate', rating.value)"
    >
      <span>{{ rating.label }}</span>
      <kbd>{{ rating.shortcut }}</kbd>
    </HButton>
  </fieldset>
</template>

<style scoped>
.rating-controls { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .65rem; margin: 0; padding: 0; border: 0; }
.rating-controls__legend { width: 100%; margin-bottom: .7rem; color: var(--hz-olive-dark); font-weight: 700; text-align: center; }
.rating-controls :deep(.h-button) { display: inline-flex; align-items: center; justify-content: center; gap: .45rem; min-width: 0; }
kbd { border: 1px solid rgb(32 30 29 / 18%); border-radius: .3rem; background: var(--hz-paper); font-family: var(--hz-font-body); font-size: .72em; padding: .08rem .3rem; }
@media (max-width: 560px) { .rating-controls { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
</style>
