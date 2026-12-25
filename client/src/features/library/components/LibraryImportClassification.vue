<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IMPORT_CLASSIFICATION_FIELDS, Permission, type ImportClassificationRule, type ImportClassificationField } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import ChoiceSelect from '@/components/ui/select/ChoiceSelect.vue'
import LibraryCreatorCard from './LibraryCreatorCard.vue'

const { t } = useI18n()
const { hasPermission } = usePermissions()
const rules = defineModel<ImportClassificationRule[]>({ required: true })
defineProps<{ readOnly?: boolean }>()
const fields = computed(() => IMPORT_CLASSIFICATION_FIELDS.map((value) => ({ value, label: t(`classification.${value}`) })))
const field = ref<ImportClassificationField>('title')
const contains = ref('')
const genres = ref('')
const tags = ref('')
const series = ref('')
const editing = ref<number | null>(null)
function split(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，、]/)
        .map((name) => name.trim())
        .filter(Boolean),
    ),
  ]
}
const draft = computed<ImportClassificationRule>(() => ({
  field: field.value,
  contains: contains.value.trim(),
  genres: split(genres.value),
  tags: split(tags.value),
  ...(series.value.trim() ? { series: series.value.trim() } : {}),
}))
const valid = computed(() => {
  const rule = draft.value
  return (
    (editing.value !== null || rules.value.length < 20) &&
    !!rule.contains &&
    !!(rule.tags.length || rule.genres.length || rule.series) &&
    [rule.tags, rule.genres].every((list) => list.length <= 10 && list.every((name) => name.length <= 100))
  )
})
function setDraft(index: number | null) {
  const rule = index === null ? null : rules.value[index]
  editing.value = index
  field.value = rule?.field ?? 'title'
  contains.value = rule?.contains ?? ''
  genres.value = rule?.genres.join(', ') ?? ''
  tags.value = rule?.tags.join(', ') ?? ''
  series.value = rule?.series ?? ''
}
function reset() {
  setDraft(null)
}
function remove(index: number) {
  rules.value = rules.value.filter((_, i) => i !== index)
  reset()
}
function apply() {
  if (!valid.value) return
  rules.value =
    editing.value === null ? [...rules.value, draft.value] : rules.value.map((item, index) => (index === editing.value ? draft.value : item))
  reset()
}
</script>
<template>
  <LibraryCreatorCard
    v-if="hasPermission(Permission.ManageLibraries) && hasPermission(Permission.LibraryEditMetadata)"
    :label="t('classification.heading')"
  >
    <template #meta>{{ rules.length }} / 20</template>
    <div class="space-y-3 text-sm">
      <p class="text-xs text-muted-foreground">{{ t(readOnly ? 'classification.readOnly' : 'classification.hint') }}</p>
      <ol class="divide-y divide-border">
        <li v-for="(rule, index) in rules" :key="index" class="flex flex-wrap items-start justify-between gap-2 py-2">
          <div class="min-w-0 flex-1 space-y-1 wrap-anywhere">
            <p class="font-medium">{{ t(`classification.${rule.field}`) }} · {{ t('classification.contains') }} {{ rule.contains }}</p>
            <p v-if="rule.genres.length" class="text-xs">{{ t('classification.genres') }} · {{ rule.genres.join(', ') }}</p>
            <p v-if="rule.tags.length" class="text-xs">{{ t('classification.tags') }} · {{ rule.tags.join(', ') }}</p>
            <p v-if="rule.series" class="text-xs">{{ t('classification.series') }} · {{ rule.series }}</p>
          </div>
          <div v-if="!readOnly" class="flex gap-1">
            <Button type="button" size="sm" variant="outline" @click="setDraft(index)">{{ t('classification.edit') }}</Button>
            <Button type="button" size="sm" variant="ghost" @click="remove(index)">{{ t('classification.remove') }}</Button>
          </div>
        </li>
      </ol>
      <template v-if="!readOnly">
        <div class="grid gap-2 sm:grid-cols-2">
          <ChoiceSelect v-model="field" :options="fields" :label="t('classification.field')" />
          <Input v-model="contains" maxlength="160" :aria-label="t('classification.contains')" :placeholder="t('classification.contains')" />
          <Input v-model="genres" :aria-label="t('classification.genres')" :placeholder="t('classification.genres')" />
          <Input v-model="tags" :aria-label="t('classification.tags')" :placeholder="t('classification.tags')" />
          <Input v-model="series" maxlength="200" :aria-label="t('classification.series')" :placeholder="t('classification.series')" />
          <div class="flex flex-wrap gap-2">
            <Button type="button" variant="outline" :disabled="!valid" @click="apply">{{
              t(editing === null ? 'classification.add' : 'classification.apply')
            }}</Button>
            <Button v-if="editing !== null" type="button" variant="ghost" @click="reset">{{ t('classification.cancel') }}</Button>
          </div>
        </div>
        <p class="text-xs text-muted-foreground">{{ t('classification.help') }} {{ t('classification.prompt') }}</p>
      </template>
    </div>
  </LibraryCreatorCard>
</template>
