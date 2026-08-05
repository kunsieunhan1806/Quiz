<script setup lang="ts">
import type { HskLevel } from '@hanzi/shared'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import HButton from '../../components/ui/HButton.vue'
import DeckCard from './components/DeckCard.vue'
import DeckFilters from './components/DeckFilters.vue'
import { DeckContextInvalidated, useDeckStore } from './decks.store'
import { useAuthStore } from '../auth/auth.store'

const store = useDeckStore(); const auth = useAuthStore(); const query = ref(''); const tag = ref(''); const hskLevel = ref<HskLevel | ''>(''); const page = ref(1)
let mounted = false; let searchController: AbortController | undefined
async function search(nextPage = 1): Promise<void> {
  searchController?.abort(); const controller = new AbortController(); searchController = controller
  page.value = nextPage
  try { await store.search({ q: query.value, tag: tag.value, hskLevel: hskLevel.value || undefined, page: page.value, pageSize: 12 }, controller.signal) }
  catch (cause) { if (!(cause instanceof DeckContextInvalidated)) throw cause }
}
onMounted(() => { mounted = true; void search().catch(() => undefined) })
watch(() => auth.user?.id, () => { if (mounted) void search(page.value).catch(() => undefined) })
onBeforeUnmount(() => { mounted = false; searchController?.abort() })
</script>

<template>
  <section aria-labelledby="explore-title"><p class="eyebrow">Cộng đồng Hanzi</p><h1 id="explore-title">Khám phá bộ thẻ</h1><p class="intro">Tìm bộ thẻ công khai để học nhanh hơn hoặc tạo bản sao cho riêng bạn.</p>
    <DeckFilters v-model:query="query" v-model:tag="tag" v-model:hsk-level="hskLevel" @submit="search(1).catch(() => undefined)" />
    <p v-if="store.exploreLoading" class="status">Đang tìm bộ thẻ…</p><div v-else-if="store.exploreError" role="alert" class="alert">Không thể tải kết quả. <button type="button" @click="search(page).catch(() => undefined)">Thử lại</button></div>
    <template v-else-if="store.explore"><p class="count">{{ store.explore.total }} bộ thẻ công khai</p><div v-if="store.explore.items.length" class="deck-grid"><DeckCard v-for="deck in store.explore.items" :key="deck.id" :deck="deck" /></div><div v-else class="empty"><h2>Không tìm thấy bộ thẻ phù hợp</h2><p>Thử bỏ bớt bộ lọc hoặc tìm với từ khóa khác.</p><HButton type="button" @click="query = ''; tag = ''; hskLevel = ''; search(1).catch(() => undefined)">Xóa bộ lọc</HButton></div>
      <nav v-if="store.explore.total > store.explore.pageSize" class="pagination" aria-label="Phân trang"><button type="button" :disabled="page <= 1 || store.exploreLoading" @click="search(page - 1).catch(() => undefined)">Trang trước</button><span>Trang {{ page }}</span><button type="button" data-testid="next-page" :disabled="page * store.explore.pageSize >= store.explore.total || store.exploreLoading" @click="search(page + 1).catch(() => undefined)">Trang sau</button></nav>
    </template>
  </section>
</template>

<style scoped>
.eyebrow { color: var(--hz-olive-dark); font-weight: 700; margin: 0; text-transform: uppercase; } h1, h2 { font-family: var(--hz-font-heading); } h1 { margin: .35rem 0; } .intro { max-width: 40rem; } .count { color: var(--hz-olive-dark); font-weight: 700; } .deck-grid { display: grid; gap: 1rem; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); } .empty { background: var(--hz-surface); border-radius: var(--hz-radius-md); padding: 2rem; text-align: center; } .alert { background: #fff1eb; border-left: 4px solid #a84c3c; margin-top: 1rem; padding: .9rem; } .pagination { align-items: center; display: flex; gap: .8rem; justify-content: center; margin-top: 1.5rem; } button { border: 1px solid rgb(32 30 29 / 20%); border-radius: 999px; background: transparent; cursor: pointer; padding: .55rem .85rem; } button:disabled { cursor: not-allowed; opacity: .5; }
</style>
