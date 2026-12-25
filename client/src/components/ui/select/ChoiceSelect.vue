<script setup lang="ts" generic="T extends string | number | null">
import { computed } from 'vue'
import { Check, ChevronDown } from '@lucide/vue'
import { SelectContent, SelectItem, SelectItemText, SelectItemIndicator, SelectPortal, SelectRoot, SelectTrigger, SelectViewport } from 'reka-ui'
import { cn } from '@/lib/utils'

const props = defineProps<{
  modelValue: T
  options: readonly { value: T; label: string; disabled?: boolean }[]
  label: string
  disabled?: boolean
  class?: string
}>()
const emit = defineEmits<{ 'update:modelValue': [value: T] }>()
const selection = computed(() => props.options.find((item) => item.value === props.modelValue))

// Reka reserves the empty string for clearing. Keep null and numeric IDs distinct from text.
function keyFor(value: T) {
  return JSON.stringify(value)
}

function select(key: unknown) {
  const option = props.options.find((item) => keyFor(item.value) === key)
  if (option && !option.disabled && !props.disabled) emit('update:modelValue', option.value)
}
</script>

<template>
  <SelectRoot :model-value="keyFor(modelValue)" :disabled="disabled || !options.length" @update:model-value="select">
    <SelectTrigger
      :aria-label="label"
      :class="
        cn(
          'inline-flex h-9 min-w-0 max-w-full items-center justify-between gap-2 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-xs transition-colors hover:border-primary/50 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:border-primary',
          props.class,
        )
      "
    >
      <span class="truncate">{{ selection?.label ?? label }}</span>
      <ChevronDown aria-hidden="true" class="size-4 shrink-0 text-muted-foreground" />
    </SelectTrigger>
    <SelectPortal>
      <SelectContent
        position="popper"
        align="start"
        :side-offset="4"
        :collision-padding="8"
        class="z-[100] min-w-[min(var(--reka-select-trigger-width),calc(100vw-1rem))] max-w-[min(32rem,calc(100vw-1rem))] overflow-hidden rounded-md border border-border bg-popover text-popover-foreground shadow-md"
      >
        <SelectViewport class="max-h-[min(18rem,var(--reka-select-content-available-height))] overflow-y-auto p-1">
          <SelectItem
            v-for="item in options"
            :key="keyFor(item.value)"
            :value="keyFor(item.value)"
            :disabled="item.disabled"
            class="relative flex min-h-8 cursor-pointer items-center rounded-sm py-1.5 ps-2 pe-8 text-sm outline-none select-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[state=checked]:font-medium data-[state=checked]:text-primary"
          >
            <SelectItemText class="wrap-anywhere">{{ item.label }}</SelectItemText>
            <SelectItemIndicator class="absolute end-2"><Check class="size-4" aria-hidden="true" /></SelectItemIndicator>
          </SelectItem>
        </SelectViewport>
      </SelectContent>
    </SelectPortal>
  </SelectRoot>
</template>
