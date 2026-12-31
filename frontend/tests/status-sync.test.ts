import test from 'node:test'
import assert from 'node:assert/strict'
import { buildLinearRuntime, mapLinearWorkspace } from '../src/linear-map.ts'
import type {
  LinearIssue,
  LinearState,
  LinearTeam,
  LinearUser,
  LinearViewer,
} from '../src/linear-api.ts'

class StorageMock {
  getItem(key: string) {
    return this[key] ?? null
  }
  setItem(key: string, value: string) {
    this[key] = value
  }
  removeItem(key: string) {
    delete this[key]
  }
}

const device = new StorageMock()
const tab = new StorageMock()
device.setItem(
  'shixu.device.v1',
  JSON.stringify({
    token: 'test-token',
    username: 'ada',
    expires: Date.now() + 86_400_000,
    viewer: 'user-1',
  }),
)

const win = new EventTarget()
for (const [key, value] of Object.entries({
  window: win,
  localStorage: device,
  sessionStorage: tab,
  location: { reload() {} },
  indexedDB: {
    open() {
      const db = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => undefined,
        transaction() {
          const tx = {
            oncomplete: null as (() => void) | null,
            onerror: null as (() => void) | null,
            onabort: null as (() => void) | null,
            error: null,
            objectStore() {
              return {
                put() {
                  setTimeout(() => tx.oncomplete?.(), 0)
                },
              }
            },
          }
          return tx
        },
      }
      const request = {
        result: undefined as unknown,
        error: null as unknown,
        onsuccess: null as (() => void) | null,
        onerror: null as (() => void) | null,
        onupgradeneeded: null as (() => void) | null,
      }
      queueMicrotask(() => {
        request.result = db
        request.onsuccess?.()
      })
      return request
    },
  },
})) {
  Object.defineProperty(globalThis, key, { configurable: true, value })
}

const viewer: LinearViewer = {
  id: 'user-1',
  name: 'Ada',
  email: null,
  workspace_id: 'workspace-1',
}
const team: LinearTeam = { id: 'team-1', key: 'DEMO', name: 'Test team' }
const states: LinearState[] = [
  { id: 'state-todo', name: 'Todo', type: 'unstarted', color: '#aeb3c2' },
  { id: 'state-progress', name: 'In Progress', type: 'started', color: '#e2a11e' },
  { id: 'state-done', name: 'Done', type: 'completed', color: '#6e70d7' },
]
const users: LinearUser[] = [
  {
    id: 'user-1',
    name: 'Ada',
    email: null,
    active: true,
    guest: false,
    is_me: true,
    is_assignable: true,
    supports_agent_sessions: false,
    app: false,
  },
]
const baseIssue: LinearIssue = {
  id: 'issue-1',
  identifier: 'DEMO-1',
  title: 'Task',
  description: null,
  state_id: 'state-todo',
  state_name: 'Todo',
  state_type: 'unstarted',
  team_id: 'team-1',
  assignee_id: null,
  delegate_id: null,
  parent_id: null,
  project_id: null,
  priority: null,
  due_date: null,
  created_at: null,
  updated_at: null,
  url: null,
  labels: [],
  started_at: null,
  completed_at: null,
  sort_order: 1,
  blocked_by_ids: [],
}

interface FetchCall {
  url: string
  method: string
  body: Record<string, unknown> | null
}

function issueResponse(overrides: Partial<LinearIssue>): Response {
  return Response.json({ issue: { ...baseIssue, ...overrides } })
}

async function loadStore(fetchImpl: (call: FetchCall) => Promise<Response> | Response) {
  const calls: FetchCall[] = []
  globalThis.fetch = async (input, init) => {
    const call: FetchCall = {
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
    }
    calls.push(call)
    return fetchImpl(call)
  }
  const store = await import(`../src/store.ts?status-sync=${Math.random()}`)
  const runtime = buildLinearRuntime({
    viewer,
    teams: [team],
    team,
    states,
    users,
    labels: [],
    issues: [baseIssue],
  })
  const data = mapLinearWorkspace(runtime, [baseIssue], new Map())
  store.state.data = data
  store.state.linear = runtime
  store.state.offline = false
  store.state.ready = true
  store.state.tool = ''
  return { store, calls }
}

async function waitUntil(check: () => boolean, timeout = 1000): Promise<void> {
  const start = Date.now()
  while (!check()) {
    if (Date.now() - start > timeout) throw new Error('timed out waiting for sync')
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('status changes render immediately and coalesce into one PATCH', async () => {
  const { store, calls } = await loadStore((call) => {
    assert.equal(call.method, 'PATCH')
    assert.equal(call.url, '/api/v1/linear/issues/issue-1')
    return issueResponse({
      state_id: 'state-done',
      state_name: 'Done',
      state_type: 'completed',
      completed_at: '2026-12-20T10:00:00.000Z',
    })
  })
  assert.equal(await store.updateStatus('issue-1', 'state-progress'), true)
  assert.equal(store.getIssue('issue-1')?.status, 'state-progress')
  assert.ok(store.getIssue('issue-1')?.started)
  assert.equal(await store.updateStatus('issue-1', 'state-done'), true)
  const optimistic = store.getIssue('issue-1')
  assert.equal(optimistic?.status, 'state-done')
  assert.equal(optimistic?.stateType, 'completed')
  assert.equal(calls.length, 0)
  assert.equal(await store.flushPendingStatusEdits(), true)
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].body, { state_id: 'state-done' })
  const synced = store.getIssue('issue-1')
  assert.equal(synced?.status, 'state-done')
  assert.equal(synced?.finished, '2026-12-20')
  assert.equal(store.pendingStatusEditCount(), 0)
  await store.flush()
  store.clearToast()
})

test('a change during an in-flight sync stays visible and is sent afterwards', async () => {
  let releaseFirst = () => {}
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve
  })
  let releaseSecond = () => {}
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve
  })
  const { store, calls } = await loadStore(async (call) => {
    if (calls.length === 1) {
      await firstGate
      return issueResponse({
        state_id: 'state-progress',
        state_name: 'In Progress',
        state_type: 'started',
        started_at: '2026-12-20T10:00:00.000Z',
      })
    }
    await secondGate
    return issueResponse({
      state_id: 'state-done',
      state_name: 'Done',
      state_type: 'completed',
      started_at: '2026-12-20T10:00:00.000Z',
      completed_at: '2026-12-20T11:00:00.000Z',
    })
  })
  await store.updateStatus('issue-1', 'state-progress')
  const flushing = store.flushPendingStatusEdits()
  await waitUntil(() => calls.length === 1)
  assert.equal(await store.updateStatus('issue-1', 'state-done'), true)
  assert.equal(store.getIssue('issue-1')?.status, 'state-done')
  releaseFirst()
  await waitUntil(() => calls.length === 2)
  assert.equal(store.getIssue('issue-1')?.status, 'state-done')
  releaseSecond()
  assert.equal(await flushing, true)
  assert.deepEqual(
    calls.map((call) => call.body),
    [{ state_id: 'state-progress' }, { state_id: 'state-done' }],
  )
  assert.equal(store.getIssue('issue-1')?.status, 'state-done')
  assert.equal(store.getIssue('issue-1')?.finished, '2026-12-20')
  assert.equal(store.pendingStatusEditCount(), 0)
  await store.flush()
  store.clearToast()
})

test('a failed sync rolls back the optimistic status and notifies', async () => {
  const { store } = await loadStore(() =>
    Response.json({ detail: 'Linear API is unreachable.' }, { status: 502 }),
  )
  assert.equal(await store.updateStatus('issue-1', 'state-done'), true)
  assert.equal(store.getIssue('issue-1')?.status, 'state-done')
  assert.equal(await store.flushPendingStatusEdits(), false)
  const restored = store.getIssue('issue-1')
  assert.equal(restored?.status, 'state-todo')
  assert.equal(restored?.stateType, 'unstarted')
  assert.equal(restored?.started, null)
  assert.equal(restored?.finished, null)
  assert.equal(store.pendingStatusEditCount(), 0)
  assert.match(store.state.toast?.text ?? '', /无法连接 Linear/)
  await store.flush()
  store.clearToast()
})

test('reverting to the original status before flushing sends no request', async () => {
  const { store, calls } = await loadStore(() => {
    throw new Error('no request expected')
  })
  await store.updateStatus('issue-1', 'state-progress')
  await store.updateStatus('issue-1', 'state-todo')
  assert.equal(store.getIssue('issue-1')?.status, 'state-todo')
  assert.equal(store.getIssue('issue-1')?.stateType, 'unstarted')
  assert.equal(await store.flushPendingStatusEdits(), true)
  assert.equal(calls.length, 0)
  assert.equal(store.pendingStatusEditCount(), 0)
  await store.flush()
  store.clearToast()
})

test('activity ignores stale reads and preserves editor drafts', async () => {
  const item = { id: 'reply', body: 'result', created_at: '2026-01-01' }
  const { store, calls } = await loadStore(({ url }) =>
    Response.json({
      has_next_page: false,
      ...(url.includes('comments')
        ? { comments: [item, item] }
        : { issues: [{ ...baseIssue, state_id: 'state-progress' }] }),
    }),
  )
  store.openEditor('issue-1')
  const editor = store.state.editor
  editor.reply = 'draft'
  editor.stateId = 'state-done'
  const sync = (valid: boolean) => store.syncActivity(['issue-1'], () => valid)
  assert.equal(await sync(false), false)
  assert.equal(store.getIssue('issue-1').comments.length, 0)
  assert.equal(await sync(true), true)
  assert.equal(store.getIssue('issue-1').comments.length, 1)
  assert.equal(store.getIssue('issue-1').status, 'state-progress')
  assert.equal(editor.stateId, 'state-done')
  assert.equal(editor.reply, 'draft')
  assert.ok(calls.every((c) => c.method === 'GET'))
})

test('activity skips writes in flight and follows untouched status', async () => {
  const { store, calls } = await loadStore(() =>
    Response.json({
      has_next_page: false,
      issues: [
        { ...baseIssue, state_id: 'state-progress' },
        { ...baseIssue, id: 'outside' },
      ],
      comments: [
        { id: 'b', created_at: '2026-01-02' },
        { id: 'a', created_at: '2026-01-01' },
      ],
    }),
  )
  const sync = (ids: string[]) => store.syncActivity(ids, () => true)
  store.state.saving = true
  assert.equal(await sync(['issue-1']), false)
  store.state.saving = false
  assert.equal(await sync([]), true)
  assert.equal(calls.length, 0)
  store.openEditor('issue-1')
  assert.equal(await sync(['issue-1']), true)
  assert.equal(store.state.editor.stateId, 'state-progress')
  assert.equal(store.getIssue('issue-1').comments[0].id, 'a')
  const pending = sync([])
  store.state.editor = null
  assert.equal(await pending, false)
  store.state.linear = null
  assert.equal(await sync([]), false)
})
