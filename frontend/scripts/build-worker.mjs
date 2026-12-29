import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'

const output = new URL('../dist/', import.meta.url)
const sourceFiles = ['index.html', 'manifest.json', 'icon-192.png', 'icon-512.png']
const assets = []
for (const asset of await readdir(new URL('assets/', output))) {
  if (/\.(css|js)$/.test(asset)) assets.push(`assets/${asset}`)
}

// Keep the marker out of the content hash so rerunning this script without a
// fresh Vite build still produces the same build id.
const indexPath = new URL('index.html', output)
const indexHtml = (await readFile(indexPath, 'utf8')).replace(
  /^\s*<meta name="app-build"[^>]*>\r?\n/m,
  '',
)
const hash = createHash('sha256').update(await readFile(new URL(import.meta.url)))
for (const file of sourceFiles) {
  hash.update(file).update(
    file === 'index.html' ? indexHtml : await readFile(new URL(file, output)),
  )
}
for (const file of assets) hash.update(file).update(await readFile(new URL(file, output)))
const build = hash.digest('hex').slice(0, 16)

// Publish the build id in the page as well as the worker so a running page can
// tell whether its active worker belongs to the same deployment.
const marker = `<meta name="app-build" content="${build}">`
const marked = indexHtml.replace(/[ \t]*<\/head>/, `    ${marker}\n  </head>`)
if (!marked.includes(marker)) throw new Error('dist/index.html 缺少 </head>，无法写入 app-build')
await writeFile(indexPath, marked)

// Cache the entry page under the scope root: some static hosts redirect /index.html to '/',
// which would leave the offline navigation cache empty.
const files = ['./', ...sourceFiles.slice(1), ...assets]

// Limit caching to the exact static build. Never intercept API or OAuth requests.
await writeFile(new URL('sw.js', output), `
const prefix = 'shixu-static:' + self.registration.scope + ':'
const build = '${build}'
const version = prefix + build
const files = ${JSON.stringify(files)}.map(path => new URL(path, self.registration.scope).href)
const entry = new URL('./', self.registration.scope).href
const scopeUrl = new URL(self.registration.scope)

async function clientBuild(client) {
  return new Promise(resolve => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => resolve(null), 400)
    channel.port1.onmessage = event => {
      clearTimeout(timer)
      resolve(event.data && typeof event.data.build === 'string' ? event.data.build : null)
    }
    try {
      client.postMessage({ type: 'GET_BUILD' }, [channel.port2])
    } catch {
      clearTimeout(timer)
      resolve(null)
    }
  })
}

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(version)
      .then(cache => cache.addAll(files.map(url => new Request(url, { cache: 'no-cache' }))))
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    const stale = keys.filter(key => key.startsWith(prefix) && key !== version)
    await Promise.all(stale.map(key => caches.delete(key)))
    await self.clients.claim()
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    await Promise.all(clients.map(async client => {
      const pageBuild = await clientBuild(client)
      if (pageBuild === build) return
      if (pageBuild === null) {
        // Pages from before the build handshake cannot refresh themselves.
        // Start a navigation for them, but only wait briefly: a navigation
        // that needs this worker can otherwise block the activation event.
        const navigation = Promise.resolve()
          .then(() => client.navigate(client.url))
          .catch(() => undefined)
        await Promise.race([
          navigation,
          new Promise(resolve => setTimeout(resolve, 1000))
        ])
        return
      }
      client.postMessage({ type: 'SW_UPDATE_READY', build })
    }))
  })())
})

self.addEventListener('message', event => {
  if (!event.data || event.data.type !== 'GET_BUILD') return
  const port = event.ports && event.ports[0]
  if (port) port.postMessage({ build })
})

async function networkFirst(request) {
  try {
    const response = await fetch(request, { cache: 'no-cache' })
    if (response.ok) return response
  } catch {
    // Fall through to the installed shell when the network is unavailable.
  }
  const cache = await caches.open(version)
  return (await cache.match(entry)) || Response.error()
}

self.addEventListener('fetch', event => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || !url.href.startsWith(self.registration.scope)) return

  if (request.mode === 'navigate') {
    const inScope = url.pathname === scopeUrl.pathname || url.pathname === scopeUrl.pathname + 'index.html'
    if (inScope) event.respondWith(networkFirst(request))
    return
  }

  if (!files.includes(url.href)) return
  event.respondWith(caches.open(version).then(async cache => (await cache.match(url.href)) || fetch(request)))
})
`)
