<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  WritingDataUnavailable,
  WritingOperationCancelled,
  createWriterAdapter,
  type WriterAdapter,
  type WritingQuizResult,
} from '../writer.adapter'

const props = withDefaults(defineProps<{
  character: string
  reducedMotion?: boolean
}>(), {
  reducedMotion: false,
})

const emit = defineEmits<{
  complete: [result: WritingQuizResult]
  unavailable: [error: WritingDataUnavailable]
  'gesture-state': [active: boolean]
}>()

const target = ref<HTMLElement | null>(null)
const liveMessage = ref('')
let adapter: WriterAdapter | null = null
let resizeObserver: ResizeObserver | null = null
let runGeneration = 0
let gestureActive = false

function setGestureActive(active: boolean): void {
  if (gestureActive === active) return
  gestureActive = active
  emit('gesture-state', active)
}

function measureCanvas(): void {
  if (!target.value || !adapter) return
  const measuredWidth = target.value.getBoundingClientRect().width
  const size = measuredWidth > 0 ? measuredWidth : 280
  adapter.updateDimensions({ width: size, height: size })
}

async function runCharacter(character: string): Promise<void> {
  if (!adapter) return
  const operationGeneration = ++runGeneration
  liveMessage.value = ''
  setGestureActive(false)

  try {
    await adapter.load(character)
    if (operationGeneration !== runGeneration) return
    if (!props.reducedMotion) await adapter.animate()
    if (operationGeneration !== runGeneration) return
    const result = await adapter.startQuiz()
    if (operationGeneration !== runGeneration) return
    liveMessage.value = `Đã hoàn thành chữ ${character}.`
    emit('complete', result)
  } catch (cause) {
    if (operationGeneration !== runGeneration || cause instanceof WritingOperationCancelled) return
    if (cause instanceof WritingDataUnavailable) {
      liveMessage.value = `Kh\u00F4ng th\u1EC3 t\u1EA3i d\u1EEF li\u1EC7u n\u00E9t cho ch\u1EEF ${character}.`
      emit('unavailable', cause)
      return
    }
    liveMessage.value = `Kh\u00F4ng th\u1EC3 ti\u1EBFp t\u1EE5c luy\u1EC7n vi\u1EBFt ch\u1EEF ${character}. Vui l\u00F2ng th\u1EED l\u1EA1i.`
  }
}

onMounted(() => {
  if (!target.value) return
  adapter = createWriterAdapter(target.value, {
    onStrokeAccepted(acceptedStrokeCount) {
      liveMessage.value = `Đã viết đúng nét ${acceptedStrokeCount}.`
    },
  })
  measureCanvas()
  resizeObserver = new ResizeObserver(() => measureCanvas())
  resizeObserver.observe(target.value)
  document.addEventListener('mouseup', endGesture)
  document.addEventListener('touchend', endGesture)
  void runCharacter(props.character)
})

watch(() => props.character, (character) => {
  if (adapter) void runCharacter(character)
})

function endGesture(): void {
  setGestureActive(false)
}

function continueQuiz(operation: Promise<WritingQuizResult>, operationGeneration: number): void {
  void operation.then((result) => {
    if (operationGeneration !== runGeneration) return
    liveMessage.value = `Đã hoàn thành chữ ${props.character}.`
    emit('complete', result)
  }).catch((cause: unknown) => {
    if (operationGeneration !== runGeneration || cause instanceof WritingOperationCancelled) return
    liveMessage.value = `Không thể tiếp tục luyện viết chữ ${props.character}. Vui lòng thử lại.`
  })
}

function cancelActiveStroke(): void {
  if (!adapter) return
  const operationGeneration = ++runGeneration
  setGestureActive(false)
  continueQuiz(adapter.cancelActiveStroke(), operationGeneration)
}

async function showHint(): Promise<void> {
  const currentAdapter = adapter
  const operationGeneration = runGeneration
  if (!currentAdapter) return
  try {
    await currentAdapter.showHint()
    if (currentAdapter === adapter && operationGeneration === runGeneration) {
      liveMessage.value = 'Đã hiển thị gợi ý cho nét hiện tại.'
    }
  } catch (cause) {
    if (cause instanceof WritingOperationCancelled || operationGeneration !== runGeneration) return
    liveMessage.value = 'Không thể hiển thị gợi ý nét lúc này.'
  }
}

function restart(): void {
  if (!adapter) return
  const operationGeneration = ++runGeneration
  setGestureActive(false)
  liveMessage.value = `Đã bắt đầu lại chữ ${props.character}.`
  continueQuiz(adapter.restartQuiz(), operationGeneration)
}

function retry(): void {
  void runCharacter(props.character)
}

defineExpose({ cancelActiveStroke, restart, retry, showHint })

onBeforeUnmount(() => {
  runGeneration += 1
  resizeObserver?.disconnect()
  resizeObserver = null
  document.removeEventListener('mouseup', endGesture)
  document.removeEventListener('touchend', endGesture)
  const disposing = adapter?.dispose()
  adapter = null
  void disposing?.catch(() => undefined)
})
</script>

<template>
  <div class="writing-canvas">
    <div
      ref="target"
      class="writing-canvas__target"
      data-testid="writing-canvas"
      role="group"
      :aria-label="`\u00D4 \u0111i\u1EC1n t\u1EF1 luy\u1EC7n vi\u1EBFt ch\u1EEF ${character}`"
      @mousedown="setGestureActive(true)"
      @touchstart="setGestureActive(true)"
    >
      <span class="writing-canvas__grid" aria-hidden="true" />
    </div>
    <p class="writing-canvas__status" role="status" aria-live="polite" aria-atomic="true">
      {{ liveMessage }}
    </p>
  </div>
</template>

<style scoped>
.writing-canvas { display: grid; justify-items: center; gap: .65rem; }
.writing-canvas__target { position: relative; width: min(100%, 32rem); aspect-ratio: 1; overflow: hidden; border: 2px solid rgb(140 73 26 / 42%); border-radius: var(--hz-radius-md); background: rgb(255 250 242 / 88%); touch-action: none; }
.writing-canvas__grid { position: absolute; z-index: 0; inset: 0; pointer-events: none; background: linear-gradient(to right, transparent calc(50% - .5px), rgb(140 73 26 / 18%) calc(50% - .5px), rgb(140 73 26 / 18%) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(to bottom, transparent calc(50% - .5px), rgb(140 73 26 / 18%) calc(50% - .5px), rgb(140 73 26 / 18%) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(45deg, transparent calc(50% - .5px), rgb(122 138 94 / 14%) calc(50% - .5px), rgb(122 138 94 / 14%) calc(50% + .5px), transparent calc(50% + .5px)), linear-gradient(-45deg, transparent calc(50% - .5px), rgb(122 138 94 / 14%) calc(50% - .5px), rgb(122 138 94 / 14%) calc(50% + .5px), transparent calc(50% + .5px)); }
.writing-canvas__status { min-height: 1.4em; margin: 0; color: #a84c3c; font-weight: 700; text-align: center; }
</style>
