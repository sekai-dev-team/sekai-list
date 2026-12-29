import './styles/pwa-update.css'

const pageBuild = document.querySelector<HTMLMetaElement>('meta[name="app-build"]')?.content ?? ''

let registration: ServiceWorkerRegistration | undefined
let updateReady = false
let reloading = false
let lastCheck = 0

function reloadNow(): void {
  if (reloading) return
  reloading = true
  window.location.reload()
}

function showUpdateBanner(): void {
  if (document.getElementById('pwa-update')) return
  const banner = document.createElement('div')
  banner.id = 'pwa-update'
  banner.className = 'pwa-update'
  banner.setAttribute('role', 'status')

  const label = document.createElement('span')
  label.textContent = '新版本已就绪'
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = '立即刷新'
  button.addEventListener('click', reloadNow)

  banner.append(label, button)
  document.body.append(banner)
}

function markUpdateReady(): void {
  if (updateReady) return
  updateReady = true
  if (document.visibilityState === 'hidden') reloadNow()
  else showUpdateBanner()
}

function askBuild(worker: ServiceWorker): Promise<string | null> {
  return new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = window.setTimeout(() => resolve(null), 1500)
    channel.port1.onmessage = (event) => {
      window.clearTimeout(timer)
      const build = (event.data as { build?: unknown } | null)?.build
      resolve(typeof build === 'string' ? build : null)
    }
    try {
      worker.postMessage({ type: 'GET_BUILD' }, [channel.port2])
    } catch {
      window.clearTimeout(timer)
      resolve(null)
    }
  })
}

async function verifyController(): Promise<void> {
  if (!pageBuild) return
  const controller = navigator.serviceWorker.controller
  if (!controller) return
  const build = await askBuild(controller)
  if (build && build !== pageBuild) markUpdateReady()
}

async function checkForUpdate(force = false): Promise<void> {
  if (!registration) return
  const now = Date.now()
  if (!force && now - lastCheck < 60_000) return
  lastCheck = now
  try {
    await registration.update()
  } catch (error) {
    console.warn('检查新版本失败', error)
  }
}

export function setupPWA(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return

  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: unknown; build?: unknown } | null
    if (data?.type === 'GET_BUILD') {
      event.ports[0]?.postMessage({ build: pageBuild })
      return
    }
    if (data?.type === 'SW_UPDATE_READY') {
      if (typeof data.build === 'string' && data.build !== pageBuild) markUpdateReady()
    }
  })

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    void verifyController()
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void checkForUpdate()
      void verifyController()
    } else if (updateReady) {
      reloadNow()
    }
  })

  window.addEventListener('focus', () => {
    if (document.visibilityState === 'visible') void checkForUpdate()
  })
  window.addEventListener('online', () => void checkForUpdate())
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      void checkForUpdate()
      void verifyController()
    }
  })
  window.setInterval(() => {
    if (document.visibilityState === 'visible') void checkForUpdate()
  }, 30 * 60_000)

  const register = () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: 'none' })
      .then((result) => {
        registration = result
        return checkForUpdate(true)
      })
      .catch((error) => {
        console.warn('离线资源暂不可用', error)
      })
  }

  if (document.readyState === 'complete') register()
  else window.addEventListener('load', register, { once: true })
}
