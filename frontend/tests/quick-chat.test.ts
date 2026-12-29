import test from 'node:test'
import assert from 'node:assert/strict'
import { createSeedData } from '../src/seed.ts'

class StorageMock {
  [key: string]: unknown
  getItem(key: string) {
    return (this[key] as string | undefined) ?? null
  }
  setItem(key: string, value: string) {
    this[key] = value
  }
  removeItem(key: string) {
    delete this[key]
  }
}

const device = new StorageMock()
device.setItem(
  'shixu.device.v1',
  JSON.stringify({
    token: 'opaque',
    username: 'ada',
    expires: Date.now() + 86400000,
    viewer: 'viewer',
  }),
)
const tab = new StorageMock()
const win = new EventTarget() as EventTarget & {
  matchMedia?: (query: string) => { matches: boolean }
}
win.matchMedia = () => ({ matches: true })
for (const [key, value] of Object.entries({
  window: win,
  localStorage: device,
  sessionStorage: tab,
  location: { reload() {} },
})) {
  Object.defineProperty(globalThis, key, { configurable: true, value })
}

function sseFrame(id: number, payload: unknown): string {
  return `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`
}

function streamResponse(sse: string, runId: string): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(sse))
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'X-Agent-Run-ID': runId },
  })
}

async function waitUntil(check: () => boolean, timeout = 1500): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for quick chat')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('consecutive quick messages reuse the session and keep a rendered transcript', async () => {
  const calls: {
    url: string
    method: string
    body: Record<string, unknown> | null
  }[] = []
  const replies = ['你好！有什么可以帮你？', '当前有两个高优先级任务。']
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) : null
    calls.push({ url, method, body })
    if (url === '/api/v1/agent/sessions' && method === 'POST') {
      return Response.json(
        {
          id: 'session-quick',
          title: String(body?.title ?? ''),
          created_at: '2026-12-22T08:21:00.000Z',
          updated_at: '2026-12-22T08:21:00.000Z',
        },
        { status: 201 },
      )
    }
    if (url === '/api/v1/agent/sessions/session-quick/stream' && method === 'POST') {
      const reply = replies.shift() ?? ''
      const split = Math.max(1, Math.floor(reply.length / 2))
      return streamResponse(
        sseFrame(1, { type: 'delta', text: reply.slice(0, split) }) +
          sseFrame(2, { type: 'delta', text: reply.slice(split) }) +
          sseFrame(3, { type: 'done', reply, changed: false }) +
          sseFrame(4, { type: 'close' }),
        `run-${calls.length}`,
      )
    }
    throw new Error(`unexpected request ${method} ${url}`)
  }

  const store = await import(`../src/store.ts?quick-chat=${Math.random()}`)
  store.state.data = createSeedData('studio', 'ada')
  store.state.linear = {}
  store.state.offline = false
  store.state.ready = true
  store.openQuick()

  assert.deepEqual(store.state.quick?.messages, [])
  assert.equal(await store.submitQuickInput('你好你好'), true)
  await waitUntil(() => !!store.state.quick && !store.state.quick.busy)
  assert.equal(store.state.quick?.sessionId, 'session-quick')
  assert.equal(store.state.quick?.messages.length, 2)
  assert.equal(store.state.quick?.messages[1]?.display, '你好！有什么可以帮你？')

  assert.equal(await store.submitQuickInput('帮我看看当前有哪些高优先级的任务？'), true)
  await waitUntil(() => !!store.state.quick && !store.state.quick.busy)
  assert.equal(store.state.quick?.sessionId, 'session-quick')
  assert.deepEqual(
    store.state.quick?.messages.map((message) => [message.role, message.content]),
    [
      ['user', '你好你好'],
      ['assistant', '你好！有什么可以帮你？'],
      ['user', '帮我看看当前有哪些高优先级的任务？'],
      ['assistant', '当前有两个高优先级任务。'],
    ],
  )
  assert.equal(
    store.state.quick?.messages.every((message) => message.display === message.content),
    true,
  )

  const sessionCreates = calls.filter(
    (call) => call.url === '/api/v1/agent/sessions' && call.method === 'POST',
  )
  const streams = calls.filter((call) => call.url.endsWith('/session-quick/stream'))
  assert.equal(sessionCreates.length, 1)
  assert.equal(sessionCreates[0]?.body?.title, '你好你好')
  assert.equal(streams.length, 2)
  assert.deepEqual(
    streams.map((call) => call.body?.message),
    ['你好你好', '帮我看看当前有哪些高优先级的任务？'],
  )
  store.closeQuick()
})
