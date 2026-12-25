<script setup lang="ts">
import { computed, ref } from 'vue'
import { LIBRARY_CARE_SCOPES } from '@bookorbit/types'
import { ArrowRight, Loader2, ScanSearch } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import MoveToLibrarySheet from '@/features/book/components/MoveToLibrarySheet.vue'
import RecoveryShelf from './RecoveryShelf.vue'
import { useLibraryCare } from './composables/useLibraryCare'
import { useI18n } from 'vue-i18n'
const { t } = useI18n()
const recovery = ref(false)
const {
  allowed,
  scope,
  libraryId,
  options,
  busy,
  error,
  total,
  page,
  correction,
  moved,
  start,
  next,
  stop,
  suggestion,
  preview,
  mayCorrect,
  close,
  onMoved,
} = useLibraryCare()
const scopes = computed(() => LIBRARY_CARE_SCOPES.map((value) => ({ value, label: t(`care.${value}`) })))
function showRecovery() {
  stop()
  recovery.value = true
}
function showChecks() {
  recovery.value = false
}
</script>
<template>
  <div v-if="allowed" class="h-full overflow-y-auto pe-1 pb-6">
    <div class="mb-4 inline-flex rounded-lg border border-border bg-muted/50 p-1">
      <Button size="sm" :variant="recovery ? 'ghost' : 'secondary'" :aria-pressed="!recovery" @click="showChecks">{{ t('care.check') }}</Button>
      <Button size="sm" :variant="recovery ? 'secondary' : 'ghost'" :aria-pressed="recovery" @click="showRecovery">{{ t('care.recover') }}</Button>
    </div>
    <RecoveryShelf v-if="recovery" />
    <section v-else class="space-y-4 text-sm">
      <div class="space-y-3 rounded-xl border border-border bg-card p-4">
        <div class="flex flex-wrap items-center gap-3">
          <ChoiceSelect v-model="libraryId" :options="options" :label="t('care.library')" />
          <ChoiceSelect v-model="scope" :options="scopes" :label="t('care.scope')" />
          <Button v-if="!busy" :disabled="!libraryId" @click="start"
            ><ScanSearch class="size-4" aria-hidden="true" />{{ t(page || error ? 'care.restart' : 'care.start') }}</Button
          >
          <Button v-else variant="outline" @click="stop"><Loader2 class="size-4 animate-spin" aria-hidden="true" />{{ t('care.cancel') }}</Button>
        </div>
        <p class="text-muted-foreground">{{ t(`care.${scope}Hint`) }}</p>
        <p v-if="scope === 'files'" class="text-xs text-muted-foreground">{{ t('care.moveHint') }}</p>
      </div>
      <p v-if="error" role="alert" class="text-destructive">{{ t(`care.${error}`) }}</p>
      <p v-if="moved" role="status">{{ t('care.moved') }}</p>
      <div v-if="page || busy" class="flex flex-wrap items-center gap-3" role="status">
        <span>{{ t('care.count', { count: total }) }}</span>
        <span v-if="busy">{{ t('care.running') }}</span>
        <span v-else-if="page">{{ t(scope === 'moves' ? 'care.recordCount' : 'care.summary', { count: page.items.length }) }}</span>
        <span v-if="!busy && page && !page.nextCursor" class="text-muted-foreground">{{ t('care.finish') }}</span>
        <Button v-if="page?.nextCursor && !busy && !error" variant="outline" @click="next"
          >{{ t('care.next') }}<ArrowRight class="size-4" aria-hidden="true"
        /></Button>
      </div>
      <p v-if="page && !page.items.length && !busy && !error" class="text-muted-foreground">
        {{ t(scope === 'moves' ? 'care.noHistory' : 'care.empty') }}
      </p>
      <ul v-if="page?.items.length" class="divide-y divide-border rounded-xl border border-border bg-card">
        <li v-for="(item, index) in page.items" :key="index" class="flex flex-wrap items-center justify-between gap-3 p-4">
          <div class="min-w-0 flex-1 basis-60 space-y-1.5 wrap-anywhere">
            <RouterLink
              v-if="item.bookId"
              :to="{ name: 'book-detail', params: { bookId: item.bookId } }"
              class="font-medium text-primary hover:underline"
              >{{ item.title }}</RouterLink
            >
            <p v-else class="font-medium">{{ item.title }}</p>
            <time v-if="item.movedAt" class="block text-xs text-muted-foreground" :datetime="item.movedAt">{{
              new Date(item.movedAt).toLocaleString()
            }}</time>
            <p v-if="item.path" class="font-mono text-xs text-muted-foreground">{{ item.path }}</p>
            <div class="flex flex-wrap gap-1">
              <span v-for="issue in item.issues" :key="issue" class="rounded-md bg-muted px-2 py-1 text-xs">{{ t(`care.${issue}`) }}</span>
            </div>
            <p v-if="suggestion(item)" class="text-xs">{{ t(item.previousLibraryId ? 'care.previous' : 'care.target') }} · {{ suggestion(item) }}</p>
          </div>
          <Button v-if="mayCorrect(item)" variant="outline" :disabled="busy" @click="preview(item)">{{
            t(item.previousLibraryId ? 'care.restore' : 'care.preview')
          }}</Button>
        </li>
      </ul>
    </section>
    <MoveToLibrarySheet
      v-if="correction?.bookId && libraryId"
      open
      :selected-count="1"
      :selection-payload="{ bookIds: [correction.bookId] }"
      :correction="{
        libraryId: correction.previousLibraryId ?? libraryId,
        folderId: correction.suggestedFolderId,
        source: correction.path || correction.title,
      }"
      @update:open="close"
      @moved="onMoved"
    />
  </div>
</template>
