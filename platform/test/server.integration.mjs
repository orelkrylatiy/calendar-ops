import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../server.mjs'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID, scryptSync } from 'node:crypto'

async function harness(options = {}) {
  const server = createApp({ dbPath: ':memory:', adminUser: 'owner', adminPassword: 'a-very-long-test-password', ...options })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = 'http://127.0.0.1:' + server.address().port
  async function request(path, method = 'GET', data, cookie = '', headers = {}) {
    const response = await fetch(origin + '/api/v1/' + path, {
      method,
      headers: { Origin: options.origin || origin, 'Content-Type': 'application/json', 'X-Calendar-Client': '1', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {})
    })
    return { status: response.status, data: await response.json().catch(() => ({})), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  return { server, origin, request, close: () => new Promise(resolve => server.close(resolve)) }
}

test('personal calendars, event CRUD, idempotent offline sync and public sharing', async t => {
  const app = await harness()
  t.after(app.close)
  const login = await app.request('login', 'POST', { username: 'owner', password: 'a-very-long-test-password' })
  assert.equal(login.status, 200)
  const cookie = login.cookie

  const initial = await app.request('calendars', 'GET', undefined, cookie)
  assert.equal(initial.status, 200)
  assert.equal(initial.data.calendars.length, 1)
  const personal = initial.data.calendars[0]

  const createdCalendar = await app.request('calendars', 'POST', { name: 'Work', color: '#16a34a', timezone: 'Europe/Berlin' }, cookie)
  assert.equal(createdCalendar.status, 201)
  const work = createdCalendar.data.calendar

  const created = await app.request('events', 'POST', {
    calendar_id: work.id, title: 'Planning', description: 'Quarterly plan', location: 'Berlin',
    start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T10:00:00.000Z', all_day: false, timezone: 'Europe/Berlin'
  }, cookie)
  assert.equal(created.status, 201)
  assert.equal(created.data.event.title, 'Planning')
  assert.equal(created.data.event.revision, 1)

  const updated = await app.request('events/' + created.data.event.id, 'PATCH', {
    revision: 1, title: 'Planning session', calendar_id: work.id,
    start: '2026-12-01T09:30:00.000Z', end: '2026-12-01T10:30:00.000Z'
  }, cookie, { 'If-Match': '1' })
  assert.equal(updated.status, 200)
  assert.equal(updated.data.event.revision, 2)
  assert.equal(updated.data.event.title, 'Planning session')

  const stale = await app.request('events/' + created.data.event.id, 'PATCH', {
    revision: 1, title: 'Stale write', calendar_id: work.id,
    start: '2026-12-01T09:00:00.000Z', end: '2026-12-01T10:00:00.000Z'
  }, cookie, { 'If-Match': '1' })
  assert.equal(stale.status, 409)

  const allDay = await app.request('events', 'POST', {
    calendar_id: personal.id, title: 'Holiday', start: '2026-12-25', end: '2026-12-26', all_day: true
  }, cookie)
  assert.equal(allDay.status, 201)
  assert.equal(allDay.data.event.all_day, true)

  const disposable = await app.request('events', 'POST', {
    calendar_id: personal.id, title: 'Delete me', start: '2026-12-06T10:00:00.000Z', end: '2026-12-06T11:00:00.000Z'
  }, cookie)
  const deleteMutation = { mutation_id: randomUUID(), op: 'delete', event_id: disposable.data.event.id, base_revision: 1 }
  assert.equal((await app.request('sync', 'POST', { changes: [deleteMutation] }, cookie)).data.results[0].ok, true)
  const repeatedDelete = { ...deleteMutation, mutation_id: randomUUID() }
  assert.equal((await app.request('sync', 'POST', { changes: [repeatedDelete] }, cookie)).data.results[0].ok, true)

  const mutation = {
    mutation_id: randomUUID(), op: 'create', event_id: randomUUID(),
    event: { id: '', calendar_id: personal.id, title: 'Offline event', start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T11:00:00.000Z', timezone: 'UTC' }
  }
  mutation.event.id = mutation.event_id
  const synced = await app.request('sync', 'POST', { changes: [mutation] }, cookie)
  assert.equal(synced.status, 200)
  assert.equal(synced.data.results[0].ok, true)
  const retried = await app.request('sync', 'POST', { changes: [mutation] }, cookie)
  assert.equal(retried.data.results[0].event.id, mutation.event_id)
  assert.equal((await app.request('events', 'GET', undefined, cookie)).data.events.filter(item => item.id === mutation.event_id).length, 1)

  const share = await app.request('shares', 'POST', {
    name: 'Work availability', calendar_ids: [work.id], mode: 'details', expiry_days: 30
  }, cookie)
  assert.equal(share.status, 201)
  const publicView = await app.request('public/share', 'POST', { token: share.data.token })
  assert.equal(publicView.status, 200)
  assert.equal(publicView.data.events.length, 1)
  assert.equal(publicView.data.events[0].title, 'Planning session')

  const busyShare = await app.request('shares', 'POST', {
    name: 'Busy only', calendar_ids: [work.id], mode: 'busy', expiry_days: null
  }, cookie)
  const busyView = await app.request('public/share', 'POST', { token: busyShare.data.token })
  assert.equal(busyView.data.events[0].title, 'Занято')
  assert.equal(busyView.data.events[0].description, '')

  await app.request('shares/' + share.data.share.id, 'DELETE', undefined, cookie)
  assert.equal((await app.request('public/share', 'POST', { token: share.data.token })).status, 404)
  assert.equal((await app.request('students', 'GET', undefined, cookie)).status, 404)
  assert.equal((await app.request('google/status', 'GET', undefined, cookie)).data.configured, false)
})

test('old lesson data is copied into a neutral calendar without tutor/student details', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'calendar-ops-migration-'))
  const dbPath = join(dir, 'legacy.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const legacy = new DatabaseSync(dbPath)
  const studentHash = 'student-salt:' + scryptSync('student-password', 'student-salt', 64).toString('hex')
  legacy.exec("CREATE TABLE users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL,password TEXT NOT NULL); INSERT INTO users VALUES('owner','owner','Owner','admin','unused');")
  legacy.prepare("INSERT INTO users VALUES(?,?,?,?,?)").run('student', 'student', 'Student', 'student', studentHash)
  legacy.exec("CREATE TABLE lessons(id TEXT PRIMARY KEY,title TEXT NOT NULL,tutor_id TEXT NOT NULL,student_id TEXT NOT NULL,start TEXT NOT NULL,end TEXT NOT NULL,color TEXT,status TEXT);")
  legacy.prepare("INSERT INTO lessons VALUES(?,?,?,?,?,?,?,?)").run('old-1', 'A'.repeat(250), 'tutor-id', 'student-id', '2026-12-01T10:00:00.000Z', '2026-12-01T11:00:00.000Z', '#2563eb', 'confirmed')
  legacy.close()
  const server = createApp({ dbPath })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const loginResponse = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/login', {
    method: 'POST',
    headers: { Origin: 'http://127.0.0.1:' + server.address().port, 'Content-Type': 'application/json', 'X-Calendar-Client': '1' },
    body: JSON.stringify({ username: 'student', password: 'student-password' })
  })
  assert.equal(loginResponse.status, 401)
  await new Promise(resolve => server.close(resolve))
  const migrated = new DatabaseSync(dbPath)
  const row = migrated.prepare("SELECT e.*,c.name AS calendar_name FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.id='legacy-old-1'").get()
  assert.equal(row.title.length, 200)
  assert.equal(row.calendar_name, 'Импортированные события')
  assert.equal(row.description, 'Перенесено из предыдущей версии календаря')
  assert.equal(row.user_id, 'owner')
  assert.equal(migrated.prepare("SELECT count(*) AS n FROM calendars WHERE user_id='student'").get().n, 0)
  migrated.close()
})
