import { test } from 'node:test'
import assert from 'node:assert/strict'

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

async function load() {
  let reloads = 0
  const device = new StorageMock()
  const tab = new StorageMock()
  tab.setItem('shixu.session', 'legacy')
  tab.setItem('shixu.cache.old.team', 'old snapshot')
  for (const [key, value] of Object.entries({
    window: new EventTarget(),
    localStorage: device,
    sessionStorage: tab,
    location: {
      reload() {
        reloads++
      },
    },
  }))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  const api = await import(`../src/linear-api.ts?test=${Math.random()}`)
  assert.equal(api.sessionToken(), null)
  assert.equal(tab.getItem('shixu.cache.old.team'), null)
  globalThis.fetch = async (url, init) => {
    assert.equal(url, '/api/v1/linear/login')
    assert.deepEqual(JSON.parse(String(init?.body)), { username: 'ada', password: 'private-password' })
    return Response.json({
      username: 'ada',
      viewer: { id: 'viewer' },
      token: 'opaque',
      expires_in: 7776000,
    })
  }
  return { api, device, tab, reloads: () => reloads }
}

test('remembered login survives a site challenge and expires on app 401', async () => {
  const { api, device, tab, reloads } = await load()
  await api.login('ada', 'private-password', 'login', 'unused-key', true)
  assert.ok(api.sessionExpiry() - Date.now() > 89 * 86400000)
  assert.ok(device.getItem('shixu.device.v1'))
  assert.doesNotMatch(JSON.stringify([device, tab]), /private-password|unused-key/)
  globalThis.fetch = async () =>
    new Response('', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="site"' } })
  await assert.rejects(api.fetchViewer(), { status: 401 })
  assert.equal(api.sessionToken(), 'opaque')
  assert.equal(reloads(), 0)
  globalThis.fetch = async () => Response.json({ detail: 'Authentication required.' }, { status: 401 })
  await assert.rejects(api.fetchViewer(), { status: 401 })
  assert.equal(api.sessionToken(), null)
  assert.equal(device.getItem('shixu.device.v1'), null)
  assert.equal(reloads(), 1)
})

test('a stale tab cannot make a request under a replacement login', async () => {
  const { api, device, tab } = await load()
  await api.login('ada', 'private-password', 'login', '', true)
  tab.setItem('shixu.cache.viewer.team', 'private-data')
  device.setItem('shixu.device.v1', JSON.stringify({ token: 'replacement' }))
  let sent = false
  globalThis.fetch = async () => {
    sent = true
    return Response.json({})
  }
  await assert.rejects(api.fetchViewer(), { status: 401 })
  assert.equal(sent, false)
  assert.equal(tab.getItem('shixu.cache.viewer.team'), null)
  assert.equal(JSON.parse(device.getItem('shixu.device.v1')).token, 'replacement')
})

test('tab-only login leaves no remembered device credential', async () => {
  const { api, device, tab } = await load()
  await api.login('ada', 'private-password', 'login', '', false)
  assert.equal(api.sessionToken(), 'opaque')
  assert.equal(device.getItem('shixu.device.v1'), null)
  assert.ok(tab.getItem('shixu.tab.v1'))
  api.logout()
  assert.equal(api.sessionToken(), null)
  assert.equal(tab.getItem('shixu.tab.v1'), null)
})

test('binding and activity use current account without caching paths', async () => {
  const { api, tab, device } = await load()
  await api.login('ada', 'private-password', 'login', 'unused-key', true)
  const value = { kind: 'directory', source: '/fixture/local', branch: '' }
  globalThis.fetch = async (url, init) => {
    assert.equal(new Headers(init?.headers).get('X-Shixu-Session'), 'opaque')
    if (String(url).endsWith('/activity')) return Response.json({})
    assert.equal(url, '/api/v1/linear/go/projects/fixture')
    if (init?.method) assert.deepEqual(JSON.parse(String(init.body)), value)
    return Response.json(value)
  }
  assert.deepEqual(await api.projectBinding('fixture', value), value)
  assert.deepEqual(await api.projectBinding('fixture'), value)
  assert.deepEqual(await api.goActivity(), {})
  assert.doesNotMatch(JSON.stringify([device, tab]), /fixture\/local/)
})
