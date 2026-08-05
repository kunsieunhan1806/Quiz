<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import HButton from '../../components/ui/HButton.vue'
import DeckCard from './components/DeckCard.vue'
import { DeckContextInvalidated, useDeckStore } from './decks.store'
import { useAuthStore } from '../auth/auth.store'

const store = useDeckStore(); const auth = useAuthStore(); const router = useRouter(); const deleting = ref<string | null>(null); const deletingNow = ref(false); const deletionError = ref<string | null>(null); const deleteDialog = ref<HTMLElement | null>(null); const deleteErrorFocus = ref<HTMLElement | null>(null); const deleteTrigger = ref<HTMLElement | null>(null); const pageRoot = ref<HTMLElement | null>(null)
let mounted = false; let loadController: AbortController | undefined; let deleteController: AbortController | undefined
async function loadOwned(): Promise<void> { loadController?.abort(); const controller = new AbortController(); loadController = controller; deletionError.value = null; try { await store.loadOwned(controller.signal) } catch (cause) { if (!(cause instanceof DeckContextInvalidated) && mounted) deletionError.value = 'Không thể tải bộ thẻ. Vui lòng thử lại.' } }
onMounted(() => { mounted = true; void loadOwned() })
onBeforeUnmount(() => { mounted = false; loadController?.abort(); deleteController?.abort() })
watch(() => auth.user?.id, () => { if (mounted) { deleteController?.abort(); deleteController = undefined; deletingNow.value = false; deletionError.value = null; deleting.value = null; void loadOwned() } })
async function confirmDelete(): Promise<void> {
  const id = deleting.value
  if (!id || deletingNow.value) return
  const deletedIndex = store.owned.findIndex((deck) => deck.id === id)
  deleteController?.abort(); const controller = new AbortController(); deleteController = controller
  const active = (): boolean => mounted && deleteController === controller && !controller.signal.aborted && deleting.value === id
  deleteDialog.value?.focus()
  deletingNow.value = true; deletionError.value = null
  let failed = false
  try {
    await store.deleteDeck(id, controller.signal)
    if (!active()) return
    deleting.value = null
    await nextTick()
    if (!mounted || controller.signal.aborted) return
    const nextDeck = store.owned[deletedIndex] ?? store.owned[deletedIndex - 1]
    const items = [...(pageRoot.value?.querySelectorAll<HTMLElement>('[data-deck-id]') ?? [])]
    const target = nextDeck
      ? items.find((item) => item.dataset.deckId === nextDeck.id)?.querySelector<HTMLElement>('[data-deck-primary-focus]')
      : pageRoot.value?.querySelector<HTMLElement>('[data-deck-list-create-focus]')
    target?.focus()
  } catch (cause) {
    if (!(cause instanceof DeckContextInvalidated) && active()) { deletionError.value = 'Không thể xóa bộ thẻ. Vui lòng thử lại.'; failed = true }
  } finally { if (deleteController === controller && !controller.signal.aborted) deletingNow.value = false }
  if (failed && active()) { await nextTick(); deleteErrorFocus.value?.focus() }
}
watch(deleting, async (id) => { if (id) { await nextTick(); deleteDialog.value?.focus() } })
function openDelete(id: string, trigger: Event): void { deleteTrigger.value = trigger.currentTarget as HTMLElement; deletionError.value = null; deleting.value = id }
async function closeDelete(): Promise<void> { if (deletingNow.value) return; deletionError.value = null; deleting.value = null; await nextTick(); if (mounted) deleteTrigger.value?.focus() }
function trapFocus(event: KeyboardEvent): void { if (event.key !== 'Tab' || !deleteDialog.value) return; const nodes = [...deleteDialog.value.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled])')]; if (!nodes.length) { event.preventDefault(); deleteDialog.value.focus(); return } const first = nodes[0]; const last = nodes.at(-1)!; const active = document.activeElement as HTMLElement | null; if (active === deleteDialog.value || !active || !nodes.includes(active)) { event.preventDefault(); (event.shiftKey ? last : first).focus() } else if (event.shiftKey && active === first) { event.preventDefault(); last.focus() } else if (!event.shiftKey && active === last) { event.preventDefault(); first.focus() } }
</script>

<template>
  <section ref="pageRoot" aria-labelledby="decks-title"><div :aria-hidden="Boolean(deleting) || undefined" :inert="Boolean(deleting) || undefined"><div class="heading"><div><p class="eyebrow">Thư viện cá nhân</p><h1 id="decks-title" data-deck-list-focus tabindex="-1">Bộ thẻ của tôi</h1></div><HButton type="button" data-testid="create-deck" data-deck-list-create-focus @click="router.push({ name: 'deck-new' })">Tạo bộ thẻ</HButton></div>
    <p v-if="store.ownedLoading" class="status">Đang tải bộ thẻ…</p><p v-else-if="store.ownedError" role="alert" class="alert">Không thể tải bộ thẻ. <button type="button" @click="loadOwned">Thử lại</button></p>
    <div v-else-if="store.owned.length" class="deck-grid"><div v-for="deck in store.owned" :key="deck.id" class="deck-item" :data-deck-id="deck.id"><DeckCard :deck="deck" /><div class="owner-actions"><button type="button" data-deck-primary-focus @click="router.push({ name: 'deck-edit', params: { deckId: deck.id } })">Chỉnh sửa</button><button type="button" class="danger" @click="openDelete(deck.id, $event)">Xóa</button></div></div></div>
    <div v-else class="empty"><h2>Chưa có bộ thẻ nào</h2><p>Tạo bộ thẻ đầu tiên để bắt đầu học theo cách của bạn.</p><HButton type="button" @click="router.push({ name: 'deck-new' })">Tạo bộ thẻ</HButton></div></div>
    <div v-if="deleting" class="dialog-backdrop" @keydown.esc="closeDelete" @keydown.tab="trapFocus"><section ref="deleteDialog" role="dialog" aria-modal="true" aria-labelledby="delete-title" class="dialog" tabindex="-1" :aria-busy="deletingNow || undefined"><h2 id="delete-title">Xóa bộ thẻ?</h2><p>Thao tác này sẽ xóa toàn bộ thẻ bên trong và không thể hoàn tác.</p><p v-if="deletionError" ref="deleteErrorFocus" role="alert" class="alert" tabindex="-1">{{ deletionError }}</p><div><button type="button" :disabled="deletingNow" @click="closeDelete">Hủy</button><button type="button" class="danger" :disabled="deletingNow" @click="confirmDelete">{{ deletingNow ? 'Đang xóa…' : deletionError ? 'Thử xóa lại' : 'Xóa bộ thẻ' }}</button></div></section></div>
  </section>
</template>

<style scoped>
.heading { align-items: center; display: flex; justify-content: space-between; gap: 1rem; } .eyebrow { color: var(--hz-olive-dark); font-weight: 700; margin: 0; text-transform: uppercase; } h1, h2 { font-family: var(--hz-font-heading); } h1 { margin-top: .35rem; } .deck-grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); } .deck-item { display: grid; gap: .55rem; } .owner-actions { display: flex; gap: .5rem; } button { border: 1px solid rgb(32 30 29 / 20%); border-radius: 999px; background: transparent; cursor: pointer; padding: .5rem .75rem; } .danger { color: #8f352c; } .empty { background: var(--hz-surface); border-radius: var(--hz-radius-md); margin-top: 2rem; padding: 2rem; text-align: center; } .alert { background: #fff1eb; border-left: 4px solid #a84c3c; padding: 1rem; } .dialog-backdrop { align-items: center; background: rgb(32 30 29 / 50%); display: flex; inset: 0; justify-content: center; padding: 1rem; position: fixed; } .dialog { background: var(--hz-paper); border-radius: var(--hz-radius-md); max-width: 28rem; padding: 1.5rem; } .dialog div { display: flex; gap: .7rem; justify-content: end; }
</style>
