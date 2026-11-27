import { beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import type { BookSourceJob } from '@bookorbit/types'
import { api } from '@/lib/api'
import { useSourceJobBulk } from './useSourceJobBulk'
vi.mock('@/lib/api', () => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))
vi.mock('@/features/auth/composables/usePermissions', () => ({ usePermissions: () => ({ hasPermission: () => true }) }))
const request = vi.mocked(api)
function setup() {
  return useSourceJobBulk(ref([{ id: 1 }, { id: 2 }] as BookSourceJob[]), ref<string | null>(null), vi.fn().mockResolvedValue(undefined))
}
beforeEach(() => {
  request.mockReset().mockResolvedValue({ ok: true, json: async () => ({ results: [{ id: 1, outcome: 'completed' }] }) } as Response)
})
describe('download deletion choice flow', () => {
  it('opens the chooser without deleting and cancellation makes no request', () => {
    const state = setup()
    state.toggle(1)
    state.requestDelete()
    expect(state.confirming.value).toBe(true)
    expect(state.confirmedIds.value).toEqual([1])
    expect(request).not.toHaveBeenCalled()
    state.cancelDelete()
    expect(state.confirming.value).toBe(false)
    expect(request).not.toHaveBeenCalled()
  })
  it('uses the selected scope only after explicit confirmation and resets it next time', async () => {
    const state = setup()
    state.requestSingleDelete(1)
    state.scope.value = 'delete-both'
    expect(request).not.toHaveBeenCalled()
    await state.confirmDelete()
    expect(request.mock.calls[0]?.[0]).toBe('/api/v1/book-sources/jobs/bulk-books')
    expect(JSON.parse(request.mock.calls[0]![1]!.body as string)).toEqual({ ids: [1], action: 'delete-both', confirmed: true })
    state.requestSingleDelete(2)
    expect(state.scope.value).toBe('delete-records')
    expect(state.confirmedIds.value).toEqual([2])
  })
})
