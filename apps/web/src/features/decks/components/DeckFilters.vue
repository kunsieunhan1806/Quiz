<script setup lang="ts">
import type { HskLevel } from '@hanzi/shared'
const props = defineProps<{ query: string; tag: string; hskLevel: HskLevel | '' }>()
const emit = defineEmits<{ 'update:query': [value: string]; 'update:tag': [value: string]; 'update:hskLevel': [value: HskLevel | '']; submit: [] }>()
</script>

<template>
  <form class="filters" @submit.prevent="emit('submit')">
    <label for="explore-query">Tìm bộ thẻ<input id="explore-query" :value="props.query" placeholder="Tên hoặc mô tả" @input="emit('update:query', ($event.target as HTMLInputElement).value)"></label>
    <label for="explore-hsk">Cấp độ<select id="explore-hsk" :value="props.hskLevel" @change="emit('update:hskLevel', ($event.target as HTMLSelectElement).value as HskLevel | '')"><option value="">Tất cả cấp độ</option><option v-for="level in ['HSK1','HSK2','HSK3','HSK4','HSK5','HSK6']" :key="level" :value="level">{{ level }}</option></select></label>
    <label for="explore-tag">Nhãn<input id="explore-tag" :value="props.tag" placeholder="ví dụ: du lịch" @input="emit('update:tag', ($event.target as HTMLInputElement).value)"></label>
    <button type="submit">Lọc bộ thẻ</button>
  </form>
</template>

<style scoped>
.filters { align-items: end; background: var(--hz-surface); border-radius: var(--hz-radius-md); display: grid; gap: .8rem; grid-template-columns: 2fr 1fr 1fr auto; padding: 1rem; } label { display: grid; font-weight: 700; gap: .35rem; } input, select { border: 1px solid rgb(32 30 29 / 24%); border-radius: var(--hz-radius-sm); background: #fffaf2; padding: .65rem; } button { border: 0; border-radius: 999px; background: var(--hz-clay); cursor: pointer; padding: .7rem 1rem; } @media (max-width: 760px) { .filters { grid-template-columns: 1fr; } }
</style>
