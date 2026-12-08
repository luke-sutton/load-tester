<script setup lang="ts">
import { onMounted, ref } from 'vue'
import type { TestConfig } from '../shared/types.ts'
import { api, loadSession, session } from './api.ts'
import ConfigPanel from './components/ConfigPanel.vue'
import Dashboard from './components/Dashboard.vue'
import LoginPanel from './components/LoginPanel.vue'
import { useTestRun } from './composables/useTestRun.ts'

const { state, start, stop, reset } = useTestRun()
onMounted(loadSession)

async function logout() {
  await api('/api/logout', {})
  reset()
  session.authenticated = false
}
const mode = ref<TestConfig['mode']>('load')

function onStart(config: TestConfig) {
  mode.value = config.mode
  void start(config)
}
</script>

<template>
  <div class="app">
    <header class="top">
      <div>
        <h1>Site Load Tester</h1>
        <p class="muted">Load, performance and stress testing with built-in safety limits and Umbraco checks.</p>
      </div>
      <button v-if="session.authRequired && session.authenticated" class="btn btn-sm" type="button" @click="logout">Log out</button>
    </header>

    <LoginPanel v-if="session.checked && session.authRequired && !session.authenticated" />
    <template v-else-if="session.checked">
    <section class="panel">
      <ConfigPanel :running="state.status === 'running'" @start="onStart" @stop="stop" />
    </section>

    <p v-if="state.status === 'running'" class="keep-open muted">Keep this page open while the test runs. Closing it stops the test.</p>
    <p v-if="state.status === 'failed' && state.error && !state.analysis" class="error" role="alert">{{ state.error }}</p>

    <Dashboard v-if="state.status !== 'idle' && !(state.status === 'failed' && !state.analysis)" :state="state" :mode="mode" />

    <section v-else-if="state.status === 'idle'" class="intro">
      <div>
        <h2>How it stays safe</h2>
        <ul>
          <li>Honours robots.txt, including Crawl-delay, and identifies itself in every request.</li>
          <li>Caps requests per second across all users, not just the number of users.</li>
          <li>Stops on its own if the site slows sharply, errors, or sends 429/503.</li>
          <li>Unverified sites get a light test only; stress testing needs proof of ownership.</li>
          <li>Only fetches public pages with GET. Never submits forms or logs in.</li>
        </ul>
      </div>
      <div>
        <h2>What you get</h2>
        <ul>
          <li>Response times, throughput and errors under load, live.</li>
          <li>Server, caching, compression and page weight checks.</li>
          <li>Umbraco detection with specific advice: image crops, caching, backoffice exposure.</li>
          <li>A prioritised list of what to fix first.</li>
        </ul>
      </div>
    </section>
    </template>
  </div>
</template>

<style scoped>
.app {
  max-width: 1360px;
  margin: 0 auto;
  padding: 28px 24px 60px;
  display: grid;
  gap: 20px;
}
h1 {
  font-size: 24px;
  font-weight: 700;
}
.top {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 16px;
}
.keep-open {
  margin: -8px 0 0;
  font-size: 13px;
}
.top p {
  margin: 4px 0 0;
}
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 18px;
}
.error {
  margin: 0;
  padding: 12px 14px;
  border-radius: 10px;
  background: color-mix(in srgb, var(--critical) 12%, transparent);
  color: var(--critical-text);
}
.intro {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 16px;
}
.intro > div {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px;
}
.intro h2 {
  font-size: 15px;
  margin-bottom: 8px;
}
.intro ul {
  margin: 0;
  padding-left: 18px;
  display: grid;
  gap: 6px;
  font-size: 14px;
  color: var(--text-2);
}
@media (max-width: 720px) {
  .intro {
    grid-template-columns: 1fr;
  }
}
</style>
