import type { CardInput, DeckDetail, DeckInput, DeckVisibility, HskLevel } from '@hanzi/shared'
import { computed, ref, watch, type Ref } from 'vue'
import { defineStore } from 'pinia'
import { decksApi, type ExploreFilters, type ExploreResult } from './decks.api'
import { useAuthStore } from '../auth/auth.store'

export type EditableCard = CardInput & { clientId: string }
export type DeckForm = { title: string; description: string; visibility: DeckVisibility; hskLevel: HskLevel | null; tags: string[]; cards: EditableCard[] }

export class DeckSaveError extends Error {
  constructor(readonly cause: unknown, readonly createdId: string) { super('DECK_SAVE_PARTIAL') }
}

export class DeckContextInvalidated extends Error {
  constructor(readonly cause?: unknown, readonly recoveryId?: string) { super('DECK_CONTEXT_INVALIDATED') }
}

let clientSequence = 0
export function newCard(): EditableCard { return { clientId: `card-${++clientSequence}`, hanzi: '', pinyin: '', meaningVi: '', exampleZh: '', examplePinyin: '', exampleVi: '' } }
export function emptyForm(): DeckForm { return { title: '', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] } }
export function toForm(deck: DeckDetail): DeckForm { return { title: deck.title, description: deck.description, visibility: deck.visibility, hskLevel: deck.hskLevel, tags: [...deck.tags], cards: deck.cards.map((card) => ({ clientId: `saved-${card.id}`, hanzi: card.hanzi, pinyin: card.pinyin, meaningVi: card.meaningVi, exampleZh: card.exampleZh ?? '', examplePinyin: card.examplePinyin ?? '', exampleVi: card.exampleVi ?? '' })) } }
export function toInput(form: DeckForm): DeckInput { return { title: form.title.trim(), description: form.description.trim(), visibility: form.visibility, hskLevel: form.hskLevel, tags: [...new Set(form.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))] } }
export function toCards(cards: EditableCard[]): CardInput[] { return cards.map(({ clientId: _clientId, ...card }) => ({ ...card, hanzi: card.hanzi.trim(), pinyin: card.pinyin.trim(), meaningVi: card.meaningVi.trim(), exampleZh: card.exampleZh?.trim() || undefined, examplePinyin: card.examplePinyin?.trim() || undefined, exampleVi: card.exampleVi?.trim() || undefined })) }
export function validCard(card: EditableCard): boolean { return Boolean(card.hanzi.trim() && card.pinyin.trim() && card.meaningVi.trim()) }

type OperationChannel = 'owned' | 'detail' | 'explore' | 'editor' | 'copy' | 'delete'
type ChannelState = { loading: Ref<boolean>; error: Ref<string | null> }
type OperationContext = { channel: OperationChannel; token: number; userGeneration: number; userId: string | null; operationKey?: string }

function isAbortError(cause: unknown): boolean {
  return cause instanceof DOMException && cause.name === 'AbortError'
}

export const useDeckStore = defineStore('decks', () => {
  const owned = ref<DeckDetail[]>([])
  const current = ref<DeckDetail | null>(null)
  const explore = ref<ExploreResult | null>(null)
  const ownedLoading = ref(false); const ownedError = ref<string | null>(null)
  const detailLoading = ref(false); const detailError = ref<string | null>(null)
  const exploreLoading = ref(false); const exploreError = ref<string | null>(null)
  const editorLoading = ref(false); const editorError = ref<string | null>(null)
  const copyLoading = ref(false); const copyError = ref<string | null>(null)
  const deleteLoading = ref(false); const deleteError = ref<string | null>(null)
  const loading = computed(() => ownedLoading.value || detailLoading.value || exploreLoading.value || editorLoading.value || copyLoading.value || deleteLoading.value)
  const error = computed(() => ownedError.value ?? detailError.value ?? exploreError.value ?? editorError.value ?? copyError.value ?? deleteError.value)
  const canPublish = computed(() => false)
  const auth = useAuthStore()
  const ownerId = ref(auth.user?.id ?? null)
  let userGeneration = 0
  const editorMutationTails = new Map<string, Promise<void>>()
  const activeEditorTokens = new Map<string, number>()
  const channelTokens: Record<OperationChannel, number> = { owned: 0, detail: 0, explore: 0, editor: 0, copy: 0, delete: 0 }
  const activeTokens: Record<OperationChannel, Set<number>> = { owned: new Set(), detail: new Set(), explore: new Set(), editor: new Set(), copy: new Set(), delete: new Set() }
  const channelStates: Record<OperationChannel, ChannelState> = {
    owned: { loading: ownedLoading, error: ownedError },
    detail: { loading: detailLoading, error: detailError },
    explore: { loading: exploreLoading, error: exploreError },
    editor: { loading: editorLoading, error: editorError },
    copy: { loading: copyLoading, error: copyError },
    delete: { loading: deleteLoading, error: deleteError },
  }

  function reset(): void {
    userGeneration += 1
    owned.value = []; current.value = null; explore.value = null
    activeEditorTokens.clear()
    for (const channel of Object.keys(channelStates) as OperationChannel[]) { activeTokens[channel].clear(); channelStates[channel].loading.value = false; channelStates[channel].error.value = null }
    ownerId.value = auth.user?.id ?? null
  }
  watch(() => auth.user?.id ?? null, (id) => { if (id !== ownerId.value) reset() }, { flush: 'sync' })

  function begin(channel: OperationChannel, operationKey?: string): OperationContext {
    const state = channelStates[channel]
    const context: OperationContext = { channel, token: ++channelTokens[channel], userGeneration, userId: auth.user?.id ?? null, operationKey }
    if (channel === 'editor') {
      const key = operationKey ?? `${context.userId ?? 'anonymous'}:new:default`
      context.operationKey = key
      const previous = activeEditorTokens.get(key)
      if (previous !== undefined) activeTokens.editor.delete(previous)
      activeEditorTokens.set(key, context.token)
    } else if (channel !== 'copy' && channel !== 'delete') activeTokens[channel].clear()
    activeTokens[channel].add(context.token)
    state.loading.value = true
    state.error.value = null
    return context
  }

  function isActive(context: OperationContext): boolean {
    return activeTokens[context.channel].has(context.token)
      && (context.channel !== 'editor' || (context.operationKey !== undefined && activeEditorTokens.get(context.operationKey) === context.token))
      && context.userGeneration === userGeneration
      && context.userId === (auth.user?.id ?? null)
      && context.userId === ownerId.value
  }

  function assertActive(context: OperationContext, signal?: AbortSignal): void {
    if (!isActive(context) || signal?.aborted) throw new DeckContextInvalidated(signal?.reason)
  }

  async function runOperation<T>(
    channel: OperationChannel,
    signal: AbortSignal | undefined,
    operation: (assertCurrent: () => void, rekey: (operationKey: string) => void) => Promise<T>,
    publish: (value: T) => void,
    operationKey?: string,
  ): Promise<T> {
    const context = begin(channel, operationKey)
    const assertCurrent = (): void => assertActive(context, signal)
    const rekey = (nextKey: string): void => {
      if (context.channel !== 'editor' || context.operationKey === nextKey || !isActive(context)) return
      if (activeEditorTokens.get(context.operationKey!) === context.token) activeEditorTokens.delete(context.operationKey!)
      const previous = activeEditorTokens.get(nextKey)
      if (previous !== undefined) activeTokens.editor.delete(previous)
      context.operationKey = nextKey
      activeEditorTokens.set(nextKey, context.token)
    }
    try {
      const value = await operation(assertCurrent, rekey)
      assertCurrent()
      publish(value)
      return value
    } catch (cause) {
      if (!isActive(context) || signal?.aborted || cause instanceof DeckContextInvalidated || isAbortError(cause)) {
        throw cause instanceof DeckContextInvalidated ? cause : new DeckContextInvalidated(signal?.reason ?? cause)
      }
      channelStates[channel].error.value = cause instanceof Error ? cause.message : 'Đã xảy ra lỗi'
      throw cause
    } finally {
      if (context.userGeneration === userGeneration && context.userId === (auth.user?.id ?? null) && context.userId === ownerId.value) {
        activeTokens[channel].delete(context.token)
        if (channel === 'editor' && context.operationKey && activeEditorTokens.get(context.operationKey) === context.token) activeEditorTokens.delete(context.operationKey)
        channelStates[channel].loading.value = activeTokens[channel].size > 0
      }
    }
  }

  async function loadOwned(signal?: AbortSignal): Promise<void> {
    await runOperation('owned', signal, async (assertCurrent) => {
      const decks = await decksApi.listOwned(signal); assertCurrent(); return decks
    }, (decks) => { owned.value = decks })
  }

  async function load(id: string, signal?: AbortSignal): Promise<DeckDetail> {
    return runOperation('detail', signal, async (assertCurrent) => {
      const deck = await decksApi.get(id, signal); assertCurrent(); return deck
    }, (deck) => { current.value = deck })
  }

  async function search(filters: ExploreFilters, signal?: AbortSignal): Promise<void> {
    await runOperation('explore', signal, async (assertCurrent) => {
      const result = await decksApi.explore(filters, signal); assertCurrent(); return result
    }, (result) => { explore.value = result })
  }

  async function serializeEditorMutation<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const previous = editorMutationTails.get(id)
    let release!: () => void
    const turn = new Promise<void>((resolve) => { release = resolve })
    const tail = (previous?.catch(() => undefined) ?? Promise.resolve()).then(() => turn)
    editorMutationTails.set(id, tail)
    if (previous) await previous.catch(() => undefined)
    try { return await operation() }
    finally { release(); if (editorMutationTails.get(id) === tail) editorMutationTails.delete(id) }
  }

  async function save(id: string | undefined, form: DeckForm, recoveryId?: string, signal?: AbortSignal, onCreated?: (id: string) => void | Promise<void>, editorContextKey?: string): Promise<DeckDetail> {
    const input = toInput(form)
    const cards = toCards(form.cards)
    const userKey = auth.user?.id ?? 'anonymous'
    const deckOperationKey = (deckId: string): string => `${userKey}:deck:${deckId}`
    const initialOperationKey = id ? deckOperationKey(id) : `${userKey}:new:${editorContextKey ?? 'default'}`
    return runOperation('editor', signal, async (assertCurrent, rekey) => {
      let createdId: string | undefined
      try {
        let saved: DeckDetail
        if (id) {
          return await serializeEditorMutation(id, async () => {
            assertCurrent()
            let updated = await decksApi.update(id, { ...input, visibility: 'PRIVATE' }, signal)
            assertCurrent()
            updated = await decksApi.replaceCards(id, cards, signal)
            assertCurrent()
            if (input.visibility === 'PUBLIC') {
              updated = await decksApi.update(id, { visibility: 'PUBLIC' }, signal)
              assertCurrent()
            }
            return updated
          })
        }
        saved = await decksApi.create({ ...input, visibility: 'PRIVATE' }, signal)
        createdId = saved.id
        rekey(deckOperationKey(saved.id))
        saved = await serializeEditorMutation(saved.id, async () => {
          await onCreated?.(saved.id)
          assertCurrent()
          let updated = await decksApi.replaceCards(saved.id, cards, signal)
          assertCurrent()
          if (input.visibility === 'PUBLIC') {
            updated = await decksApi.update(saved.id, { visibility: 'PUBLIC' }, signal)
            assertCurrent()
          }
          return updated
        })
        return saved
      } catch (cause) {
        const pendingId = createdId ?? recoveryId
        if (cause instanceof DeckContextInvalidated || signal?.aborted || isAbortError(cause)) {
          throw new DeckContextInvalidated(cause instanceof DeckContextInvalidated ? cause.cause : signal?.reason ?? cause, pendingId)
        }
        if (pendingId) throw new DeckSaveError(cause, pendingId)
        throw cause
      }
    }, (saved) => {
      current.value = saved
      const index = owned.value.findIndex((deck) => deck.id === saved.id)
      if (index >= 0) owned.value.splice(index, 1, saved); else owned.value.unshift(saved)
    }, initialOperationKey)
  }

  async function deleteDeck(id: string, signal?: AbortSignal): Promise<void> {
    await runOperation('delete', signal, async (assertCurrent) => {
      await decksApi.remove(id, signal); assertCurrent()
    }, () => { owned.value = owned.value.filter((deck) => deck.id !== id); if (current.value?.id === id) current.value = null })
  }

  async function copy(id: string, signal?: AbortSignal): Promise<DeckDetail> {
    return runOperation('copy', signal, async (assertCurrent) => {
      const copied = await decksApi.copy(id, signal); assertCurrent(); return copied
    }, (copied) => { current.value = copied; owned.value.unshift(copied) })
  }

  function clearCurrent(): void { current.value = null; detailError.value = null }

  return {
    owned, current, explore, loading, error, canPublish,
    ownedLoading, ownedError, detailLoading, detailError, exploreLoading, exploreError,
    editorLoading, editorError, copyLoading, copyError, deleteLoading, deleteError,
    loadOwned, load, search, save, deleteDeck, copy, clearCurrent, reset,
  }
})
