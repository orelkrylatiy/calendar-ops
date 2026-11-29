import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../server.mjs'

test('Google OAuth connects and selected calendars import and export events', async t => {
  const calls = []
  const remoteUpdated = new Date(Date.now() - 60000).toISOString()
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method || 'GET', headers: options.headers || {}, body: options.body || null })
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'access-test', refresh_token: 'refresh-test', expires_in: 3600, token_type: 'Bearer' }), { status: 200 })
    }
    if (String(url).includes('/users/me/calendarList')) {
      return new Response(JSON.stringify({ items: [{ id: 'primary', summary: 'Personal Google', timeZone: 'Europe/Berlin', accessRole: 'owner', primary: true }] }), { status: 200 })
    }
    if (String(url).includes('/events?')) {
      return new Response(JSON.stringify({ items: [{
        id: 'remote-event-1', etag: '"remote-etag"', updated: remoteUpdated, summary: 'Google meeting',
        description: 'Imported from Google', location: 'Video call',
        start: { dateTime: '2026-12-03T10:00:00.000Z', timeZone: 'Europe/Berlin' },
        end: { dateTime: '2026-12-03T11:00:00.000Z', timeZone: 'Europe/Berlin' }
      }] }), { status: 200 })
    }
    if (String(url).includes('/events') && options.method === 'POST') {
      return new Response(JSON.stringify({ error: { message: 'Event ID already exists' } }), { status: 409 })
    }
    if (String(url).includes('/events/') && (options.method || 'GET') === 'GET') {
      return new Response(JSON.stringify({ id: String(url).split('/').pop(), etag: '"existing-etag"', updated: new Date().toISOString() }), { status: 200 })
    }
    if (String(url).includes('/events/') && options.method === 'PATCH') {
      return new Response(JSON.stringify({ id: 'remote-event-1', etag: '"updated-etag"', updated: new Date().toISOString() }), { status: 200 })
    }
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    return new Response(JSON.stringify({ error: { message: 'Unexpected mock request' } }), { status: 500 })
  }
  const server = createApp({
    dbPath: ':memory:', adminUser: 'owner', adminPassword: 'a-very-long-test-password',
    origin: 'https://calendar.example.test', googleClientId: 'client-id', googleClientSecret: 'client-secret',
    googleTokenEncryptionKey: 'a'.repeat(64), googleRedirectUri: 'https://calendar.example.test/api/google/callback', fetchImpl
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = 'http://127.0.0.1:' + server.address().port
  async function request(path, method = 'GET', data, cookie = '') {
    const response = await fetch(base + path, {
      method, redirect: 'manual',
      headers: { Origin: 'https://calendar.example.test', 'Content-Type': 'application/json', 'X-Calendar-Client': '1', ...(cookie ? { Cookie: cookie } : {}) },
      ...(data !== undefined ? { body: JSON.stringify(data) } : {})
    })
    return { response, data: await response.json().catch(() => ({})), cookie: response.headers.get('set-cookie')?.split(';')[0] }
  }
  t.after(() => new Promise(resolve => server.close(resolve)))
  const login = await request('/api/v1/login', 'POST', { username: 'owner', password: 'a-very-long-test-password' })
  const cookie = login.cookie
  const status = await request('/api/v1/google/status', 'GET', undefined, cookie)
  assert.equal(status.data.configured, true)
  const auth = await request('/api/v1/google/connect', 'POST', {}, cookie)
  assert.equal(auth.response.status, 200)
  const authUrl = new URL(auth.data.url)
  const state = authUrl.searchParams.get('state')
  assert.ok(state)
  assert.equal(authUrl.searchParams.get('code_challenge_method'), 'S256')

  const callback = await fetch(base + '/api/google/callback?state=' + encodeURIComponent(state) + '&code=mock-code', { redirect: 'manual' })
  assert.equal(callback.status, 302)
  assert.match(callback.headers.get('location'), /google=connected/)

  const googleCalendars = await request('/api/v1/google/calendars', 'GET', undefined, cookie)
  assert.equal(googleCalendars.data.calendars[0].id, 'primary')
  const selected = await request('/api/v1/google/calendars', 'POST', {
    calendars: [{ google_calendar_id: 'primary', summary: 'Personal Google', timezone: 'Europe/Berlin' }]
  }, cookie)
  assert.equal(selected.response.status, 200)
  const localCalendarId = selected.data.calendars[0].local_calendar_id

  const invalidSelection = await request('/api/v1/google/calendars', 'POST', {
    calendars: [{ google_calendar_id: 'not-authorized' }]
  }, cookie)
  assert.equal(invalidSelection.response.status, 403)
  const statusAfterInvalidSelection = await request('/api/v1/google/status', 'GET', undefined, cookie)
  assert.equal(statusAfterInvalidSelection.data.calendars.find(item => item.google_calendar_id === 'primary').enabled, 1)

  const firstSync = await request('/api/v1/google/sync', 'POST', {}, cookie)
  assert.equal(firstSync.data.results[0].imported, 1)
  const events = await request('/api/v1/events', 'GET', undefined, cookie)
  const importedEvent = events.data.events.find(event => event.title === 'Google meeting')
  assert.ok(importedEvent)

  const alternateCalendar = await request('/api/v1/calendars', 'POST', {
    name: 'Alternate', color: '#16a34a', timezone: 'Europe/Berlin'
  }, cookie)
  const remap = await request('/api/v1/google/calendars', 'POST', {
    calendars: [{ google_calendar_id: 'primary', local_calendar_id: alternateCalendar.data.calendar.id }]
  }, cookie)
  assert.equal(remap.response.status, 409)
  const stillMapped = await request('/api/v1/google/status', 'GET', undefined, cookie)
  assert.equal(stillMapped.data.calendars[0].local_calendar_id, localCalendarId)
  assert.equal(stillMapped.data.calendars[0].enabled, 1)

  const movedLinkedEvent = await request('/api/v1/events/' + importedEvent.id, 'PATCH', {
    revision: importedEvent.revision, calendar_id: alternateCalendar.data.calendar.id
  }, cookie, { 'If-Match': String(importedEvent.revision) })
  assert.equal(movedLinkedEvent.response.status, 409)

  const localEvent = await request('/api/v1/events', 'POST', {
    calendar_id: localCalendarId, title: 'Created locally',
    start: '2026-12-04T10:00:00.000Z', end: '2026-12-04T11:00:00.000Z', timezone: 'Europe/Berlin'
  }, cookie)
  assert.equal(localEvent.response.status, 201)
  const secondSync = await request('/api/v1/google/sync', 'POST', {}, cookie)
  assert.equal(secondSync.response.status, 200, JSON.stringify(secondSync.data))
  assert.equal(secondSync.data.results[0].pushed, 1)
  const insertCall = calls.find(call => call.method === 'POST' && call.url.includes('/events'))
  assert.ok(insertCall)
  const deterministicId = JSON.parse(insertCall.body).id
  assert.match(deterministicId, /^[0-9a-f]{64}$/)
  assert.ok(calls.some(call => call.method === 'GET' && call.url.endsWith('/events/' + deterministicId)))
})
