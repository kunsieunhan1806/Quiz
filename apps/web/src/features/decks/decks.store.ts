import type { CardInput, DeckDetail, DeckInput, DeckVisibility, HskLevel } from '@hanzi/shared'
import { computed, ref } from 'vue'
import { defineStore } from 'pinia'
import { decksApi, type ExploreFilters, type ExploreResult } from './decks.api'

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
  const pendingDeckId = ref<string | undefined>()
  const loading = ref(false)
  const error = ref<string | null>(null)
  const canPublish = computed(() => false)

  async function run<T>(operation: () => Promise<T>): Promise<T> {
    loading.value = true; error.value = null
    try { return await operation() } catch (cause) { error.value = cause instanceof Error ? cause.message : 'Đã xảy ra lỗi'; throw cause } finally { loading.value = false }
  }
  async function loadOwned(): Promise<void> { owned.value = await run(decksApi.listOwned) }
  let loadGeneration = 0
  let searchGeneration = 0
  async function load(id: string): Promise<DeckDetail> { const generation = ++loadGeneration; const deck = await run(() => decksApi.get(id)); if (generation === loadGeneration) current.value = deck; return deck }
  async function search(filters: ExploreFilters): Promise<void> {
    const generation = ++searchGeneration; loading.value = true; error.value = null
    try { const result = await decksApi.explore(filters); if (generation === searchGeneration) explore.value = result }
    catch (cause) { if (generation === searchGeneration) { error.value = cause instanceof Error ? cause.message : 'Đã xảy ra lỗi'; throw cause } }
    finally { if (generation === searchGeneration) loading.value = false }
  }
  async function save(id: string | undefined, form: DeckForm): Promise<DeckDetail> {
    const input = toInput(form)
    const cards = toCards(form.cards)
    return run(async () => {
      const targetId = id ?? pendingDeckId.value
      let saved = targetId ? await decksApi.update(targetId, { ...input, visibility: 'PRIVATE' }) : await decksApi.create({ ...input, visibility: 'PRIVATE' })
      pendingDeckId.value = saved.id
      saved = await decksApi.replaceCards(saved.id, cards)
      if (input.visibility === 'PUBLIC') saved = await decksApi.update(saved.id, { visibility: 'PUBLIC' })
      current.value = saved
      const index = owned.value.findIndex((deck) => deck.id === saved.id)
      if (index >= 0) owned.value.splice(index, 1, saved); else owned.value.unshift(saved)
      pendingDeckId.value = undefined
      return saved
    })
  }
  async function deleteDeck(id: string): Promise<void> { await run(() => decksApi.remove(id)); owned.value = owned.value.filter((deck) => deck.id !== id); if (current.value?.id === id) current.value = null }
  async function copy(id: string): Promise<DeckDetail> { const copied = await run(() => decksApi.copy(id)); current.value = copied; owned.value.unshift(copied); return copied }
  function clearCurrent(): void { current.value = null; error.value = null }
  return { owned, current, explore, pendingDeckId, loading, error, canPublish, loadOwned, load, search, save, deleteDeck, copy, clearCurrent }
})
