<script setup lang="ts">
import type { ReadingSubscriptionKind } from '@bookorbit/types'
import { Bell, BellRing } from '@lucide/vue'
import { useReadingTarget } from './composables/useReadingSubscriptions'
import { alertLabels as text } from './labels'
const props = defineProps<{ kind: ReadingSubscriptionKind; targetId: number }>()
const { allowed, subscribed, busy, error, toggle } = useReadingTarget(props)
</script>
<template>
  <button
    v-if="allowed && (subscribed !== null || error)"
    type="button"
    :aria-pressed="!!subscribed"
    :disabled="busy"
    class="mt-2 inline-flex items-center gap-1.5 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm hover:bg-muted disabled:opacity-50"
    :class="{ 'text-primary': subscribed }"
    @click="toggle"
  >
    <BellRing v-if="subscribed" class="size-4" aria-hidden="true" /><Bell v-else class="size-4" aria-hidden="true" />
    {{ error || (subscribed ? text.unfollow : text.follow) }}
  </button>
</template>
