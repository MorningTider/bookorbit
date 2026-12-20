<script setup lang="ts">
import { RouterLink } from 'vue-router'
import type { ImportDuplicateMatch } from '@bookorbit/types'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { BookOpen } from '@lucide/vue'
import type { MetadataCandidate } from '@bookorbit/types'
import { toDisplayCoverUrl } from '@/features/book/lib/metadata-fetch'
const props = defineProps<{ book: MetadataCandidate; libraryMatch?: ImportDuplicateMatch }>()
const { t } = useI18n()
const broken = ref(false)
const expanded = ref(false)
const cover = computed(() => toDisplayCoverUrl(props.book.coverUrl))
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

  <div class="flex min-w-0 flex-1 gap-4">
    <div class="flex h-36 w-24 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted">
      <img v-if="cover && !broken" :src="cover" :alt="book.title" loading="lazy" class="size-full object-cover" @error="onCoverError" />
      <BookOpen v-else class="size-8 text-muted-foreground" aria-hidden="true" />
    </div>
    <div class="min-w-0 space-y-2">
      <span class="inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">{{
        t(book.provider === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian')
      }}</span>
      <h3 class="break-words text-base font-semibold">{{ book.title }}</h3>
      <p class="text-sm text-muted-foreground">{{ book.authors?.join('、') || t('chapterSources.unknownAuthor') }}</p>
      <p v-if="book.provider === 'fanqie' && book.providerId" class="break-all text-xs text-muted-foreground">
        {{ t('bookFollow.source') }} {{ book.providerId }}
      </p>
      <p v-if="book.genres?.length" class="text-xs text-muted-foreground">{{ book.genres.join(' · ') }}</p>
      <p :class="expanded ? '' : 'line-clamp-3'" class="whitespace-pre-line break-words text-sm text-muted-foreground">
        {{ book.description || t('chapterSources.noSynopsis') }}
      </p>
      <button v-if="book.description" type="button" class="text-sm text-primary hover:underline" :aria-expanded="expanded" @click="toggleSynopsis">
        {{ t(expanded ? 'chapterSources.collapseSynopsis' : 'chapterSources.synopsis') }}
      </button>
    </div>
  </div>
</template>
