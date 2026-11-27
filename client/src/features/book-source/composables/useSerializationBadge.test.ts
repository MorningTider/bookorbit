import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import type { BookSerializationBadge } from '@bookorbit/types'
import { api } from '@/lib/api'
import { acknowledgeSerializationRevision, useSerializationBadge } from './useSerializationBadge'

vi.mock('@/lib/api', () => ({ api: vi.fn<(url: string, init?: RequestInit) => Promise<Response>>() }))
const request = vi.mocked(api)
const mounted: ReturnType<typeof mount>[] = []
function attach(bookId: number, viewer = ref<number | null>(1)) {
  let state: ReturnType<typeof useSerializationBadge>
  mounted.push(
    mount(
      defineComponent({
        setup() {
          state = useSerializationBadge(ref(bookId), viewer)
          return () => null
        },
      }),
    ),
  )
  return () => state.value
}
const row = (bookId: number, viewerId = 1): BookSerializationBadge => ({
  bookId,
  viewerId,
  fileId: bookId,
  revision: 1,
  fileHash: 'a'.repeat(64),
  status: 'ongoing',
  unreadUpdate: true,
})
afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.useRealTimers()
  request.mockReset()
})
describe('serialization badge batched lookups', () => {
  it('coalesces cards and bounds each request to 100 books', async () => {
    request.mockImplementation(async (_url, options) => {
      const { bookIds } = JSON.parse(options!.body as string)
      return { ok: true, json: async () => bookIds.map((id: number) => row(id)) } as Response
    })
    const states = Array.from({ length: 101 }, (_, index) => attach(index + 1))
    await flushPromises()
    expect(request).toHaveBeenCalledTimes(2)
    expect(JSON.parse(request.mock.calls[0]![1]!.body as string).bookIds).toHaveLength(100)
    expect(states[100]!()?.unreadUpdate).toBe(true)
  })
  it('does not expose another viewer response after an account switch', async () => {
    let finish: (response: Response) => void = () => {}
    request.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      }),
    )
    const viewer = ref<number | null>(1)
    const state = attach(201, viewer)
    await Promise.resolve()
    viewer.value = 2
    await Promise.resolve()
    request.mockResolvedValueOnce({ ok: true, json: async () => [row(201, 2)] } as Response)
    finish({ ok: true, json: async () => [row(201, 1)] } as Response)
    await flushPromises()
    expect(state()?.viewerId).toBe(2)
  })
  it('uses server-confirmed revision state instead of blindly clearing a newer update', async () => {
    request.mockResolvedValue({ ok: true, json: async () => [row(301)] } as Response)
    const state = attach(301)
    await flushPromises()
    request.mockResolvedValueOnce({ ok: true, json: async () => [{ ...row(301), revision: 2 }] } as Response)
    await acknowledgeSerializationRevision(row(301))
    expect(state()).toMatchObject({ revision: 2, unreadUpdate: true })
    const sent = JSON.parse(request.mock.calls.at(-1)![1]!.body as string)
    expect(sent).toEqual({ viewerId: 1, fileId: 301, revision: 1, fileHash: 'a'.repeat(64) })
  })
})
