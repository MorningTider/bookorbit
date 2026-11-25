<script setup lang="ts">
import { computed, toRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBookFollow } from '../composables/useBookFollow'

const props = defineProps<{ bookId: number; editable: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const { t } = useI18n()
const {
  response,
  revision,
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
  autoDisabled,
  save,
  check,
  update,
  recheck,
} = useBookFollow(toRef(props, 'bookId'))
function handleChanged() {
  emit('changed')
}
watch(revision, handleChanged)
const completed = computed(() => response.value?.follow?.effectiveStatus === 'completed')
</script>

<template>
  <section v-if="visible" class="rounded-xl border border-border bg-card p-4 text-card-foreground">
    <h3 class="font-semibold">{{ t('bookFollow.title') }}</h3>
    <p class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.description') }}</p>
    <p v-if="!response?.downloadEnabled" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.disabledSource') }}</p>
    <div class="mt-3 flex flex-wrap gap-3 text-sm">
      <span>{{ t('bookFollow.statusLabel') }}: {{ t(`bookFollow.status.${response?.follow?.effectiveStatus ?? 'unknown'}`) }}</span>
      <span v-if="response?.follow">{{ t('bookFollow.chapters', { count: response.follow.chapterCount }) }}</span>
      <span v-if="response?.follow?.availableChapters">{{ t('bookFollow.available', { count: response.follow.availableChapters }) }}</span>
    </div>
    <p v-if="completed" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.completedHint') }}</p>
    <p v-else-if="response?.follow?.effectiveStatus !== 'ongoing'" class="mt-2 text-sm text-muted-foreground">{{ t('bookFollow.unknownHint') }}</p>
    <details v-if="canEdit && props.editable" :open="!completed || active || Boolean(response?.follow?.availableChapters)">
      <summary class="mt-3 cursor-pointer text-sm text-muted-foreground">{{ t('bookFollow.settings') }}</summary>
      <form class="mt-3 grid gap-3 sm:grid-cols-2" @submit.prevent="save">
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.source') }}
          <select v-model="sourceBookId" :disabled="busy || active" class="w-full min-w-0 rounded-md border border-input bg-background p-2">
            <option v-for="candidate in response?.candidates" :key="candidate.sourceBookId" :value="candidate.sourceBookId">
              {{ candidate.sourceBookId }}
            </option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.file') }}
          <select v-model="fileId" :disabled="busy || active" class="w-full min-w-0 rounded-md border border-input bg-background p-2">
            <option v-for="file in response?.files" :key="file.id" :value="String(file.id)">{{ file.name }}</option>
          </select>
        </label>
        <label class="grid min-w-0 gap-1 text-sm"
          >{{ t('bookFollow.override') }}
          <select v-model="statusOverride" :disabled="busy || active" class="w-full min-w-0 rounded-md border border-input bg-background p-2">
            <option value="source">{{ t('bookFollow.sourceStatus') }}</option>
            <option value="ongoing">{{ t('bookFollow.status.ongoing') }}</option>
            <option value="completed">{{ t('bookFollow.status.completed') }}</option>
            <option value="unknown">{{ t('bookFollow.status.unknown') }}</option>
          </select>
        </label>
        <label class="flex items-center gap-2 text-sm"
          ><input v-model="autoEnabled" type="checkbox" :disabled="autoDisabled" />{{ t('bookFollow.auto') }}</label
        >
        <div class="flex flex-wrap gap-2 sm:col-span-2">
          <button type="submit" :disabled="saveDisabled" class="rounded-md border border-input px-3 py-2 disabled:opacity-50">
            {{ t('bookFollow.save') }}
          </button>
          <button type="button" :disabled="downloadDisabled" class="rounded-md border border-input px-3 py-2 disabled:opacity-50" @click="check">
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
            v-if="response?.follow?.reviewReason"
            type="button"
            :disabled="downloadDisabled"
            class="rounded-md border border-input px-3 py-2 disabled:opacity-50"
            @click="recheck"
          >
            {{ t('bookFollow.recheck') }}
          </button>
        </div>
      </form>
    </details>
    <p v-if="response?.job" class="mt-3 text-sm text-muted-foreground">
      {{ t(`bookFollow.jobStatus.${response.job.status}`) }}<span v-if="active">: {{ t(`bookFollow.phases.${response.job.phase}`) }}</span>
    </p>
    <p v-if="response?.follow?.reviewReason || response?.job?.error" class="mt-2 text-sm text-destructive">
      {{ response?.job?.error || response?.follow?.reviewReason }}
    </p>
    <p v-if="error" role="alert" class="mt-2 text-sm text-destructive">{{ error }}</p>
  </section>
</template>
