import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SseParser } from '../src/sse.ts'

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

function sseFrame(id: number, payload: unknown): string {
  return `id: ${id}\ndata: ${JSON.stringify(payload)}\n\n`
}

async function loadApi(token = 'opaque') {
  let reloads = 0
  const device = new StorageMock()
  const tab = new StorageMock()
  tab.setItem('shixu.session', token)
  tab.setItem('shixu.app.account', 'viewer')
  tab.setItem(
    'shixu.tab.v1',
    JSON.stringify({
      token,
      username: 'ada',
      expires: Date.now() + 86400000,
      viewer: 'viewer',
    }),
  )
  for (const [key, value] of Object.entries({
    window: new EventTarget(),
    localStorage: device,
    sessionStorage: tab,
    location: {
      reload() {
        reloads += 1
      },
    },
  })) {
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const api = await import(`../src/linear-api.ts?test=${Math.random()}`)
  return { api, device, tab, reloads: () => reloads }
}

function streamResponse(sse: string, runId = 'run-1', splits = [7, 23, 41]): Response {
  const bytes = new TextEncoder().encode(sse)
  const cuts = [...new Set(splits.filter((value) => value > 0 && value < bytes.length))].sort(
    (a, b) => a - b,
  )
  const parts: Uint8Array[] = []
  let start = 0
  for (const cut of cuts) {
    parts.push(bytes.slice(start, cut))
    start = cut
  }
  parts.push(bytes.slice(start))
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const part of parts) controller.enqueue(part)
      controller.close()
    },
  })
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream', 'X-Agent-Run-ID': runId },
  })
}

test('SSE parser handles split frames, CRLF, comments and multi-line data', () => {
  const parser = new SseParser()
  const frames = [
    ...parser.push(': keep-alive\r\n\r\n'),
    ...parser.push('id: 7\r\ndata: {"type":"delta",'),
    ...parser.push('"text":"你好"}\r\n\r'),
    ...parser.push('\n'),
    ...parser.push('event: custom\ndata: line one\ndata: line two\n\n'),
  ]
  assert.deepEqual(frames, [
    { id: '7', event: undefined, data: '{"type":"delta","text":"你好"}' },
    { id: undefined, event: 'custom', data: 'line one\nline two' },
  ])
})

test('SSE parser flushes a final frame without a trailing blank line', () => {
  const parser = new SseParser()
  assert.deepEqual(parser.push('data: tail'), [])
  assert.deepEqual(parser.flush(), [{ id: undefined, event: undefined, data: 'tail' }])
})

test('agent stream sends auth/context, parses split SSE bytes and records run progress', async () => {
  const { api } = await loadApi()
  const frames =
    sseFrame(1, { type: 'delta', text: '你' }) +
    sseFrame(2, { type: 'tool', name: 'create_task', ok: true }) +
    sseFrame(3, { type: 'done', reply: '你好', changed: true }) +
    sseFrame(4, { type: 'close' })
  let request: { url: string; init: RequestInit } | null = null
  globalThis.fetch = async (url, init) => {
    request = { url: String(url), init: init ?? {} }
    return streamResponse(frames, 'run-1', [3, 11, 29, 57, 89])
  }
  const progress = { lastEventId: 0 }
  const events = []
  for await (const event of api.streamAgentChat(
    'session-1',
    '新建任务',
    { teamId: 'team-1', today: '2026-12-21', view: '任务清单' },
    progress,
  )) {
    events.push(event)
  }
  assert.equal(events[0]?.type, 'open')
  assert.equal(events[0]?.runId, 'run-1')
  assert.deepEqual(events.slice(1), [
    { type: 'delta', text: '你' },
    { type: 'tool', name: 'create_task', ok: true },
    { type: 'done', reply: '你好', changed: true },
    { type: 'close' },
  ])
  assert.equal(progress.runId, 'run-1')
  assert.equal(progress.lastEventId, 4)
  assert.ok(request)
  assert.equal(request!.url, '/api/v1/agent/sessions/session-1/stream')
  const headers = request!.init.headers as Record<string, string>
  assert.equal(headers['X-Shixu-Session'], 'opaque')
  assert.equal(headers.Accept, 'text/event-stream')
  assert.equal(headers['Content-Type'], 'application/json')
  assert.equal(headers['Last-Event-ID'], undefined)
  assert.deepEqual(JSON.parse(String(request!.init.body)), {
    message: '新建任务',
    team_id: 'team-1',
    today: '2026-12-21',
    view: '任务清单',
  })
})

test('agent stream resumes with run id and Last-Event-ID', async () => {
  const { api } = await loadApi()
  const frames =
    sseFrame(3, { type: 'delta', text: '继续' }) +
    sseFrame(4, { type: 'done', reply: '继续', changed: false }) +
    sseFrame(5, { type: 'close' })
  let url = ''
  let headers: Record<string, string> = {}
  globalThis.fetch = async (input, init) => {
    url = String(input)
    headers = (init?.headers ?? {}) as Record<string, string>
    return streamResponse(frames, 'run-1')
  }
  const progress = { runId: 'run-1', lastEventId: 2 }
  const events = []
  for await (const event of api.streamAgentChat('session-1', '原始消息', {}, progress)) {
    events.push(event)
  }
  assert.equal(url, '/api/v1/agent/sessions/session-1/stream?run_id=run-1')
  assert.equal(headers['Last-Event-ID'], '2')
  assert.equal(events[0]?.type, 'open')
  assert.equal(progress.lastEventId, 5)
  assert.deepEqual(events.at(-1), { type: 'close' })
})

test('agent stream surfaces backend error responses', async () => {
  const { api } = await loadApi()
  globalThis.fetch = async () => Response.json({ detail: 'Agent is not configured.' }, { status: 503 })
  await assert.rejects(
    async () => {
      for await (const _event of api.streamAgentChat('session-1', 'hi')) {
        // Drain the generator.
      }
    },
    (error) => error.status === 503 && error.detail === 'Agent is not configured.',
  )
})

test('agent error messages map session and configuration failures', async () => {
  const { api } = await loadApi()
  assert.equal(
    api.agentErrorMessage(new api.LinearApiError(404, 'Agent session not found.')),
    '该对话不存在或已归档。',
  )
  assert.equal(
    api.agentErrorMessage(new api.LinearApiError(503, 'Agent is not configured.')),
    '应用内 Agent 尚未配置。',
  )
  assert.equal(
    api.agentErrorMessage(new api.LinearApiError(503, 'Agent 执行失败，请稍后重试。')),
    'Agent 执行失败，请稍后重试。',
  )
})
