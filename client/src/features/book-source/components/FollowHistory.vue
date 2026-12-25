<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { formatDateTime } from '@/i18n/formatters'
import { followLabels as labels } from '../my-follows-labels'
import { pageSize, useFollowDetails, useFollowReviewMessage } from '../composables/useMyFollows'
const props = defineProps<{ bookId: number; canCompare: boolean }>()
const { t } = useI18n()
const describeError = useFollowReviewMessage()
const { opened, records, comparison, loading, error, page, history, compare, previous, next } = useFollowDetails(props.bookId)
function operation(value: string) {
  return labels.operations[value as keyof typeof labels.operations] ?? value
}
</script>
<template>
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
    <slot />
    <button type="button" class="text-primary hover:underline" :aria-expanded="opened === 'history'" @click="history">{{ labels.history }}</button>
    <button v-if="canCompare" type="button" class="text-primary hover:underline" :aria-expanded="opened === 'compare'" @click="compare">
      {{ labels.compare }}
    </button>
  </div>
  <div v-if="opened" class="rounded-lg border bg-background p-3 text-sm">
    <p v-if="loading" role="status">{{ labels.loading }}</p>
    <p v-else-if="error" role="alert" class="text-destructive">{{ error }}</p>
    <template v-else-if="opened === 'history'">
      <p v-if="!records.length" class="text-muted-foreground">{{ labels.noHistory }}</p>
      <ol class="divide-y">
        <li v-for="run in records" :key="run.id" class="flex flex-wrap items-baseline gap-x-4 gap-y-1 py-2">
          <time v-if="run.startedAt" :datetime="run.startedAt" class="text-muted-foreground">{{ formatDateTime(new Date(run.startedAt)) }}</time>
          <span class="font-medium">{{ operation(run.operation) }} · {{ t(`bookFollow.jobStatus.${run.result}`) }}</span>
          <span v-if="run.chapterCountBefore !== null && run.chapterCountAfter !== null"
            >{{ run.chapterCountBefore }} → {{ run.chapterCountAfter }}</span
          >
          <span v-if="run.availableChapters">{{ t('bookFollow.available', { count: run.availableChapters }) }}</span>
          <span v-if="run.durationMs !== null" class="text-muted-foreground">{{ run.durationMs }} ms</span>
          <span v-if="run.firstAddedTitle" class="wrap-anywhere">{{ run.firstAddedTitle }}</span>
          <p v-if="run.error" class="w-full wrap-anywhere text-destructive">{{ describeError(run.error) }}</p>
        </li>
      </ol>
      <div v-if="page > 1 || records.length === pageSize" class="mt-2 flex items-center gap-3">
        <button type="button" class="text-primary disabled:opacity-50" :disabled="page <= 1" @click="previous">{{ labels.previous }}</button>
        {{ page }}
        <button type="button" class="text-primary disabled:opacity-50" :disabled="records.length < pageSize" @click="next">{{ labels.next }}</button>
      </div>
    </template>
    <template v-else-if="comparison">
      <p class="mb-2 wrap-anywhere font-medium">{{ comparison.sourceTitle }}</p>
      <p v-if="comparison.localChanged" class="mb-2 text-muted-foreground">{{ labels.changed }}</p>
      <table class="w-full table-fixed text-left">
        <thead class="text-muted-foreground">
          <tr>
            <th class="w-12">#</th>
            <th>{{ labels.local }} ({{ comparison.localCount }})</th>
            <th>{{ labels.remote }} ({{ comparison.sourceCount }})</th>
            <th class="w-16">{{ labels.state }}</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="row in comparison.rows"
            :key="row.position"
            class="border-t align-top"
            :class="{ 'bg-primary/10': row.position === comparison.position }"
          >
            <td class="py-2">{{ row.position }}</td>
            <td class="wrap-anywhere py-2 pr-2">{{ row.local ?? '-' }}</td>
            <td class="wrap-anywhere py-2 pr-2">{{ row.source ?? '-' }}</td>
            <td class="py-2">{{ labels.comparison[row.state] }}</td>
          </tr>
        </tbody>
      </table>
    </template>
  </div>
</template>
