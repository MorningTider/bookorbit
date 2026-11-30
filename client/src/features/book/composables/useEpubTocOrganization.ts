import { computed, onScopeDispose, ref, watch, type Ref } from 'vue'
import {
  groupEpubTocEntries,
  flattenEpubTocEntries,
  EPUB_TOC_MAX_GROUP_DEPTH,
  EPUB_TOC_GROUP_LABEL_PATTERN,
  type EpubTocGroupStart,
  type EpubTocOrganization,
  type OrganizeEpubTocResult,
} from '@bookorbit/types'
import { api } from '@/lib/api'

export function useEpubTocOrganization(bookId: Ref<number>, fileId: Ref<number>) {
  const state = ref<EpubTocOrganization | null>(null)
  const groups = ref<EpubTocGroupStart[]>([])
  const query = ref('')
  const loading = ref(false)
  const saving = ref(false)
  const error = ref<'loadFailed' | 'saveFailed' | 'stale' | null>(null)
  let generation = 0
  onScopeDispose(() => generation++)
  const selected = computed(() => new Map(groups.value.map((group) => [group.index, group.label])))
  const sourceEntries = computed(() => flattenEpubTocEntries(state.value?.entries ?? []))
  const rows = computed(() => sourceEntries.value.map(({ entry, depth }, index) => ({ index, label: entry.label, depth })))
  const filteredRows = computed(() => {
    const text = query.value.trim().toLocaleLowerCase()
    return text
      ? rows.value.filter((row) => row.label.toLocaleLowerCase().includes(text) || selected.value.get(row.index)?.toLocaleLowerCase().includes(text))
      : rows.value
  })
  const validLabels = computed(
    () =>
      groups.value.length > 0 &&
      groups.value.every(
        (group) => group.label.trim().length > 0 && group.label.trim().length <= 500 && EPUB_TOC_GROUP_LABEL_PATTERN.test(group.label),
      ),
  )
  const organized = computed(() => {
    if (!validLabels.value) return null
    try {
      return groupEpubTocEntries(
        sourceEntries.value.map((item) => item.entry),
        groups.value,
      )
    } catch {
      return null
    }
  })
  const valid = computed(() => organized.value !== null)
  const expandedPreview = ref(new Set<string>())
  const previewRows = computed(() => {
    const result: { key: string; label: string; depth: number; hasChildren: boolean; expanded: boolean }[] = []
    const pending = (organized.value ?? []).map((entry, index) => ({ entry, key: String(index), depth: 0 })).reverse()
    while (pending.length) {
      const item = pending.pop()!
      const expanded = expandedPreview.value.has(item.key)
      result.push({ key: item.key, label: item.entry.label, depth: item.depth, hasChildren: Boolean(item.entry.children?.length), expanded })
      if (expanded)
        for (let index = (item.entry.children?.length ?? 0) - 1; index >= 0; index--) {
          pending.push({ entry: item.entry.children![index]!, key: `${item.key}/${index}`, depth: item.depth + 1 })
        }
    }
    return result
  })
  function togglePreview(key: string) {
    const next = new Set(expandedPreview.value)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    expandedPreview.value = next
  }
  function setLevel(index: number, level: number) {
    if (saving.value || !Number.isInteger(level) || level < 1 || level > EPUB_TOC_MAX_GROUP_DEPTH) return
    groups.value = groups.value.map((group) => (group.index === index ? { ...group, level } : group))
  }
  function suggestedGroups(): EpubTocGroupStart[] {
    const flat = sourceEntries.value
    if (flat.some((item) => item.depth > 0))
      return flat.flatMap((item, index) =>
        item.depth === 0 || (flat[index + 1]?.depth ?? 0) > item.depth ? [{ index, label: item.entry.label, level: item.depth + 1 }] : [],
      )
    return state.value?.suggestedGroups.map((group) => ({ ...group })) ?? []
  }
  const changed = computed(() => valid.value && state.value !== null && JSON.stringify(organized.value) !== JSON.stringify(state.value.entries))
  const preview = computed(() => {
    const ends = new Map<number, number>()
    const stack: EpubTocGroupStart[] = []
    for (const group of groups.value) {
      while (stack.length && (stack.at(-1)!.level ?? 1) >= (group.level ?? 1)) ends.set(stack.pop()!.index, group.index)
      stack.push(group)
    }
    return groups.value.map((group) => ({ ...group, count: (ends.get(group.index) ?? rows.value.length) - group.index }))
  })

  async function load() {
    const current = ++generation
    const path = `/api/v1/books/${bookId.value}/files/${fileId.value}/toc`
    loading.value = true
    error.value = null
    try {
      const response = await api(path)
      if (!response.ok) throw new Error('Directory request failed')
      const value: EpubTocOrganization = await response.json()
      if (current !== generation) return
      state.value = value
      groups.value = suggestedGroups()
    } catch {
      if (current === generation) error.value = 'loadFailed'
    } finally {
      if (current === generation) loading.value = false
    }
  }
  function suggest() {
    groups.value = suggestedGroups()
  }
  function clear() {
    groups.value = []
  }
  function toggle(index: number) {
    if (saving.value) return
    groups.value = selected.value.has(index)
      ? groups.value.filter((group) => group.index !== index)
      : [...groups.value, { index, label: sourceEntries.value[index]!.entry.label }].sort((a, b) => a.index - b.index)
  }
  function rename(index: number, label: string) {
    if (saving.value) return
    groups.value = groups.value.map((group) => (group.index === index ? { ...group, label } : group))
  }
  async function save(): Promise<OrganizeEpubTocResult | null> {
    if (saving.value || loading.value || !state.value || !changed.value) return null
    const current = generation
    const path = `/api/v1/books/${bookId.value}/files/${fileId.value}/toc/organize`
    const body = {
      flatten: true,
      expectedSha256: state.value.sha256,
      groups: groups.value.map((group) => ({
        index: group.index,
        label: group.label.trim(),
        ...(group.level === undefined ? {} : { level: group.level }),
      })),
    }
    saving.value = true
    error.value = null
    try {
      const response = await api(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      if (!response.ok) {
        if (current === generation) error.value = response.status === 409 ? 'stale' : 'saveFailed'
        return null
      }
      const result: OrganizeEpubTocResult = await response.json()
      return current === generation ? result : null
    } catch {
      if (current === generation) error.value = 'saveFailed'
      return null
    } finally {
      if (current === generation) saving.value = false
    }
  }
  watch(
    [bookId, fileId],
    () => {
      state.value = null
      groups.value = []
      query.value = ''
      expandedPreview.value = new Set()
      saving.value = false
      void load()
    },
    { immediate: true },
  )
  return {
    state,
    groups,
    selected,
    rows,
    filteredRows,
    query,
    preview,
    previewRows,
    togglePreview,
    setLevel,
    loading,
    saving,
    error,
    changed,
    valid,
    load,
    suggest,
    clear,
    toggle,
    rename,
    save,
  }
}
