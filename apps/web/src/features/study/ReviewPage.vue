<script setup lang="ts">
import type { RateCardResult, ReviewRating, StudySessionDto } from '@hanzi/shared'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HProgress from '../../components/ui/HProgress.vue'
import { handleStudyShortcut, type StudyShortcut } from './shortcuts'
import { createSpeechAdapter } from './speech'
import { StudyContextInvalidated, useStudyStore } from './study.store'
import RatingControls from './components/RatingControls.vue'
import SessionSummary from './components/SessionSummary.vue'
import StudyCard from './components/StudyCard.vue'

type StudyCardExposed = { focusRevealedHeading(): void }

const ratingByShortcut: Partial<Record<StudyShortcut, ReviewRating>> = {
  'rate-again': 'AGAIN',
  'rate-hard': 'HARD',
  'rate-good': 'GOOD',
  'rate-easy': 'EASY',
}

const ratingLabel: Record<ReviewRating, string> = {
  AGAIN: 'Quên',
  HARD: 'Khó',
  GOOD: 'Tốt',
  EASY: 'Dễ',
}

const route = useRoute()
const study = useStudyStore()
const speech = createSpeechAdapter(window)
const cardView = ref<StudyCardExposed | null>(null)

const requestedDeckId = computed(() => {
  const value = route.query.deckId
  return typeof value === 'string' && value ? value : null
})
const sessionId = ref<string | null>(null)
const initialTotal = ref(0)
const revealed = ref(false)
const loading = ref(true)
const pending = ref(false)
const finishing = ref(false)
const loadError = ref<string | null>(null)
const interactionError = ref<string | null>(null)
const completionError = ref<string | null>(null)
const speechStatus = ref('')
const chosenRating = ref<ReviewRating | null>(null)
const displayCommitted = ref(false)
const lastDueAt = ref<string | null>(null)
const summary = ref<StudySessionDto | null>(null)
const emptyQueue = ref(false)

let alive = true
let generation = 0
let controller: AbortController | null = null
let startingSession: Promise<StudySessionDto> | null = null
let pendingTask: Promise<void> | null = null
let teardownRequested = false

const currentItem = computed(() => study.dueItems[0] ?? null)
const currentCard = computed(() => currentItem.value?.card ?? null)
const pageBusy = computed(() => loading.value || pending.value || finishing.value)
const nextDueCopy = computed(() => {
  if (!lastDueAt.value) return null
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(lastDueAt.value))
})

function isGenerationCurrent(expectedGeneration: number, expectedDeckId: string | null): boolean {
  return alive && !teardownRequested && generation === expectedGeneration && requestedDeckId.value === expectedDeckId
}

function isSessionCurrent(
  expectedGeneration: number,
  expectedDeckId: string | null,
  expectedSessionId: string,
): boolean {
  return isGenerationCurrent(expectedGeneration, expectedDeckId)
    && sessionId.value === expectedSessionId
    && study.activeSession?.id === expectedSessionId
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message && cause.message !== 'STUDY_CONTEXT_INVALIDATED') return cause.message
  return fallback
}

function resetDisplay(): void {
  revealed.value = false
  chosenRating.value = null
  displayCommitted.value = false
  interactionError.value = null
  completionError.value = null
  speechStatus.value = ''
}

async function finishSession(
  expectedGeneration: number,
  expectedDeckId: string | null,
  expectedSessionId: string,
): Promise<void> {
  if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId) || summary.value) return
  finishing.value = true
  try {
    const result = await study.completeSession(controller?.signal)
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    completionError.value = null
    summary.value = result
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || cause instanceof StudyContextInvalidated
      || controller?.signal.aborted
    ) return
    completionError.value = errorMessage(cause, 'Tiến độ đã lưu nhưng chưa thể kết thúc phiên ôn tập.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) finishing.value = false
  }
}

async function initialize(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedDeckId = requestedDeckId.value
  controller?.abort(new DOMException('Review route changed', 'AbortError'))
  controller = new AbortController()
  sessionId.value = null
  initialTotal.value = 0
  loading.value = true
  pending.value = false
  finishing.value = false
  loadError.value = null
  summary.value = null
  emptyQueue.value = false
  lastDueAt.value = null
  resetDisplay()

  try {
    const startRequest = study.startSession(
      { mode: 'REVIEW', deckId: expectedDeckId },
      undefined,
      () => isGenerationCurrent(expectedGeneration, expectedDeckId),
    )
    startingSession = startRequest
    let started: StudySessionDto
    try {
      started = await startRequest
    } finally {
      if (startingSession === startRequest) startingSession = null
    }
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    sessionId.value = started.id

    const response = await study.loadDue(
      expectedDeckId ? { deckId: expectedDeckId, limit: 100 } : { limit: 100 },
      controller.signal,
    )
    if (!isSessionCurrent(expectedGeneration, expectedDeckId, started.id)) return
    initialTotal.value = response.items.length
    if (response.items.length === 0) {
      emptyQueue.value = true
      await finishSession(expectedGeneration, expectedDeckId, started.id)
    }
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || controller.signal.aborted
      || cause instanceof StudyContextInvalidated
    ) return
    loadError.value = errorMessage(cause, 'Không thể tải hàng đợi ôn tập. Vui lòng thử lại.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) loading.value = false
  }
}

async function retryDue(): Promise<void> {
  const expectedGeneration = generation
  const expectedDeckId = requestedDeckId.value
  const expectedSessionId = sessionId.value
  if (!expectedSessionId) {
    await initialize()
    return
  }
  if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)) return

  loading.value = true
  loadError.value = null
  try {
    const response = await study.loadDue(
      expectedDeckId ? { deckId: expectedDeckId, limit: 100 } : { limit: 100 },
      controller?.signal,
    )
    if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)) return
    initialTotal.value = response.items.length
    if (response.items.length === 0) {
      emptyQueue.value = true
      await finishSession(expectedGeneration, expectedDeckId, expectedSessionId)
    }
  } catch (cause) {
    if (
      !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
      || controller?.signal.aborted
      || cause instanceof StudyContextInvalidated
    ) return
    loadError.value = errorMessage(cause, 'Không thể tải hàng đợi ôn tập. Vui lòng thử lại.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) loading.value = false
  }
}

function flip(fromKeyboard = false): void {
  if (!currentCard.value || loading.value || pending.value || chosenRating.value || displayCommitted.value || summary.value) return
  revealed.value = !revealed.value
  if (revealed.value && fromKeyboard) {
    void nextTick(() => cardView.value?.focusRevealedHeading())
  }
}

function speak(): void {
  const card = currentCard.value
  if (!card) return
  const didSpeak = speech.speak(card.hanzi)
  speechStatus.value = didSpeak
    ? `Đang phát âm ${card.hanzi}.`
    : 'Trình duyệt chưa hỗ trợ phát âm tiếng Trung. Bạn vẫn có thể tiếp tục ôn bằng văn bản.'
}

async function persistRating(requestedRating: ReviewRating): Promise<void> {
  const item = currentItem.value
  const activeSessionId = sessionId.value
  if (!item || !activeSessionId || !revealed.value || pending.value || displayCommitted.value || summary.value) return
  if (chosenRating.value && chosenRating.value !== requestedRating) return
  if (!chosenRating.value) chosenRating.value = requestedRating

  const expectedGeneration = generation
  const expectedDeckId = requestedDeckId.value
  const expectedSessionId = activeSessionId
  const expectedCardId = item.card.id
  pending.value = true
  interactionError.value = null

  const task = (async () => {
    try {
      const result: RateCardResult = await study.rateCard(expectedCardId, {
        sessionId: expectedSessionId,
        rating: requestedRating,
      }, controller?.signal)

      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || currentItem.value?.card.id !== expectedCardId
      ) return

      displayCommitted.value = true
      lastDueAt.value = result.dueAt
      study.dueItems = study.dueItems.filter((dueItem) => dueItem.card.id !== expectedCardId)

      if (study.dueItems.length === 0) {
        await finishSession(expectedGeneration, expectedDeckId, expectedSessionId)
      } else {
        resetDisplay()
      }
    } catch (cause) {
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || cause instanceof StudyContextInvalidated
        || controller?.signal.aborted
      ) return
      interactionError.value = errorMessage(cause, 'Không thể lưu đánh giá. Lựa chọn được giữ nguyên để thử lại an toàn.')
    } finally {
      if (isGenerationCurrent(expectedGeneration, expectedDeckId)) pending.value = false
    }
  })()

  pendingTask = task
  await task
  if (pendingTask === task) pendingTask = null
}

function rate(rating: ReviewRating): void {
  void persistRating(rating)
}

function retryRating(): void {
  if (chosenRating.value && !displayCommitted.value) void persistRating(chosenRating.value)
}

function retryCompletion(): void {
  const activeSessionId = sessionId.value
  if (!activeSessionId) return
  void finishSession(generation, requestedDeckId.value, activeSessionId)
}

function onShortcut(event: KeyboardEvent): void {
  if (!currentCard.value || loading.value || summary.value) return
  const key = event.key.toLowerCase()
  if (key === ' ' && (pending.value || Boolean(chosenRating.value) || displayCommitted.value)) return
  if (/^[1-4]$/.test(key) && (pending.value || Boolean(chosenRating.value) || displayCommitted.value)) return

  const action = handleStudyShortcut(event, { revealed: revealed.value, pending: pending.value })
  if (!action) return
  if (action === 'flip') flip(true)
  else if (action === 'speak') speak()
  else {
    const selectedRating = ratingByShortcut[action]
    if (selectedRating) rate(selectedRating)
  }
}

function onBeforeUnload(): void {
  teardownRequested = true
  study.completeSessionOnUnload()
  speech.cancel()
}

async function closeForNavigation(): Promise<void> {
  const startRequest = startingSession
  if (startRequest) await startRequest.catch(() => undefined)
  const expectedSessionId = sessionId.value
  if (!expectedSessionId || study.activeSession?.id !== expectedSessionId) return
  if (loading.value && !pendingTask) controller?.abort(new DOMException('Review navigation', 'AbortError'))
  if (pendingTask) await pendingTask.catch(() => undefined)
  if (study.activeSession?.id !== expectedSessionId || study.activeSession.endedAt) return
  try { await study.completeSession() } catch { /* Unmount sends one best-effort keepalive fallback. */ }
}

onMounted(() => {
  window.addEventListener('keydown', onShortcut)
  window.addEventListener('beforeunload', onBeforeUnload)
})

onBeforeRouteLeave(async () => {
  await closeForNavigation()
  return true
})

onBeforeRouteUpdate(async (to) => {
  const nextDeckId = typeof to.query.deckId === 'string' && to.query.deckId ? to.query.deckId : null
  if (nextDeckId !== requestedDeckId.value) await closeForNavigation()
  return true
})

watch(requestedDeckId, () => { void initialize() }, { immediate: true })

onBeforeUnmount(() => {
  teardownRequested = true
  alive = false
  generation += 1
  study.completeSessionOnUnload()
  controller?.abort(new DOMException('Review page unmounted', 'AbortError'))
  window.removeEventListener('keydown', onShortcut)
  window.removeEventListener('beforeunload', onBeforeUnload)
  speech.cancel()
})
</script>

<template>
  <section
    data-testid="review-page"
    class="review-page"
    aria-labelledby="review-title"
    :aria-busy="pageBusy || undefined"
  >
    <div class="review-page__status" data-testid="review-status" aria-live="polite" aria-atomic="true">
      <span>{{ speechStatus }}</span>
      <span v-if="nextDueCopy">
        Lần ôn tiếp theo:
        <time data-testid="next-due" :datetime="lastDueAt ?? undefined">{{ nextDueCopy }}</time>
      </span>
    </div>

    <div v-if="emptyQueue && summary" data-testid="review-empty">
      <SessionSummary
        :completed-items="summary.completedItems"
        :duration-seconds="summary.durationSeconds"
        mode="review"
        empty
      />
    </div>

    <SessionSummary
      v-else-if="summary"
      :completed-items="summary.completedItems"
      :duration-seconds="summary.durationSeconds"
      mode="review"
    />

    <div v-else-if="loading" class="review-page__state" role="status">Đang tải thẻ đến hạn…</div>

    <div v-else-if="loadError" class="review-page__state" role="alert">
      <p>{{ loadError }}</p>
      <HButton type="button" @click="retryDue">Thử tải lại</HButton>
    </div>

    <div v-else-if="completionError" class="review-page__state" role="alert">
      <p>{{ completionError }}</p>
      <HButton
        type="button"
        data-testid="retry-completion"
        :disabled="finishing"
        @click="retryCompletion"
      >Thử kết thúc phiên lại</HButton>
    </div>

    <template v-else-if="currentItem && currentCard">
      <header class="review-page__header">
        <p class="review-page__eyebrow">Ôn tập ngắt quãng</p>
        <h1 id="review-title">Thẻ đến hạn hôm nay</h1>
        <p data-testid="review-deck-title" class="review-page__deck">{{ currentItem.deck.title }}</p>
      </header>

      <div class="review-page__progress">
        <span data-testid="progress-copy">Đã ôn {{ study.completedItems }} / {{ initialTotal }}</span>
        <HProgress aria-label="Tiến độ ôn tập" :value="study.completedItems" :max="Math.max(initialTotal, 1)">
          {{ study.completedItems }} trên {{ initialTotal }} thẻ đã lưu
        </HProgress>
      </div>

      <StudyCard
        ref="cardView"
        :card="currentCard"
        :revealed="revealed"
        :pending="pending"
        @flip="flip(false)"
        @speak="speak"
      />

      <RatingControls
        :revealed="revealed"
        :pending="pending"
        :disabled="Boolean(chosenRating) || displayCommitted"
        @rate="rate"
      />

      <div class="review-page__actions">
        <HButton
          v-if="interactionError && chosenRating && !displayCommitted"
          type="button"
          data-testid="retry-action"
          :disabled="pending"
          @click="retryRating"
        >Thử lại: {{ ratingLabel[chosenRating] }}</HButton>
      </div>

      <p v-if="interactionError" class="review-page__alert" role="alert">{{ interactionError }}</p>
      <p class="review-page__shortcuts">Phím tắt: <kbd>Space</kbd> lật · <kbd>R</kbd> nghe · <kbd>1–4</kbd> đánh giá</p>
    </template>
  </section>
</template>

<style scoped>
.review-page { width: min(100%, 58rem); margin: 0 auto; }
.review-page__status { display: grid; min-height: 1.5rem; gap: .25rem; color: var(--hz-olive-dark); text-align: center; }
.review-page__header { margin: 1rem 0 1.25rem; text-align: center; }
.review-page__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; }
h1 { margin: 0; font-family: var(--hz-font-heading); font-size: clamp(1.8rem, 5vw, 2.8rem); line-height: 1.05; }
.review-page__deck { margin: .65rem 0 0; color: var(--hz-olive-dark); font-weight: 700; }
.review-page__progress { display: grid; grid-template-columns: auto minmax(8rem, 1fr); align-items: center; gap: 1rem; margin-bottom: 1rem; font-weight: 700; }
.review-page__actions { display: flex; justify-content: center; margin-top: 1rem; }
.review-page__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
.review-page__alert { border-left: 4px solid #a84c3c; border-radius: var(--hz-radius-sm); background: #fff1eb; padding: .8rem 1rem; }
.review-page__shortcuts { color: rgb(32 30 29 / 65%); font-size: .82rem; text-align: center; }
kbd { border: 1px solid rgb(32 30 29 / 18%); border-radius: .3rem; background: var(--hz-surface); padding: .08rem .32rem; }
@media (max-width: 620px) { .review-page__progress { grid-template-columns: 1fr; gap: .45rem; } }
</style>
