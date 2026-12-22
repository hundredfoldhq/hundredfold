<script setup lang="ts">
import { life, layer, picture, sprites } from './city'
import CityLife from './CityLife.vue'

const srcset = (n: string) => `${layer(n, 1440)} 1440w, ${layer(n, 2160)} 2160w`
// Fixed positions, so the server and the browser draw the same sky.
const stars = Array.from({ length: 46 }, (_, i) => ({ x: (i * 397) % 1440, y: 14 + ((i * 211) % 470), s: 1.4 + ((i * 7) % 5) * 0.45, d: (i * 1.3) % 7 }))
  .filter(({ x, y }) => x < 230 || x > 1210 || y < 90 || y > 390) // none behind the words
const windows = Array.from({ length: 22 }, (_, i) => ({ x: 372 + ((i * 163) % 720), y: 640 + ((i * 47) % 118), d: (i * 0.9) % 8 }))
</script>

<template>
  <div class="scene" aria-hidden="true"><div class="stage">
    <img class="layer" :src="layer('back', 1440)" :srcset="srcset('back')" sizes="(max-width: 1099px) 210vw, 100vw" fetchpriority="high" alt="" />
    <span v-for="(s, i) in stars" :key="`s${i}`" class="star" :style="{ '--x': s.x, '--y': s.y, '--s': s.s, '--d': `${-s.d}s` }" />
    <span v-for="n in 4" :key="`m${n}`" class="shooting" :class="`shooting-${n}`" />
    <span v-for="(s, i) in windows" :key="`w${i}`" class="lamp" :style="{ '--x': s.x, '--y': s.y, '--d': `${-s.d}s` }" />
    <img class="airship airship-far" :src="picture('airship')" alt="" />
    <span class="rail" />
    <img class="train" :src="picture('train')" alt="" />
    <img class="airship airship-near" :src="picture('airship')" alt="" />
    <img class="layer" :src="layer('mid', 1440)" :srcset="srcset('mid')" sizes="(max-width: 1099px) 210vw, 100vw" alt="" />
    <span v-for="n in 3" :key="`d${n}`" class="drone" :class="`drone-${n}`"><i :style="{ backgroundImage: `url(${sprites.drone.src})` }" /></span>
    <img class="layer" :src="layer('front', 1440)" :srcset="srcset('front')" sizes="(max-width: 1099px) 210vw, 100vw" alt="" />
    <CityLife :walkers="life.sky" />
    <img class="roof" :src="layer('roof', 1440)" :srcset="srcset('roof')" sizes="(max-width: 1099px) 210vw, 100vw" alt="" />
  </div></div>
</template>
