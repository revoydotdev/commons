import { createApp } from 'vue'
import Shell from './shell/Shell.vue'

const el = document.getElementById('projecthub-home')
if (el) {
  createApp(Shell).mount(el)
}
