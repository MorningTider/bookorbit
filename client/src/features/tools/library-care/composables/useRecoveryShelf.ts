import { computed, onMounted, ref, shallowRef } from 'vue'
import { Permission, type RecoveryPage, type RecoveryPreview } from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
const base = '/api/v1/maintenance/recovery'
export function useRecoveryShelf() {
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()
  const allowed = computed(() => hasPermission(Permission.ManageLibraries))
  const writable = computed(() => allowed.value && !isDemoRestrictedAccount.value)
  const page = shallowRef<RecoveryPage>()
  const preview = shallowRef<RecoveryPreview>()
  const before = ref<string | null>(null)
  const busy = ref(false)
  const message = ref('')
  const error = ref('')
  async function run(action: () => Promise<void>) {
    if (busy.value || !allowed.value) return
    busy.value = true
    error.value = ''
    message.value = ''
    try {
      await action()
    } catch {
      error.value = 'failed'
    } finally {
      busy.value = false
    }
  }
  async function request<T>(url: string, params?: RequestInit): Promise<T | undefined> {
    const response = await api(base + url, params)
    if (response.ok) return response.json()
    error.value = response.status === 403 ? 'denied' : [404, 409].includes(response.status) ? 'stale' : 'failed'
  }
  async function load(cursor: string | null) {
    preview.value = undefined
    const data = await request<RecoveryPage>(cursor ? '?before=' + encodeURIComponent(cursor) : '')
    if (data) {
      page.value = data
      before.value = cursor
    }
  }
  function first() {
    return run(() => load(null))
  }
  function next() {
    const cursor = page.value?.next
    if (cursor) return run(() => load(cursor))
  }
  function toggle() {
    if (!writable.value || !page.value) return
    const enabled = !page.value.enabled
    return run(async () => {
      const updated = await request<{ enabled: boolean }>('/preferences', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      })
      if (updated && page.value) page.value = { ...page.value, enabled: updated.enabled }
    })
  }
  function inspect(id: string) {
    return run(async () => {
      preview.value = undefined
      preview.value = await request<RecoveryPreview>('/' + id + '/preview')
    })
  }
  function cancel() {
    preview.value = undefined
  }
  function restore() {
    const copy = preview.value
    if (!copy?.allowed || !writable.value) return
    return run(async () => {
      cancel()
      const result = await request<{ restored: boolean }>('/' + copy.id + '/restore', { method: 'POST' })
      if (result?.restored) {
        await load(before.value)
        message.value = copy.action === 'toc' ? 'reverted' : 'recovered'
      }
    })
  }
  onMounted(first)
  return { allowed, writable, busy, page, before, preview, error, message, first, next, toggle, inspect, cancel, restore }
}
