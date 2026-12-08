<script setup lang="ts">
import type { PageAnalysis } from '../../../shared/types.ts'
import { bytes, ms } from '../../format.ts'

defineProps<{ a: PageAnalysis }>()
</script>

<template>
  <dl>
    <dt>Final address</dt>
    <dd><code>{{ a.finalUrl }}</code></dd>
    <dt>Status</dt>
    <dd class="num">{{ a.status }}</dd>
    <dt>Redirects</dt>
    <dd>
      <span v-if="!a.redirects.length" class="badge badge-good">None</span>
      <span v-else class="badge badge-medium">{{ a.redirects.length }}</span>
    </dd>
    <dt>First byte (first visit)</dt>
    <dd class="num">{{ ms(a.ttfbColdMs) }}</dd>
    <dt>First byte (repeat visits)</dt>
    <dd class="num">{{ a.ttfbWarmMs.map((x) => ms(x)).join(' · ') || '–' }}</dd>
    <dt>HTML size</dt>
    <dd class="num">{{ bytes(a.htmlBytes) }}</dd>
    <dt>Compression</dt>
    <dd>
      <span v-if="a.compression" class="badge badge-good">{{ a.compression }}</span>
      <span v-else class="badge badge-high">None</span>
    </dd>
    <dt>Cache-Control</dt>
    <dd><code>{{ a.cacheControl || '(not set)' }}</code></dd>
    <dt>Cookies set</dt>
    <dd>{{ a.setCookies.length ? a.setCookies.join(', ') : 'None' }}</dd>
    <dt>Protocol</dt>
    <dd>{{ a.protocol }}</dd>
    <dt>Server</dt>
    <dd>{{ [a.server, a.poweredBy].filter(Boolean).join(' · ') || '–' }}</dd>
    <dt>Scripts / stylesheets</dt>
    <dd class="num">
      {{ a.counts.scripts }} / {{ a.counts.stylesheets }}
      <span v-if="a.counts.renderBlockingScripts" class="muted">({{ a.counts.renderBlockingScripts }} blocking)</span>
    </dd>
    <dt>Images (lazy)</dt>
    <dd class="num">{{ a.counts.images }} ({{ a.counts.lazyImages }})</dd>
  </dl>
</template>

<style scoped>
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 7px 16px;
  margin: 0;
  font-size: 14px;
}
dt {
  color: var(--text-2);
}
dd {
  margin: 0;
  text-align: right;
  min-width: 0;
}
</style>
