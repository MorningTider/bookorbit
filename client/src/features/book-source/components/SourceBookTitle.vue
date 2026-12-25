<script setup lang="ts">
import type { GithubSourceCandidate, MetadataCandidate } from '@bookorbit/types'
import { ExternalLink } from '@lucide/vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { sourceBookUrl } from '../composables/source-book-url'

const props = defineProps<{ book: MetadataCandidate | GithubSourceCandidate; heading?: string }>()
const { t } = useI18n()
const url = computed(() => sourceBookUrl(props.book))
const title = computed(() => props.heading || props.book.title)
</script>

<template>
  <h3 class="break-words">
    <a
      v-if="url && title"
      :href="url"
      target="_blank"
      rel="noopener noreferrer"
      :title="t('chapterSources.openOriginal')"
      :aria-label="`${title} · ${t('chapterSources.openOriginal')}`"
      class="rounded-sm underline-offset-4 hover:text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {{ title }}<ExternalLink class="ms-1.5 inline size-3.5 align-baseline text-primary" aria-hidden="true" />
    </a>
    <template v-else>{{ title }}</template>
  </h3>
</template>
