import { alertLabels } from './labels'

const active = new Set<Notification>()
export function showReadingAlert(owner: number | undefined, event: { userId: number; key: string }) {
  if (!owner || owner !== event.userId || typeof Notification === 'undefined' || Notification.permission !== 'granted') return
  try {
    const item = new Notification('BookOrbit', { body: alertLabels.desktopMessage, tag: `bookorbit-${owner}-${event.key}` })
    active.add(item)
    item.onclose = () => active.delete(item)
    item.onclick = () => {
      window.focus()
      item.close()
    }
    setTimeout(() => {
      if (active.delete(item)) item.close()
    }, 15000)
  } catch {
    // Some browsers only allow notifications through a service worker.
  }
}
export function closeReadingAlerts() {
  for (const entry of active) entry.close()
  active.clear()
}
