<script setup lang="ts">
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import { useI18n } from 'vue-i18n'
import { computed, onMounted } from 'vue'
import { RouterLink } from 'vue-router'
import { Loader2 } from '@lucide/vue'
import { Button } from '@/components/ui/button'
import ImportReviewDialog from '@/features/import-review/ImportReviewDialog.vue'
import ImportReviewQueue from '@/features/import-review/ImportReviewQueue.vue'
import ConfirmDialog from '@/components/ui/ConfirmDialog.vue'
import SourceFilterBar from './components/SourceFilterBar.vue'
import SourceHealthCheck from './components/SourceHealthCheck.vue'
import SourceCatalogPreview from './components/SourceCatalogPreview.vue'
import SourceBookPreview from './SourceBookPreview.vue'
import SourceBookTitle from './components/SourceBookTitle.vue'
import ChapterRuleManager from './ChapterRuleManager.vue'
import { githubSourceError } from './composables/github-source-errors'
import { useFanqieAcquisition } from './composables/useFanqieAcquisition'
import { useSourceJobBulk } from './composables/useSourceJobBulk'

const { t, locale } = useI18n()
function taskTime(value: string) {
  return new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(value))
}
function taskSource(source?: string) {
  if (source === 'github') return 'GitHub'
  return source === 'qidian' ? t('chapterSources.qidian') : !source || source === 'fanqie' ? t('chapterSources.fanqie') : source
}
const {
  filters,
  resetFilters,
  author,
  searchAuthor,
  backToResults,
  hasCandidates,
  canAutoFollow,
  autoFollow,
  moreOffset,
  continued,
  moreFanqie,
  canRemove,
  checkImported,
  checkingImports,
  importCheckError,
  existingMatch,
  reviewingDuplicate,
  cancelDuplicateReview,
  confirmDuplicateImport,
  reviewJobDuplicate,
  enabledSources,
  canDownload,
  customSources,
  customSource,
  customBookId,
  canManageSources,
  loadChapterSources,
  acquireCustom,
  canRetry,
  reviewingImport,
  reviewImport,
  cancelImportReview,
  confirmImportRetry,
  title,
  aliasHints,
  searchedTitle,
  featuredId,
  searchAlias,
  libraryId,
  folderId,
  destinationFolders,
  hasDestination,
  editableLibraries,
  canAcquire,
  configured,
  fanqieEnabled,
  pendingId,
  jobs,
  refreshJobs,
  nextCursor,
  cursor,
  taskError,
  nextPage,
  firstPage,
  statusLabel,
  progressPercent,
  retry,
  error,
  githubResults,
  githubCursor,
  githubEnabled,
  acquireGithub,
  canDownloadGithub,
  moreGithub,
  firstGithub,
  githubPaged,
  results,
  isSearching,
  hasSearched,
  providerErrors,
  load,
  search,
  acquire,
  cancel,
} = useFanqieAcquisition()
const {
  ids: selectedJobs,
  scope: deleteScope,
  confirming: bulkConfirming,
  confirmedIds: bulkConfirmedIds,
  results: bulkResults,
  error: bulkError,
  canDeleteBooks,
  allSelected,
  disabled: bulkDisabled,
  toggle: toggleJob,
  toggleAll: toggleAllJobs,
  requestDelete: requestBulkDelete,
  requestSingleDelete,
  cancelDelete: cancelBulkDelete,
  retrySelected,
  confirmDelete: confirmBulkDelete,
} = useSourceJobBulk(jobs, pendingId, refreshJobs)
function fileSize(bytes: number | null | undefined) {
  if (bytes === null || bytes === undefined) return t('githubSources.unknownSize')
  return (
    new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(bytes / (bytes >= 1048576 ? 1048576 : 1024)) +
    (bytes >= 1048576 ? ' MB' : ' KB')
  )
}
onMounted(load)
const hasFanqieResults = computed(() => results.value.some((book) => book.provider === 'fanqie'))
const libraryIdChoices = computed(() => [
  { value: null, label: t('chapterSources.selectLibrary') },
  ...editableLibraries.value.map((item) => ({ value: item.id, label: item.name })),
])
const folderIdChoices = computed(() => [
  { value: null, label: t('library.destination.selectFolder') },
  ...destinationFolders.value.map((item) => ({ value: item.id, label: item.path })),
])
const customSourceChoices = computed(() => customSources.value.map((item) => ({ value: item.key, label: item.label })))
</script>

<template>
  <section class="space-y-5 rounded-xl border border-border bg-card p-4 sm:p-6" :aria-label="t('chapterSources.panel')">
    <p class="text-sm text-muted-foreground">{{ t('chapterSources.combinedScope') }}</p>
    <div class="flex flex-wrap gap-2">
      <span v-for="key in enabledSources" :key="key" class="rounded-full bg-muted px-3 py-1 text-xs">{{
        t(key === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian')
      }}</span>
      <span v-if="githubEnabled" class="rounded-full bg-muted px-3 py-1 text-xs">GitHub</span>
    </div>
    <SourceHealthCheck v-if="canAcquire" />
    <p v-if="!configured && canAcquire" role="status" class="text-sm text-muted-foreground">{{ t('chapterSources.downloaderUnavailable') }}</p>
    <p v-if="!fanqieEnabled" role="status" class="text-sm text-muted-foreground">{{ t('chapterSources.enableProvider') }}</p>
    <label v-if="canAcquire" class="flex flex-wrap items-center gap-2 text-sm">
      {{ t('chapterSources.targetLibrary') }}
      <ChoiceSelect
        v-model="libraryId"
        :options="libraryIdChoices"
        :label="t('chapterSources.targetLibrary')"
        :disabled="pendingId !== null"
        class="max-w-full"
      />
    </label>
    <label v-if="canAcquire && libraryId" class="flex flex-wrap items-center gap-2 text-sm">
      {{ t('library.destination.selectFolder') }}
      <ChoiceSelect
        v-model="folderId"
        :options="folderIdChoices"
        :label="t('library.destination.selectFolder')"
        :disabled="pendingId !== null"
        class="max-w-full"
      />
    </label>
    <form class="flex flex-wrap gap-2" @submit.prevent="search">
      <input
        v-model="title"
        :aria-label="t('chapterSources.novelTitle')"
        :placeholder="t('chapterSources.titlePlaceholder')"
        maxlength="200"
        class="min-w-48 flex-1 rounded-md border border-input bg-background px-3 py-2"
      />
      <Button type="submit" :disabled="isSearching || !fanqieEnabled || !title.trim()"
        ><Loader2 v-if="isSearching" class="mr-2 size-4 animate-spin" aria-hidden="true" />{{ t('chapterSources.search') }}</Button
      >
    </form>
    <form v-if="canAcquire && customSources.length" class="flex flex-wrap gap-2" @submit.prevent="acquireCustom">
      <ChoiceSelect
        v-model="customSource"
        :options="customSourceChoices"
        :label="t('chapterSources.customSource')"
        :disabled="pendingId !== null"
        class="max-w-full"
      />
      <input
        v-model="customBookId"
        :aria-label="t('chapterSources.bookId')"
        :placeholder="t('chapterSources.bookId')"
        maxlength="16"
        pattern="[a-zA-Z0-9][a-zA-Z0-9_-]{0,15}"
        required
        class="min-w-40 flex-1 rounded-md border border-input bg-background px-3 py-2"
      />
      <Button type="submit" :disabled="pendingId !== null || !hasDestination">{{ t('chapterSources.acquirePublic') }}</Button>
      <p class="w-full text-sm text-muted-foreground">{{ t('chapterSources.customScope') }}</p>
    </form>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-for="failure in providerErrors" :key="failure.provider" role="alert" class="text-sm text-destructive">
      {{ t(failure.provider === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian') }}: {{ t('chapterSources.searchFailed') }}
    </p>
    <div v-if="pendingId" role="status" class="flex items-center gap-2 text-sm">
      <Loader2 class="size-4 animate-spin" aria-hidden="true" />{{ t('chapterSources.submitting') }}
    </div>
    <p v-if="!hasSearched && !isSearching" class="text-sm text-muted-foreground">{{ t('chapterSources.keywordHint') }}</p>
    <p v-if="checkingImports" class="text-sm text-muted-foreground">{{ t('importReview.checkingLibrary') }}</p>
    <p v-if="importCheckError" role="alert" class="text-sm text-destructive">{{ importCheckError }}</p>
    <section class="space-y-3" aria-live="polite" :aria-label="t('chapterSources.results')">
      <h2 class="font-semibold">
        {{ t('chapterSources.results') }}
        <span v-if="results.length + githubResults.length" class="text-muted-foreground">({{ results.length + githubResults.length }})</span>
      </h2>
      <div v-if="author" class="flex flex-wrap items-center gap-2 text-sm">
        <strong>{{ t('sourceDiscovery.works', { name: author }) }}</strong>
        <span class="text-muted-foreground">{{ t('sourceDiscovery.authorHint') }}</span>
        <Button variant="link" type="button" :disabled="isSearching" @click="backToResults">{{ t('sourceDiscovery.back') }}</Button>
      </div>
      <SourceFilterBar
        v-if="hasSearched"
        v-model="filters"
        :sources="enabledSources"
        :github="githubEnabled"
        :can-check="!!libraryId && !checkingImports && !importCheckError"
        @reset="resetFilters"
      />
      <p v-if="hasCandidates && !isSearching && !checkingImports && !results.length && !githubResults.length" class="text-sm text-muted-foreground">
        {{ t('sourceDiscovery.noMatches') }}
      </p>
      <p
        v-if="
          hasSearched &&
          !isSearching &&
          !hasCandidates &&
          !results.length &&
          !githubResults.length &&
          !providerErrors.length &&
          !aliasHints.length &&
          !error
        "
        class="text-sm text-muted-foreground"
      >
        {{ t('chapterSources.noResults') }}
      </p>
      <p v-if="hasFanqieResults" class="text-sm text-muted-foreground">{{ t('chapterSources.fanqieNames') }}</p>
      <div v-if="aliasHints.length" class="space-y-2 rounded-md border border-border p-3 text-sm">
        <p>{{ t('chapterSources.aliasHint') }}</p>
        <Button v-for="hint in aliasHints" :key="hint.sourceBookId" variant="outline" :disabled="isSearching" @click="searchAlias(hint.title)">
          {{ t('chapterSources.searchCurrentTitle', { title: hint.title }) }}
        </Button>
      </div>
      <ul class="grid gap-4 lg:grid-cols-2">
        <li
          v-for="book in results"
          :key="`${book.provider}:${book.providerId}`"
          class="flex min-w-0 flex-col gap-4 rounded-xl border border-border bg-background p-4"
        >
          <SourceBookPreview
            :book="book"
            :query="searchedTitle"
            :featured="book.provider === 'fanqie' && book.providerId === featuredId"
            :library-match="existingMatch(book)"
            :show-author-action="true"
            @author="searchAuthor"
          />
          <SourceCatalogPreview v-if="canAcquire" :book="book" />
          <label v-if="book.provider === 'fanqie' && canAutoFollow && book.fanqie?.status !== 'completed'" class="flex items-start gap-2 text-sm">
            <input
              v-model="autoFollow[book.providerId]"
              type="checkbox"
              class="mt-1 accent-primary"
              :disabled="pendingId !== null || !canDownload(book)"
            />
            <span
              >{{ t('sourceDiscovery.autoFollow')
              }}<span class="block text-xs text-muted-foreground">{{ t('sourceDiscovery.followHint') }}</span></span
            >
          </label>
          <Button v-if="canAcquire" :disabled="!canDownload(book) || !libraryId || pendingId !== null || checkingImports" @click="acquire(book)">{{
            t(book.provider === 'qidian' ? 'chapterSources.acquirePublic' : 'chapterSources.acquire')
          }}</Button>
        </li>
        <li v-for="book in githubResults" :key="`github:${book.id}`" class="flex flex-col gap-3 rounded-lg border border-border bg-background p-4">
          <div class="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span class="rounded-full bg-muted px-2 py-1">GitHub · {{ book.repositoryLabel }}</span
            ><span>{{ book.format.toUpperCase() }} · {{ fileSize(book.sizeBytes) }}</span>
          </div>
          <RouterLink v-if="existingMatch(book)" :to="'/book/' + existingMatch(book)?.bookId" class="text-sm font-medium text-primary hover:underline"
            >{{ t(existingMatch(book)?.exact ? 'importReview.inLibrary' : 'importReview.possiblyInLibrary') }} ·
            {{ existingMatch(book)?.libraryName }}</RouterLink
          >
          <SourceBookTitle :book="book" class="font-medium" />
          <p class="break-all text-xs text-muted-foreground">{{ book.repository }} / {{ book.path }}</p>
          <Button v-if="canAcquire" :disabled="!canDownloadGithub(book) || pendingId !== null" @click="acquireGithub(book)">{{
            t('githubSources.acquire', { format: book.format.toUpperCase() })
          }}</Button>
        </li>
      </ul>
      <Button
        v-if="moreOffset && (filters.provider === 'all' || filters.provider === 'fanqie')"
        type="button"
        variant="outline"
        :disabled="isSearching"
        @click="moreFanqie"
        >{{ t('sourceDiscovery.more') }}</Button
      >
      <p v-else-if="continued && !moreOffset" class="text-sm text-muted-foreground">{{ t('sourceDiscovery.end') }}</p>
      <Button v-if="githubPaged" type="button" variant="outline" :disabled="isSearching" @click="firstGithub">{{
        t('githubSources.firstResults')
      }}</Button>
      <Button v-if="githubCursor" type="button" variant="outline" :disabled="isSearching" @click="moreGithub">{{
        t('githubSources.moreResults')
      }}</Button>
    </section>
    <section v-if="canAcquire" class="space-y-3" :aria-label="t('chapterSources.tasks')">
      <h3 class="font-medium">{{ t('chapterSources.tasks') }}</h3>
      <p class="text-sm text-muted-foreground">{{ t('chapterSources.taskNote') }}</p>
      <div v-if="jobs.length" class="flex flex-wrap items-center gap-2">
        <Button variant="outline" :disabled="bulkDisabled" @click="retrySelected">{{
          t('chapterSources.bulkRetry', { count: selectedJobs.length })
        }}</Button>
        <Button variant="outline" :disabled="bulkDisabled" @click="requestBulkDelete">{{
          t('chapterSources.bulkDelete', { count: selectedJobs.length })
        }}</Button>
      </div>
      <p v-if="bulkError" role="alert" class="text-sm text-destructive">{{ bulkError }}</p>
      <ul v-if="bulkResults.length" class="text-sm text-muted-foreground">
        <li v-for="item in bulkResults" :key="item.id">
          #{{ item.id }}: {{ t(`chapterSources.bulkOutcome.${item.outcome}`)
          }}<span v-if="item.reason">: {{ t(`chapterSources.bulkReason.${item.reason}`) }}</span
          ><span v-else-if="item.message">: {{ item.message }}</span>
        </li>
      </ul>
      <p v-if="taskError" role="alert" class="text-sm text-destructive">{{ taskError }}</p>
      <p v-if="!jobs.length" class="text-sm text-muted-foreground">{{ t('chapterSources.noTasks') }}</p>
      <div v-if="jobs.length" class="overflow-x-auto rounded-lg border border-border">
        <table class="w-full text-left text-sm" :aria-label="t('chapterSources.taskList')">
          <thead class="bg-muted text-muted-foreground">
            <tr>
              <th scope="col" class="p-3">
                <input
                  type="checkbox"
                  :checked="allSelected"
                  :disabled="pendingId !== null"
                  :aria-label="t('chapterSources.selectPage')"
                  @change="toggleAllJobs"
                />
              </th>
              <th scope="col" class="p-3">{{ t('chapterSources.taskBook') }}</th>
              <th scope="col" class="p-3">{{ t('chapterSources.source') }}</th>
              <th scope="col" class="p-3">{{ t('chapterSources.taskStatus') }}</th>
              <th scope="col" class="whitespace-nowrap p-3">{{ t('chapterSources.taskCreated') }}</th>
              <th scope="col" class="p-3">{{ t('chapterSources.taskActions') }}</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            <tr v-for="job in jobs" :key="job.id">
              <td class="p-3 align-top">
                <input
                  type="checkbox"
                  :checked="selectedJobs.includes(job.id)"
                  :disabled="pendingId !== null"
                  :aria-label="t('chapterSources.selectTask', { id: job.id })"
                  @change="toggleJob(job.id)"
                />
              </td>
              <td class="min-w-48 p-3 align-top">
                <RouterLink v-if="job.resultBookId" :to="`/book/${job.resultBookId}`" class="font-medium text-primary hover:underline">{{
                  job.title || job.sourceBookId
                }}</RouterLink>
                <p v-else class="font-medium">{{ job.title || job.sourceBookId }}</p>
                <p class="mt-1 text-xs text-muted-foreground">{{ t('chapterSources.taskNumber', { id: job.id }) }}</p>
              </td>
              <td class="whitespace-nowrap p-3 align-top">
                <span class="rounded-full bg-muted px-2 py-1 text-xs">{{ taskSource(job.source) }}</span>
              </td>
              <td class="min-w-40 p-3 align-top">
                <span
                  role="status"
                  class="inline-flex rounded-full px-2 py-1 text-xs font-medium"
                  :class="
                    job.status === 'failed'
                      ? 'bg-destructive/10 text-destructive'
                      : job.status === 'completed'
                        ? 'bg-green-500/10 text-green-700 dark:text-green-400'
                        : 'bg-muted text-foreground'
                  "
                >
                  {{ statusLabel(job) }}<span v-if="job.cancelRequested && job.status === 'downloading'">{{ t('chapterSources.cancelling') }}</span>
                </span>
                <div v-if="['downloading', 'importing', 'completed', 'awaiting_choice'].includes(job.status)" class="mt-2 space-y-1">
                  <progress
                    class="h-2 w-full min-w-32 accent-primary"
                    :aria-label="t('chapterSources.downloadProgress')"
                    :max="100"
                    :value="progressPercent(job)"
                  />
                  <p
                    v-if="job.status !== 'completed' && job.status !== 'awaiting_choice' && job.progress?.downloadedBytes !== undefined"
                    class="text-xs text-muted-foreground"
                  >
                    {{ fileSize(job.progress.downloadedBytes) }} / {{ fileSize(job.progress.totalBytes ?? 0) }}
                  </p>
                  <p
                    v-else-if="job.status !== 'completed' && job.status !== 'awaiting_choice' && progressPercent(job) !== undefined"
                    class="text-xs text-muted-foreground"
                  >
                    {{
                      t('chapterSources.chapterProgress', {
                        completed: job.progress?.completedChapters,
                        total: job.progress?.totalChapters,
                        percent: progressPercent(job),
                      })
                    }}
                  </p>
                  <p v-else-if="job.status === 'completed'" class="text-xs text-muted-foreground">100%</p>
                </div>
                <p v-if="job.autoFollow" class="mt-1 text-xs text-muted-foreground">{{ t('sourceDiscovery.followRequested') }}</p>
                <p v-if="job.error" class="mt-2 max-w-sm break-words text-destructive">
                  {{ job.source === 'github' ? githubSourceError(job.error) : job.error }}
                </p>
                <p class="mt-1 text-xs text-muted-foreground">{{ t('chapterSources.taskUpdated', { time: taskTime(job.updatedAt) }) }}</p>
              </td>
              <td class="whitespace-nowrap p-3 align-top">
                <time :datetime="job.createdAt">{{ taskTime(job.createdAt) }}</time>
              </td>
              <td class="min-w-40 p-3 align-top">
                <div class="flex flex-wrap gap-2">
                  <RouterLink
                    v-if="job.resultBookId"
                    :to="`/book/${job.resultBookId}`"
                    class="inline-flex items-center text-primary hover:underline"
                    >{{ t('chapterSources.viewImportedBook') }}</RouterLink
                  >
                  <Button
                    v-if="job.status === 'queued' || job.status === 'downloading' || job.status === 'awaiting_choice'"
                    variant="outline"
                    size="sm"
                    :disabled="pendingId !== null || job.cancelRequested"
                    @click="cancel(job)"
                    >{{ t('chapterSources.cancelTask') }}</Button
                  >
                  <Button
                    v-if="job.status === 'awaiting_choice' && job.reviewId"
                    variant="outline"
                    size="sm"
                    :disabled="pendingId !== null"
                    @click="reviewJobDuplicate(job)"
                    >{{ t('importReview.review') }}</Button
                  >
                  <Button
                    v-if="(job.status === 'failed' || job.status === 'cancelled') && job.retryable"
                    variant="outline"
                    size="sm"
                    :disabled="pendingId !== null || !canRetry(job)"
                    @click="retry(job)"
                    >{{ t('chapterSources.retryDownload') }}</Button
                  >
                  <Button
                    v-if="job.status === 'failed' && !job.retryable"
                    variant="outline"
                    size="sm"
                    :disabled="pendingId !== null || !canRetry(job)"
                    @click="reviewImport(job)"
                    >{{ t('chapterSources.reviewImport') }}</Button
                  >
                  <Button v-if="canRemove(job)" variant="outline" size="sm" :disabled="pendingId !== null" @click="requestSingleDelete(job.id)">{{
                    t('common.delete')
                  }}</Button>
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div class="flex gap-2">
        <Button v-if="cursor" variant="outline" size="sm" @click="firstPage">{{ t('chapterSources.latestTasks') }}</Button>
        <Button v-if="nextCursor" variant="outline" size="sm" @click="nextPage">{{ t('chapterSources.olderTasks') }}</Button>
      </div>
    </section>

    <ImportReviewQueue v-if="canAcquire" @imported="checkImported" />
    <ImportReviewDialog
      :review="reviewingDuplicate"
      :busy="pendingId !== null"
      :external-error="error"
      @confirm="confirmDuplicateImport"
      @cancel="cancelDuplicateReview"
    />
    <ChapterRuleManager v-if="canManageSources" @updated="loadChapterSources" />
    <ConfirmDialog
      :open="bulkConfirming"
      :title="t('chapterSources.bulkDelete', { count: bulkConfirmedIds.length })"
      :description="t(`chapterSources.bulkConfirm.${deleteScope}`, { count: bulkConfirmedIds.length })"
      :confirm-label="t('chapterSources.bulkDelete', { count: bulkConfirmedIds.length })"
      :busy="pendingId !== null"
      @confirm="confirmBulkDelete"
      @cancel="cancelBulkDelete"
    >
      <fieldset class="mt-4 space-y-3" :disabled="pendingId !== null">
        <legend class="mb-2 text-sm font-medium">{{ t('chapterSources.deleteScope') }}</legend>
        <label class="flex cursor-pointer items-start gap-2 text-sm">
          <input v-model="deleteScope" type="radio" name="source-job-delete-scope" value="delete-records" class="mt-1 accent-primary" />
          <span>{{ t('chapterSources.deleteRecords') }}</span>
        </label>
        <label v-if="canDeleteBooks" class="flex cursor-pointer items-start gap-2 text-sm">
          <input v-model="deleteScope" type="radio" name="source-job-delete-scope" value="delete-books" class="mt-1 accent-primary" />
          <span>{{ t('chapterSources.deleteBooks') }}</span>
        </label>
        <label v-if="canDeleteBooks" class="flex cursor-pointer items-start gap-2 text-sm">
          <input v-model="deleteScope" type="radio" name="source-job-delete-scope" value="delete-both" class="mt-1 accent-primary" />
          <span>{{ t('chapterSources.deleteBoth') }}</span>
        </label>
      </fieldset>
    </ConfirmDialog>
    <ConfirmDialog
      :open="reviewingImport !== null"
      :title="t('chapterSources.importReviewTitle')"
      :description="t('chapterSources.importReviewDescription', { title: reviewingImport?.title || reviewingImport?.sourceBookId || '' })"
      :confirm-label="t('chapterSources.confirmImportRetry')"
      :busy="pendingId !== null"
      :destructive="false"
      @confirm="confirmImportRetry"
      @cancel="cancelImportReview"
    />
  </section>
</template>
