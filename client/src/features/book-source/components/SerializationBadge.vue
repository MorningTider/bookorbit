<script setup lang="ts">
import { computed, onUnmounted, toRef } from 'vue'
import { useRouter } from 'vue-router'
import type { FollowUpdateTarget } from '@bookorbit/types'
import { api } from '@/lib/api'
import { updateRoute } from '../composables/follow-update-route'
import { followLabels } from '../my-follows-labels'
import { useI18n } from 'vue-i18n'
import { useAuth } from '@/features/auth/composables/useAuth'
import { useSerializationBadge } from '../composables/useSerializationBadge'

const props = defineProps<{ bookId: number }>()
const { user } = useAuth()
const viewer = computed(() => user.value?.id ?? null)
const state = useSerializationBadge(toRef(props, 'bookId'), viewer)
const { t } = useI18n()
const router = useRouter()
let pending: AbortController | undefined
onUnmounted(() => pending?.abort())
async function openUpdate() {
  const badge = state.value
  if (!badge?.unreadUpdate) return
  pending?.abort()
  const controller = new AbortController()
  pending = controller
  let target: FollowUpdateTarget | null = null
  const bookId = props.bookId
  const owner = viewer.value
  try {
    const response = await api(`/api/v1/book-follows/${bookId}/update`, { signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]) })
    if (response.ok) target = await response.json()
  } catch {
    // Older updates or updates by another reader may have no personal jump target.
  }
  if (controller.signal.aborted || bookId !== props.bookId || owner !== viewer.value) return
  void router.push(target?.bookId === bookId && target.fileId === badge.fileId ? updateRoute(target) : { name: 'book-detail', params: { bookId } })
}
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
  >
    <button
      v-if="state?.unreadUpdate"
      type="button"
      :title="followLabels.preview"
      class="pointer-events-auto -mx-1.5 -my-0.5 cursor-pointer rounded px-1.5 py-0.5 hover:underline"
      @click.stop.prevent="openUpdate"
    >
      {{ label }}
    </button>
    <template v-else>{{ label }}</template>
  </span>
</template>
