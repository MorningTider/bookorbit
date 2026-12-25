<script setup lang="ts">
import { computed } from 'vue'
import type { ReadingBridgeRecap } from '@bookorbit/types'
const props = defineProps<{ recap: ReadingBridgeRecap; label: string }>()
const graph = computed(() => {
  const names = props.recap.characters
  const nodes = names.map((name, i) => {
    const angle = (2 * Math.PI * i) / names.length - Math.PI / 2
    return { name, short: name.length > 7 ? name.slice(0, 6) + '…' : name, x: 180 + 124 * Math.cos(angle), y: 116 + 92 * Math.sin(angle) }
  })
  const edges = props.recap.relations.flatMap(({ from, to, label }) => {
    const a = nodes.find((node) => node.name === from)
    const b = nodes.find((node) => node.name === to)
    return a && b ? [{ a, b, label }] : []
  })
  return { nodes, edges }
})
</script>

<template>
  <figure v-if="graph.nodes.length" class="mt-3 border-t border-border pt-3">
    <figcaption class="font-medium">{{ label }}</figcaption>
    <svg v-if="graph.edges.length" viewBox="0 0 360 232" class="mx-auto w-full max-w-md" aria-hidden="true">
      <line
        v-for="(edge, i) in graph.edges"
        :key="i"
        :x1="edge.a.x"
        :x2="edge.b.x"
        :y1="edge.a.y"
        :y2="edge.b.y"
        class="stroke-primary/55"
        stroke-width="1.5"
      />
      <g v-for="node in graph.nodes" :key="node.name" :transform="'translate(' + node.x + ',' + node.y + ')'">
        <rect x="-45" y="-14" width="90" height="28" rx="14" class="fill-background stroke-primary" />
        <text y="4" text-anchor="middle" class="fill-foreground text-xs">{{ node.short }}</text>
      </g>
    </svg>
    <div v-else class="mt-2 flex flex-wrap gap-2">
      <span v-for="node in graph.nodes" :key="node.name" class="rounded-full bg-muted px-2 py-1">{{ node.name }}</span>
    </div>
    <ul class="space-y-1">
      <li v-for="(edge, i) in graph.edges" :key="i" class="flex flex-wrap items-center justify-center gap-2 wrap-anywhere">
        <span>{{ edge.a.name }}</span><span class="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">{{ edge.label }}</span
        ><span>{{ edge.b.name }}</span>
      </li>
    </ul>
  </figure>
</template>
