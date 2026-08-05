<script setup lang="ts">
import type { DeckDetail } from '@hanzi/shared'
import { onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import HBadge from '../../../components/ui/HBadge.vue'
import { useAuthStore } from '../../auth/auth.store'
import { useDeckStore } from '../decks.store'
import { DeckContextInvalidated } from '../decks.store'

const props = defineProps<{ deck: DeckDetail }>()
const router = useRouter()
const auth = useAuthStore(); const store = useDeckStore(); const copying = ref(false); const error = ref<string | null>(null)
let mounted = true; let copyController: AbortController | undefined
async function copy(): Promise<void> {
  if (!auth.isAuthenticated) { await router.push({ name: 'login', query: { redirect: `/decks/${props.deck.id}` } }); return }
  if (copying.value) return
  copyController?.abort(); const controller = new AbortController(); copyController = controller
  const userId = auth.user?.id; const deckId = props.deck.id
  const active = (): boolean => mounted && copyController === controller && !controller.signal.aborted && auth.user?.id === userId && props.deck.id === deckId
  copying.value = true; error.value = null
  try { const copied = await store.copy(deckId, controller.signal); if (!active()) return; await router.push({ name: 'deck-detail', params: { deckId: copied.id } }) }
  catch (cause) { if (!(cause instanceof DeckContextInvalidated) && active()) error.value = 'Không thể sao chép bộ thẻ. Vui lòng thử lại.' }
  finally { if (active()) copying.value = false }
}
watch([() => props.deck.id, () => auth.user?.id], () => { copyController?.abort(); copying.value = false })
onBeforeUnmount(() => { mounted = false; copyController?.abort() })
</script>

<template>
  <article class="deck-card">
    <div class="meta"><HBadge>{{ deck.visibility === 'PUBLIC' ? 'Công khai' : 'Riêng tư' }}</HBadge><span v-if="deck.hskLevel">{{ deck.hskLevel }}</span></div>
    <h2><RouterLink :to="{ name: 'deck-detail', params: { deckId: deck.id } }">{{ deck.title }}</RouterLink></h2>
    <p>{{ deck.description || 'Chưa có mô tả.' }}</p>
    <p class="owner">{{ deck.cards.length }} thẻ · {{ deck.owner.displayName }}</p>
    <div class="tags"><span v-for="tag in deck.tags" :key="tag">#{{ tag }}</span></div>
    <button v-if="deck.canCopy && !deck.canEdit" type="button" data-testid="copy-deck" :disabled="copying" @click="copy">{{ copying ? 'Đang sao chép…' : 'Sao chép bộ thẻ' }}</button>
    <p v-if="error" role="alert">{{ error }}</p>
  </article>
</template>

<style scoped>
.deck-card { display: grid; align-content: start; background: var(--hz-surface); border-radius: var(--hz-radius-md); gap: .7rem; padding: 1.25rem; }
.meta, .tags { align-items: center; display: flex; flex-wrap: wrap; gap: .5rem; } .meta > span, .tags span, .owner { color: var(--hz-olive-dark); font-size: .85rem; }
h2, p { margin: 0; } h2 { font-family: var(--hz-font-heading); font-size: 1.25rem; } h2 a { text-decoration: none; } .tags span { background: rgb(122 138 94 / 15%); border-radius: 999px; padding: .2rem .5rem; }
button { border: 0; border-radius: 999px; background: var(--hz-clay); cursor: pointer; justify-self: start; padding: .6rem .9rem; }
</style>
