<script setup lang="ts">
import type { MetadataCandidate } from '@bookorbit/types'
import { ListTree, ExternalLink } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { useI18n } from 'vue-i18n'
import { useSourceCatalog } from '../composables/useSourceDiscovery'
const props = defineProps<{ book: MetadataCandidate }>()
const { t } = useI18n()
const { page, loading, error, open, toggle, previous, next, publicSample } = useSourceCatalog(props)
</script>
<template>
  <div class="space-y-2 text-sm">
    <Button variant="outline" type="button" :aria-expanded="open" class="w-full" @click="toggle"
      ><ListTree class="size-4" aria-hidden="true" />{{ t(open ? 'sourceDiscovery.hideCatalog' : 'sourceDiscovery.catalog') }}</Button
    >
    <div v-if="open" class="space-y-2 rounded-lg border border-border bg-card p-3">
      <p v-if="loading" role="status">{{ t('sourceDiscovery.loading') }}</p>
      <p v-if="error" role="alert" class="break-words text-destructive">{{ error }}</p>
      <template v-if="page">
        <p class="font-medium">
          {{ t('sourceDiscovery.total', { total: page.total, available: page.total - page.excluded - page.webLocked, excluded: page.excluded }) }}
        </p>
        <p v-if="book.provider === 'qidian'" class="text-muted-foreground">{{ t('sourceDiscovery.selection') }}</p>
        <p v-else-if="page.excluded" class="text-destructive">{{ t('sourceDiscovery.partial') }}</p>
        <p v-if="page.webLocked" class="text-muted-foreground">{{ t('sourceDiscovery.webLocked', { count: page.webLocked }) }}</p>
        <ol :key="page.offset" class="max-h-64 divide-y divide-border overflow-y-auto">
          <li v-for="chapter in page.chapters" :key="chapter.id" class="flex items-center justify-between gap-2 py-2">
            <span class="min-w-0 wrap-anywhere">{{ chapter.title }}</span>
            <a
              v-if="publicSample(chapter)"
              :href="publicSample(chapter)"
              target="_blank"
              rel="noopener noreferrer"
              :aria-label="chapter.title + ' · ' + t('sourceDiscovery.privateSample')"
              class="inline-flex shrink-0 items-center gap-1 text-primary hover:underline"
              >{{ t('sourceDiscovery.sample') }}<ExternalLink class="size-3" aria-hidden="true"
            /></a>
            <span v-else class="shrink-0 text-muted-foreground">{{
              t(chapter.access === 'web-locked' ? 'sourceDiscovery.locked' : 'sourceDiscovery.restricted')
            }}</span>
          </li>
        </ol>
        <div v-if="page.offset || page.nextOffset" class="flex gap-2">
          <Button variant="outline" size="sm" type="button" :disabled="loading || !page.offset" @click="previous">{{
            t('sourceDiscovery.previous')
          }}</Button>
          <Button variant="outline" size="sm" type="button" :disabled="loading || !page.nextOffset" @click="next">{{
            t('sourceDiscovery.next')
          }}</Button>
        </div>
      </template>
    </div>
  </div>
</template>
