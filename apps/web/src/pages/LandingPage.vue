<script setup lang="ts">
import { RouterLink } from 'vue-router'
import HBadge from '../components/ui/HBadge.vue'
import HCard from '../components/ui/HCard.vue'

const features = [
  ['Từ vựng theo bộ thẻ', 'Học và ôn từ mới bằng flashcard, sắp xếp theo từng cấp độ HSK.'],
  ['Luyện viết chữ Hán', 'Tập viết theo đúng thứ tự nét, có hướng dẫn từng bước.'],
  ['Luyện nghe mỗi ngày', 'Nghe câu ngắn, nhận diện âm và luyện phản xạ tự nhiên.'],
  ['Đề luyện HSK', 'Làm quen dạng đề, theo dõi tiến bộ và sẵn sàng cho kỳ thi.'],
]

const path = ['Khởi đầu với HSK 1', 'Mở rộng vốn từ và chữ Hán', 'Tự tin chinh phục HSK']
</script>

<template>
  <main>
    <section class="hero" aria-labelledby="hero-title">
      <div class="hero-copy">
        <HBadge>Lộ trình HSK 1 – 6</HBadge>
        <h1 id="hero-title">Học tiếng Trung<br>theo lộ trình HSK</h1>
        <p>Hanzi giúp bạn ghi nhớ từ vựng, luyện viết chữ Hán đúng nét và làm quen với đề thi HSK, từng bước một — không cần biết gì trước đó.</p>
        <div class="hero-actions">
          <a class="button button--primary" href="#bat-dau">Bắt đầu miễn phí</a>
          <a class="button button--secondary" href="#lo-trinh">Xem lộ trình</a>
        </div>
      </div>
      <div class="hero-art" role="img" aria-label="Minh họa học viên đang luyện viết chữ Hán">
        <span>汉</span><span>字</span><small>Học từng nét, nhớ từng chữ.</small>
      </div>
    </section>

    <section id="tinh-nang" class="features" aria-label="Tính năng Hanzi">
      <HCard v-for="([title, description], index) in features" :key="title" class="feature-card">
        <span class="feature-icon" aria-hidden="true">{{ ['文', '笔', '听', '试'][index] }}</span>
        <h2>{{ title }}</h2>
        <p>{{ description }}</p>
      </HCard>
    </section>

    <section id="lo-trinh" class="path-section" aria-labelledby="path-title">
      <div><HBadge>Bắt đầu từ hôm nay</HBadge><h2 id="path-title">Một lộ trình rõ ràng, vừa sức.</h2></div>
      <ol>
        <li v-for="(step, index) in path" :key="step"><span>{{ index + 1 }}</span>{{ step }}</li>
      </ol>
    </section>

    <section id="bat-dau" class="cta" aria-labelledby="cta-title">
      <h2 id="cta-title">Sẵn sàng viết những chữ Hán đầu tiên?</h2>
      <p>Tạo tài khoản miễn phí và bắt đầu với bài học đầu tiên của bạn.</p>
      <RouterLink class="button button--primary" :to="{ name: 'register' }">Bắt đầu miễn phí</RouterLink>
    </section>
  </main>
  <footer>Hanzi · Học tiếng Trung theo cách bền vững.</footer>
</template>

<style scoped>
main { max-width: 90rem; margin: 0 auto; padding: clamp(2.5rem, 6vw, 4.5rem) clamp(1.25rem, 5vw, 3rem); }
.hero { display: grid; grid-template-columns: 1.1fr 1fr; align-items: center; gap: clamp(2rem, 5vw, 4rem); }
.hero-copy { display: grid; justify-items: start; gap: 1.35rem; }
h1, h2 { font-family: var(--hz-font-heading); font-weight: 400; }
h1 { margin: 0; font-size: clamp(2.75rem, 6vw, 4.4rem); line-height: 1.08; letter-spacing: -.03em; }
h2 { margin: 0; font-size: clamp(1.45rem, 3vw, 2.15rem); line-height: 1.2; }
p { margin: 0; color: rgb(32 30 29 / 82%); font-size: 1.04rem; line-height: 1.65; }
.hero-copy > p { max-width: 31rem; }
.hero-actions { display: flex; flex-wrap: wrap; gap: .85rem; padding-top: .3rem; }
.button { border: 1px solid transparent; border-radius: 999px; font-family: var(--hz-font-heading); font-size: .9rem; padding: .85rem 1.35rem; text-decoration: none; }
.button--primary { background: var(--hz-clay); color: var(--hz-ink); }
.button--secondary { border-color: rgb(32 30 29 / 22%); }
.hero-art { display: grid; min-height: 26rem; place-content: center; position: relative; overflow: hidden; border-radius: var(--hz-radius-lg); background: linear-gradient(145deg, #d7b493, #eadbc5); box-shadow: var(--hz-shadow-lg); color: var(--hz-clay-dark); text-align: center; }
.hero-art::before, .hero-art::after { position: absolute; border: 1px solid rgb(32 30 29 / 10%); border-radius: 50%; content: ''; }
.hero-art::before { width: 22rem; height: 22rem; }.hero-art::after { width: 30rem; height: 30rem; }
.hero-art span { z-index: 1; font-family: var(--hz-font-heading); font-size: clamp(5rem, 10vw, 8rem); line-height: .85; }.hero-art span + span { color: var(--hz-olive-dark); transform: translateX(1.7rem); }.hero-art small { z-index: 1; margin-top: 1.5rem; font-weight: 700; }
.features { display: grid; grid-template-columns: repeat(4, 1fr); gap: 1.25rem; padding-top: clamp(3rem, 8vw, 5rem); }
.feature-card { display: grid; gap: .75rem; }.feature-card h2 { font-size: 1.05rem; }.feature-card p { font-size: .88rem; }.feature-icon { display: grid; width: 2.5rem; height: 2.5rem; place-items: center; border-radius: 50%; background: #ffe1d0; color: var(--hz-clay-dark); font-weight: 700; }
.path-section { display: grid; grid-template-columns: .9fr 1.1fr; gap: 3rem; margin-top: clamp(4rem, 10vw, 7rem); padding: clamp(1.75rem, 4vw, 3rem); border-radius: var(--hz-radius-lg); background: #e1eecc; }.path-section h2 { margin-top: .9rem; }.path-section ol { display: grid; gap: 1rem; list-style: none; margin: 0; padding: 0; }.path-section li { display: flex; align-items: center; gap: .9rem; font-weight: 600; }.path-section li span { display: grid; width: 2rem; height: 2rem; place-items: center; border-radius: 50%; background: var(--hz-olive-dark); color: var(--hz-paper); font-family: var(--hz-font-heading); font-size: .8rem; }
.cta { display: grid; justify-items: center; gap: 1rem; margin: clamp(4rem, 10vw, 7rem) 0 1rem; padding: clamp(2.5rem, 7vw, 4.5rem) 1.5rem; border-radius: var(--hz-radius-lg); background: var(--hz-surface); text-align: center; }.cta p { max-width: 33rem; }
footer { border-top: 1px solid rgb(32 30 29 / 16%); padding: 2rem 1.25rem; color: rgb(32 30 29 / 70%); font-size: .88rem; text-align: center; }
@media (max-width: 860px) { .hero, .path-section { grid-template-columns: 1fr; }.hero-art { min-height: 18rem; }.features { grid-template-columns: repeat(2, 1fr); } }
@media (max-width: 520px) { .features { grid-template-columns: 1fr; }.hero-art { min-height: 15rem; }.hero-art span { font-size: 4.5rem; } }
</style>
