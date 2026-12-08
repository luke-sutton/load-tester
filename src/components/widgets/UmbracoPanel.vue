<script setup lang="ts">
import type { UmbracoInfo } from '../../../shared/types.ts'

defineProps<{ info: UmbracoInfo }>()
</script>

<template>
  <div class="umb">
    <div class="head">
      <span v-if="info.detected" class="badge badge-good">Detected</span>
      <span v-else class="badge badge-neutral">Not detected</span>
      <span class="muted">Confidence: {{ info.confidence }}</span>
    </div>
    <dl>
      <dt>Version</dt>
      <dd>{{ info.versionHint ?? 'Unknown' }}</dd>
      <dt>Backoffice (/umbraco)</dt>
      <dd>
        <span v-if="info.backofficeExposed === true" class="badge badge-medium">Publicly reachable</span>
        <span v-else-if="info.backofficeExposed === false" class="badge badge-good">Not public</span>
        <span v-else class="muted">Not checked</span>
      </dd>
      <dt>Media images on page</dt>
      <dd class="num">{{ info.mediaImages }}</dd>
      <template v-if="info.mediaImages">
        <dt>Served at original size</dt>
        <dd class="num">{{ info.mediaImagesWithoutResize }} of {{ info.mediaImages }}</dd>
        <dt>Not WebP/AVIF</dt>
        <dd class="num">{{ info.mediaImagesWithoutModernFormat }} of {{ info.mediaImages }}</dd>
      </template>
    </dl>
    <details v-if="info.signals.length">
      <summary>What was detected ({{ info.signals.length }})</summary>
      <ul>
        <li v-for="s in info.signals" :key="s">{{ s }}</li>
      </ul>
    </details>
  </div>
</template>

<style scoped>
.umb {
  display: grid;
  gap: 10px;
  font-size: 14px;
}
.head {
  display: flex;
  gap: 10px;
  align-items: center;
}
dl {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 6px 16px;
  margin: 0;
}
dt {
  color: var(--text-2);
}
dd {
  margin: 0;
  text-align: right;
}
summary {
  cursor: pointer;
  color: var(--accent);
  font-size: 13px;
}
ul {
  margin: 6px 0 0;
  padding-left: 18px;
  font-size: 13px;
}
</style>
