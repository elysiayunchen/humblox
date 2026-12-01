/**
 * 本地数据库。
 *
 * IndexedDB 的版本号是**数据库级**的，几个模块各开各的会撞车——一个要 v1 一个要 v2，
 * 后开的那个直接报 VersionError。所以开库只在这里做一次，其余模块都调它。
 *
 * 目前两个 store：
 * - `bench`：基准集录制（一次评测一段）
 * - `project`：工程文件（哼唱台攒下来的片段，关页不丢）
 */

export const DB_NAME = 'humblox'
export const DB_VERSION = 2
export const BENCH_STORE = 'bench'
export const PROJECT_STORE = 'project'

export function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      // 升级时两个 store 都要照顾到：老用户可能只有 bench，不能丢
      if (!db.objectStoreNames.contains(BENCH_STORE)) {
        const store = db.createObjectStore(BENCH_STORE, { keyPath: 'id' })
        store.createIndex('index', 'index', { unique: false })
      }
      if (!db.objectStoreNames.contains(PROJECT_STORE)) {
        db.createObjectStore(PROJECT_STORE)
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('打不开本地数据库'))
  })
}

/** 把一次读写事务包成 Promise，省掉每个模块各写一遍样板。 */
export async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
): Promise<T | undefined> {
  const db = await openDb()
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(storeName, mode)
      const store = tx.objectStore(storeName)
      let result: T | undefined
      const request = run(store)
      if (request !== undefined) {
        request.onsuccess = () => {
          result = request.result
        }
      }
      tx.oncomplete = () => resolve(result)
      tx.onerror = () => reject(tx.error ?? new Error('数据库操作失败'))
      tx.onabort = () => reject(tx.error ?? new Error('数据库操作被中断'))
    })
  } finally {
    db.close()
  }
}
