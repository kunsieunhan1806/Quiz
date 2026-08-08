<script setup lang="ts">
import type { DeckDetail, RateCardResult, ReviewRating, StudySessionDto } from '@hanzi/shared'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import HProgress from '../../components/ui/HProgress.vue'
import { DeckContextInvalidated, useDeckStore } from '../decks/decks.store'
import { handleStudyShortcut, type StudyShortcut } from './shortcuts'
import { createSpeechAdapter } from './speech'
import { StudyContextInvalidated, useStudyStore } from './study.store'
import RatingControls from './components/RatingControls.vue'
import SessionSummary from './components/SessionSummary.vue'
import StudyCard from './components/StudyCard.vue'

type DisplayAction =
  | { kind: 'plain' }
  | { kind: 'rate'; rating: ReviewRating }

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
const decks = useDeckStore()
const study = useStudyStore()
const speech = createSpeechAdapter(window)
const cardView = ref<StudyCardExposed | null>(null)

const deckId = computed(() => String(route.params.deckId ?? ''))
const deckSnapshot = ref<DeckDetail | null>(null)
const sessionId = ref<string | null>(null)
const cardIndex = ref(0)
const revealed = ref(false)
const reverse = ref(route.query.direction === 'reverse')
const loading = ref(true)
const pending = ref(false)
const finishing = ref(false)
const loadError = ref<string | null>(null)
const interactionError = ref<string | null>(null)
const completionError = ref<string | null>(null)
const speechStatus = ref('')
const actionChoice = ref<DisplayAction | null>(null)
const displayCommitted = ref(false)
const lastDueAt = ref<string | null>(null)
const summary = ref<StudySessionDto | null>(null)

let alive = true
let generation = 0
let controller: AbortController | null = null
let startingSession: Promise<StudySessionDto> | null = null
let pendingTask: Promise<void> | null = null
let teardownRequested = false

const cards = computed(() => deckSnapshot.value?.cards ?? [])
const currentCard = computed(() => cards.value[cardIndex.value] ?? null)
const pageBusy = computed(() => loading.value || pending.value || finishing.value)
const retryCopy = computed(() => {
  const choice = actionChoice.value
  if (!choice) return 'Thử lại'
  return choice.kind === 'plain' ? 'Thử lại thao tác tiếp theo' : `Thử lại: ${ratingLabel[choice.rating]}`
})
const nextDueCopy = computed(() => {
  if (!lastDueAt.value) return null
  return new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(new Date(lastDueAt.value))
})

function isGenerationCurrent(expectedGeneration: number, expectedDeckId: string): boolean {
  return alive && !teardownRequested && generation === expectedGeneration && deckId.value === expectedDeckId
}

function isSessionCurrent(expectedGeneration: number, expectedDeckId: string, expectedSessionId: string): boolean {
  return isGenerationCurrent(expectedGeneration, expectedDeckId)
    && sessionId.value === expectedSessionId
    && study.activeSession?.id === expectedSessionId
}

function resetDisplay(): void {
  revealed.value = false
  actionChoice.value = null
  displayCommitted.value = false
  interactionError.value = null
  completionError.value = null
  speechStatus.value = ''
}

function errorMessage(cause: unknown, fallback: string): string {
  if (cause instanceof Error && cause.message && cause.message !== 'STUDY_CONTEXT_INVALIDATED') return cause.message
  return fallback
}

async function initialize(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedDeckId = deckId.value
  controller?.abort(new DOMException('Study route changed', 'AbortError'))
  controller = new AbortController()
  deckSnapshot.value = null
  sessionId.value = null
  cardIndex.value = 0
  summary.value = null
  lastDueAt.value = null
  reverse.value = route.query.direction === 'reverse'
  loadError.value = null
  loading.value = true
  pending.value = false
  finishing.value = false
  resetDisplay()

  try {
    const loadedDeck = await decks.load(expectedDeckId, controller.signal)
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    deckSnapshot.value = loadedDeck
    if (loadedDeck.cards.length === 0) return

    const startRequest = study.startSession(
      { mode: 'FLASHCARD', deckId: expectedDeckId },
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
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || controller.signal.aborted
      || cause instanceof DeckContextInvalidated
      || cause instanceof StudyContextInvalidated
    ) return
    loadError.value = errorMessage(cause, 'Không thể bắt đầu phiên flashcard. Vui lòng thử lại.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) loading.value = false
  }
}

function flip(fromKeyboard = false): void {
  if (!currentCard.value || loading.value || pending.value || actionChoice.value || displayCommitted.value || summary.value) return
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
    : 'Trình duyệt chưa hỗ trợ phát âm tiếng Trung. Bạn vẫn có thể tiếp tục học bằng văn bản.'
}

async function finishSession(
  expectedGeneration: number,
  expectedDeckId: string,
  expectedSessionId: string,
): Promise<void> {
  if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId) || summary.value) return
  finishing.value = true
  completionError.value = null
  try {
    const result = await study.completeSession(controller?.signal)
    if (!isGenerationCurrent(expectedGeneration, expectedDeckId)) return
    summary.value = result
  } catch (cause) {
    if (
      !isGenerationCurrent(expectedGeneration, expectedDeckId)
      || cause instanceof StudyContextInvalidated
      || controller?.signal.aborted
    ) return
    completionError.value = errorMessage(cause, 'Đã lưu thẻ nhưng chưa thể kết thúc phiên. Vui lòng thử lại.')
  } finally {
    if (isGenerationCurrent(expectedGeneration, expectedDeckId)) finishing.value = false
  }
}

async function persistAction(requested: DisplayAction): Promise<void> {
  const card = currentCard.value
  const activeSessionId = sessionId.value
  if (!card || !activeSessionId || !revealed.value || pending.value || displayCommitted.value || summary.value) return
  if (actionChoice.value) {
    const sameChoice = actionChoice.value.kind === requested.kind
      && (requested.kind === 'plain'
        || (actionChoice.value.kind === 'rate' && actionChoice.value.rating === requested.rating))
    if (!sameChoice) return
  } else {
    actionChoice.value = requested
  }

  const expectedGeneration = generation
  const expectedDeckId = deckId.value
  const expectedSessionId = activeSessionId
  const expectedCardId = card.id
  const expectedIndex = cardIndex.value
  pending.value = true
  interactionError.value = null

  const task = (async () => {
    try {
      let rateResult: RateCardResult | null = null
      if (requested.kind === 'plain') {
        await study.recordFlashcardAttempt({
          sessionId: expectedSessionId,
          deckId: expectedDeckId,
          cardId: expectedCardId,
        }, controller?.signal)
      } else {
        rateResult = await study.rateCard(expectedCardId, {
          sessionId: expectedSessionId,
          rating: requested.rating,
        }, controller?.signal)
      }

      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || cardIndex.value !== expectedIndex
        || currentCard.value?.id !== expectedCardId
      ) return

      displayCommitted.value = true
      if (rateResult) lastDueAt.value = rateResult.dueAt

      if (expectedIndex >= cards.value.length - 1) {
        await finishSession(expectedGeneration, expectedDeckId, expectedSessionId)
      } else {
        cardIndex.value += 1
        resetDisplay()
      }
    } catch (cause) {
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId)
        || cause instanceof StudyContextInvalidated
        || controller?.signal.aborted
      ) return
      interactionError.value = errorMessage(cause, 'Không thể lưu tiến độ. Lựa chọn của bạn được giữ nguyên để thử lại an toàn.')
    } finally {
      if (isGenerationCurrent(expectedGeneration, expectedDeckId)) pending.value = false
    }
  })()

  pendingTask = task
  await task
  if (pendingTask === task) pendingTask = null
}

function rate(rating: ReviewRating): void {
  void persistAction({ kind: 'rate', rating })
}

function recordPlain(): void {
  void persistAction({ kind: 'plain' })
}

function retryAction(): void {
  if (actionChoice.value && !displayCommitted.value) void persistAction(actionChoice.value)
}

function retryCompletion(): void {
  const activeSessionId = sessionId.value
  if (!activeSessionId) return
  void finishSession(generation, deckId.value, activeSessionId)
}

function onShortcut(event: KeyboardEvent): void {
  if (!currentCard.value || loading.value || summary.value) return
  const key = event.key.toLowerCase()
  if (key === ' ' && (pending.value || Boolean(actionChoice.value) || displayCommitted.value)) return
  if (/^[1-4]$/.test(key) && (pending.value || Boolean(actionChoice.value) || displayCommitted.value)) return

  const action = handleStudyShortcut(event, { revealed: revealed.value, pending: pending.value })
  if (!action) return
  if (action === 'flip') flip(true)
  else if (action === 'speak') speak()
  else {
    const rating = ratingByShortcut[action]
    if (rating) rate(rating)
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
  if (String(to.params.deckId ?? '') !== deckId.value) await closeForNavigation()
  return true
})

watch(deckId, () => { void initialize() }, { immediate: true })

onBeforeUnmount(() => {
  teardownRequested = true
  alive = false
  generation += 1
  study.completeSessionOnUnload()
  controller?.abort(new DOMException('Study page unmounted', 'AbortError'))
  window.removeEventListener('keydown', onShortcut)
  window.removeEventListener('beforeunload', onBeforeUnload)
  speech.cancel()
})
</script>

<template>
  <section
    data-testid="study-page"
    class="study-page"
    aria-labelledby="flashcard-title"
    :aria-busy="pageBusy || undefined"
  >
    <div class="study-page__status" data-testid="study-status" aria-live="polite" aria-atomic="true">
      <span>{{ speechStatus }}</span>
      <span v-if="nextDueCopy">
        Lần ôn tiếp theo:
        <time data-testid="next-due" :datetime="lastDueAt ?? undefined">{{ nextDueCopy }}</time>
      </span>
    </div>

    <SessionSummary
      v-if="summary"
      :completed-items="summary.completedItems"
      :duration-seconds="summary.durationSeconds"
      mode="flashcard"
    />

    <div v-else-if="loading" class="study-page__state" role="status">Đang chuẩn bị bộ flashcard…</div>

    <div v-else-if="loadError" class="study-page__state" role="alert">
      <p>{{ loadError }}</p>
      <HButton type="button" @click="initialize">Thử tải lại</HButton>
    </div>

    <div v-else-if="deckSnapshot && cards.length === 0" class="study-page__state">
      <h1 id="flashcard-title">{{ deckSnapshot.title }}</h1>
      <p>Bộ thẻ này chưa có thẻ để học.</p>
    </div>

    <template v-else-if="deckSnapshot && currentCard">
      <header class="study-page__header">
        <div>
          <p class="study-page__eyebrow">Flashcard · {{ deckSnapshot.title }}</p>
          <h1 id="flashcard-title">Học từng thẻ, nhớ thật lâu</h1>
        </div>
        <HButton
          type="button"
          variant="secondary"
          size="sm"
          data-testid="direction-toggle"
          :disabled="pending || Boolean(actionChoice)"
          @click="reverse = !reverse; revealed = false"
        >
          {{ reverse ? 'Hán tự → Nghĩa' : 'Nghĩa → Hán tự' }}
        </HButton>
      </header>

      <div class="study-page__progress">
        <span data-testid="progress-copy">Thẻ {{ cardIndex + 1 }} / {{ cards.length }}</span>
        <HProgress aria-label="Tiến độ flashcard" :value="study.completedItems" :max="cards.length">
          {{ study.completedItems }} trên {{ cards.length }} thẻ đã lưu
        </HProgress>
      </div>

      <StudyCard
        ref="cardView"
        :card="currentCard"
        :revealed="revealed"
        :reverse="reverse"
        :pending="pending"
        @flip="flip(false)"
        @speak="speak"
      />

      <RatingControls
        :revealed="revealed"
        :pending="pending"
        :disabled="Boolean(actionChoice) || displayCommitted"
        @rate="rate"
      />

      <div class="study-page__actions">
        <HButton
          v-if="revealed && !actionChoice && !displayCommitted"
          type="button"
          data-testid="next-card"
          :disabled="pending"
          @click="recordPlain"
        >
          {{ cardIndex === cards.length - 1 ? 'Hoàn thành' : 'Thẻ tiếp theo' }}
        </HButton>
        <HButton
          v-if="interactionError && actionChoice && !displayCommitted"
          type="button"
          data-testid="retry-action"
          :disabled="pending"
          @click="retryAction"
        >{{ retryCopy }}</HButton>
        <HButton
          v-if="completionError && displayCommitted"
          type="button"
          data-testid="retry-completion"
          :disabled="finishing"
          @click="retryCompletion"
        >Thử kết thúc phiên lại</HButton>
      </div>

      <p v-if="interactionError" class="study-page__alert" role="alert">{{ interactionError }}</p>
      <p v-if="completionError" class="study-page__alert" role="alert">{{ completionError }}</p>
      <p class="study-page__shortcuts">Phím tắt: <kbd>Space</kbd> lật · <kbd>R</kbd> nghe · <kbd>1–4</kbd> đánh giá</p>
    </template>
  </section>
</template>

<style scoped>
.study-page { width: min(100%, 58rem); margin: 0 auto; }
.study-page__status { display: grid; min-height: 1.5rem; gap: .25rem; color: var(--hz-olive-dark); text-align: center; }
.study-page__header { display: flex; align-items: start; justify-content: space-between; gap: 1rem; margin: 1rem 0 1.25rem; }
.study-page__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 700; letter-spacing: .1em; text-transform: uppercase; }
h1 { margin: 0; font-family: var(--hz-font-heading); font-size: clamp(1.8rem, 5vw, 2.8rem); line-height: 1.05; }
.study-page__progress { display: grid; grid-template-columns: auto minmax(8rem, 1fr); align-items: center; gap: 1rem; margin-bottom: 1rem; font-weight: 700; }
.study-page__actions { display: flex; justify-content: center; margin-top: 1rem; }
.study-page__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
.study-page__alert { border-left: 4px solid #a84c3c; border-radius: var(--hz-radius-sm); background: #fff1eb; padding: .8rem 1rem; }
.study-page__shortcuts { color: rgb(32 30 29 / 65%); font-size: .82rem; text-align: center; }
kbd { border: 1px solid rgb(32 30 29 / 18%); border-radius: .3rem; background: var(--hz-surface); padding: .08rem .32rem; }
@media (max-width: 620px) {
  .study-page__header { flex-direction: column; }
  .study-page__progress { grid-template-columns: 1fr; gap: .45rem; }
}
</style>
