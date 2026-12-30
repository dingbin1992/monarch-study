/**
 * Android WebView 持久化：
 * 首选 OPFS（原子替换 + .bak），不可用时回退 IndexedDB（Uint8Array 存储）。
 * 只在 Worker 中调用。
 */

type OpfsWritable = {
  write(data: Uint8Array): Promise<void>
  close(): Promise<void>
}

type OpfsFileHandle = {
  getFile(): Promise<File>
  createWritable(): Promise<OpfsWritable>
}

type OpfsDirectoryHandle = {
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<OpfsDirectoryHandle>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>
}

const OPFS_DIR = 'study-platform-android'
const IDB_NAME = 'study-platform-android'
const IDB_STORE = 'files'
const USER_KEY = 'study-platform.db'
const BANK_KEY = 'bank.db'

let backend: 'opfs' | 'idb' | null = null
let opfsDir: OpfsDirectoryHandle | null = null
let idbPromise: Promise<IDBDatabase> | null = null

async function openOpfs(): Promise<OpfsDirectoryHandle> {
  if (opfsDir) return opfsDir
  const storage = navigator.storage as unknown as {
    getDirectory?: () => Promise<OpfsDirectoryHandle>
  }
  if (!storage || typeof storage.getDirectory !== 'function') {
    throw new Error('OPFS 不可用')
  }
  const root = await storage.getDirectory()
  opfsDir = await root.getDirectoryHandle(OPFS_DIR, { create: true })
  return opfsDir
}

async function readOpfs(name: string): Promise<Uint8Array | null> {
  const dir = await openOpfs()
  try {
    const handle = await dir.getFileHandle(name)
    const file = await handle.getFile()
    return new Uint8Array(await file.arrayBuffer())
  } catch (error) {
    if (error instanceof Error && /not found/i.test(error.message)) return null
    return null
  }
}

async function writeOpfsRaw(name: string, bytes: Uint8Array): Promise<void> {
  const dir = await openOpfs()
  const handle = await dir.getFileHandle(name, { create: true })
  const writable = await handle.createWritable()
  try {
    await writable.write(bytes)
  } finally {
    await writable.close()
  }
}

async function writeOpfs(name: string, bytes: Uint8Array): Promise<void> {
  const previous = await readOpfs(name)
  if (previous && previous.byteLength > 0) {
    await writeOpfsRaw(`${name}.bak`, previous)
  }
  await writeOpfsRaw(name, bytes)
}

function openIdb(): Promise<IDBDatabase> {
  if (!idbPromise) {
    idbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(IDB_NAME, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE)
      }
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error ?? new Error('无法打开 IndexedDB'))
    })
  }
  return idbPromise
}

async function readIdb(name: string): Promise<Uint8Array | null> {
  const db = await openIdb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readonly')
    const request = tx.objectStore(IDB_STORE).get(name)
    request.onsuccess = () => {
      const value = request.result as Uint8Array | ArrayBuffer | undefined
      if (!value) return resolve(null)
      resolve(value instanceof Uint8Array ? value : new Uint8Array(value))
    }
    request.onerror = () => reject(request.error ?? new Error('读取 IndexedDB 失败'))
  })
}

async function writeIdb(name: string, bytes: Uint8Array): Promise<void> {
  const db = await openIdb()
  const previous = await readIdb(name)
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite')
    const store = tx.objectStore(IDB_STORE)
    if (previous && previous.byteLength > 0) store.put(previous, `${name}.bak`)
    store.put(bytes, name)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('写入 IndexedDB 失败'))
    tx.onabort = () => reject(tx.error ?? new Error('写入 IndexedDB 被中止'))
  })
}

async function resolveBackend(): Promise<'opfs' | 'idb'> {
  if (backend) return backend
  try {
    await openOpfs()
    backend = 'opfs'
  } catch (error) {
    console.warn('[android-store] OPFS 不可用，回退 IndexedDB', error)
    backend = 'idb'
  }
  return backend
}

export function getStorageBackend(): 'opfs' | 'idb' | null {
  return backend
}

function looksLikeSqlite(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 16) return false
  const header = 'SQLite format 3\u0000'
  for (let index = 0; index < header.length; index += 1) {
    if (bytes[index] !== header.charCodeAt(index)) return false
  }
  return true
}

async function readFile(name: string): Promise<Uint8Array | null> {
  const mode = await resolveBackend()
  const main = mode === 'opfs' ? await readOpfs(name) : await readIdb(name)
  if (main && looksLikeSqlite(main)) return main
  if (main && main.byteLength > 0) {
    console.warn(`[android-store] ${name} 文件头无效，尝试 .bak`)
  }
  const backup = mode === 'opfs' ? await readOpfs(`${name}.bak`) : await readIdb(`${name}.bak`)
  if (backup && looksLikeSqlite(backup)) {
    console.warn(`[android-store] ${name} 主文件缺失，已回退 .bak`)
    return backup
  }
  return null
}

async function writeFile(name: string, bytes: Uint8Array): Promise<void> {
  const mode = await resolveBackend()
  if (mode === 'opfs') await writeOpfs(name, bytes)
  else await writeIdb(name, bytes)
}

export async function loadUserDatabase(): Promise<Uint8Array | null> {
  return readFile(USER_KEY)
}

export async function saveUserDatabase(bytes: Uint8Array): Promise<void> {
  await writeFile(USER_KEY, bytes)
}

export async function loadBankDatabase(): Promise<Uint8Array | null> {
  return readFile(BANK_KEY)
}

export async function saveBankDatabase(bytes: Uint8Array): Promise<void> {
  await writeFile(BANK_KEY, bytes)
}

export async function clearAndroidStoredDatabases(): Promise<void> {
  const mode = await resolveBackend()
  if (mode === 'idb') {
    const db = await openIdb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite')
      const store = tx.objectStore(IDB_STORE)
      store.delete(USER_KEY)
      store.delete(`${USER_KEY}.bak`)
      store.delete(BANK_KEY)
      store.delete(`${BANK_KEY}.bak`)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
    return
  }
  const dir = await openOpfs()
  const remove = async (name: string): Promise<void> => {
    try {
      await (dir as unknown as { removeEntry(n: string): Promise<void> }).removeEntry(name)
    } catch {
      // 不存在时忽略
    }
  }
  await remove(USER_KEY)
  await remove(`${USER_KEY}.bak`)
  await remove(BANK_KEY)
  await remove(`${BANK_KEY}.bak`)
}
