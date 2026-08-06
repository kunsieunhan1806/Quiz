<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import HBadge from '../../components/ui/HBadge.vue'
import HButton from '../../components/ui/HButton.vue'
import { DeckApiError } from './decks.api'
import { DeckContextInvalidated, useDeckStore } from './decks.store'
import { useAuthStore } from '../auth/auth.store'

const route = useRoute(); const router = useRouter(); const store = useDeckStore(); const auth = useAuthStore(); const copying = ref(false); const error = ref<string | null>(null)
const id = computed(() => String(route.params.deckId))
const deleting = ref(false); const deletingNow = ref(false); const deleteError = ref<string | null>(null); const deleteDialog = ref<HTMLElement | null>(null); const deleteErrorFocus = ref<HTMLElement | null>(null); const deleteTrigger = ref<HTMLElement | null>(null)
let mounted = true; let loadController: AbortController | undefined; let copyController: AbortController | undefined; let deleteController: AbortController | undefined; let deletePending = false
async function load(): Promise<void> {
  loadController?.abort(); copyController?.abort(); if (deletePending) deleteController?.abort()
  deleteController = undefined; deletePending = false; deletingNow.value = false; deleteError.value = null; deleting.value = false
  const controller = new AbortController(); loadController = controller; const deckId = id.value
  error.value = null; store.clearCurrent()
  try { await store.load(deckId, controller.signal) }
  catch (cause) { if (cause instanceof DeckContextInvalidated) return; if (mounted && loadController === controller && !controller.signal.aborted && id.value === deckId) error.value = cause instanceof DeckApiError && cause.status === 404 ? 'Không tìm thấy bộ thẻ hoặc bạn không có quyền xem.' : 'Không thể tải bộ thẻ. Vui lòng thử lại.' }
}
watch(id, () => { void load() }, { immediate: true })
watch(() => auth.user?.id, () => { if (mounted) void load() })
onBeforeUnmount(() => { mounted = false; loadController?.abort(); copyController?.abort(); if (deletePending) deleteController?.abort() })
watch(deleting, async (open) => { if (open) { await nextTick(); deleteDialog.value?.focus() } })
async function copy(): Promise<void> {
  if (copying.value) return
  copyController?.abort(); const controller = new AbortController(); copyController = controller
  const userId = auth.user?.id; const sourceId = id.value
  const active = (): boolean => mounted && copyController === controller && !controller.signal.aborted && auth.user?.id === userId && id.value === sourceId
  copying.value = true; error.value = null
  try { const copied = await store.copy(sourceId, controller.signal); if (!active()) return; await router.push({ name: 'deck-detail', params: { deckId: copied.id } }) }
  catch (cause) { if (cause instanceof DeckContextInvalidated || !active()) return; if (cause instanceof DeckApiError && cause.status === 401) await router.push({ name: 'login', query: { redirect: `/decks/${sourceId}` } }); else error.value = 'Không thể sao chép bộ thẻ. Vui lòng thử lại.' }
  finally { if (active()) copying.value = false }
}
async function remove(): Promise<void> {
  if (deletingNow.value) return
  deleteController?.abort(); const controller = new AbortController(); deleteController = controller
  const userId = auth.user?.id; const sourceId = id.value
  const active = (): boolean => mounted && deleteController === controller && !controller.signal.aborted && auth.user?.id === userId && id.value === sourceId
  deleteDialog.value?.focus()
  deletingNow.value = true; deletePending = true; deleteError.value = null
  let failed = false
  try {
    await store.deleteDeck(sourceId, controller.signal)
    deletePending = false
    if (!active()) return
    await router.push('/decks')
    if (!controller.signal.aborted && auth.user?.id === userId && router.currentRoute.value.fullPath === '/decks') {
      document.querySelector<HTMLElement>('[data-deck-list-focus]')?.focus()
    }
  } catch (cause) { if (!(cause instanceof DeckContextInvalidated) && active()) { deleteError.value = 'Không thể xóa bộ thẻ. Vui lòng thử lại.'; failed = true } }
  finally { deletePending = false; if (deleteController === controller && !controller.signal.aborted && mounted) deletingNow.value = false }
  if (failed && active()) { await nextTick(); deleteErrorFocus.value?.focus() }
}
function openDelete(trigger: Event): void { deleteTrigger.value = trigger.currentTarget as HTMLElement; deleteError.value = null; deleting.value = true }
async function closeDelete(): Promise<void> { if (deletingNow.value) return; deleteError.value = null; deleting.value = false; await nextTick(); deleteTrigger.value?.focus() }
function trapFocus(event: KeyboardEvent): void { if (event.key !== 'Tab' || !deleteDialog.value) return; const nodes = [...deleteDialog.value.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled])')]; if (!nodes.length) { event.preventDefault(); deleteDialog.value.focus(); return } const first = nodes[0]; const last = nodes.at(-1)!; const active = document.activeElement as HTMLElement | null; if (active === deleteDialog.value || !active || !nodes.includes(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus() } else if (event.shiftKey && active === first) { event.preventDefault(); last.focus() } else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() } }
</script>

<template>
  <section aria-labelledby="deck-title"><div :aria-hidden="deleting || undefined" :inert="deleting || undefined"><p v-if="store.detailLoading" class="status">Đang tải bộ thẻ…</p><div v-else-if="error" class="empty" role="alert"><p>{{ error }}</p><HButton type="button" @click="router.push({ name: 'explore' })">Khám phá bộ thẻ</HButton></div>
    <template v-else-if="store.current"><header class="deck-header"><div><div class="badges"><HBadge>{{ store.current.visibility === 'PUBLIC' ? 'Công khai' : 'Riêng tư' }}</HBadge><HBadge v-if="store.current.hskLevel">{{ store.current.hskLevel }}</HBadge></div><h1 id="deck-title">{{ store.current.title }}</h1><p>{{ store.current.description || 'Chưa có mô tả.' }}</p><p class="owner">Tạo bởi {{ store.current.owner.displayName }}</p></div><div class="actions"><template v-if="store.current.canEdit"><HButton type="button" @click="router.push({ name: 'deck-edit', params: { deckId: store.current.id } })">Chỉnh sửa</HButton><HButton type="button" variant="danger" @click="openDelete($event)">Xóa bộ thẻ</HButton></template><HButton v-else-if="store.current.canCopy" type="button" :disabled="copying" @click="copy">{{ copying ? 'Đang sao chép…' : 'Sao chép về thư viện' }}</HButton></div></header><div class="study-actions" aria-label="Bắt đầu học"><HButton type="button" @click="router.push({ name: 'study-flashcards', params: { deckId: store.current.id } })">Học flashcard</HButton><HButton type="button" variant="secondary" @click="router.push({ name: 'study-quiz', params: { deckId: store.current.id } })">Làm quiz</HButton><HButton type="button" variant="secondary" data-study-route="writing" @click="router.push({ name: 'study-writing', params: { deckId: store.current.id } })">Luyện viết</HButton></div>
      <p v-if="error" role="alert" class="alert">{{ error }}</p><div v-if="store.current.tags.length" class="tags"><span v-for="tag in store.current.tags" :key="tag">#{{ tag }}</span></div><section class="card-list" aria-label="Danh sách thẻ"><article v-for="card in store.current.cards" :key="card.id" class="study-card"><div class="hanzi">{{ card.hanzi }}</div><div><h2>{{ card.pinyin }}</h2><p>{{ card.meaningVi }}</p><div v-if="card.exampleZh || card.exampleVi" class="example"><p v-if="card.exampleZh">{{ card.exampleZh }}</p><p v-if="card.examplePinyin">{{ card.examplePinyin }}</p><p v-if="card.exampleVi">{{ card.exampleVi }}</p></div></div><button type="button" disabled aria-label="Nghe phát âm (sắp ra mắt)">🔊</button></article></section><div v-if="!store.current.cards.length" class="empty"><p>Bộ thẻ này chưa có từ nào.</p><HButton v-if="store.current.canEdit" type="button" @click="router.push({ name: 'deck-edit', params: { deckId: store.current.id } })">Thêm thẻ</HButton></div>
    </template></div><div v-if="deleting" class="dialog-backdrop" @keydown.esc="closeDelete" @keydown.tab="trapFocus"><section ref="deleteDialog" role="dialog" aria-modal="true" aria-labelledby="delete-title" class="dialog" tabindex="-1" :aria-busy="deletingNow || undefined"><h2 id="delete-title">Xóa bộ thẻ?</h2><p>Thao tác này không thể hoàn tác.</p><p v-if="deleteError" ref="deleteErrorFocus" role="alert" class="alert" tabindex="-1">{{ deleteError }}</p><div><button type="button" :disabled="deletingNow" @click="closeDelete">Hủy</button><button type="button" class="danger" :disabled="deletingNow" @click="remove">{{ deletingNow ? 'Đang xóa…' : deleteError ? 'Thử xóa lại' : 'Xóa bộ thẻ' }}</button></div></section></div>
  </section>
</template>

<style scoped>
.deck-header { align-items: start; display: flex; justify-content: space-between; gap: 1rem; } .badges, .tags, .actions, .study-actions { display: flex; flex-wrap: wrap; gap: .5rem; } .study-actions { margin: 1.25rem 0; } h1, h2 { font-family: var(--hz-font-heading); } h1 { margin: .6rem 0; } .owner { color: var(--hz-olive-dark); } .tags { margin: 1.25rem 0; } .tags span { background: rgb(122 138 94 / 15%); border-radius: 999px; padding: .25rem .6rem; } .card-list { display: grid; gap: .8rem; } .study-card { align-items: center; background: var(--hz-surface); border-radius: var(--hz-radius-md); display: grid; gap: 1rem; grid-template-columns: auto 1fr auto; padding: 1.1rem; } .hanzi { color: var(--hz-clay-dark); font-family: var(--hz-font-heading); font-size: 3rem; } .study-card h2, .study-card p { margin: 0; } .example { color: var(--hz-olive-dark); margin-top: .7rem; } .study-card button { border: 0; background: transparent; opacity: .55; } .empty { background: var(--hz-surface); border-radius: var(--hz-radius-md); margin-top: 1rem; padding: 1.5rem; text-align: center; } .alert { background: #fff1eb; border-left: 4px solid #a84c3c; padding: .8rem; } .dialog-backdrop { align-items: center; background: rgb(32 30 29 / 50%); display: flex; inset: 0; justify-content: center; padding: 1rem; position: fixed; } .dialog { background: var(--hz-paper); border-radius: var(--hz-radius-md); max-width: 28rem; padding: 1.5rem; } .dialog div { display: flex; gap: .7rem; justify-content: end; } .danger { color: #8f352c; } @media (max-width: 600px) { .deck-header { flex-direction: column; } .study-card { grid-template-columns: auto 1fr; } .study-card button { display: none; } }
</style>
