<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import type { BookDetail } from '@bookorbit/types'
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import { useReadingBridge } from './composables/useReadingBridge'
import { readingBridgeLabels } from './reading-bridge-labels'
import RecapGraph from './RecapGraph.vue'

const props = defineProps<{ book: BookDetail }>()
const { locale } = useI18n()
const labels = computed(() => (locale.value?.startsWith('zh') ? readingBridgeLabels.zh : readingBridgeLabels.en))
const {
  visible,
  canRecap,
  ebooks,
  audiobooks,
  ebookId,
  audioBookId,
  files,
  fileId,
  pickFile,
  action,
  busy,
  failed,
  recap,
  chapters,
  search,
  page,
  nextAvailable,
  listen,
  read,
  generate,
  find,
  previous,
  next,
  open,
  acceptMatch,
  clear,
} = useReadingBridge(toRef(props, 'book'))
</script>

<template>
  <section v-if="visible" class="min-w-0 rounded-xl border border-border bg-card p-4 text-sm text-card-foreground">
    <div class="mb-3 flex items-center justify-between gap-2">
      <h3 class="font-semibold">{{ labels.title }}</h3>
      <button v-if="action" type="button" class="text-xs text-muted-foreground hover:text-primary" @click="clear">{{ labels.close }}</button>
    </div>
    <div v-if="ebooks.length > 1 || audiobooks.length > 1 || files.length > 1" class="mb-3 grid gap-2">
      <label v-if="ebooks.length > 1" class="grid gap-1"
        >{{ labels.ebook }}
        <ChoiceSelect v-model="ebookId" :options="ebooks" :label="labels.ebook" />
      </label>
      <label v-if="files.length > 1" class="grid gap-1"
        >{{ labels.file }}
        <ChoiceSelect :model-value="fileId" :options="files" :label="labels.file" @update:model-value="pickFile" />
      </label>
      <label v-if="audiobooks.length > 1" class="grid gap-1"
        >{{ labels.audio }}
        <ChoiceSelect v-model="audioBookId" :options="audiobooks" :label="labels.audio" />
      </label>
    </div>
    <div class="flex flex-wrap gap-2">
      <button
        v-if="audioBookId"
        type="button"
        :disabled="busy"
        class="rounded-lg border border-input px-3 py-2 hover:bg-accent disabled:opacity-50"
        @click="listen"
      >
        {{ labels.listen }}
      </button>
      <button
        v-if="audioBookId"
        type="button"
        :disabled="busy"
        class="rounded-lg border border-input px-3 py-2 hover:bg-accent disabled:opacity-50"
        @click="read"
      >
        {{ labels.read }}
      </button>
      <button
        v-if="canRecap"
        type="button"
        :disabled="busy"
        class="rounded-lg bg-primary/10 px-3 py-2 font-medium text-primary hover:bg-primary/20 disabled:opacity-50"
        @click="generate"
      >
        {{ labels.recap }}
      </button>
    </div>
    <p v-if="canRecap" class="mt-2 text-xs leading-relaxed text-muted-foreground">{{ labels.privacy }}</p>
    <div v-if="action" role="status" class="mt-3 space-y-2">
      <p v-if="busy" class="text-muted-foreground">{{ action === 'recap' ? labels.generating : labels.loading }}</p>
      <p v-else-if="failed" class="text-destructive">{{ labels.failed }}</p>
      <template v-else-if="recap">
        <template v-if="recap.outcome === 'ready'">
          <p class="text-xs text-muted-foreground">{{ labels.range }} · {{ recap.sectionCount }}</p>
          <p class="leading-relaxed whitespace-pre-line wrap-anywhere">{{ recap.summary }}</p>
          <RecapGraph :recap="recap" :label="labels.graph" />
        </template>
        <p v-else>{{ labels[recap.outcome] }}</p>
      </template>
      <template v-else-if="chapters">
        <p v-if="chapters.sourceTitle" class="text-muted-foreground">{{ labels.source }} · {{ chapters.sourceTitle }}</p>
        <button
          v-if="chapters.match"
          type="button"
          class="w-full rounded-lg bg-primary px-3 py-2 text-start text-primary-foreground"
          @click="acceptMatch"
        >
          {{ labels.match }} · {{ chapters.match.title }} · {{ labels.start }}
        </button>
        <p v-else>{{ labels.manual }}</p>
        <form class="flex items-center gap-2" @submit.prevent="find">
          <input
            v-model="search"
            type="search"
            maxlength="80"
            :placeholder="labels.prompt"
            :aria-label="labels.prompt"
            class="min-w-0 flex-1 rounded-md border border-input bg-background px-2 py-1.5"
          />
          <button type="submit" class="px-2 py-1.5 text-primary">{{ labels.find }}</button>
        </form>
        <ul v-if="chapters.chapters.length" class="max-h-56 divide-y divide-border overflow-auto rounded-lg border border-border">
          <li v-for="(chapter, index) in chapters.chapters" :key="index">
            <button type="button" class="w-full px-3 py-2 text-start hover:bg-accent" @click="open(chapter)">{{ chapter.title }}</button>
          </li>
        </ul>
        <p v-else class="text-muted-foreground">{{ labels.empty }}</p>
        <div v-if="page || nextAvailable" class="flex items-center justify-between">
          <button type="button" class="text-primary disabled:opacity-50" :disabled="!page" @click="previous">{{ labels.previous }}</button>
          <span>{{ page + 1 }}</span>
          <button type="button" class="text-primary disabled:opacity-50" :disabled="!nextAvailable" @click="next">{{ labels.next }}</button>
        </div>
      </template>
      <p v-else>{{ labels.choose }}</p>
    </div>
  </section>
</template>
