<script setup lang="ts">
import { useReadingSubscriptions } from './composables/useReadingSubscriptions'
import { alertLabels as text } from './labels'
const { allowed, busy, feedback, error, options, emailAvailable, page, pages, total, rows, previous, next, open, remove, save } =
  useReadingSubscriptions()
const events = ['updates', 'completions', 'failures', 'newBooks', 'digest'] as const
</script>
<template>
  <details v-if="allowed" class="rounded-lg border bg-card p-3 text-sm" @toggle="open">
    <summary class="cursor-pointer font-medium">{{ text.heading }}</summary>
    <div v-if="options" class="mt-3 grid min-w-0 gap-5 md:grid-cols-2">
      <form class="grid content-start gap-3" @submit.prevent="save">
        <fieldset :disabled="busy" class="flex flex-wrap gap-3">
          <legend class="mb-2 font-medium">{{ text.events }}</legend>
          <label v-for="option in events" :key="option" class="inline-flex items-center gap-1.5"
            ><input v-model="options[option]" type="checkbox" />{{ text.options[option] }}</label
          >
        </fieldset>
        <fieldset :disabled="busy" class="flex flex-wrap gap-3">
          <legend class="mb-2 font-medium">{{ text.channels }}</legend>
          <label class="inline-flex items-center gap-1.5"><input v-model="options.inApp" type="checkbox" />{{ text.options.inApp }}</label>
          <label class="inline-flex items-center gap-1.5"><input v-model="options.desktop" type="checkbox" />{{ text.options.desktop }}</label>
          <label v-if="emailAvailable" class="inline-flex items-center gap-1.5"
            ><input v-model="options.digestEmail" :disabled="!options.digest" type="checkbox" />{{ text.options.digestEmail }}</label
          >
        </fieldset>
        <div class="space-y-1 text-xs text-muted-foreground">
          <p>{{ text.desktopHint }}</p>
          <p>{{ text.digestHint }}</p>
          <p v-if="options.digest">{{ text.mailHint }}</p>
        </div>
        <button type="submit" :disabled="busy" class="w-fit rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50">
          {{ text.save }}
        </button>
      </form>
      <section class="min-w-0">
        <h2 class="font-medium">{{ text.list }} ({{ total }})</h2>
        <p v-if="!rows.length" class="mt-2 text-muted-foreground">{{ text.empty }}</p>
        <ul class="divide-y">
          <li v-for="item in rows" :key="item.kind + item.targetId" class="flex items-baseline gap-2 py-2">
            <span class="shrink-0 text-muted-foreground">{{ text[item.kind] }}</span>
            <RouterLink
              :to="
                item.kind === 'author'
                  ? { name: 'author-detail', params: { id: item.targetId } }
                  : { name: 'series-detail', params: { seriesId: item.targetId } }
              "
              class="wrap-anywhere text-primary hover:underline"
              >{{ item.name }}</RouterLink
            >
            <button type="button" :disabled="busy" class="ml-auto shrink-0 hover:underline disabled:opacity-50" @click="remove(item)">
              {{ text.unfollow }}
            </button>
          </li>
        </ul>
        <div v-if="pages > 1" class="flex items-center gap-3">
          <button type="button" :disabled="busy || page === 1" class="text-primary disabled:opacity-50" @click="previous">{{ text.previous }}</button>
          {{ page }} / {{ pages }}
          <button type="button" :disabled="busy || page === pages" class="text-primary disabled:opacity-50" @click="next">{{ text.next }}</button>
        </div>
      </section>
    </div>
    <p v-if="error" role="alert" class="mt-2 text-destructive">{{ error }}</p>
    <p v-if="feedback" role="status" class="mt-2 text-primary">{{ feedback }}</p>
  </details>
</template>
