import { createApp } from 'vue'
import App from './App.vue'
import { pinia } from './app/pinia'
import { router } from './app/router'
import './assets/global.css'

createApp(App).use(pinia).use(router).mount('#app')
