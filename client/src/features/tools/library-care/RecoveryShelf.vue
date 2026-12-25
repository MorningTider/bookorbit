<script setup lang="ts">
import { ArchiveRestore, ShieldCheck, RefreshCw } from '@lucide/vue'
import { RECOVERY_DAYS } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import { formatBytes } from '@/lib/formatting'
import { useRecoveryShelf } from './composables/useRecoveryShelf'
import { useI18n } from 'vue-i18n'
const { t, locale } = useI18n()
function date(value: string) {
  return new Date(value).toLocaleString(locale.value)
}
const { allowed, writable, busy, page, before, preview, error, message, first, next, toggle, inspect, cancel, restore } = useRecoveryShelf()
</script>
<template>
  <section v-if="allowed" class="space-y-4 text-sm" :aria-busy="busy">
    <div class="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-border bg-card p-4">
      <div class="min-w-0 flex-1 basis-72">
        <h2 class="flex items-center gap-2 font-semibold">
          <ShieldCheck class="size-5" :class="page?.enabled ? 'text-primary' : 'text-muted-foreground'" aria-hidden="true" />{{ t('recovery.title') }}
        </h2>
        <p class="mt-2 max-w-prose text-muted-foreground">{{ t('recovery.hint', { days: RECOVERY_DAYS }) }}</p>
      </div>
      <Button v-if="page && writable" :variant="page.enabled ? 'outline' : 'default'" :disabled="busy" :aria-pressed="page.enabled" @click="toggle">{{
        t(page.enabled ? 'recovery.disable' : 'recovery.enable')
      }}</Button>
    </div>
    <div class="flex flex-wrap items-center gap-2">
      <h2 class="me-auto font-semibold">{{ t('recovery.retained') }}</h2>
      <Button size="sm" variant="outline" :disabled="busy" @click="first"
        ><RefreshCw class="size-4" :class="{ 'animate-spin': busy }" aria-hidden="true" />{{
          t(before ? 'recovery.latest' : 'recovery.retry')
        }}</Button
      >
    </div>
    <p v-if="message" role="status" class="text-primary">{{ t(`recovery.${message}`) }}</p>
    <p v-if="error" role="alert" class="text-destructive">{{ t(`recovery.${error}`) }}</p>
    <p v-if="page && !page.items.length" class="rounded-xl border border-dashed border-border p-6 text-center text-muted-foreground">
      {{ t('recovery.empty') }}
    </p>
    <ul v-else-if="page" class="divide-y divide-border rounded-xl border border-border bg-card">
      <li v-for="copy in page.items" :key="copy.id" class="space-y-3 p-4">
        <div class="flex flex-wrap items-center gap-3">
          <div class="min-w-0 flex-1 basis-60">
            <div class="flex items-start gap-2">
              <span class="shrink-0 rounded bg-muted px-2 py-0.5 text-xs">{{ t(`recovery.${copy.action}`) }}</span><span
                class="font-medium break-all"
                >{{ copy.name }}</span
              >
            </div>
            <div class="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              <span>{{ formatBytes(copy.size) }}</span><span>{{ t('recovery.saved', { date: date(copy.savedAt) }) }}</span
              ><span>{{ t('recovery.expires', { date: date(copy.expiresAt) }) }}</span>
            </div>
          </div>
          <span v-if="copy.restoredAt" class="text-muted-foreground">{{ t('recovery.restored') }}</span>
          <Button v-else-if="writable" size="sm" variant="outline" :disabled="busy" :aria-expanded="preview?.id === copy.id" @click="inspect(copy.id)"
            ><ArchiveRestore class="size-4" aria-hidden="true" />{{ t('recovery.inspect') }}</Button
          >
        </div>
        <div v-if="preview?.id === copy.id" class="space-y-2 rounded-lg bg-muted/60 p-3" role="status">
          <p class="break-all font-medium">{{ preview.library }} / {{ preview.relativePath }}</p>
          <p v-if="preview.reason" class="text-destructive">{{ t(`recovery.${preview.reason}`) }}</p>
          <p v-else>{{ t(copy.action === 'toc' ? 'recovery.undo' : 'recovery.copy') }}</p>
          <div class="flex flex-wrap justify-end gap-2">
            <Button size="sm" variant="ghost" @click="cancel">{{ t('recovery.cancel') }}</Button>
            <Button v-if="preview.allowed && writable" size="sm" :disabled="busy" @click="restore">{{ t('recovery.confirm') }}</Button>
          </div>
        </div>
      </li>
    </ul>
    <Button v-if="page?.next" variant="outline" :disabled="busy" @click="next">{{ t('recovery.next') }}</Button>
  </section>
</template>
