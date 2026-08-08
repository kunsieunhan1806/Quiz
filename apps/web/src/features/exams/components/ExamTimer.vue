<script lang="ts">
import { computed, defineComponent, onBeforeUnmount, onMounted, ref, watch, type PropType } from 'vue'

export type ExamTimeSample = {
  generation: string
  sequence: number
  requestStartedAt: number
  responseReceivedAt: number
  serverNow: string
}

export default defineComponent({
  name: 'ExamTimer',
  props: {
    expiresAt: { type: String, required: true },
    sample: { type: Object as PropType<ExamTimeSample>, required: true },
    tickMs: { type: Number, default: 250 },
  },
  emits: {
    lock: () => true,
    expired: () => true,
  },
  setup(props, { emit }) {
    const remainingSeconds = ref(0)
    let acceptedGeneration = ''
    let acceptedSequence = -1
    let offsetMilliseconds = 0
    let expirySent = false
    let timer: ReturnType<typeof setInterval> | null = null

    const recompute = (): void => {
      const expiresAt = Date.parse(props.expiresAt)
      const remaining = Number.isFinite(expiresAt)
        ? Math.max(0, Math.ceil((expiresAt - (Date.now() + offsetMilliseconds)) / 1_000))
        : 0
      remainingSeconds.value = remaining
      if (remaining !== 0 || expirySent) return
      expirySent = true
      emit('lock')
      emit('expired')
    }

    const acceptSample = (sample: ExamTimeSample): void => {
      const serverNow = Date.parse(sample.serverNow)
      if (
        !Number.isInteger(sample.sequence)
        || !Number.isFinite(serverNow)
        || !Number.isFinite(sample.requestStartedAt)
        || !Number.isFinite(sample.responseReceivedAt)
        || sample.responseReceivedAt < sample.requestStartedAt
      ) return
      if (sample.generation !== acceptedGeneration) {
        acceptedGeneration = sample.generation
        acceptedSequence = -1
        expirySent = false
      }
      if (sample.sequence <= acceptedSequence) return
      acceptedSequence = sample.sequence
      const midpoint = (sample.requestStartedAt + sample.responseReceivedAt) / 2
      offsetMilliseconds = serverNow - midpoint
      recompute()
    }

    const onVisibilityChange = (): void => { recompute() }
    const onPageShow = (): void => { recompute() }

    watch(() => props.sample, acceptSample, { immediate: true })
    watch(() => props.expiresAt, recompute)

    onMounted(() => {
      timer = setInterval(recompute, Math.max(50, props.tickMs))
      document.addEventListener('visibilitychange', onVisibilityChange)
      window.addEventListener('pageshow', onPageShow)
      recompute()
    })

    onBeforeUnmount(() => {
      if (timer !== null) clearInterval(timer)
      timer = null
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('pageshow', onPageShow)
    })

    const display = computed(() => {
      const minutes = Math.floor(remainingSeconds.value / 60)
      const seconds = remainingSeconds.value % 60
      return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
    })

    return { display, remainingSeconds }
  },
})
</script>

<template>
  <time
    :datetime="`PT${remainingSeconds}S`"
    aria-label="Thời gian còn lại"
    aria-live="polite"
  >{{ display }}</time>
</template>
