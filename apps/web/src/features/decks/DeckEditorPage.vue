<script setup lang="ts">
import type { DeckVisibility, HskLevel } from '@hanzi/shared'
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import CardEditorRow from './components/CardEditorRow.vue'
import { DeckContextInvalidated, DeckSaveError, emptyForm, newCard, toForm, validCard, type DeckForm, useDeckStore } from './decks.store'
import { useAuthStore } from '../auth/auth.store'
import { DeckApiError } from './decks.api'

const route = useRoute(); const router = useRouter(); const store = useDeckStore(); const auth = useAuthStore()
const deckId = computed(() => typeof route.params.deckId === 'string' ? route.params.deckId : undefined)
const form = reactive<DeckForm>(emptyForm())
const baseline = ref(JSON.stringify(form)); const saving = ref(false); const ready = ref(false); const error = ref<string | null>(null)
const loadFailed = ref(false)
const recoveryId = ref<string | undefined>()
let draftTimer: ReturnType<typeof setTimeout> | undefined
let editorGeneration = 0
let loadController: AbortController | undefined
let saveController: AbortController | undefined
let saveDraftContext: { key: string; intent: string } | undefined
const draftKey = computed(() => `hanzi:draft:${auth.user?.id ?? 'anonymous'}:${deckId.value ?? 'new'}`)
const draftIntent = computed(() => deckId.value ?? 'new')
const validCards = computed(() => form.cards.filter(validCard).length)
const publishBlocked = computed(() => validCards.value < 2)

function snapshot(): string { return JSON.stringify({ title: form.title, description: form.description, visibility: form.visibility, hskLevel: form.hskLevel, tags: form.tags, cards: form.cards.map(({ clientId: _clientId, ...card }) => card) }) }
function setForm(next: DeckForm): void { Object.assign(form, { ...next, tags: [...next.tags], cards: next.cards.map((card) => ({ ...card })) }) }
function serializeDraft(value: DeckForm, intent: string, recovered?: string): string { return JSON.stringify({ form: { ...value, cards: value.cards.map(({ clientId: _clientId, ...card }) => card) }, intent, recoveryId: intent === 'new' ? recovered : undefined }) }
function draftValue(): string { return serializeDraft(form, draftIntent.value, recoveryId.value) }
function persistActiveSaveDraft(): void { if (saveDraftContext) { clearTimeout(draftTimer); localStorage.setItem(saveDraftContext.key, serializeDraft(form, saveDraftContext.intent, recoveryId.value)) } }
function restoreDraft(): void { try { const raw = localStorage.getItem(draftKey.value); if (raw) { const draft = JSON.parse(raw) as { form?: Partial<DeckForm>; intent?: string; recoveryId?: string } & Partial<DeckForm>; if (draft.intent && draft.intent !== draftIntent.value) { localStorage.removeItem(draftKey.value); return } const saved = draft.form ?? draft; recoveryId.value = draftIntent.value === 'new' ? draft.recoveryId : undefined; setForm({ ...emptyForm(), ...saved, cards: (saved.cards ?? []).map((card) => ({ ...newCard(), ...card })) }) } } catch { localStorage.removeItem(draftKey.value) } }
function queueDraft(): void {
  if (!ready.value) return
  clearTimeout(draftTimer)
  const key = draftKey.value; const generation = editorGeneration; const userId = auth.user?.id ?? null; const value = draftValue()
  draftTimer = setTimeout(() => { if (generation === editorGeneration && userId === (auth.user?.id ?? null) && key === draftKey.value) localStorage.setItem(key, value) }, 500)
}
function addCard(): void { if (form.cards.length < 500) form.cards.push(newCard()) }
function removeCard(index: number): void { form.cards.splice(index, 1) }
function move(index: number, delta: number): void { const target = index + delta; if (target < 0 || target >= form.cards.length) return; const [card] = form.cards.splice(index, 1); form.cards.splice(target, 0, card) }
function selectVisibility(value: DeckVisibility): void { if (value === 'PUBLIC' && publishBlocked.value) return; form.visibility = value }
function validationMessage(): string | null { if (!form.title.trim()) return 'Vui lòng nhập tên bộ thẻ.'; if (form.cards.some((card) => !validCard(card))) return 'Mỗi thẻ cần có Hán tự, Pinyin và nghĩa tiếng Việt.'; if (form.visibility === 'PUBLIC' && publishBlocked.value) return 'Cần ít nhất hai thẻ hợp lệ để công khai bộ thẻ.'; return null }
function apiMessage(cause: unknown): string { return cause instanceof DeckApiError ? cause.message : 'Không thể lưu bộ thẻ. Vui lòng thử lại.' }

async function save(): Promise<void> {
  if (!ready.value || loadFailed.value) return
  error.value = validationMessage(); if (error.value || saving.value) return
  const generation = editorGeneration; const userId = auth.user?.id ?? null; const key = draftKey.value; const intent = draftIntent.value
  const submittedSnapshot = snapshot(); const submittedForm = JSON.parse(JSON.stringify(form)) as DeckForm
  saveDraftContext = { key, intent }
  const controller = new AbortController(); saveController?.abort(); saveController = controller
  saving.value = true
  const active = (): boolean => saveController === controller && !controller.signal.aborted && generation === editorGeneration && userId === (auth.user?.id ?? null) && key === draftKey.value && intent === draftIntent.value
  try {
    const saved = await store.save(deckId.value ?? recoveryId.value, submittedForm, deckId.value ? undefined : recoveryId.value, controller.signal)
    if (!active()) return
    baseline.value = submittedSnapshot
    if (snapshot() !== submittedSnapshot) {
      recoveryId.value = intent === 'new' ? saved.id : undefined
      clearTimeout(draftTimer)
      localStorage.setItem(key, draftValue())
      return
    }
    recoveryId.value = intent === 'new' ? saved.id : undefined
    clearTimeout(draftTimer)
    await router.replace({ name: 'deck-detail', params: { deckId: saved.id } })
    if (router.currentRoute.value.name === 'deck-detail' && router.currentRoute.value.params.deckId === saved.id) {
      localStorage.removeItem(key)
      recoveryId.value = undefined
    } else {
      localStorage.setItem(key, draftValue())
    }
  }
  catch (cause) {
    if (!active()) {
      const recovered = cause instanceof DeckSaveError ? cause.createdId : cause instanceof DeckContextInvalidated ? cause.recoveryId : undefined
      if (recovered && intent === 'new') {
        let draftForm = submittedForm
        try { const existing = JSON.parse(localStorage.getItem(key) ?? 'null') as { intent?: string; form?: DeckForm } | null; if (existing?.intent === intent && existing.form) draftForm = existing.form } catch { /* Fall back to the immutable submitted form. */ }
        localStorage.setItem(key, serializeDraft(draftForm, intent, recovered))
      }
      return
    }
    if (cause instanceof DeckContextInvalidated) return
    recoveryId.value = deckId.value ? undefined : cause instanceof DeckSaveError ? cause.createdId : recoveryId.value
    clearTimeout(draftTimer); localStorage.setItem(key, draftValue()); error.value = apiMessage(cause)
  }
  finally { if (active()) saving.value = false; if (saveController === controller) saveDraftContext = undefined }
}
function navigateBack(): void { void router.push({ name: 'decks' }) }

watch(form, queueDraft, { deep: true })
let loadGeneration = 0
async function initialize(id = deckId.value): Promise<void> {
  persistActiveSaveDraft(); clearTimeout(draftTimer); loadController?.abort(); saveController?.abort(); const controller = new AbortController(); loadController = controller; const generation = ++loadGeneration; editorGeneration += 1; ready.value = false; saving.value = false; error.value = null; loadFailed.value = false; recoveryId.value = undefined; setForm(emptyForm()); store.clearCurrent()
  if (id) { try { const deck = await store.load(id, controller.signal); if (generation !== loadGeneration || controller.signal.aborted) return; setForm(toForm(deck)); const serverBaseline = snapshot(); restoreDraft(); baseline.value = serverBaseline } catch (cause) { if (cause instanceof DeckContextInvalidated) return; if (generation === loadGeneration && !controller.signal.aborted) { error.value = apiMessage(cause); loadFailed.value = true } } }
  else { setForm(emptyForm()); restoreDraft(); baseline.value = JSON.stringify(emptyForm()) }
  if (generation === loadGeneration && !controller.signal.aborted) ready.value = true
}
onMounted(() => { void initialize() })
watch(deckId, (id, previous) => { if (id !== previous) void initialize(id) })
watch(() => auth.user?.id, () => { void initialize() })
onBeforeUnmount(() => { persistActiveSaveDraft(); clearTimeout(draftTimer); loadController?.abort(); saveController?.abort(); editorGeneration += 1; loadGeneration += 1 })
onBeforeRouteLeave(() => { if (ready.value && snapshot() !== baseline.value && !window.confirm('Bạn có thay đổi chưa lưu. Rời trang này?')) return false; return true })
onBeforeRouteUpdate(() => { if (ready.value && snapshot() !== baseline.value && !window.confirm('Bạn có thay đổi chưa lưu. Rời trang này?')) return false; return true })
</script>

<template>
  <section class="editor-page" aria-labelledby="editor-title">
    <div class="heading"><div><p class="eyebrow">Bộ thẻ của bạn</p><h1 id="editor-title">{{ deckId ? 'Chỉnh sửa bộ thẻ' : 'Tạo bộ thẻ mới' }}</h1></div><HButton variant="ghost" type="button" @click="navigateBack">Quay lại</HButton></div>
    <p v-if="error" role="alert" class="alert">{{ error }}</p>
    <p v-if="!ready && !loadFailed" class="status">Đang tải bộ thẻ…</p>
    <div v-else-if="loadFailed" class="empty"><p>Không thể mở bộ thẻ để chỉnh sửa.</p><HButton type="button" @click="initialize()">Thử lại</HButton><HButton type="button" variant="ghost" @click="navigateBack">Quay lại</HButton></div>
    <form v-else-if="ready" @submit.prevent="save">
      <fieldset><legend>Thông tin bộ thẻ</legend>
        <label for="deck-title">Tên bộ thẻ<input id="deck-title" v-model="form.title" required maxlength="120"></label>
        <label for="deck-description">Mô tả<textarea id="deck-description" v-model="form.description" maxlength="1000"></textarea></label>
        <div class="select-grid"><label for="deck-hsk">Cấp độ HSK<select id="deck-hsk" v-model="form.hskLevel"><option :value="null">Chưa chọn</option><option v-for="level in ['HSK1','HSK2','HSK3','HSK4','HSK5','HSK6']" :key="level" :value="level">{{ level }}</option></select></label><label for="deck-tags">Nhãn (phân cách bằng dấu phẩy)<input id="deck-tags" :value="form.tags.join(', ')" maxlength="309" @input="form.tags = ($event.target as HTMLInputElement).value.split(',').map((tag) => tag.trim()).filter(Boolean).slice(0, 10)"></label></div>
      </fieldset>
      <fieldset><legend>Quyền hiển thị</legend><div class="visibility"><button type="button" :class="{ selected: form.visibility === 'PRIVATE' }" @click="selectVisibility('PRIVATE')">Riêng tư</button><button type="button" data-testid="visibility-public" :class="{ selected: form.visibility === 'PUBLIC' }" :disabled="publishBlocked" aria-describedby="publish-help" @click="selectVisibility('PUBLIC')">Công khai</button></div><p id="publish-help">{{ publishBlocked ? 'Cần ít nhất 2 thẻ hợp lệ để công khai.' : 'Mọi người có thể tìm và sao chép bộ thẻ công khai.' }}</p></fieldset>
      <section class="cards" aria-labelledby="cards-title"><div class="cards-heading"><h2 id="cards-title">Thẻ từ</h2><HButton type="button" data-testid="add-card" :disabled="form.cards.length >= 500" @click="addCard">Thêm thẻ</HButton></div><p v-if="!form.cards.length" class="empty">Chưa có thẻ nào. Hãy thêm từ đầu tiên của bạn.</p><CardEditorRow v-for="(card, index) in form.cards" :key="card.clientId" :card="card" :index="index" :can-move-up="index > 0" :can-move-down="index < form.cards.length - 1" @remove="removeCard(index)" @move-up="move(index, -1)" @move-down="move(index, 1)" /></section>
      <div class="submit"><HButton type="submit" :disabled="saving">{{ saving ? 'Đang lưu…' : 'Lưu bộ thẻ' }}</HButton></div>
    </form>
  </section>
</template>

<style scoped>
.editor-page { margin: 0 auto; max-width: 62rem; } .heading, .cards-heading { align-items: center; display: flex; justify-content: space-between; gap: 1rem; } .eyebrow { color: var(--hz-olive-dark); font-weight: 700; margin: 0; text-transform: uppercase; } h1, h2 { font-family: var(--hz-font-heading); } h1 { margin: .35rem 0 1.5rem; } form { display: grid; gap: 1.25rem; } fieldset { border: 0; border-radius: var(--hz-radius-md); background: var(--hz-surface); display: grid; gap: .9rem; margin: 0; padding: 1.25rem; } legend { font-family: var(--hz-font-heading); font-size: 1.1rem; padding: 0 .35rem; } label { display: grid; font-weight: 700; gap: .35rem; } input, textarea, select { border: 1px solid rgb(32 30 29 / 24%); border-radius: var(--hz-radius-sm); background: #fffaf2; padding: .7rem; } textarea { min-height: 6rem; resize: vertical; } .select-grid { display: grid; gap: .9rem; grid-template-columns: 1fr 2fr; } .visibility { display: flex; flex-wrap: wrap; gap: .65rem; } .visibility button { border: 1px solid rgb(32 30 29 / 24%); border-radius: 999px; background: #fffaf2; cursor: pointer; padding: .65rem 1rem; } .visibility .selected { background: var(--hz-olive); color: white; } .visibility button:disabled { cursor: not-allowed; opacity: .5; } .cards { display: grid; gap: .9rem; } .empty { border: 1px dashed rgb(32 30 29 / 28%); border-radius: var(--hz-radius-md); margin: 0; padding: 1.25rem; text-align: center; } .submit { display: flex; justify-content: end; } .alert { border-left: 4px solid #a84c3c; background: #fff1eb; padding: .8rem 1rem; } .status { color: var(--hz-olive-dark); } @media (max-width: 600px) { .select-grid { grid-template-columns: 1fr; } }
</style>
