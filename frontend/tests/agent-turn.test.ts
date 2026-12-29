import { test } from 'node:test'
import assert from 'node:assert/strict'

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

function setupEnvironment(): void {
  const device = new StorageMock()
  const tab = new StorageMock()
  device.setItem(
    'shixu.device.v1',
    JSON.stringify({
      token: 'opaque',
      username: 'ada',
      expires: Date.now() + 86400000,
      viewer: 'viewer',
    }),
  )
  for (const [key, value] of Object.entries({
    window: new EventTarget(),
    localStorage: device,
    sessionStorage: tab,
    location: { reload() {} },
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
}

function sseFrame(id: number, payload: unknown): string {
  return `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`
}

function streamResponse(sse: string, runId: string): Response {
  const bytes = new TextEncoder().encode(sse)
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes)
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'X-Agent-Run-ID': runId },
  })
}

test('agent turn reconnects the same run and returns the final reply', async () => {
  setupEnvironment()
  const { runAgentTurn } = await import('../src/agent-turn.ts')
  const requests: { url: string; headers: Record<string, string> }[] = []
  const responses = [
    streamResponse(sseFrame(1, { type: 'delta', text: '你' }) + sseFrame(2, { type: 'close' }), 'run-1'),
    streamResponse(
      sseFrame(3, { type: 'tool', name: 'list_tasks', ok: true }) +
        sseFrame(4, { type: 'delta', text: '好' }) +
        sseFrame(5, { type: 'done', reply: '你好', changed: true }) +
        sseFrame(6, { type: 'close' }),
      'run-1',
    ),
  ]
  globalThis.fetch = async (input, init) => {
    requests.push({
      url: String(input),
      headers: (init?.headers ?? {}) as Record<string, string>,
    })
    const response = responses.shift()
    if (!response) throw new Error('unexpected extra request')
    return response
  }
  const deltas: string[] = []
  const tools: { name: string; ok: boolean }[] = []
  const progress = { lastEventId: 0 }
  const result = await runAgentTurn({
    sessionId: 'session-1',
    message: '你好',
    progress,
    signal: new AbortController().signal,
    onDelta: (text) => deltas.push(text),
    onTool: (tool) => tools.push(tool),
  })
  assert.deepEqual(result, { kind: 'done', reply: '你好', changed: true })
  assert.deepEqual(deltas, ['你', '好'])
  assert.deepEqual(tools, [{ name: 'list_tasks', ok: true }])
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, '/api/v1/agent/sessions/session-1/stream')
  assert.equal(requests[1].url, '/api/v1/agent/sessions/session-1/stream?run_id=run-1')
  assert.equal(requests[1].headers['Last-Event-ID'], '2')
  assert.equal(progress.lastEventId, 5)
})

test('agent turn surfaces an explicit stream error without retrying', async () => {
  setupEnvironment()
  const { runAgentTurn } = await import('../src/agent-turn.ts?explicit-error')
  let calls = 0
  globalThis.fetch = async () => {
    calls += 1
    return streamResponse(
      sseFrame(1, { type: 'error', detail: 'Agent timed out.' }) + sseFrame(2, { type: 'close' }),
      'run-2',
    )
  }
  const result = await runAgentTurn({
    sessionId: 'session-2',
    message: 'hi',
    signal: new AbortController().signal,
  })
  assert.deepEqual(result, {
    kind: 'error',
    detail: 'Agent 响应超时，请稍后再试。',
    rawDetail: 'Agent timed out.',
  })
  assert.equal(calls, 1)
})
