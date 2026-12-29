<script setup lang="ts">
import { BookOpenCheck } from '@lucide/vue'
import PageTitleRow from '@/components/page-header/PageTitleRow.vue'
import { useI18n } from 'vue-i18n'
import { formatDateTime } from '@/i18n/formatters'
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import { filters, isActive, useMyFollows } from './composables/useMyFollows'
import { describeFollowReview } from '@/lib/follow-review'
import { updateRoute } from './composables/follow-update-route'
import FollowHistory from './components/FollowHistory.vue'
import ReadingSubscriptions from '@/features/reading-subscriptions/ReadingSubscriptions.vue'
import { followLabels as labels } from './my-follows-labels'
const { t } = useI18n()
const {
  filter,
  draft,
  page,
  result,
  pages,
  interval,
  validInterval,
  canEdit,
  selectable,
  checked,
  all,
  loading,
  busy,
  blocked,
  canEnable,
  error,
  feedback,
  pendingChecks,
  load,
  submit,
  previous,
  next,
  check,
  retry,
  pause,
  enable,
  setIntervalHours,
  correct,
} = useMyFollows()
const button = 'rounded-md border border-input bg-background px-3 py-2 text-sm hover:bg-accent disabled:opacity-50'
</script>
<template>
  <main class="mx-auto grid w-full max-w-6xl min-w-0 gap-4 pt-2 pb-5 text-foreground">
    <PageTitleRow :icon="BookOpenCheck" :title="labels.title">
      <template #facts>{{ result.total }}</template>
    </PageTitleRow>
    <ReadingSubscriptions />
    <form class="flex flex-wrap items-center gap-2" @submit.prevent="submit">
      <ChoiceSelect v-model="filter" :options="filters" :label="labels.filter" :disabled="busy" />
      <input
        v-model="draft"
        type="search"
        :placeholder="labels.search"
        :aria-label="labels.search"
        maxlength="150"
        class="h-9 min-w-0 flex-1 basis-52 rounded-md border border-input bg-background px-3 text-sm"
      />
      <button type="submit" :disabled="busy" class="rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground disabled:opacity-50">
        {{ labels.searchButton }}
      </button>
      <button type="button" :class="button" :disabled="busy || loading" @click="load">{{ labels.refresh }}</button>
    </form>
    <section v-if="canEdit && result.items.length" class="grid gap-2 rounded-lg border bg-card p-3 text-sm">
      <div class="flex flex-wrap items-center gap-2">
        <label class="inline-flex items-center gap-2"
          ><input v-model="all" :disabled="busy || !selectable.length" type="checkbox" :indeterminate="checked.length > 0 && !all" />{{
            labels.selection
          }}
          ({{ checked.length }})</label
        >
        <button :class="button" type="button" :disabled="blocked || !result.downloadEnabled" @click="check">{{ labels.check }}</button>
        <button :class="button" type="button" :disabled="blocked || !canEnable" @click="enable">{{ labels.enable }}</button>
        <button :class="button" type="button" :disabled="blocked" @click="pause">{{ labels.pause }}</button>
        <label class="inline-flex items-center gap-2"
          ><input
            v-model.number="interval"
            type="number"
            min="1"
            max="168"
            step="1"
            :aria-label="labels.interval"
            class="h-9 w-20 rounded-md border border-input bg-background px-2"
          />{{ labels.hours }}</label
        >
        <button :class="button" type="button" :disabled="blocked || !validInterval" @click="setIntervalHours">{{ labels.setInterval }}</button>
      </div>
      <p class="text-xs text-muted-foreground">{{ labels.intervalHint }}</p>
      <p v-if="!result.downloadEnabled" class="text-muted-foreground">{{ t('bookFollow.disabledSource') }}</p>
    </section>
    <ul v-if="feedback.length" role="status" class="text-sm">
      <li v-for="(line, index) in feedback" :key="index">{{ line }}</li>
    </ul>
    <p v-if="pendingChecks" role="status" class="text-sm text-muted-foreground">{{ labels.tracking }} {{ pendingChecks }}</p>
    <p v-if="error" role="alert" class="text-sm text-destructive">{{ error }}</p>
    <p v-else-if="!result.items.length" class="py-8 text-center text-muted-foreground">{{ loading ? labels.loading : labels.empty }}</p>
    <article v-for="item in result.items" :key="item.bookId" class="grid min-w-0 gap-3 rounded-xl border bg-card p-4 text-sm text-card-foreground">
      <div class="flex flex-wrap items-center gap-2">
        <input
          v-if="canEdit && item.editable"
          v-model="checked"
          type="checkbox"
          :value="item.bookId"
          :aria-label="item.title"
          :disabled="isActive(item) || busy"
        />
        <RouterLink :to="{ name: 'book-detail', params: { bookId: item.bookId } }" class="wrap-anywhere text-base font-semibold hover:text-primary">{{
          item.title
        }}</RouterLink>
        <span class="rounded-md bg-muted px-2 py-1 text-xs"
          >{{ t(`bookFollow.status.${item.statusOverride ?? item.sourceStatus}`)
          }}<template v-if="item.statusOverride"> · {{ labels.override }}</template></span
        >
        <span class="sm:ml-auto" :class="item.autoEnabled ? 'text-primary' : 'text-muted-foreground'"
          >{{ item.autoEnabled ? labels.active : item.activateAfterCheck ? labels.pending : labels.paused }} · {{ item.intervalHours }}
          {{ labels.hours }}</span
        >
      </div>
      <div class="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground">
        <span class="wrap-anywhere">{{ item.libraryName }} · {{ item.sourceBookId }}</span>
        <span>{{ t('bookFollow.chapters', { count: item.chapterCount }) }}</span>
        <span v-if="item.availableChapters" class="font-medium text-primary">{{ t('bookFollow.available', { count: item.availableChapters }) }}</span>
        <span v-if="item.lastJobStatus">{{ t(`bookFollow.jobStatus.${item.lastJobStatus}`) }}</span>
        <time v-if="item.checkedAt" :datetime="item.checkedAt">{{
          t('bookFollow.lastCheck', { time: formatDateTime(new Date(item.checkedAt)) })
        }}</time>
        <span v-else>{{ labels.never }}</span>
        <time v-if="(item.autoEnabled || item.activateAfterCheck) && item.nextCheckAt" :datetime="item.nextCheckAt">{{
          t('bookFollow.nextCheck', { time: formatDateTime(new Date(item.nextCheckAt)) })
        }}</time>
      </div>
      <p v-if="!isActive(item) && (item.reviewReason || item.lastError)" class="wrap-anywhere text-destructive">
        {{ describeFollowReview(item.lastError, item.reviewReason) }}
      </p>
      <RouterLink
        v-if="item.update"
        :to="updateRoute(item.update)"
        class="w-fit wrap-anywhere rounded-lg bg-primary/10 px-3 py-2 text-primary hover:underline"
        >{{ labels.preview }} · {{ item.update.title }}</RouterLink
      >
      <FollowHistory :book-id="item.bookId" :can-compare="canEdit && item.editable && result.downloadEnabled">
        <RouterLink
          v-if="
            (item.statusOverride ?? item.sourceStatus) !== 'completed' ||
            item.reviewReason ||
            item.availableChapters ||
            item.activateAfterCheck ||
            item.lastJobStatus === 'failed' ||
            !item.checkedAt ||
            isActive(item)
          "
          :to="{ name: 'book-detail', params: { bookId: item.bookId }, query: { tab: 'follow' } }"
          class="text-primary hover:underline"
          >{{ t('bookFollow.settings') }}</RouterLink
        >
        <template v-if="canEdit && item.editable">
          <button
            v-if="item.statusOverride || item.sourceStatus === 'completed'"
            class="text-primary hover:underline disabled:opacity-50"
            type="button"
            :disabled="loading || busy || isActive(item)"
            @click="correct(item)"
          >
            {{ item.statusOverride ? labels.restore : labels.reopen }}
          </button>
          <button
            v-if="result.downloadEnabled && (item.lastJobStatus === 'failed' || item.reviewReason)"
            class="text-primary hover:underline disabled:opacity-50"
            type="button"
            :disabled="loading || busy || isActive(item)"
            @click="retry(item)"
          >
            {{ labels.checkAgain }}
          </button>
        </template>
      </FollowHistory>
    </article>
    <nav v-if="pages > 1" class="flex items-center justify-center gap-3">
      <button :class="button" :disabled="page <= 1 || busy" @click="previous">{{ labels.previous }}</button>
      <span>{{ page }} / {{ pages }}</span>
      <button :class="button" :disabled="page >= pages || busy" @click="next">{{ labels.next }}</button>
    </nav>
  </main>
</template>
