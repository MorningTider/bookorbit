<script setup lang="ts">
import { computed } from 'vue'
import type { NovelSource } from '@bookorbit/types'
import { Button } from '@/components/ui/button'
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import { useI18n } from 'vue-i18n'
import type { SourceFilters } from '../composables/source-discovery'
const props = defineProps<{ sources: NovelSource[]; github: boolean; canCheck: boolean }>()
const filters = defineModel<SourceFilters>({ required: true })
const emit = defineEmits<{ reset: [] }>()
const { t } = useI18n()
const providers = computed(() => [
  { value: 'all' as const, label: t('sourceDiscovery.allSources') },
  ...props.sources.map((source) => ({ value: source, label: t(source === 'fanqie' ? 'chapterSources.fanqie' : 'chapterSources.qidian') })),
  ...(props.github ? [{ value: 'github' as const, label: 'GitHub' }] : []),
])
const states = computed(() => [
  { value: 'all' as const, label: t('sourceDiscovery.allStates') },
  { value: 'ongoing' as const, label: t('bookFollow.status.ongoing') },
  { value: 'completed' as const, label: t('bookFollow.status.completed') },
  { value: 'unknown' as const, label: t('sourceDiscovery.unknown') },
])
const library = computed(() => [
  { value: 'all' as const, label: t('sourceDiscovery.allLibrary') },
  { value: 'inLibrary' as const, label: t('sourceDiscovery.inLibrary') },
  { value: 'new' as const, label: t('sourceDiscovery.new') },
])
function reset() {
  emit('reset')
}
</script>
<template>
  <div class="flex flex-wrap items-center gap-2">
    <ChoiceSelect v-if="providers.length > 2" v-model="filters.provider" :options="providers" :label="t('sourceDiscovery.allSources')" />
    <ChoiceSelect v-if="sources.includes('fanqie')" v-model="filters.serialization" :options="states" :label="t('sourceDiscovery.allStates')" />
    <ChoiceSelect v-model="filters.library" :disabled="!canCheck" :options="library" :label="t('sourceDiscovery.allLibrary')" />
    <Button
      v-if="filters.provider !== 'all' || filters.serialization !== 'all' || filters.library !== 'all'"
      type="button"
      variant="ghost"
      @click="reset"
      >{{ t('sourceDiscovery.reset') }}</Button
    >
  </div>
</template>
