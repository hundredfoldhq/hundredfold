import DefaultTheme from 'vitepress/theme'
import { h } from 'vue'
import type { Theme } from 'vitepress'
import CityPage from './CityPage.vue'
import './fonts.css'
import './style.css'
import './city.css'

export default {
  extends: DefaultTheme,
  Layout: () => h(DefaultTheme.Layout, null, {}),
  enhanceApp({ app }) {
    app.component('CityPage', CityPage)
  },
} satisfies Theme
