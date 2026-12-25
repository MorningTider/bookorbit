<script setup lang="ts">
import { RouterLink } from 'vue-router'
import type { ImportDuplicateMatch, MetadataCandidate } from '@bookorbit/types'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useFanqiePreview } from './composables/useFanqiePreview'
import { BookOpen, Star, BookOpenText } from '@lucide/vue'
import SourceBookTitle from './components/SourceBookTitle.vue'
import { toDisplayCoverUrl } from '@/features/book/lib/metadata-fetch'
const props = defineProps<{
  book: MetadataCandidate
  libraryMatch?: ImportDuplicateMatch
  query?: string
  featured?: boolean
  showAuthorAction?: boolean
}>()
const emit = defineEmits<{ author: [name: string] }>()
const { t, locale } = useI18n()
const { sourceId, info, match, genres, description, synopsis, canLoad, loading, failed, loadMore } = useFanqiePreview(props)
function numberLabel(value: number) {
  return locale.value.startsWith('zh') && value >= 10000
    ? t('chapterSources.tenThousands', { amount: Math.floor(value / 1000) / 10 })
    : value.toLocaleString(locale.value)
}
const broken = ref(false)
const expanded = ref(false)
const cover = computed(() => toDisplayCoverUrl(props.book.coverUrl))
watch(sourceId, () => {
  expanded.value = false
})
watch(cover, () => {
  broken.value = false
})
function toggleSynopsis() {
  expanded.value = !expanded.value
}
function onCoverError() {
  broken.value = true
}
</script>
<template>
  <RouterLink
    v-if="libraryMatch"
    :to="`/book/${libraryMatch.bookId}`"
    class="mb-2 inline-flex items-center gap-1 self-start rounded-full px-2 py-1 text-xs font-medium"
    :class="libraryMatch.exact ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'"
    >{{ libraryMatch.exact ? '✓' : '?' }} {{ t(libraryMatch.exact ? 'importReview.inLibrary' : 'importReview.possiblyInLibrary') }} ·
    {{ libraryMatch.libraryName }}</RouterLink
  >

  <div class="flex min-w-0 flex-1 flex-col gap-3">
    <div class="flex min-w-0 items-start gap-3 sm:gap-4">
      <div
        class="flex aspect-[7/10] w-24 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted shadow-sm sm:w-28"
      >
        <img v-if="cover && !broken" :src="cover" :alt="book.title" loading="lazy" class="size-full object-cover" @error="onCoverError" />
        <BookOpen v-else class="size-8 text-muted-foreground" aria-hidden="true" />
      </div>
      <div class="min-w-0 space-y-2">
        <div class="flex flex-wrap items-center gap-2 text-xs font-medium">
          <span class="rounded-full bg-primary/10 px-2 py-0.5 text-primary">{{
            t(book.provider === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian')
          }}</span>
          <span v-if="info.status" class="rounded-full bg-muted px-2 py-0.5">{{ t(`bookFollow.status.${info.status}`) }}</span>
          <span v-if="match?.relatedHit" class="text-muted-foreground">{{ t('chapterSources.relatedHit') }}</span>
          <span v-else-if="match && match.heading !== book.title" class="text-muted-foreground">{{ t('chapterSources.aliasHit') }}</span>
        </div>
        <SourceBookTitle :book="book" :heading="match?.heading" class="text-balance text-lg font-semibold leading-snug tracking-tight" />
        <p v-if="match && match.heading !== book.title" class="break-words text-sm text-muted-foreground">
          {{ t('chapterSources.webTitle', { title: book.title }) }}
        </p>
        <div v-if="showAuthorAction && book.authors?.length" class="flex flex-wrap gap-2 text-sm font-medium">
          <button
            v-for="name in book.authors"
            :key="name"
            type="button"
            class="break-words text-primary hover:underline"
            :title="t('sourceDiscovery.author')"
            @click="emit('author', name)"
          >
            {{ name }}
          </button>
        </div>
        <p v-else class="break-words text-sm font-medium">{{ book.authors?.join('、') || t('chapterSources.unknownAuthor') }}</p>
        <p v-if="sourceId" class="break-all text-xs tabular-nums text-muted-foreground">{{ t('bookFollow.source') }} {{ sourceId }}</p>
      </div>
    </div>
    <div v-if="match?.aliases.length || match?.related.length" class="space-y-1 break-words rounded-lg bg-primary/5 px-3 py-2 text-sm">
      <p v-if="match.aliases.length">
        <span class="mr-2 font-medium text-primary">{{ t('chapterSources.aliases') }}</span>{{ match.aliases.join('、') }}
      </p>
      <p v-if="match.related.length">
        <span class="mr-2 font-medium text-primary">{{ t('chapterSources.related') }}</span>{{ match.related.join('、') }}
      </p>
    </div>
    <dl v-if="info.words || info.readers != null || info.score || info.chapterCount" class="flex flex-wrap gap-3 border-y border-border py-3">
      <div v-if="info.words" class="flex flex-1 flex-col-reverse items-center whitespace-nowrap">
        <dt class="text-xs text-muted-foreground">{{ t('chapterSources.words') }}</dt>
        <dd class="font-semibold tabular-nums">{{ numberLabel(info.words) }}</dd>
      </div>
      <div v-if="info.chapterCount" class="flex flex-1 flex-col-reverse items-center whitespace-nowrap">
        <dt class="text-xs text-muted-foreground">{{ t('chapterSources.chapters') }}</dt>
        <dd class="font-semibold tabular-nums">{{ info.chapterCount }}</dd>
      </div>
      <div v-if="info.readers != null" class="flex flex-1 flex-col-reverse items-center whitespace-nowrap">
        <dt class="text-xs text-muted-foreground">{{ t('chapterSources.readers') }}</dt>
        <dd class="font-semibold tabular-nums">{{ numberLabel(info.readers) }}</dd>
      </div>
      <div v-if="info.score" class="flex flex-1 flex-col-reverse items-center whitespace-nowrap">
        <dt class="text-xs text-muted-foreground">{{ t('chapterSources.sourceScore') }}</dt>
        <dd class="flex items-center gap-1 font-semibold tabular-nums">
          <Star class="size-3.5 fill-current text-primary" aria-hidden="true" />{{ info.score }}
        </dd>
      </div>
    </dl>
    <p v-if="info.latestChapter" class="flex items-start gap-2 break-words text-sm">
      <BookOpenText class="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" /><span>{{
        t('chapterSources.latest', { chapter: info.latestChapter })
      }}</span>
    </p>
    <div v-if="genres?.length || (sourceId && description)" class="flex flex-wrap items-center gap-1.5">
      <span v-if="sourceId && description" class="mr-1 font-semibold">{{ t('chapterSources.about') }}</span>
      <span v-for="genre in genres" :key="genre" class="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{{ genre }}</span>
    </div>
    <p :class="expanded ? '' : 'line-clamp-3'" class="whitespace-pre-line break-words text-sm leading-relaxed text-muted-foreground">
      {{ (expanded ? description : synopsis) || t('chapterSources.noSynopsis') }}
    </p>
    <div v-if="description || canLoad" class="mt-auto flex flex-wrap items-center gap-x-4 gap-y-2 text-sm text-primary">
      <button v-if="description" type="button" class="hover:underline" :aria-expanded="expanded" @click="toggleSynopsis">
        {{ t(expanded ? 'chapterSources.collapseSynopsis' : 'chapterSources.synopsis') }}
      </button>
      <button v-if="canLoad" type="button" :disabled="loading" class="hover:underline disabled:text-muted-foreground" @click="loadMore">
        {{ t(loading ? 'chapterSources.loadingDetail' : failed ? 'chapterSources.retryDetail' : 'chapterSources.moreDetail') }}
      </button>
    </div>
  </div>
</template>
