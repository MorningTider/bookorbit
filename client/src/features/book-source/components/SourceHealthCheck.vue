<script setup lang="ts">
import { Activity, Loader2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import { useSourceHealth } from '../composables/useSourceDiscovery'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
const { health, loading, error, check } = useSourceHealth()
</script>
<template>
  <div class="space-y-2 text-sm">
    <Button type="button" variant="outline" size="sm" :disabled="loading" @click="check">
      <Loader2 v-if="loading" class="size-4 animate-spin" aria-hidden="true" /><Activity v-else class="size-4" aria-hidden="true" />{{
        t(loading ? 'sourceDiscovery.checking' : 'sourceDiscovery.health')
      }}
    </Button>
    <p v-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <div v-if="health" role="status" class="space-y-2 rounded-lg border border-border p-3">
      <ul class="flex flex-wrap gap-2">
        <template v-for="row in health" :key="row.source">
          <li class="rounded-md bg-muted px-2 py-1" :class="{ 'text-destructive': row.state === 'unavailable' }">
            {{ t(row.source === 'github' ? 'sourceDiscovery.index' : row.source === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian') }} ·
            {{ t(`sourceDiscovery.${row.state}`) }}
          </li>
          <li v-if="row.downloader" class="rounded-md bg-muted px-2 py-1" :class="{ 'text-destructive': row.downloader === 'unavailable' }">
            {{ t('sourceDiscovery.downloader') }} · {{ t(`sourceDiscovery.${row.downloader}`) }}
          </li>
        </template>
      </ul>
      <p class="text-xs text-muted-foreground">{{ t('sourceDiscovery.healthHelp') }}</p>
    </div>
  </div>
</template>
