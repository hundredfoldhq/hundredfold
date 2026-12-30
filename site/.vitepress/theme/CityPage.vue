<script setup lang="ts">
import { withBase } from 'vitepress'
import { onMounted, provide, ref } from 'vue'
import CityClip from './CityClip.vue'
import CityFloor from './CityFloor.vue'
import CityLoop from './CityLoop.vue'
import CityStart from './CityStart.vue'
import { board, calendar, decide, directory, engines, loop, night, painting, phones, plaques, room, screenshot, team, workspace, type Box } from './city'

const at = ([x, y, w, h]: Box) => ({ '--x': x, '--y': y, '--w': w, '--h': h })
// Everything that moves can be paused, and starts paused for people who ask for less motion.
const resting = ref(false)
provide('resting', resting)
onMounted(() => (resting.value = matchMedia('(prefers-reduced-motion: reduce)').matches))
const REPO = 'https://github.com/hundredfoldhq/hundredfold'
</script>

<template>
  <div class="city-page">
  <div class="city" :class="{ resting }">
    <header class="sky-nav">
      <a class="mark" :href="withBase('/')"><img :src="withBase('/logo.svg')" alt="" width="40" height="40" />Hundredfold</a>
      <nav aria-label="Main">
        <a href="#lobby">Features</a>
        <a :href="withBase('/introduction')">Docs</a>
        <a :href="REPO">GitHub</a>
      </nav>
    </header>

    <main>
      <section id="sky" class="floor opening" :style="{ '--floor': 900 }" aria-labelledby="hero-title">
        <div class="scene" aria-hidden="true">
          <picture>
            <source media="(max-width: 1099px)" :srcset="painting('opening', 'phone')" width="960" height="800" />
            <img :src="painting('opening', 1440)" :srcset="`${painting('opening', 1440)} 1440w, ${painting('opening', 2160)} 2160w`" sizes="100vw" width="1440" height="900" fetchpriority="high" alt="" />
          </picture>
          <CityLoop class="wide-loop" :src="loop('opening')" />
          <CityLoop class="phone-loop" :src="loop('opening-phone')" />
        </div>
        <div class="hero-text">
          <h1 id="hero-title">Run your AI agents as&nbsp;a&nbsp;company.</h1>
          <p>Named agents, one shared board, and work that carries on without you. Hundredfold runs the agent tools you already use.</p>
          <CityStart />
        </div>
      </section>

      <CityFloor id="hero" label="apps-title" :height="1001">
        <div class="at window clip-wide" :style="at([294, 56, 834, 533])"><div class="glass"><CityClip /></div></div>
        <p class="at sill" :style="at([0, 396, 264, 231])">Talk on one&nbsp;side.</p>
        <p class="at sill" :style="at([1156, 396, 284, 231])">Your app changes on&nbsp;the&nbsp;other.</p>
        <div class="at wall centred apps" :style="at([240, 690, 960, 280])">
          <h2 id="apps-title">Build your own apps, then talk to them.</h2>
          <div class="clip-narrow"><CityClip split /></div>
          <p>Ask an agent for a small app and it opens inside your dashboard. You and your agents share the same live data, so when you ask for a change out loud, you see it happen. Apps and voice are off until you turn them on.</p>
          <p class="links"><a :href="withBase('/apps')">Custom apps</a><a :href="withBase('/voice')">Voice mode</a></p>
          <p class="small">The speech in this clip is scripted. The change in the app is real.</p>
        </div>
      </CityFloor>

      <CityFloor id="board" :height="board.height" :floor="board" />
      <CityFloor id="decide" :height="decide.height" :floor="decide" />
      <CityFloor id="team" :height="team.height" :floor="team" />
      <CityFloor id="calendar" :height="calendar.height" :floor="calendar" />

      <CityFloor id="engines" :height="engines.height" :floor="engines">
        <template #wall><p>Claude and opencode can each use several accounts. If you let it, Hundredfold uses Claude’s limit resets too.</p></template>
        <ul class="plaques" aria-label="Engines">
          <li v-for="[x, name] in plaques" :key="name" class="at" :style="at([x - 60, 1036, 120, 30])">{{ name }}</li>
        </ul>
      </CityFloor>

      <CityFloor id="workspace" :height="workspace.height" :floor="workspace" />

      <CityFloor id="reach" :height="1194">
        <div class="at wall centred" :style="at([200, 104, 1040, 216])">
          <h2 id="reach-title">Not tied to your desk.</h2>
          <p>Open the dashboard on your phone, or talk to your agents from Slack, Discord, Telegram or WhatsApp. Agents can also work on your other machines, over SSH. There are desktop, Android and iPhone apps to build from source.</p>
          <p class="links"><a :href="withBase('/connectors')">Connectors</a><a :href="withBase('/remote-execution')">Other machines</a><a :href="withBase('/desktop-and-mobile')">Desktop and phone apps</a></p>
        </div>
        <div class="phones">
          <a v-for="p in phones" :key="p.file" class="at window" :style="at(p.box)" :href="screenshot(p.file)" target="_blank" rel="noopener">
            <span class="glass"><img :src="screenshot(p.file)" :alt="`${p.alt} Opens the full picture.`" loading="lazy" decoding="async" width="780" height="1688" /></span>
          </a>
        </div>
      </CityFloor>

      <CityFloor id="night" :height="974">
        <div class="at wall centred" :style="at([252, 67, 936, 158])">
          <h2 id="night-title">Some work shouldn’t wait for you to start it.</h2>
          <p>Leave the night shift running, and come back to finished work and a short list of questions.</p>
        </div>
        <div v-for="n in night" :key="n.title" class="at wall duty" :style="at([n.x, 612, 308, 240])">
          <div class="room"><img :src="room(n.room)" :width="n.size[0]" :height="n.size[1]" alt="" loading="lazy" decoding="async" /><CityLoop class="phone-loop" :src="loop(n.room)" /></div>
          <h3>{{ n.title }}</h3>
          <p>{{ n.body }}</p>
          <p class="links"><a :href="withBase(n.link[1])">{{ n.link[0] }}</a></p>
        </div>
      </CityFloor>

      <CityFloor id="lobby" :height="1004">
        <div class="at directory" :style="at([330, 122, 780, 560])">
          <h2 id="lobby-title">What’s in the building</h2>
          <div class="directory-groups">
            <section v-for="g in directory" :key="g.title">
              <h3>{{ g.title }}</h3>
              <ul><li v-for="[text, page] in g.links" :key="page"><a :href="withBase(page)">{{ text }}</a></li></ul>
            </section>
          </div>
        </div>
      </CityFloor>

      <CityFloor id="ground" :height="1280">
        <div class="at lit" :style="at([374, 206, 692, 202])">
          <h2 id="ground-title">It runs on your machine, and it’s open source.</h2>
          <p>Your agents, Todos and chats are kept in one folder on your own computer. Hundredfold is free, MIT licensed and in beta. Agents can run commands and change files without asking, so <a :href="withBase('/security')">read about security</a> first.</p>
        </div>
        <div class="at deep" :style="at([389, 462, 662, 252])"><CityStart /></div>
        <footer class="at" :style="at([240, 1096, 960, 150])">
          <p class="links"><a :href="withBase('/install')">Install</a><a :href="withBase('/introduction')">Docs</a><a :href="REPO">GitHub</a><a :href="withBase('/security')">Security</a><a :href="withBase('/compare')">How it compares</a></p>
          <p>Hundredfold is a fork of Jinn, an MIT-licensed project, and most of the code is its authors’. <a :href="`${REPO}/blob/main/NOTICE`">See the credit</a>.</p>
        </footer>
      </CityFloor>
    </main>
  </div>
  <!-- Outside .city, so that it stays on screen all the way down. -->
  <button type="button" class="motion-toggle" :aria-label="resting ? 'Play the city' : 'Pause the city'" :title="resting ? 'Play the city' : 'Pause the city'" @click="resting = !resting">
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden="true"><path :d="resting ? 'M4 2v12l10-6z' : 'M3 2h4v12H3zM9 2h4v12H9z'" /></svg>
  </button>
  </div>
</template>
