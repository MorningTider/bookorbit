<script setup lang="ts">
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { formatDateTime } from '@/i18n/formatters'
import type { useBookFollow } from '../composables/useBookFollow'
import { followLabels } from '../my-follows-labels'

const props = defineProps<{ state: ReturnType<typeof useBookFollow>; editable: boolean }>()
const { t } = useI18n()
const {
  response,
  reviewMessage,
  keepMapping,
  canResume,
  resume,
  busy,
  error,
  fileId,
  sourceBookId,
  statusOverride,
  autoEnabled,
  canEdit,
  active,
  visible,
  saveDisabled,
  downloadDisabled,
  checkDisabled,
  autoDisabled,
  save,
  check,
  update,
  recheck,
} = props.state
const scheduledReview = computed(
  () =>
    !active.value &&
    response.value?.job?.status !== 'failed' &&
    response.value?.follow?.autoEnabled &&
    response.value.follow.nextCheckAt &&
    response.value.follow.reviewReason,
)
const completed = computed(() => response.value?.follow?.effectiveStatus === 'completed')
const sourceBookIdChoices = computed(() => (response.value?.candidates ?? []).map((item) => ({ value: item.sourceBookId, label: item.sourceBookId })))
const fileIdChoices = computed(() => (response.value?.files ?? []).map((file) => ({ value: String(file.id), label: file.name })))
const statusOverrideChoices = computed(() => [
  { value: 'source', label: t('bookFollow.sourceStatus') },
  { value: 'ongoing', label: t('bookFollow.status.ongoing') },
  { value: 'completed', label: t('bookFollow.status.completed') },
  { value: 'unknown', label: t('bookFollow.status.unknown') },
])
</script>

<template>
  <section v-if="visible" class="rounded-xl border border-border bg-card p-4 text-card-foreground">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-semibold">{{ t('bookFollow.title') }}</h3>
      <RouterLink to="/my-follows" class="text-sm text-primary hover:underline">{{ followLabels.title }}</RouterLink>
    </div>
    <p class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.description') }}</p>
    <p v-if="response?.readOnly" class="mt-2 text-sm text-muted-foreground">{{ t('library.readOnly.reason') }}</p>
    <p v-if="!response?.downloadEnabled" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.disabledSource') }}</p>
    <div class="mt-3 flex flex-wrap gap-3 text-sm">
      <span>{{ t('bookFollow.statusLabel') }}: {{ t(`bookFollow.status.${response?.follow?.effectiveStatus ?? 'unknown'}`) }}</span>
      <span v-if="response?.follow">{{ t('bookFollow.chapters', { count: response.follow.chapterCount }) }}</span>
      <span v-if="response?.follow?.availableChapters">{{ t('bookFollow.available', { count: response.follow.availableChapters }) }}</span>
    </div>
    <div v-if="response?.follow" class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
      <time v-if="response.follow.checkedAt" :datetime="response.follow.checkedAt">
        {{ t('bookFollow.lastCheck', { time: formatDateTime(new Date(response.follow.checkedAt)) }) }}
      </time>
      <time
        v-if="(response.follow.autoEnabled || response.follow.activateAfterCheck) && response.follow.nextCheckAt"
        :datetime="response.follow.nextCheckAt"
      >
        {{ t('bookFollow.nextCheck', { time: formatDateTime(new Date(response.follow.nextCheckAt)) }) }}
      </time>
    </div>
    <p v-if="response?.follow?.activateAfterCheck" class="mt-2 text-sm text-muted-foreground">
      {{ t('bookFollow.pending') }}
      <template v-if="canEdit && props.editable">{{ t('bookFollow.cancelPending') }}</template>
    </p>
    <p
      v-else-if="completed && response?.follow?.autoEnabled && response.follow.availableChapters && !response.follow.reviewReason"
      class="mt-2 text-sm text-muted-foreground"
    >
      {{ t('bookFollow.finalAuto') }}
    </p>
    <p v-else-if="completed && (response?.follow?.availableChapters || response?.follow?.reviewReason)" class="mt-2 text-sm text-muted-foreground">
      {{ t('bookFollow.finalPending') }}
    </p>
    <p v-else-if="completed" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.completedHint') }}</p>
    <p v-else-if="response?.follow?.effectiveStatus !== 'ongoing'" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.unknownHint') }}</p>
    <details v-if="canEdit && props.editable" :open="!completed || active || Boolean(response?.follow?.availableChapters || reviewMessage)">
      <summary class="mt-3 cursor-pointer text-sm text-muted-foreground">{{ t('bookFollow.settings') }}</summary>
      <form class="mt-3 grid gap-3 sm:grid-cols-2" @submit.prevent="save">
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.source') }}
          <ChoiceSelect
            v-model="sourceBookId"
            :options="sourceBookIdChoices"
            :label="t('bookFollow.source')"
            :disabled="busy || active"
            class="w-full"
          />
        </label>
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.file') }}
          <ChoiceSelect v-model="fileId" :options="fileIdChoices" :label="t('bookFollow.file')" :disabled="busy || active" class="w-full" />
        </label>
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.override') }}
          <ChoiceSelect
            v-model="statusOverride"
            :options="statusOverrideChoices"
            :label="t('bookFollow.override')"
            :disabled="busy || active"
            class="w-full"
          />
        </label>
        <label class="flex items-center gap-2 text-sm"
          ><input v-model="autoEnabled" type="checkbox" :disabled="autoDisabled" />{{ t('bookFollow.auto') }}</label
        >
        <div class="flex flex-wrap gap-2 sm:col-span-2">
          <button v-if="canResume" type="button" class="rounded-md bg-primary px-3 py-2 text-primary-foreground" @click="resume">
            {{ t('bookFollow.resume') }}
          </button>
          <button type="submit" :disabled="saveDisabled" class="rounded-md border border-input px-3 py-2 disabled:opacity-50">
            {{ t('bookFollow.save') }}
          </button>
          <button type="button" :disabled="checkDisabled" class="rounded-md border border-input px-3 py-2 disabled:opacity-50" @click="check">
            {{ t('bookFollow.check') }}
          </button>
          <button
            v-if="response?.follow?.availableChapters && !response.follow.reviewReason"
            type="button"
            :disabled="downloadDisabled"
            class="rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
            @click="update"
          >
            {{ t('bookFollow.update') }}
          </button>
          <RouterLink to="/jobs" class="rounded-md border border-input px-3 py-2">{{ t('bookFollow.jobs') }}</RouterLink>
          <button
            v-if="response?.follow?.reviewReason && !keepMapping"
            type="button"
            :disabled="checkDisabled"
            class="rounded-md border border-input px-3 py-2 disabled:opacity-50"
            @click="recheck"
          >
            {{ t('bookFollow.recheck') }}
          </button>
        </div>
      </form>
    </details>
    <p v-if="scheduledReview" role="status" class="mt-3 text-sm text-primary">{{ t('bookFollow.scheduledReview') }}</p>
    <p v-else-if="response?.job" class="mt-3 text-sm text-muted-foreground">
      {{ t(`bookFollow.jobStatus.${response.job.status}`) }}<span v-if="active">: {{ t(`bookFollow.phases.${response.job.phase}`) }}</span>
    </p>
    <p v-if="reviewMessage && !active && !scheduledReview" role="alert" class="mt-2 text-destructive text-sm">
      {{ reviewMessage }}
    </p>
    <p v-if="error" role="alert" class="mt-2 text-sm text-destructive">{{ error }}</p>
  </section>
</template>
