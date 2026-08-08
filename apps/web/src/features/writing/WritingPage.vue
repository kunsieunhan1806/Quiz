<script setup lang="ts">
import type { DeckDetail, RecordWritingAttemptInput, StudySessionDto } from '@hanzi/shared'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute } from 'vue-router'
import HProgress from '../../components/ui/HProgress.vue'
import HButton from '../../components/ui/HButton.vue'
import { useAuthStore } from '../auth/auth.store'
import { DeckContextInvalidated, useDeckStore } from '../decks/decks.store'
import { isInteractiveTarget } from '../study/shortcuts'
import { StudyContextInvalidated, useStudyStore } from '../study/study.store'
import { extractCjkCharacters } from './characters'
import WritingCanvas from './components/WritingCanvas.vue'
import WritingSessionSummary from './components/WritingSessionSummary.vue'
import WritingToolbar from './components/WritingToolbar.vue'
import type { WritingDataUnavailable, WritingQuizResult } from './writer.adapter'

type WritingQueueEntry = {
  character: string
  card: DeckDetail['cards'][number]
}

type WritingCanvasExposed = {
  cancelActiveStroke(): void
  restart(): void
  retry(): void
  showHint(): Promise<void>
}

const route = useRoute()
const auth = useAuthStore()
const decks = useDeckStore()
const study = useStudyStore()
const deckId = computed(() => String(route.params.deckId ?? ''))
const requestedCharacter = computed(() => {
  const value = route.query.character
  return typeof value === 'string' && Array.from(value).length === 1 && /\p{Script=Han}/u.test(value) ? value : null
})
const deckSnapshot = ref<DeckDetail | null>(null)
const queue = ref<WritingQueueEntry[]>([])
const currentIndex = ref(0)
const sessionId = ref<string | null>(null)
const loading = ref(true)
const loadError = ref<string | null>(null)
const noCjk = ref(false)
const canvasView = ref<WritingCanvasExposed | null>(null)
const gestureActive = ref(false)
const unavailable = ref(false)
const pending = ref(false)
const finishing = ref(false)
const committed = ref(false)
const attemptInput = ref<RecordWritingAttemptInput | null>(null)
const interactionError = ref<string | null>(null)
const completionError = ref<string | null>(null)
const liveMessage = ref('')
const summary = ref<StudySessionDto | null>(null)
const unavailableSkips = ref(0)
const allUnavailable = ref(false)

let alive = true
let generation = 0
let controller: AbortController | null = null
let pendingTask: Promise<void> | null = null
let startingSession: Promise<StudySessionDto> | null = null
let teardownRequested = false

const currentEntry = computed(() => queue.value[currentIndex.value] ?? null)
const processedItems = computed(() => currentIndex.value + (committed.value ? 1 : 0))

function createQueue(deck: DeckDetail, requested: string | null): WritingQueueEntry[] {
  const seen = new Set<string>()
  const entries: WritingQueueEntry[] = []
  for (const card of deck.cards) {
    for (const character of extractCjkCharacters(card.hanzi)) {
      if (seen.has(character)) continue
      seen.add(character)
      entries.push({ character, card })
    }
  }
  return requested ? entries.filter((entry) => entry.character === requested) : entries
}

function isCurrent(expectedGeneration: number, expectedDeckId: string): boolean {
  return alive && !teardownRequested && generation === expectedGeneration && deckId.value === expectedDeckId
}

async function initialize(): Promise<void> {
  const expectedGeneration = ++generation
  const expectedDeckId = deckId.value
  const expectedCharacter = requestedCharacter.value
  controller?.abort(new DOMException('Writing route changed', 'AbortError'))
  controller = new AbortController()
  deckSnapshot.value = null
  queue.value = []
  currentIndex.value = 0
  sessionId.value = null
  loading.value = true
  loadError.value = null
  noCjk.value = false
  unavailable.value = false
  pending.value = false
  finishing.value = false
  committed.value = false
  attemptInput.value = null
  interactionError.value = null
  completionError.value = null
  liveMessage.value = ''
  summary.value = null
  unavailableSkips.value = 0
  allUnavailable.value = false

  try {
    const loadedDeck = await decks.load(expectedDeckId, controller.signal)
    if (!isCurrent(expectedGeneration, expectedDeckId)) return
    const nextQueue = createQueue(loadedDeck, expectedCharacter)
    deckSnapshot.value = loadedDeck
    queue.value = nextQueue
    if (nextQueue.length === 0) {
      noCjk.value = true
      return
    }

    const startRequest = study.startSession(
      { mode: 'WRITING', deckId: expectedDeckId },
      undefined,
      () => isCurrent(expectedGeneration, expectedDeckId),
    )
    startingSession = startRequest
    let started: StudySessionDto
    try {
      started = await startRequest
    } finally {
      if (startingSession === startRequest) startingSession = null
    }
    if (!isCurrent(expectedGeneration, expectedDeckId)) return
    sessionId.value = started.id
  } catch (cause) {
    if (
      !isCurrent(expectedGeneration, expectedDeckId)
      || controller.signal.aborted
      || cause instanceof DeckContextInvalidated
      || cause instanceof StudyContextInvalidated
    ) return
    loadError.value = 'Không thể bắt đầu phiên luyện viết. Vui lòng thử lại.'
  } finally {
    if (isCurrent(expectedGeneration, expectedDeckId)) loading.value = false
  }
}

function hint(): void {
  if (pending.value || committed.value || unavailable.value || attemptInput.value) return
  if (gestureActive.value) canvasView.value?.cancelActiveStroke()
  void canvasView.value?.showHint()
}

function restart(): void {
  if (pending.value || committed.value || unavailable.value || attemptInput.value) return
  canvasView.value?.restart()
}

function isSessionCurrent(
  expectedGeneration: number,
  expectedDeckId: string,
  expectedSessionId: string,
  expectedIndex: number,
  expectedCharacter: string,
): boolean {
  return isCurrent(expectedGeneration, expectedDeckId)
    && sessionId.value === expectedSessionId
    && study.activeSession?.id === expectedSessionId
    && currentIndex.value === expectedIndex
    && currentEntry.value?.character === expectedCharacter
}

function resetItem(): void {
  unavailable.value = false
  pending.value = false
  committed.value = false
  attemptInput.value = null
  interactionError.value = null
  completionError.value = null
  liveMessage.value = ''
  gestureActive.value = false
}

async function persistAttempt(input: RecordWritingAttemptInput): Promise<void> {
  const expectedGeneration = generation
  const expectedDeckId = deckId.value
  const expectedSessionId = sessionId.value
  const expectedIndex = currentIndex.value
  const expectedCharacter = currentEntry.value?.character
  if (
    !expectedSessionId
    || !expectedCharacter
    || pending.value
    || committed.value
    || !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId, expectedIndex, expectedCharacter)
  ) return

  pending.value = true
  interactionError.value = null
  const task = (async () => {
    try {
      await study.recordWritingAttempt(input, controller?.signal)
      if (!isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId, expectedIndex, expectedCharacter)) return
      committed.value = true
      if (!input.completed) unavailableSkips.value += 1
      liveMessage.value = input.completed
        ? `Đã lưu kết quả chữ ${expectedCharacter}. Nhấn Enter để tiếp tục.`
        : `Đã bỏ qua chữ ${expectedCharacter}. Nhấn Enter để tiếp tục.`
    } catch (cause) {
      if (
        !isSessionCurrent(expectedGeneration, expectedDeckId, expectedSessionId, expectedIndex, expectedCharacter)
        || cause instanceof StudyContextInvalidated
        || controller?.signal.aborted
      ) return
      interactionError.value = 'Không thể lưu tiến độ. Kết quả được giữ nguyên để thử lưu lại an toàn.'
    } finally {
      if (isCurrent(expectedGeneration, expectedDeckId)) pending.value = false
    }
  })()
  pendingTask = task
  await task
  if (pendingTask === task) pendingTask = null
}

function onComplete(result: WritingQuizResult): void {
  const entry = currentEntry.value
  const activeSessionId = sessionId.value
  if (
    !entry
    || !activeSessionId
    || result.character !== entry.character
    || attemptInput.value
    || pending.value
    || committed.value
  ) return
  unavailable.value = false
  attemptInput.value = {
    sessionId: activeSessionId,
    deckId: deckId.value,
    cardId: entry.card.id,
    character: entry.character,
    strokeCount: result.strokeCount,
    mistakes: result.mistakes,
    hints: result.hints,
    completed: true,
  }
  void persistAttempt(attemptInput.value)
}

function onUnavailable(error: WritingDataUnavailable): void {
  if (error.character !== currentEntry.value?.character || attemptInput.value || committed.value) return
  unavailable.value = true
  liveMessage.value = `Không có dữ liệu nét cho chữ ${error.character}. Bạn có thể thử tải lại hoặc bỏ qua.`
}

function retryUnavailable(): void {
  if (!unavailable.value || pending.value || committed.value || attemptInput.value) return
  unavailable.value = false
  liveMessage.value = `Đang thử tải lại dữ liệu nét cho chữ ${currentEntry.value?.character ?? ''}.`
  canvasView.value?.retry()
}

function skipUnavailable(): void {
  const entry = currentEntry.value
  const activeSessionId = sessionId.value
  if (!unavailable.value || !entry || !activeSessionId || attemptInput.value || pending.value || committed.value) return
  attemptInput.value = {
    sessionId: activeSessionId,
    deckId: deckId.value,
    cardId: entry.card.id,
    character: entry.character,
    strokeCount: 0,
    mistakes: 0,
    hints: 0,
    completed: false,
  }
  void persistAttempt(attemptInput.value)
}

function retryAttempt(): void {
  if (attemptInput.value && interactionError.value && !committed.value) void persistAttempt(attemptInput.value)
}

async function finishSession(): Promise<void> {
  const expectedGeneration = generation
  const expectedDeckId = deckId.value
  const expectedSessionId = sessionId.value
  if (!expectedSessionId || summary.value || finishing.value) return
  finishing.value = true
  completionError.value = null
  try {
    const result = await study.completeSession(controller?.signal)
    if (!isCurrent(expectedGeneration, expectedDeckId) || sessionId.value !== expectedSessionId) return
    allUnavailable.value = unavailableSkips.value === queue.value.length
    summary.value = result
  } catch (cause) {
    if (!isCurrent(expectedGeneration, expectedDeckId) || cause instanceof StudyContextInvalidated || controller?.signal.aborted) return
    completionError.value = 'Tiến độ đã lưu nhưng chưa thể kết thúc phiên luyện viết.'
  } finally {
    if (isCurrent(expectedGeneration, expectedDeckId)) finishing.value = false
  }
}

function next(): void {
  if (!committed.value || pending.value || finishing.value) return
  if (currentIndex.value >= queue.value.length - 1) {
    void finishSession()
    return
  }
  currentIndex.value += 1
  resetItem()
}

function retryCompletion(): void {
  void finishSession()
}

function onShortcut(event: KeyboardEvent): void {
  if (
    !currentEntry.value
    || !sessionId.value
    || summary.value
    || event.defaultPrevented
    || event.isComposing
    || event.repeat
    || event.altKey
    || event.ctrlKey
    || event.metaKey
    || event.shiftKey
    || isInteractiveTarget(event.target)
  ) return
  const key = event.key.toLowerCase()
  if (key === 'h') {
    event.preventDefault()
    hint()
  } else if (key === 'r') {
    event.preventDefault()
    restart()
  } else if (key === 'enter' && committed.value && !pending.value) {
    event.preventDefault()
    next()
  }
}

function onBeforeUnload(): void {
  teardownRequested = true
  study.completeSessionOnUnload()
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

watch([deckId, requestedCharacter], () => { void initialize() }, { immediate: true })

watch(() => auth.user?.id ?? null, (userId) => {
  if (!alive) return
  generation += 1
  controller?.abort(new DOMException('Writing user changed', 'AbortError'))
  controller = null
  startingSession = null
  pendingTask = null
  deckSnapshot.value = null
  queue.value = []
  currentIndex.value = 0
  sessionId.value = null
  noCjk.value = false
  loading.value = false
  finishing.value = false
  committed.value = false
  unavailable.value = false
  attemptInput.value = null
  interactionError.value = null
  completionError.value = null
  liveMessage.value = ''
  summary.value = null
  unavailableSkips.value = 0
  allUnavailable.value = false
  gestureActive.value = false
  if (userId) void initialize()
}, { flush: 'sync' })

onBeforeUnmount(() => {
  teardownRequested = true
  alive = false
  generation += 1
  study.completeSessionOnUnload()
  controller?.abort(new DOMException('Writing page unmounted', 'AbortError'))
  window.removeEventListener('keydown', onShortcut)
  window.removeEventListener('beforeunload', onBeforeUnload)
})
</script>

<template>
  <section data-testid="writing-page" class="writing-page" aria-label="Luyện viết chữ Hán" :aria-busy="loading || undefined">
    <div class="writing-page__live" aria-live="polite" aria-atomic="true">{{ liveMessage }}</div>

    <WritingSessionSummary
      v-if="summary"
      :all-unavailable="allUnavailable"
      :completed-items="summary.completedItems"
      :duration-seconds="summary.durationSeconds"
    />

    <div v-else-if="loading" class="writing-page__state" role="status">Đang chuẩn bị phiên luyện viết…</div>

    <div v-else-if="loadError" class="writing-page__state" role="alert">
      <p>{{ loadError }}</p>
    </div>

    <div v-else-if="noCjk" data-testid="writing-no-cjk" class="writing-page__state">
      <h1 id="writing-title">Chưa có chữ Hán để luyện</h1>
      <p>Bộ thẻ này chưa có chữ Hán để luyện viết.</p>
    </div>

    <template v-else-if="currentEntry && sessionId">
      <header class="writing-page__header">
        <p class="writing-page__eyebrow">Luyện từng nét</p>
        <h1 id="writing-title">Luyện viết chữ Hán</h1>
        <p>{{ deckSnapshot?.title }}</p>
      </header>

      <div class="writing-page__progress">
        <span data-testid="writing-progress-copy">Chữ {{ currentIndex + 1 }} / {{ queue.length }}</span>
        <HProgress aria-label="Tiến độ luyện viết" :value="processedItems" :max="Math.max(queue.length, 1)">
          {{ processedItems }} trên {{ queue.length }} chữ đã xử lý
        </HProgress>
      </div>

      <article class="writing-page__practice">
        <div class="writing-page__context">
          <strong data-testid="writing-character">{{ currentEntry.character }}</strong>
          <span data-testid="writing-pinyin">{{ currentEntry.card.pinyin }}</span>
          <span data-testid="writing-meaning">{{ currentEntry.card.meaningVi }}</span>
        </div>
        <WritingCanvas
          ref="canvasView"
          :character="currentEntry.character"
          @complete="onComplete"
          @gesture-state="gestureActive = $event"
          @unavailable="onUnavailable"
        />
        <p v-if="unavailable" data-testid="writing-unavailable" class="writing-page__notice">
          Không có dữ liệu nét cho chữ {{ currentEntry.character }}.
        </p>
        <WritingToolbar
          :committed="committed"
          :disabled="pending || finishing"
          :final="currentIndex === queue.length - 1"
          :latched="Boolean(attemptInput)"
          :unavailable="unavailable"
          @hint="hint"
          @next="next"
          @restart="restart"
          @retry="retryUnavailable"
          @skip="skipUnavailable"
        />
        <HButton
          v-if="interactionError && attemptInput && !committed"
          data-testid="writing-retry-attempt"
          type="button"
          :disabled="pending"
          @click="retryAttempt"
        >Thử lưu lại</HButton>
        <p v-if="interactionError" class="writing-page__alert" role="alert">{{ interactionError }}</p>
        <div v-if="completionError" class="writing-page__alert" role="alert">
          <p>{{ completionError }}</p>
          <HButton data-testid="writing-retry-completion" type="button" :disabled="finishing" @click="retryCompletion">
            Thử kết thúc phiên lại
          </HButton>
        </div>
      </article>
    </template>
  </section>
</template>

<style scoped>
.writing-page { width: min(100%, 58rem); margin: 0 auto; }
.writing-page__live { min-height: 1.4rem; color: var(--hz-olive-dark); text-align: center; }
.writing-page__header { margin: 1rem 0; text-align: center; }
.writing-page__eyebrow { margin: 0 0 .35rem; color: var(--hz-clay-dark); font-size: .78rem; font-weight: 800; letter-spacing: .1em; text-transform: uppercase; }
h1 { margin: 0; font-family: var(--hz-font-heading); }
.writing-page__progress { display: grid; grid-template-columns: auto minmax(8rem, 1fr); align-items: center; gap: 1rem; margin-bottom: 1rem; font-weight: 700; }
.writing-page__practice { display: grid; gap: 1rem; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: clamp(1rem, 3vw, 2rem); }
.writing-page__context { display: grid; justify-items: center; gap: .25rem; }
.writing-page__context strong { color: var(--hz-clay-dark); font-family: var(--hz-font-heading); font-size: clamp(3rem, 10vw, 5rem); line-height: 1; }
.writing-page__context span:last-child { color: var(--hz-olive-dark); }
.writing-page__state { max-width: 40rem; margin: 4rem auto; border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
.writing-page__notice { border-left: 4px solid var(--hz-clay); background: rgb(140 73 26 / 10%); padding: .8rem 1rem; }
.writing-page__alert { border-left: 4px solid #a84c3c; background: #fff1eb; padding: .8rem 1rem; }
@media (max-width: 620px) { .writing-page__progress { grid-template-columns: 1fr; gap: .45rem; } }
</style>
