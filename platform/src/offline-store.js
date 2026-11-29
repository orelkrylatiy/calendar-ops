const DB_NAME = 'calendar-ops-local'
const DB_VERSION = 1

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in globalThis)) return reject(new Error('Локальное хранилище недоступно'))
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('snapshots')) db.createObjectStore('snapshots', { keyPath: 'userId' })
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'mutation_id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Не удалось открыть локальное хранилище'))
  })
}

export async function saveSnapshot(snapshot) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', 'readwrite')
    tx.objectStore('snapshots').put({ ...snapshot, saved_at: new Date().toISOString() })
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

export async function loadLatestSnapshot() {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction('snapshots', 'readonly').objectStore('snapshots').getAll()
    request.onsuccess = () => {
      db.close()
      const rows = request.result || []
      rows.sort((a, b) => String(b.saved_at).localeCompare(String(a.saved_at)))
      resolve(rows[0] || null)
    }
    request.onerror = () => { db.close(); reject(request.error) }
  })
}

export async function enqueueMutation(userId, mutation) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite')
    const store = tx.objectStore('outbox')
    const request = store.getAll()
    request.onsuccess = () => {
      const rows = request.result || []
      const previous = rows.find(row => row.userId === userId && row.event_id === mutation.event_id)
      if (!previous) {
        store.put({ ...mutation, userId, created_at: new Date().toISOString() })
      } else if (previous.op === 'create' && mutation.op === 'delete') {
        store.delete(previous.mutation_id)
      } else if (previous.op === 'create' && mutation.op === 'update') {
        store.put({ ...previous, event: mutation.event })
      } else if (previous.op === 'update' && mutation.op === 'update') {
        store.put({ ...previous, event: mutation.event })
      } else if (previous.op === 'update' && mutation.op === 'delete') {
        store.put({ ...previous, op: 'delete', event: null })
      } else if (previous.op === 'delete' && mutation.op === 'update') {
        store.put({ ...previous, op: 'update', event: mutation.event })
      } else if (previous.op === 'delete' && mutation.op === 'delete') {
        // The original delete remains queued.
      } else {
        store.put({ ...mutation, userId, created_at: new Date().toISOString() })
      }
    }
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

export async function listMutations(userId) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction('outbox', 'readonly').objectStore('outbox').getAll()
    request.onsuccess = () => {
      db.close()
      resolve((request.result || []).filter(row => row.userId === userId).sort((a, b) => a.created_at.localeCompare(b.created_at)))
    }
    request.onerror = () => { db.close(); reject(request.error) }
  })
}

export async function removeMutation(mutationId) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('outbox', 'readwrite')
    tx.objectStore('outbox').delete(mutationId)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

export async function clearUserData(userId) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['snapshots', 'outbox'], 'readwrite')
    tx.objectStore('snapshots').delete(userId)
    const store = tx.objectStore('outbox')
    const request = store.getAll()
    request.onsuccess = () => {
      for (const row of request.result || []) if (row.userId === userId) store.delete(row.mutation_id)
    }
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

export async function clearAllLocalData() {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['snapshots', 'outbox'], 'readwrite')
    tx.objectStore('snapshots').clear()
    tx.objectStore('outbox').clear()
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}
