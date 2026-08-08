<script setup lang="ts">
import type { EditableCard } from '../decks.store'

defineProps<{ card: EditableCard; index: number; canMoveUp: boolean; canMoveDown: boolean }>()
const emit = defineEmits<{ remove: []; moveUp: []; moveDown: [] }>()
</script>

<template>
  <fieldset data-testid="card-row" class="card-editor-row">
    <legend>Thẻ {{ index + 1 }}</legend>
    <div class="required-grid">
      <label>Hán tự<input v-model="card.hanzi" data-testid="card-hanzi" required maxlength="30" autocomplete="off"></label>
      <label>Pinyin<input v-model="card.pinyin" data-testid="card-pinyin" required maxlength="100" autocomplete="off"></label>
      <label>Nghĩa tiếng Việt<input v-model="card.meaningVi" data-testid="card-meaning" required maxlength="200"></label>
    </div>
    <details>
      <summary>Thêm ví dụ (không bắt buộc)</summary>
      <div class="example-grid">
        <label>Câu tiếng Trung<input v-model="card.exampleZh" maxlength="300"></label>
        <label>Pinyin câu<input v-model="card.examplePinyin" maxlength="300"></label>
        <label>Dịch tiếng Việt<input v-model="card.exampleVi" maxlength="300"></label>
      </div>
    </details>
    <div class="row-actions" aria-label="Sắp xếp thẻ">
      <button type="button" data-testid="move-up" :disabled="!canMoveUp" @click="emit('moveUp')">Đưa lên</button>
      <button type="button" data-testid="move-down" :disabled="!canMoveDown" @click="emit('moveDown')">Đưa xuống</button>
      <button type="button" data-testid="remove-card" class="remove" @click="emit('remove')">Xóa thẻ</button>
    </div>
  </fieldset>
</template>

<style scoped>
.card-editor-row { border: 1px solid rgb(32 30 29 / 18%); border-radius: var(--hz-radius-md); margin: 0; padding: 1rem; }
legend { color: var(--hz-olive-dark); font-family: var(--hz-font-heading); padding: 0 .35rem; }
.required-grid, .example-grid { display: grid; gap: .75rem; grid-template-columns: repeat(3, minmax(0, 1fr)); }
label { display: grid; font-weight: 700; gap: .35rem; }
input { border: 1px solid rgb(32 30 29 / 24%); border-radius: var(--hz-radius-sm); background: #fffaf2; padding: .65rem; }
details { margin-top: .85rem; } summary { cursor: pointer; color: var(--hz-clay-dark); font-weight: 700; } .example-grid { margin-top: .75rem; }
.row-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: 1rem; } button { border: 1px solid rgb(32 30 29 / 22%); border-radius: 999px; background: transparent; cursor: pointer; padding: .45rem .7rem; } button:disabled { cursor: not-allowed; opacity: .45; } .remove { color: #8f352c; }
@media (max-width: 720px) { .required-grid, .example-grid { grid-template-columns: 1fr; } }
</style>
