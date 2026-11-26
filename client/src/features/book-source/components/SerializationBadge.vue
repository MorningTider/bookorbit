<script setup lang="ts">
import { computed, toRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useSerializationBadge } from '../composables/useSerializationBadge'

const props = defineProps<{ bookId: number }>()
const { user } = useAuth()
const viewer = computed(() => user.value?.id ?? null)
const state = useSerializationBadge(toRef(props, 'bookId'), viewer)
const { t } = useI18n()
const label = computed(() =>
  state.value?.unreadUpdate ? t('bookFollow.badgeUpdated') : state.value?.status === 'ongoing' ? t('bookFollow.badgeOngoing') : '',
)
</script>
<template>
  <span
    v-if="label"
    data-serialization-badge
    class="pointer-events-none absolute left-2 top-2 z-20 rounded px-1.5 py-0.5 text-xs font-semibold shadow-sm"
    :class="state?.unreadUpdate ? 'bg-primary text-primary-foreground' : 'bg-card text-card-foreground'"
    role="status"
    >{{ label }}</span
  >
</template>
