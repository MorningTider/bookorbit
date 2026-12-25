import { computed, ref, watch, onUnmounted } from 'vue'
import {
  Permission,
  type ReadingAlertOptions,
  type ReadingSubscription,
  type ReadingSubscriptionKind,
  type ReadingSubscriptionPage,
} from '@bookorbit/types'
import { usePermissions } from '@/features/auth/composables/usePermissions'
import { api } from '@/lib/api'
import { closeReadingAlerts } from '../desktop'
import { alertLabels as text } from '../labels'
const path = '/api/v1/reading-subscriptions'
const target = (kind: ReadingSubscriptionKind, targetId: number) => `${path}/${kind}/${targetId}`
function useAccess() {
  const { hasPermission, isDemoRestrictedAccount } = usePermissions()
  return computed(() => hasPermission(Permission.NotificationAccess) && !isDemoRestrictedAccount.value)
}

export function useReadingTarget(props: { kind: ReadingSubscriptionKind; targetId: number }) {
  const allowed = useAccess()
  const subscribed = ref<boolean | null>(null)
  const busy = ref(false)
  const error = ref('')
  const url = computed(() => target(props.kind, props.targetId))
  let pending: AbortController | undefined
  async function send(method: 'GET' | 'DELETE' | 'PUT') {
    if (!allowed.value) return
    pending?.abort()
    const current = new AbortController()
    pending = current
    error.value = ''
    busy.value = true
    try {
      const res = await api(url.value, { method, signal: current.signal })
      if (!res.ok) throw new Error(text.error)
      const data = await res.json()
      if (!current.signal.aborted) subscribed.value = data.subscribed
    } catch {
      if (!current.signal.aborted) error.value = text.error
    } finally {
      if (!current.signal.aborted) busy.value = false
    }
  }
  watch(
    [allowed, url],
    () => {
      pending?.abort()
      subscribed.value = null
      if (allowed.value) void send('GET')
    },
    { immediate: true },
  )
  onUnmounted(() => pending?.abort())
  function toggle() {
    if (!busy.value) void send(subscribed.value === null ? 'GET' : subscribed.value ? 'DELETE' : 'PUT')
  }
  return { allowed, subscribed, busy, error, toggle }
}

export function useReadingSubscriptions() {
  const allowed = useAccess()
  const page = ref(1)
  const total = ref(0)
  const pages = computed(() => Math.max(1, Math.ceil(total.value / 20)))
  const rows = ref<ReadingSubscription[]>([])
  const options = ref<ReadingAlertOptions | null>(null)
  watch(
    () => options.value?.digest,
    (enabled) => {
      if (options.value && !enabled) options.value.digestEmail = false
    },
  )
  const emailAvailable = ref(false)
  const busy = ref(false)
  const error = ref('')
  const feedback = ref('')
  let active: AbortController | undefined
  function abort() {
    active?.abort()
    busy.value = false
  }
  onUnmounted(abort)
  watch(allowed, () => {
    abort()
    options.value = null
    rows.value = []
  })
  async function action(work: (signal: AbortSignal) => Promise<void>) {
    if (!allowed.value || busy.value) return
    const current = new AbortController()
    active = current
    busy.value = true
    error.value = ''
    feedback.value = ''
    try {
      await work(current.signal)
    } catch {
      if (!current.signal.aborted) error.value = text.error
    } finally {
      if (!current.signal.aborted) busy.value = false
    }
  }
  async function load(n: number, signal: AbortSignal) {
    const res = await api(`${path}?page=${n}`, { signal })
    if (!res.ok) throw new Error(text.error)
    const data: ReadingSubscriptionPage = await res.json()
    if (signal.aborted) return
    options.value ??= data.options
    emailAvailable.value = data.emailAvailable
    rows.value = data.items
    total.value = data.total
    page.value = n
  }
  function open(event: Event) {
    if ((event.target as HTMLDetailsElement).open && !options.value) void action((signal) => load(1, signal))
  }
  const previous = () => action((signal) => load(page.value - 1, signal))
  const next = () => action((signal) => load(page.value + 1, signal))
  function remove(item: ReadingSubscription) {
    return action(async (signal) => {
      const res = await api(target(item.kind, item.targetId), { method: 'DELETE', signal })
      if (!res.ok) throw new Error(text.error)
      if (!signal.aborted) await load(page.value > 1 && rows.value.length === 1 ? page.value - 1 : page.value, signal)
    })
  }
  function save() {
    if (!options.value) return
    const body: ReadingAlertOptions = { ...options.value, digestEmail: !!(options.value.digest && emailAvailable.value && options.value.digestEmail) }
    return action(async (signal) => {
      if (body.desktop) {
        try {
          if (
            typeof Notification === 'undefined' ||
            (Notification.permission !== 'granted' && (await Notification.requestPermission()) !== 'granted')
          ) {
            error.value = text.unavailable
            return
          }
        } catch {
          error.value = text.unavailable
          return
        }
      }
      if (signal.aborted) return
      const res = await api(`${path}/alerts`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
      if (!res.ok) throw new Error(text.error)
      if (!signal.aborted) {
        options.value = body
        if (!body.desktop) closeReadingAlerts()
        feedback.value = text.saved
      }
    })
  }
  return { allowed, busy, feedback, error, options, emailAvailable, page, pages, total, rows, previous, next, open, remove, save }
}
