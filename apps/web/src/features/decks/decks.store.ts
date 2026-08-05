import type { CardInput, DeckDetail, DeckInput, DeckVisibility, HskLevel } from '@hanzi/shared'
import { computed, ref, watch } from 'vue'
import { defineStore } from 'pinia'
import { decksApi, type ExploreFilters, type ExploreResult } from './decks.api'
import { useAuthStore } from '../auth/auth.store'

export type EditableCard = CardInput & { clientId: string }
export type DeckForm = { title: string; description: string; visibility: DeckVisibility; hskLevel: HskLevel | null; tags: string[]; cards: EditableCard[] }

let clientSequence = 0
export function newCard(): EditableCard { return { clientId: `card-${++clientSequence}`, hanzi: '', pinyin: '', meaningVi: '', exampleZh: '', examplePinyin: '', exampleVi: '' } }
export function emptyForm(): DeckForm { return { title: '', description: '', visibility: 'PRIVATE', hskLevel: null, tags: [], cards: [] } }
export function toForm(deck: DeckDetail): DeckForm { return { title: deck.title, description: deck.description, visibility: deck.visibility, hskLevel: deck.hskLevel, tags: [...deck.tags], cards: deck.cards.map((card) => ({ clientId: `saved-${card.id}`, hanzi: card.hanzi, pinyin: card.pinyin, meaningVi: card.meaningVi, exampleZh: card.exampleZh ?? '', examplePinyin: card.examplePinyin ?? '', exampleVi: card.exampleVi ?? '' })) } }
export function toInput(form: DeckForm): DeckInput { return { title: form.title.trim(), description: form.description.trim(), visibility: form.visibility, hskLevel: form.hskLevel, tags: [...new Set(form.tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))] } }
export function toCards(cards: EditableCard[]): CardInput[] { return cards.map(({ clientId: _clientId, ...card }) => ({ ...card, hanzi: card.hanzi.trim(), pinyin: card.pinyin.trim(), meaningVi: card.meaningVi.trim(), exampleZh: card.exampleZh?.trim() || undefined, examplePinyin: card.examplePinyin?.trim() || undefined, exampleVi: card.exampleVi?.trim() || undefined })) }
export function validCard(card: EditableCard): boolean { return Boolean(card.hanzi.trim() && card.pinyin.trim() && card.meaningVi.trim()) }

export const useDeckStore = defineStore('decks', () => {
  const owned = ref<DeckDetail[]>([])
  const current = ref<DeckDetail | null>(null)
  const explore = ref<ExploreResult | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const canPublish = computed(() => false)
  const auth = useAuthStore()
  const ownerId = ref(auth.user?.id ?? null)
  let operationGeneration = 0

  function reset(): void { operationGeneration += 1; loadGeneration += 1; searchGeneration += 1; owned.value = []; current.value = null; explore.value = null; loading.value = false; error.value = null; ownerId.value = auth.user?.id ?? null }
  watch(() => auth.user?.id ?? null, (id) => { if (id !== ownerId.value) reset() }, { flush: 'sync' })

  type Context = { generation: number; userId: string | null }
  function captureContext(): Context { return { generation: operationGeneration, userId: auth.user?.id ?? null } }
  function isActive(context: Context): boolean { return context.generation === operationGeneration && context.userId === (auth.user?.id ?? null) && context.userId === ownerId.value }
  async function privateOperation<T>(operation: () => Promise<T>, publish: (value: T) => void): Promise<T> {
    const context = captureContext(); const generation = ++operationGeneration
    const active = (): boolean => isActive({ ...context, generation })
    loading.value = true; error.value = null
    try { const value = await operation(); if (!active()) throw new DeckContextInvalidated(); publish(value); return value }
    catch (cause) { if (active()) error.value = cause instanceof Error ? cause.message : 'Đã xảy ra lỗi'; throw cause }
    finally { if (active()) loading.value = false }
  }
  async function loadOwned(): Promise<void> { await privateOperation(decksApi.listOwned, (decks) => { owned.value = decks }) }
  let loadGeneration = 0
  let searchGeneration = 0
  async function load(id: string): Promise<DeckDetail> { const generation = ++loadGeneration; return privateOperation(() => decksApi.get(id), (deck) => { if (generation === loadGeneration) current.value = deck }) }
  async function search(filters: ExploreFilters): Promise<void> {
    const generation = ++searchGeneration; const operation = ++operationGeneration; loading.value = true; error.value = null
    try { const result = await decksApi.explore(filters); if (generation === searchGeneration) explore.value = result }
    catch (cause) { if (generation === searchGeneration && operation === operationGeneration) { error.value = cause instanceof Error ? cause.message : 'Đã xảy ra lỗi'; throw cause } }
    finally { if (generation === searchGeneration && operation === operationGeneration) loading.value = false }
  }
  async function save(id: string | undefined, form: DeckForm, recoveryId?: string): Promise<DeckDetail> {
    const input = toInput(form)
    const cards = toCards(form.cards)
    return privateOperation(async () => {
      let createdId: string | undefined
      let saved = id ? await decksApi.update(id, { ...input, visibility: 'PRIVATE' }) : await decksApi.create({ ...input, visibility: 'PRIVATE' })
      if (!id) createdId = saved.id
      try {
        saved = await decksApi.replaceCards(saved.id, cards)
        if (input.visibility === 'PUBLIC') saved = await decksApi.update(saved.id, { visibility: 'PUBLIC' })
      } catch (cause) { if (createdId ?? recoveryId) throw new DeckSaveError(cause, createdId ?? recoveryId!); throw cause }
      return saved
    }, (saved) => {
      current.value = saved
      const index = owned.value.findIndex((deck) => deck.id === saved.id)
      if (index >= 0) owned.value.splice(index, 1, saved); else owned.value.unshift(saved)
    })
  }
  async function deleteDeck(id: string): Promise<void> { await privateOperation(() => decksApi.remove(id), () => { owned.value = owned.value.filter((deck) => deck.id !== id); if (current.value?.id === id) current.value = null }) }
  async function copy(id: string): Promise<DeckDetail> { return privateOperation(() => decksApi.copy(id), (copied) => { current.value = copied; owned.value.unshift(copied) }) }
  function clearCurrent(): void { current.value = null; error.value = null }
  return { owned, current, explore, loading, error, canPublish, loadOwned, load, search, save, deleteDeck, copy, clearCurrent, reset }
})

export class DeckSaveError extends Error {
  constructor(readonly cause: unknown, readonly createdId: string) { super('DECK_SAVE_PARTIAL') }
}

export class DeckContextInvalidated extends Error { constructor() { super('DECK_CONTEXT_INVALIDATED') } }
