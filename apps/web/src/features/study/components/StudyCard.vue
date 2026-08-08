<script setup lang="ts">
import type { DeckCard } from '@hanzi/shared'
import { ref } from 'vue'

withDefaults(defineProps<{
  card: DeckCard
  revealed?: boolean
  reverse?: boolean
  pending?: boolean
}>(), {
  revealed: false,
  reverse: false,
  pending: false,
})

const emit = defineEmits<{
  flip: []
  speak: []
}>()

const revealedHeading = ref<HTMLElement | null>(null)

function focusRevealedHeading(): void {
  revealedHeading.value?.focus()
}

defineExpose({ focusRevealedHeading })
</script>

<template>
  <article class="study-card" :aria-busy="pending || undefined">
    <div class="study-card__stage">
      <button
        type="button"
        class="study-card__surface"
        :class="{ 'study-card__surface--revealed': revealed }"
        :aria-expanded="revealed"
        aria-controls="study-card-answer"
        data-testid="study-card-surface"
        @click="emit('flip')"
      >
        <span
          class="study-card__face study-card__front"
          data-testid="study-card-front"
          :aria-hidden="revealed"
          :inert="revealed || undefined"
        >
          <template v-if="reverse">
            <span class="study-card__eyebrow">Nghĩa tiếng Việt</span>
            <span role="heading" aria-level="2" class="study-card__meaning">{{ card.meaningVi }}</span>
          </template>
          <template v-else>
            <span class="study-card__eyebrow">Hán tự</span>
            <span role="heading" aria-level="2" lang="zh-Hans" class="study-card__hanzi">{{ card.hanzi }}</span>
            <span class="study-card__pinyin">{{ card.pinyin }}</span>
          </template>
          <span class="study-card__hint">Chạm hoặc nhấn phím cách để lật</span>
        </span>

        <span
          id="study-card-answer"
          class="study-card__face study-card__back"
          data-testid="study-card-back"
          :aria-hidden="!revealed"
          :inert="!revealed || undefined"
        >
          <template v-if="reverse">
            <span class="study-card__eyebrow">Hán tự</span>
            <span
              ref="revealedHeading"
              role="heading"
              aria-level="2"
              lang="zh-Hans"
              class="study-card__hanzi"
              data-testid="revealed-heading"
              tabindex="-1"
            >{{ card.hanzi }}</span>
            <span class="study-card__pinyin">{{ card.pinyin }}</span>
          </template>
          <template v-else>
            <span class="study-card__eyebrow">Nghĩa tiếng Việt</span>
            <span
              ref="revealedHeading"
              role="heading"
              aria-level="2"
              class="study-card__meaning"
              data-testid="revealed-heading"
              tabindex="-1"
            >{{ card.meaningVi }}</span>
          </template>

          <span v-if="card.exampleZh || card.examplePinyin || card.exampleVi" class="study-card__example">
            <span v-if="card.exampleZh" lang="zh-Hans" class="study-card__example-zh">{{ card.exampleZh }}</span>
            <span v-if="card.examplePinyin" class="study-card__example-pinyin">{{ card.examplePinyin }}</span>
            <span v-if="card.exampleVi" class="study-card__example-vi">{{ card.exampleVi }}</span>
          </span>
          <span class="study-card__hint">Nhấn phím cách để xem lại mặt trước</span>
        </span>
      </button>
    </div>

    <button
      type="button"
      class="study-card__speaker"
      data-testid="speaker-button"
      :aria-label="`Nghe phát âm ${card.hanzi}`"
      @click="emit('speak')"
    >
      <span aria-hidden="true">♪</span>
      Nghe phát âm <kbd>R</kbd>
    </button>
  </article>
</template>

<style scoped>
.study-card { display: grid; gap: 1rem; width: 100%; }
.study-card__stage { min-height: clamp(20rem, 48vw, 29rem); perspective: 1100px; }
.study-card__surface { position: relative; width: 100%; min-height: clamp(20rem, 48vw, 29rem); border: 1px solid rgb(32 30 29 / 12%); border-radius: var(--hz-radius-lg); background: transparent; box-shadow: var(--hz-shadow-lg); color: var(--hz-ink); cursor: pointer; padding: 0; transform-style: preserve-3d; transition: transform .42s cubic-bezier(.2, .75, .25, 1); }
.study-card__surface:hover { transform: translateY(-2px); }
.study-card__surface--revealed { transform: rotateY(180deg); }
.study-card__surface--revealed:hover { transform: rotateY(180deg) translateY(-2px); }
.study-card__face { position: absolute; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: .75rem; overflow: auto; padding: clamp(1.5rem, 5vw, 3.5rem); border-radius: inherit; background: linear-gradient(145deg, #fff9ee, var(--hz-surface)); backface-visibility: hidden; -webkit-backface-visibility: hidden; }
.study-card__back { transform: rotateY(180deg); background: linear-gradient(145deg, #f7eedf, #e2d2b6); }
.study-card__eyebrow { color: var(--hz-olive-dark); font-size: .76rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
.study-card__hanzi, .study-card__example-zh { font-family: 'Noto Sans CJK SC', 'Microsoft YaHei', 'PingFang SC', 'Hiragino Sans GB', SimSun, sans-serif; }
.study-card__hanzi { color: var(--hz-clay-dark); font-size: clamp(4.2rem, 13vw, 8rem); font-weight: 700; line-height: 1.05; overflow-wrap: anywhere; }
.study-card__pinyin { color: var(--hz-olive-dark); font-size: clamp(1.15rem, 3vw, 1.55rem); font-weight: 600; }
.study-card__meaning { max-width: 28ch; font-family: var(--hz-font-heading); font-size: clamp(2rem, 6vw, 3.5rem); font-weight: 700; line-height: 1.15; }
.study-card__example { display: grid; max-width: 38rem; gap: .3rem; margin-top: .8rem; padding-top: 1rem; border-top: 1px solid rgb(32 30 29 / 15%); }
.study-card__example > span { display: block; }
.study-card__example-zh { font-size: 1.25rem; }
.study-card__example-pinyin { color: var(--hz-olive-dark); }
.study-card__example-vi { font-weight: 600; }
.study-card__hint { margin-top: 1rem; color: rgb(32 30 29 / 65%); font-size: .82rem; }
.study-card__speaker { justify-self: center; border: 1px solid rgb(32 30 29 / 18%); border-radius: 999px; background: rgb(245 234 216 / 82%); color: var(--hz-clay-dark); cursor: pointer; font-weight: 700; padding: .7rem 1rem; }
kbd { border: 1px solid rgb(32 30 29 / 18%); border-radius: .3rem; background: var(--hz-surface); font-size: .75em; padding: .08rem .32rem; }

@media (prefers-reduced-motion: reduce) {
  .study-card__surface, .study-card__surface:hover, .study-card__surface--revealed, .study-card__surface--revealed:hover { transform: none; transition: none; }
  .study-card__face { position: static; min-height: clamp(20rem, 48vw, 29rem); transform: none; }
  .study-card__face[aria-hidden="true"] { display: none; }
}
</style>
