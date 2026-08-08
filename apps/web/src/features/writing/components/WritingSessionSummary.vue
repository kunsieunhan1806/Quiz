<script setup lang="ts">
defineProps<{
  allUnavailable?: boolean
  completedItems: number
  durationSeconds: number | null
}>()
</script>

<template>
  <section
    class="writing-summary"
    :data-testid="allUnavailable ? 'writing-all-unavailable' : 'writing-summary'"
    aria-labelledby="writing-summary-title"
  >
    <template v-if="allUnavailable">
      <h1 id="writing-summary-title">Chưa thể luyện các chữ trong bộ thẻ</h1>
      <p>Bộ thẻ có chữ Hán nhưng không có dữ liệu nét cho tất cả các chữ.</p>
      <p>Không có kết quả hoàn thành nào được tính.</p>
    </template>
    <template v-else>
      <h1 id="writing-summary-title">Hoàn thành phiên luyện viết</h1>
      <p>Bạn đã hoàn thành {{ completedItems }} chữ.</p>
      <p v-if="durationSeconds !== null">Thời gian: {{ durationSeconds }} giây.</p>
    </template>
  </section>
</template>

<style scoped>
.writing-summary { max-width: 38rem; margin: 3rem auto; border-top: 5px solid var(--hz-olive); border-radius: var(--hz-radius-md); background: var(--hz-surface); padding: 2rem; text-align: center; }
h1 { margin-top: 0; color: var(--hz-olive-dark); font-family: var(--hz-font-heading); }
</style>
