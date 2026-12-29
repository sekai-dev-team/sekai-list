import { createApp } from 'vue'
import './styles/app.css'
import './styles/agent-fixes.css'
import './styles/agent-workspace.css'
import './styles/quick-chat.css'
import App from './App.vue'
import { setupPWA } from './pwa.ts'

createApp(App).mount('#app')
setupPWA()
