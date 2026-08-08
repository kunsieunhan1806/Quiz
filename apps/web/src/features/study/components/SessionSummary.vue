<script setup lang="ts">
import { computed } from 'vue'
import HCard from '../../../components/ui/HCard.vue'

const props = withDefaults(defineProps<{
  completedItems: number
  durationSeconds?: number | null
  mode?: 'flashcard' | 'review' | 'quiz'
  empty?: boolean
}>(), {
  durationSeconds: null,
  mode: 'flashcard',
  empty: false,
})

const durationCopy = computed(() => {
  if (props.durationSeconds === null) return null
  if (props.durationSeconds < 60) return `${props.durationSeconds} giây`
  const minutes = Math.floor(props.durationSeconds / 60)
  const seconds = props.durationSeconds % 60
  return seconds ? `${minutes} phút ${seconds} giây` : `${minutes} phút`
})
</script>

<template>
  <HCard data-testid="session-summary" class="session-summary" aria-labelledby="session-summary-title">
    <span aria-hidden="true" class="session-summary__mark">✓</span>
    <h2 id="session-summary-title">
      {{ empty ? 'Hôm nay bạn đã ôn hết rồi' : mode === 'review' ? 'Hoàn thành phiên ôn tập' : mode === 'quiz' ? 'Hoàn thành quiz' : 'Hoàn thành bộ flashcard' }}
    </h2>
    <p v-if="!empty">Bạn đã hoàn thành <strong>{{ completedItems }} {{ mode === 'quiz' ? 'câu' : 'thẻ' }}</strong>.</p>
    <p v-else>Không có thẻ đến hạn trong hàng đợi từ máy chủ.</p>
    <p v-if="durationCopy" class="session-summary__time">Thời gian học: {{ durationCopy }}</p>
    <slot />
  </HCard>
</template>

<style scoped>
.session-summary { max-width: 42rem; margin: clamp(2rem, 8vw, 5rem) auto; text-align: center; box-shadow: var(--hz-shadow-lg); }
.session-summary__mark { display: grid; width: 4rem; height: 4rem; place-items: center; margin: 0 auto 1rem; border-radius: 50%; background: var(--hz-olive); color: white; font-size: 2rem; font-weight: 700; }
h2 { margin: 0; font-family: var(--hz-font-heading); font-size: clamp(1.8rem, 5vw, 2.6rem); }
p { margin: .8rem 0 0; }
.session-summary__time { color: var(--hz-olive-dark); }
</style>
