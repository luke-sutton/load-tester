<script setup lang="ts">
import { ref } from 'vue'
import { api, readError, session } from '../api.ts'

const password = ref('')
const error = ref<string | null>(null)
const busy = ref(false)

async function login() {
  busy.value = true
  error.value = null
  const res = await api('/api/login', { password: password.value })
  busy.value = false
  if (res.ok) {
    session.authenticated = true
    password.value = ''
  } else error.value = await readError(res)
}
</script>

<template>
  <div class="login">
    <div v-if="session.setupError" class="card">
      <h2>Setup needed</h2>
      <p>{{ session.setupError }}</p>
      <p class="muted">See "Deploying to Netlify" in the README.</p>
    </div>
    <form v-else class="card" @submit.prevent="login">
      <h2>Log in</h2>
      <p class="muted">This tester is private. Enter the password set in APP_PASSWORD.</p>
      <label for="pw" class="sr">Password</label>
      <input id="pw" v-model="password" type="password" autocomplete="current-password" placeholder="Password" required autofocus />
      <p v-if="error" class="err" role="alert">{{ error }}</p>
      <button class="btn btn-primary" type="submit" :disabled="busy || !password">{{ busy ? 'Checking…' : 'Log in' }}</button>
    </form>
  </div>
</template>

<style scoped>
.login {
  display: grid;
  place-items: center;
  padding: 40px 0;
}
.card {
  width: min(400px, 100%);
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  box-shadow: var(--shadow);
  padding: 24px;
  display: grid;
  gap: 12px;
}
h2 {
  font-size: 18px;
}
p {
  margin: 0;
  font-size: 14px;
}
input {
  font-size: 16px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--border);
  background: var(--surface);
}
.err {
  color: var(--critical-text);
}
.sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
}
</style>
