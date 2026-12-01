<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import EpubTocDialog from '@/features/book/components/detail/files/EpubTocDialog.vue'
import { useEpubTocTool } from './useEpubTocTool'
const { t } = useI18n()
const { picker, canUse, results, detail, files, target, loading, failed, search, selectBook, openFile, close } = useEpubTocTool()
</script>
<template>
  <section class="h-full space-y-4 overflow-auto" :aria-label="t('epubToc.title')">
    <h1 class="text-lg font-semibold">{{ t('epubToc.title') }}</h1>
    <p class="text-sm text-muted-foreground">{{ t('epubToc.toolHint') }}</p>
    <p v-if="!canUse" role="alert">{{ t('epubToc.noPermission') }}</p>
    <template v-else>
      <input
        type="search"
        class="h-10 w-full rounded border border-input bg-background px-3 md:max-w-xl"
        :value="picker.query.value"
        :aria-label="t('epubToc.searchBooks')"
        :placeholder="t('epubToc.searchBooks')"
        @input="search"
      />
      <p v-if="picker.searching.value || loading" role="status">{{ t('epubToc.loading') }}</p>
      <p v-if="picker.failed.value || failed" role="alert">{{ t('epubToc.loadFailed') }}</p>
      <ul class="grid gap-2 md:grid-cols-2">
        <li v-for="book in results" :key="book.id">
          <button type="button" class="w-full rounded border border-border bg-card px-4 py-3 text-start hover:bg-muted" @click="selectBook(book)">
            {{ book.title }}<span class="block text-xs text-muted-foreground">{{ book.authors.join(', ') }}</span>
          </button>
        </li>
      </ul>
      <p v-if="picker.query.value.trim() && !picker.searching.value && !picker.failed.value && !results.length">{{ t('epubToc.noBooks') }}</p>
      <section v-if="detail" class="space-y-2 rounded border border-border bg-card p-4">
        <h2 class="font-medium">{{ detail.title }}</h2>
        <p v-if="detail.libraryReadOnly">{{ t('library.readOnly.reason') }}</p>
        <p v-if="!files.length">{{ t('epubToc.noEpub') }}</p>
        <button
          v-for="file in files"
          :key="file.id"
          type="button"
          :disabled="detail.libraryReadOnly"
          class="block w-full rounded border border-border px-3 py-2 text-start hover:bg-muted"
          @click="openFile(file.id)"
        >
          {{ file.filename }} · {{ t('epubToc.entry') }}
        </button>
      </section>
      <EpubTocDialog v-if="target" :book-id="target.bookId" :file-id="target.fileId" @close="close" @saved="close" />
    </template>
  </section>
</template>
