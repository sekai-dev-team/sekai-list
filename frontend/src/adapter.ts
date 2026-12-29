export const DB_NAME = 'shixu-todo'
export const DB_VERSION = 1
export const STORE_NAME = 'workspaces'

interface StoredRecord<T> {
  account: string
  workspace: string
  data: T
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('IndexedDB 请求失败'))
  })
}

/**
 * Local adapter keyed by the compound [account, workspace] key. It never
 * touches the V3.5 demo's localStorage namespaces.
 */
export class IndexedDbAdapter<T> {
  private dbName: string
  private dbPromise: Promise<IDBDatabase> | null = null

  constructor(dbName = DB_NAME) {
    this.dbName = dbName
  }

  private open(): Promise<IDBDatabase> {
    if (!this.dbPromise) {
      this.dbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') {
          reject(new Error('当前环境不支持 IndexedDB'))
          return
        }
        const request = indexedDB.open(this.dbName, DB_VERSION)
        request.onupgradeneeded = () => {
          const database = request.result
          if (!database.objectStoreNames.contains(STORE_NAME)) {
            database.createObjectStore(STORE_NAME, { keyPath: ['account', 'workspace'] })
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error ?? new Error('无法打开本地数据库'))
      })
    }
    return this.dbPromise
  }

  /** Discard task snapshots from the shared-key client, preserving view preferences. */
  async migrateLinearCache(): Promise<void> {
    const database = await this.open()
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE_NAME, 'readwrite')
      const cursor = tx.objectStore(STORE_NAME).openCursor()
      cursor.onsuccess = () => {
        const entry = cursor.result
        if (!entry) return
        const { account, workspace, data } = entry.value
        if (data?.board && /^[0-9a-f-]{36}$/i.test(account)) {
          const { filters, order, favorites, mobileViews, home, nextViewId, tagLimit, orb } = data
          entry.update({
            account,
            workspace,
            data: { filters, order, favorites, mobileViews, home, nextViewId, tagLimit, orb },
          })
        }
        entry.continue()
      }
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error)
    })
  }

  async load(account: string, workspace: string): Promise<T | null> {
    const database = await this.open()
    const transaction = database.transaction(STORE_NAME, 'readonly')
    const result = await requestResult<StoredRecord<T> | undefined>(
      transaction.objectStore(STORE_NAME).get([account, workspace]),
    )
    return result?.data ?? null
  }

  async save(account: string, workspace: string, data: T): Promise<void> {
    const database = await this.open()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).put({ account, workspace, data })
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('无法写入本地数据库'))
      transaction.onabort = () => reject(transaction.error ?? new Error('本地数据库写入已取消'))
    })
  }

  async remove(account: string, workspace: string): Promise<void> {
    const database = await this.open()
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, 'readwrite')
      transaction.objectStore(STORE_NAME).delete([account, workspace])
      transaction.oncomplete = () => resolve()
      transaction.onerror = () => reject(transaction.error ?? new Error('无法删除本地数据'))
    })
  }

  async listWorkspaces(account: string): Promise<string[]> {
    const database = await this.open()
    const transaction = database.transaction(STORE_NAME, 'readonly')
    const records = await requestResult<StoredRecord<T>[]>(transaction.objectStore(STORE_NAME).getAll())
    return records.filter((record) => record.account === account).map((record) => record.workspace)
  }
}
