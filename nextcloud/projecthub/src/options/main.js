import { createApp } from 'vue'
import OptionsApp from './OptionsApp.vue'
import './options.css'

const el = document.getElementById('projecthub-options')
if (el) {
  createApp(OptionsApp).mount(el)
}
