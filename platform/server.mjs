import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash, createCipheriv, createDecipheriv } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve, extname, sep, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
const token = () => randomBytes(32).toString('base64url')
const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const now = () => new Date().toISOString()
const clean = (value, max = 120, optional = false) => {
  if (optional && (value === undefined || value === null || value === '')) return ''
  if (typeof value !== 'string' || (!optional && !value.trim()) || value.trim().length > max) fail(400, 'Проверьте текстовое поле')
  return value.trim()
}
const username = value => {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z0-9._@+-]{3,80}$/.test(name)) fail(400, 'Логин: 3–80 латинских символов')
  return name
}
const password = value => {
  if (typeof value !== 'string' || value.length < 6 || value.length > 128) fail(400, 'Пароль: 6–128 символов')
  return value
}
const passwordHash = value => {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + scryptSync(value, salt, 64).toString('hex')
}
const validPassword = (value, stored) => {
  try {
    const parts = String(stored || '').split(':')
    if (parts.length !== 2) return false
    return timingSafeEqual(scryptSync(value, parts[0], 64), Buffer.from(parts[1], 'hex'))
  } catch { return false }
}
const json = (res, status, value, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers })
  res.end(JSON.stringify(value))
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415, 'Требуется JSON')
  let size = 0
  const chunks = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 1024 * 1024) fail(413, 'Запрос слишком большой')
    chunks.push(chunk)
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch { fail(400, 'Некорректный JSON') }
}
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2', '.png': 'image/png', '.ico': 'image/x-icon'
}
const dateOnly = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(400, 'Нужна дата в формате ГГГГ-ММ-ДД')
  const parsed = new Date(value + 'T00:00:00.000Z')
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(400, 'Некорректная дата')
  return value
}
const instant = value => {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(400, 'Нужны корректные дата и время')
  return new Date(value).toISOString()
}
const timezone = value => {
  const zone = typeof value === 'string' && value ? value : 'UTC'
  if (zone.length > 100) fail(400, 'Некорректный часовой пояс')
  try { new Intl.DateTimeFormat('en', { timeZone: zone }); return zone }
  catch { fail(400, 'Некорректный часовой пояс') }
}
const palette = ['#2563eb', '#16a34a', '#d97706', '#db2777', '#7c3aed', '#0891b2', '#64748b', '#ea580c']
const validColor = value => {
  const color = value || '#2563eb'
  if (!/^#[0-9a-f]{6}$/i.test(color)) fail(400, 'Выберите корректный цвет')
  return color.toLowerCase()
}

export function createApp({
  dbPath = process.env.CALENDAR_DB || resolve(here, 'data/calendar.sqlite'),
  adminUser = process.env.CALENDAR_ADMIN_USER,
  adminPassword = process.env.CALENDAR_ADMIN_PASSWORD,
  secure = process.env.CALENDAR_SECURE_COOKIE === '1',
  origin = process.env.CALENDAR_ORIGIN,
  staticDir = resolve(here, 'dist'),
  googleClientId = process.env.GOOGLE_CLIENT_ID || '',
  googleClientSecret = process.env.GOOGLE_CLIENT_SECRET || '',
  googleTokenEncryptionKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || '',
  googleRedirectUri = process.env.GOOGLE_REDIRECT_URI || '',
  publicRegistration = process.env.CALENDAR_PUBLIC_REGISTRATION === '1',
  fetchImpl = globalThis.fetch
} = {}) {
  const minimumNewPassword = secure ? 12 : 6
  const newPassword = value => {
    if (typeof value !== 'string' || value.length < minimumNewPassword || value.length > 128) fail(400, `Пароль: ${minimumNewPassword}–128 символов`)
    return value
  }
  const databasePath = dbPath === ':memory:' ? dbPath : (isAbsolute(dbPath) ? dbPath : resolve(here, dbPath))
  if (databasePath !== ':memory:') mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(databasePath)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  db.exec("CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,username TEXT UNIQUE NOT NULL,name TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'admin',password TEXT NOT NULL);")
  db.exec('CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL);')
  db.exec("CREATE TABLE IF NOT EXISTS calendars(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),name TEXT NOT NULL,color TEXT NOT NULL,timezone TEXT NOT NULL DEFAULT 'UTC',is_default INTEGER NOT NULL DEFAULT 0,archived INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL);")
  db.exec("CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,calendar_id TEXT NOT NULL REFERENCES calendars(id),user_id TEXT NOT NULL REFERENCES users(id),title TEXT NOT NULL,description TEXT NOT NULL DEFAULT '',location TEXT NOT NULL DEFAULT '',start TEXT NOT NULL,end TEXT NOT NULL,all_day INTEGER NOT NULL DEFAULT 0,color TEXT NOT NULL,timezone TEXT NOT NULL DEFAULT 'UTC',revision INTEGER NOT NULL DEFAULT 1,source TEXT NOT NULL DEFAULT 'local',google_event_id TEXT,google_etag TEXT,google_updated_at TEXT,google_synced_at TEXT,deleted_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,CHECK(start<end));")
  db.exec('CREATE INDEX IF NOT EXISTS events_owner_start ON events(user_id,start,end); CREATE INDEX IF NOT EXISTS events_calendar_start ON events(calendar_id,start,end); CREATE UNIQUE INDEX IF NOT EXISTS events_google_id ON events(calendar_id,google_event_id) WHERE google_event_id IS NOT NULL;')
  db.exec("CREATE TABLE IF NOT EXISTS calendar_shares(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),token_hash TEXT NOT NULL UNIQUE,name TEXT NOT NULL,mode TEXT NOT NULL CHECK(mode IN ('details','busy')),expires_at INTEGER,created_at TEXT NOT NULL);")
  db.exec('CREATE TABLE IF NOT EXISTS calendar_share_items(share_id TEXT NOT NULL REFERENCES calendar_shares(id) ON DELETE CASCADE,calendar_id TEXT NOT NULL REFERENCES calendars(id) ON DELETE CASCADE,PRIMARY KEY(share_id,calendar_id));')
  db.exec('CREATE TABLE IF NOT EXISTS mutations(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),result_json TEXT NOT NULL,created_at TEXT NOT NULL);')
  db.exec('CREATE TABLE IF NOT EXISTS app_migrations(name TEXT PRIMARY KEY,applied_at TEXT NOT NULL);')
  db.exec('CREATE TABLE IF NOT EXISTS google_connections(user_id TEXT PRIMARY KEY REFERENCES users(id),tokens TEXT NOT NULL,connected_at TEXT NOT NULL);')
  db.exec('CREATE TABLE IF NOT EXISTS google_oauth_states(state_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),verifier TEXT NOT NULL,expires_at INTEGER NOT NULL);')
  db.exec('CREATE TABLE IF NOT EXISTS google_calendar_links(id TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),google_calendar_id TEXT NOT NULL,google_summary TEXT NOT NULL,local_calendar_id TEXT NOT NULL REFERENCES calendars(id),enabled INTEGER NOT NULL DEFAULT 1,last_synced_at TEXT,UNIQUE(user_id,google_calendar_id));')
  db.exec('CREATE INDEX IF NOT EXISTS google_links_owner ON google_calendar_links(user_id,enabled);')

  const get = (sql, ...args) => db.prepare(sql).get(...args)
  const all = (sql, ...args) => db.prepare(sql).all(...args)
  const run = (sql, ...args) => db.prepare(sql).run(...args)
  const tx = fn => {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const publicOrigin = String(origin || '').replace(/\/$/, '')
  const publicBasePath = process.env.CALENDAR_BASE_PATH || '/'
  const publicBase = publicBasePath.endsWith('/') ? publicBasePath : publicBasePath + '/'
  const redirectUri = googleRedirectUri || (publicOrigin ? publicOrigin + publicBase + 'api/google/callback' : '')
  const encryptionKey = googleTokenEncryptionKey ? createHash('sha256').update(googleTokenEncryptionKey).digest() : null
  const googleConfigured = !!(googleClientId && googleClientSecret && encryptionKey && redirectUri.startsWith('https://') && typeof fetchImpl === 'function')
  const encrypt = value => {
    if (!encryptionKey) fail(503, 'Google Calendar не настроен')
    const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
    return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.')
  }
  const decrypt = value => {
    const parts = String(value).split('.')
    if (parts.length !== 3 || !encryptionKey) fail(503, 'Не удалось расшифровать Google-токен')
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(parts[0], 'base64url'))
    decipher.setAuthTag(Buffer.from(parts[1], 'base64url'))
    return JSON.parse(Buffer.concat([decipher.update(Buffer.from(parts[2], 'base64url')), decipher.final()]).toString('utf8'))
  }
  const accountView = account => ({ id: account.id, username: account.username, name: account.name })
  const sessionCookie = (value, age, req) => {
    const forwardedPrefix = req.headers['x-forwarded-prefix']
    const cookiePath = typeof forwardedPrefix === 'string' && /^\/[a-zA-Z0-9/_-]*$/.test(forwardedPrefix)
      ? forwardedPrefix.replace(/\/?$/, '/')
      : process.env.CALENDAR_COOKIE_PATH || '/'
    return 'calendar_session=' + value + '; Path=' + cookiePath + '; HttpOnly; SameSite=Lax; Max-Age=' + age + (secure ? '; Secure' : '')
  }
  const sessionToken = req => (req.headers.cookie || '').match(/(?:^|;\s*)calendar_session=([A-Za-z0-9_-]+)/)?.[1]
  function currentUser(req) {
    const raw = sessionToken(req)
    const account = raw && get("SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.hash=? AND s.expires>? AND u.role='admin'", hash(raw), Date.now())
    if (!account) fail(401, 'Войдите в календарь')
    return account
  }
  function login(req, res, account) {
    const raw = token(), previous = sessionToken(req)
    if (previous) run('DELETE FROM sessions WHERE hash=?', hash(previous))
    run('DELETE FROM sessions WHERE expires<=?', Date.now())
    run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)', hash(raw), account.id, Date.now() + 30 * 86400000)
    return json(res, 200, { user: accountView(account) }, { 'Set-Cookie': sessionCookie(raw, 30 * 86400, req) })
  }
  const attempts = new Map()
  function rateLimit(req) {
    const ip = req.headers['x-real-ip'] || req.socket.remoteAddress || 'unknown', stamp = Date.now(), previous = attempts.get(ip)
    if (attempts.size > 2000) for (const [key, value] of attempts) if (value.until < stamp) attempts.delete(key)
    if (previous && previous.until > stamp) {
      previous.count += 1
      if (previous.count > 20) fail(429, 'Слишком много попыток. Попробуйте позже')
    } else attempts.set(ip, { count: 1, until: stamp + 60000 })
  }
  const defaultCalendar = userId => get('SELECT * FROM calendars WHERE user_id=? AND archived=0 ORDER BY is_default DESC,created_at LIMIT 1', userId)
  function createCalendarRow(userId, name, color, zone, isDefault = 0) {
    const id = randomUUID(), stamp = now()
    run('INSERT INTO calendars(id,user_id,name,color,timezone,is_default,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)', id, userId, name, color, zone, isDefault, stamp, stamp)
    return get('SELECT * FROM calendars WHERE id=?', id)
  }
  for (const account of all("SELECT id,name FROM users WHERE role='admin'")) {
    if (!defaultCalendar(account.id)) createCalendarRow(account.id, 'Личный', palette[0], 'UTC', 1)
  }
  const admin = get("SELECT id FROM users WHERE role='admin' ORDER BY rowid LIMIT 1")
  if (!admin) {
    if (!adminUser || !adminPassword) {
      db.close()
      throw new Error('Для первого запуска задайте CALENDAR_ADMIN_USER и CALENDAR_ADMIN_PASSWORD')
    }
    const id = randomUUID()
    run('INSERT INTO users(id,username,name,role,password) VALUES(?,?,?,?,?)', id, username(adminUser), 'Мой календарь', 'admin', passwordHash(password(adminPassword)))
    createCalendarRow(id, 'Личный', palette[0], 'Europe/Berlin', 1)
  }
  const ownerId = get("SELECT id FROM users WHERE role='admin' ORDER BY rowid LIMIT 1")?.id
  run("DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE role<>'admin')")
  if (ownerId && get("SELECT name FROM sqlite_master WHERE type='table' AND name='lessons'") && !get("SELECT name FROM app_migrations WHERE name='legacy-lessons-to-calendar-v1'")) {
    tx(() => {
      const legacy = all("SELECT id,title,start,end,color,status FROM lessons WHERE status NOT IN ('cancelled','no_show') ORDER BY start")
      if (legacy.length) {
        const archive = createCalendarRow(ownerId, 'Импортированные события', palette[6], 'UTC')
        for (const row of legacy) {
          const start = String(row.start), end = String(row.end)
          if (!Number.isFinite(Date.parse(start)) || !Number.isFinite(Date.parse(end)) || start >= end) continue
          const stamp = now()
          const title = typeof row.title === 'string' && row.title.trim() ? row.title.trim().slice(0, 200) : 'Событие'
          run("INSERT OR IGNORE INTO events(id,calendar_id,user_id,title,description,location,start,end,all_day,color,timezone,revision,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,'UTC',1,'legacy',?,?)",
            'legacy-' + row.id, archive.id, ownerId, title, 'Перенесено из предыдущей версии календаря', '', new Date(start).toISOString(), new Date(end).toISOString(), /^#[0-9a-f]{6}$/i.test(row.color || '') ? row.color : archive.color, stamp, stamp)
        }
      }
      run('INSERT INTO app_migrations(name,applied_at) VALUES(?,?)', 'legacy-lessons-to-calendar-v1', now())
    })
  }

  function assertOrigin(req) {
    const expected = publicOrigin || ((secure ? 'https://' : 'http://') + req.headers.host)
    const allowedOrigins = new Set([expected, ...(process.env.CALENDAR_ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean)])
    if (req.headers['x-calendar-client'] !== '1' || !allowedOrigins.has(req.headers.origin)) fail(403, 'Недопустимый источник запроса')
  }
  function ownedCalendar(userId, calendarId) {
    const calendar = get('SELECT * FROM calendars WHERE id=? AND user_id=? AND archived=0', calendarId, userId)
    if (!calendar) fail(404, 'Календарь не найден')
    return calendar
  }
  function eventView(event) {
    return event ? { ...event, all_day: !!event.all_day } : null
  }
  function eventById(userId, id) {
    const event = get('SELECT e.*,c.name AS calendar_name,c.color AS calendar_color FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.id=? AND e.user_id=?', id, userId)
    if (!event) fail(404, 'Событие не найдено')
    return eventView(event)
  }
  function validateEvent(input, userId, previous = null) {
    const data = { ...(previous || {}), ...(input || {}) }
    const calendar = ownedCalendar(userId, clean(data.calendar_id, 80))
    const allDay = data.all_day === true || data.all_day === 1 || data.all_day === '1'
    const start = allDay ? dateOnly(data.start) : instant(data.start)
    const end = allDay ? dateOnly(data.end) : instant(data.end)
    if (start >= end) fail(400, 'Окончание должно быть позже начала')
    const span = allDay ? (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) : (Date.parse(end) - Date.parse(start))
    if (span > 366 * 86400000) fail(400, 'Событие не может длиться больше года')
    return {
      calendar_id: calendar.id,
      title: clean(data.title, 200),
      description: clean(data.description || '', 5000, true),
      location: clean(data.location || '', 300, true),
      start, end, all_day: allDay ? 1 : 0,
      color: data.color ? validColor(data.color) : calendar.color,
      timezone: timezone(data.timezone || calendar.timezone)
    }
  }
  function insertEvent(userId, input, id = randomUUID()) {
    const data = validateEvent(input, userId)
    const stamp = now()
    run('INSERT INTO events(id,calendar_id,user_id,title,description,location,start,end,all_day,color,timezone,revision,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,\'local\',?,?)',
      id, data.calendar_id, userId, data.title, data.description, data.location, data.start, data.end, data.all_day, data.color, data.timezone, stamp, stamp)
    return eventById(userId, id)
  }
  function updateEvent(userId, id, input, baseRevision) {
    const previous = get('SELECT * FROM events WHERE id=? AND user_id=? AND deleted_at IS NULL', id, userId)
    if (!previous) fail(404, 'Событие не найдено')
    if (!Number.isSafeInteger(baseRevision) || baseRevision !== previous.revision) fail(409, 'Событие изменилось на сервере. Обновите календарь')
    const data = validateEvent(input, userId, previous)
    if (previous.google_event_id && data.calendar_id !== previous.calendar_id) {
      fail(409, 'Это событие связано с Google Calendar. Переместите его в Google Calendar и выполните синхронизацию')
    }
    const stamp = now()
    run("UPDATE events SET calendar_id=?,title=?,description=?,location=?,start=?,end=?,all_day=?,color=?,timezone=?,revision=revision+1,source='local',updated_at=? WHERE id=? AND user_id=?",
      data.calendar_id, data.title, data.description, data.location, data.start, data.end, data.all_day, data.color, data.timezone, stamp, id, userId)
    return eventById(userId, id)
  }
  function deleteEvent(userId, id, baseRevision) {
    const previous = get('SELECT * FROM events WHERE id=? AND user_id=? AND deleted_at IS NULL', id, userId)
    if (!previous) {
      const deleted = get('SELECT id,deleted_at FROM events WHERE id=? AND user_id=?', id, userId)
      if (deleted?.deleted_at) return { id, deleted_at: deleted.deleted_at }
      fail(404, 'Событие не найдено')
    }
    if (!Number.isSafeInteger(baseRevision) || baseRevision !== previous.revision) fail(409, 'Событие изменилось на сервере. Обновите календарь')
    const stamp = now()
    run("UPDATE events SET deleted_at=?,revision=revision+1,source='local',updated_at=? WHERE id=? AND user_id=?", stamp, stamp, id, userId)
    return { id, deleted_at: stamp }
  }
  function applyMutation(userId, change) {
    if (!change || typeof change !== 'object' || !['create', 'update', 'delete'].includes(change.op)) fail(400, 'Некорректное офлайн-изменение')
    const mutationId = clean(change.mutation_id, 100)
    const previousReceipt = get('SELECT result_json FROM mutations WHERE id=? AND user_id=?', mutationId, userId)
    if (previousReceipt) return JSON.parse(previousReceipt.result_json)
    const result = tx(() => {
      const receipt = get('SELECT result_json FROM mutations WHERE id=? AND user_id=?', mutationId, userId)
      if (receipt) return JSON.parse(receipt.result_json)
      let value
      if (change.op === 'create') {
        const data = change.event || {}
        const id = clean(data.id || change.event_id, 80)
        const existing = get('SELECT id FROM events WHERE id=? AND user_id=?', id, userId)
        value = existing ? eventById(userId, id) : insertEvent(userId, data, id)
      } else if (change.op === 'update') {
        value = updateEvent(userId, clean(change.event_id, 80), change.event || {}, change.base_revision)
      } else {
        value = deleteEvent(userId, clean(change.event_id, 80), change.base_revision)
      }
      const response = { ok: true, mutation_id: mutationId, op: change.op, event: change.op === 'delete' ? null : value, deleted: change.op === 'delete' ? value : null }
      run('INSERT INTO mutations(id,user_id,result_json,created_at) VALUES(?,?,?,?)', mutationId, userId, JSON.stringify(response), now())
      return response
    })
    return result
  }
  const googleUrl = path => 'https://www.googleapis.com/calendar/v3' + path
  async function googleAccessToken(userId) {
    if (!googleConfigured) fail(503, 'Сначала настройте Google OAuth на сервере')
    const row = get('SELECT tokens FROM google_connections WHERE user_id=?', userId)
    if (!row) fail(409, 'Сначала подключите Google Calendar')
    const tokens = decrypt(row.tokens)
    if (tokens.access_token && Number(tokens.expires_at) > Date.now() + 60000) return tokens.access_token
    if (!tokens.refresh_token) fail(401, 'Google не выдал refresh token. Переподключите аккаунт')
    const response = await fetchImpl('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: googleClientId, client_secret: googleClientSecret, refresh_token: tokens.refresh_token, grant_type: 'refresh_token' })
    })
    const refreshed = await response.json().catch(() => ({}))
    if (!response.ok || !refreshed.access_token) fail(502, 'Не удалось обновить Google-токен')
    const next = { ...tokens, ...refreshed, refresh_token: refreshed.refresh_token || tokens.refresh_token, expires_at: Date.now() + Number(refreshed.expires_in || 3600) * 1000 }
    run('UPDATE google_connections SET tokens=? WHERE user_id=?', encrypt(next), userId)
    return next.access_token
  }
  async function googleRequest(userId, path, options = {}) {
    const access = await googleAccessToken(userId)
    const response = await fetchImpl(googleUrl(path), {
      ...options,
      headers: { Authorization: 'Bearer ' + access, ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) }
    })
    if (response.status === 204) return null
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw Object.assign(new Error(result.error?.message || 'Ошибка Google Calendar API'), { status: response.status })
    return result
  }
  async function googleCalendars(userId) {
    const items = []
    let pageToken = ''
    do {
      const params = new URLSearchParams({ maxResults: '250' })
      if (pageToken) params.set('pageToken', pageToken)
      const result = await googleRequest(userId, '/users/me/calendarList?' + params.toString())
      items.push(...(result.items || []))
      pageToken = result.nextPageToken || ''
    } while (pageToken)
    return items.map(item => ({
      id: item.id, summary: item.summary || item.id, timeZone: item.timeZone || 'UTC',
      accessRole: item.accessRole || 'reader', primary: !!item.primary
    }))
  }
  function googleEventBody(event) {
    const start = event.all_day ? { date: event.start } : { dateTime: event.start, timeZone: event.timezone }
    const end = event.all_day ? { date: event.end } : { dateTime: event.end, timeZone: event.timezone }
    return { summary: event.title, description: event.description || '', location: event.location || '', start, end }
  }
  async function listGoogleEvents(userId, calendarId) {
    const min = new Date(Date.now() - 180 * 86400000).toISOString()
    const max = new Date(Date.now() + 730 * 86400000).toISOString()
    const items = []
    let pageToken = ''
    do {
      const params = new URLSearchParams({ singleEvents: 'true', showDeleted: 'true', orderBy: 'startTime', maxResults: '2500', timeMin: min, timeMax: max })
      if (pageToken) params.set('pageToken', pageToken)
      const page = await googleRequest(userId, '/calendars/' + encodeURIComponent(calendarId) + '/events?' + params.toString())
      items.push(...(page.items || []))
      pageToken = page.nextPageToken || ''
    } while (pageToken)
    return items
  }
  function googleEventData(remote, calendar) {
    const allDay = !!remote.start?.date
    return {
      title: clean(remote.summary || 'Без названия', 200),
      description: clean(remote.description || '', 5000, true),
      location: clean(remote.location || '', 300, true),
      start: allDay ? dateOnly(remote.start.date) : instant(remote.start.dateTime),
      end: allDay ? dateOnly(remote.end.date) : instant(remote.end.dateTime),
      all_day: allDay ? 1 : 0,
      color: calendar.color,
      timezone: timezone(remote.start?.timeZone || calendar.timezone)
    }
  }
  async function pushGoogleEvent(userId, link, event) {
    const calendarPath = '/calendars/' + encodeURIComponent(link.google_calendar_id) + '/events'
    const googleId = createHash('sha256').update('calendar-ops:' + event.id).digest('hex')
    let result
    try {
      result = await googleRequest(userId, calendarPath, {
        method: 'POST', body: JSON.stringify({ ...googleEventBody(event), id: googleId })
      })
    } catch (error) {
      // A retry after a network timeout may find that Google already created this deterministic ID.
      if (error.status !== 409) throw error
      result = await googleRequest(userId, calendarPath + '/' + encodeURIComponent(googleId))
    }
    run("UPDATE events SET google_event_id=?,google_etag=?,google_updated_at=?,google_synced_at=?,source='google' WHERE id=? AND user_id=?",
      result.id, result.etag || null, result.updated || now(), now(), event.id, userId)
  }
  async function patchGoogleEvent(userId, link, event, remote) {
    const result = await googleRequest(userId, '/calendars/' + encodeURIComponent(link.google_calendar_id) + '/events/' + encodeURIComponent(event.google_event_id), {
      method: 'PATCH', headers: remote.etag ? { 'If-Match': remote.etag } : {}, body: JSON.stringify(googleEventBody(event))
    })
    run("UPDATE events SET google_etag=?,google_updated_at=?,google_synced_at=?,source='google' WHERE id=? AND user_id=?",
      result.etag || null, result.updated || now(), now(), event.id, userId)
  }
  async function pullGoogleEvent(userId, local, remote, calendar) {
    const data = googleEventData(remote, calendar), stamp = remote.updated || now()
    run("UPDATE events SET title=?,description=?,location=?,start=?,end=?,all_day=?,color=?,timezone=?,google_etag=?,google_updated_at=?,google_synced_at=?,source='google',updated_at=?,revision=revision+1 WHERE id=? AND user_id=?",
      data.title, data.description, data.location, data.start, data.end, data.all_day, data.color, data.timezone,
      remote.etag || null, stamp, now(), stamp, local.id, userId)
  }
  async function syncGoogleLink(userId, link) {
    const calendar = ownedCalendar(userId, link.local_calendar_id)
    const remoteEvents = await listGoogleEvents(userId, link.google_calendar_id)
    const remoteById = new Map(remoteEvents.filter(item => item.id).map(item => [item.id, item]))
    const localEvents = all('SELECT * FROM events WHERE user_id=? AND calendar_id=? AND start>=? AND start<=?', userId, calendar.id,
      new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10), new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10))
    const localByGoogleId = new Map(localEvents.filter(item => item.google_event_id).map(item => [item.google_event_id, item]))
    const summary = { imported: 0, pulled: 0, pushed: 0, deleted: 0, conflicts: 0 }
    for (const local of localEvents) {
      if (!local.google_event_id) continue
      const remote = remoteById.get(local.google_event_id)
      if (local.deleted_at) {
        if (remote && remote.status !== 'cancelled') await googleRequest(userId, '/calendars/' + encodeURIComponent(link.google_calendar_id) + '/events/' + encodeURIComponent(local.google_event_id), { method: 'DELETE' })
        continue
      }
      if (!remote || remote.status === 'cancelled') {
        if (remote && remote.updated && local.updated_at > remote.updated) {
          await pushGoogleEvent(userId, link, eventView(local)); summary.pushed += 1
        } else {
          const stamp = now()
          run('UPDATE events SET deleted_at=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=?', stamp, stamp, local.id, userId)
          summary.deleted += 1
        }
        continue
      }
      const remoteUpdated = remote.updated || ''
      if (local.updated_at > remoteUpdated) {
        try { await patchGoogleEvent(userId, link, eventView(local), remote); summary.pushed += 1 }
        catch (error) {
          if (error.status === 412) { summary.conflicts += 1; continue }
          throw error
        }
      } else if (remoteUpdated > local.updated_at) {
        await pullGoogleEvent(userId, local, remote, calendar); summary.pulled += 1
      } else {
        run('UPDATE events SET google_etag=?,google_updated_at=?,google_synced_at=? WHERE id=? AND user_id=?', remote.etag || local.google_etag, remoteUpdated || local.google_updated_at, now(), local.id, userId)
      }
    }
    for (const remote of remoteEvents) {
      if (!remote.id || remote.status === 'cancelled' || localByGoogleId.has(remote.id)) continue
      const data = googleEventData(remote, calendar)
      const stamp = remote.updated || now(), id = randomUUID()
      run("INSERT INTO events(id,calendar_id,user_id,title,description,location,start,end,all_day,color,timezone,revision,source,google_event_id,google_etag,google_updated_at,google_synced_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,'google',?,?,?,?,?,?)",
        id, calendar.id, userId, data.title, data.description, data.location, data.start, data.end, data.all_day, data.color, data.timezone,
        remote.id, remote.etag || null, stamp, now(), stamp, stamp)
      summary.imported += 1
    }
    const unsynced = all('SELECT * FROM events WHERE user_id=? AND calendar_id=? AND google_event_id IS NULL AND deleted_at IS NULL AND start>=? AND start<=?', userId, calendar.id,
      new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10), new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10))
    for (const event of unsynced) { await pushGoogleEvent(userId, link, eventView(event)); summary.pushed += 1 }
    run('UPDATE google_calendar_links SET last_synced_at=? WHERE id=? AND user_id=?', now(), link.id, userId)
    return summary
  }

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost'), path = url.pathname, method = req.method
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin')
    res.setHeader('Permissions-Policy', 'camera=(),microphone=(),geolocation=()')
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' https://www.googleapis.com https://oauth2.googleapis.com; worker-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'")
    if (method === 'GET' && path === '/api/google/callback') {
      const state = url.searchParams.get('state') || '', code = url.searchParams.get('code') || ''
      const pending = state && get('SELECT * FROM google_oauth_states WHERE state_hash=? AND expires_at>?', hash(state), Date.now())
      if (!pending || !code) { res.writeHead(302, { Location: publicBase + '?google=error' }); return res.end() }
      run('DELETE FROM google_oauth_states WHERE state_hash=?', hash(state))
      try {
        const response = await fetchImpl('https://oauth2.googleapis.com/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ code, client_id: googleClientId, client_secret: googleClientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: pending.verifier })
        })
        const tokens = await response.json().catch(() => ({}))
        if (!response.ok || !tokens.access_token) throw new Error('Не удалось подключить Google Calendar')
        const previous = get('SELECT tokens FROM google_connections WHERE user_id=?', pending.user_id)
        const old = previous ? decrypt(previous.tokens) : {}
        const value = { ...old, ...tokens, refresh_token: tokens.refresh_token || old.refresh_token, expires_at: Date.now() + Number(tokens.expires_in || 3600) * 1000 }
        if (!value.refresh_token) throw new Error('Google не выдал refresh token. Отключите доступ в Google и подключите аккаунт повторно')
        run('INSERT INTO google_connections(user_id,tokens,connected_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET tokens=excluded.tokens,connected_at=excluded.connected_at', pending.user_id, encrypt(value), now())
        res.writeHead(302, { Location: publicBase + '?google=connected' }); return res.end()
      } catch (error) {
        console.error('Google OAuth callback:', error.message)
        res.writeHead(302, { Location: publicBase + '?google=error' }); return res.end()
      }
    }
    if (!path.startsWith('/api/')) {
      if (!['GET', 'HEAD'].includes(method)) fail(405, 'Метод недоступен')
      const root = resolve(staticDir)
      const target = resolve(root, '.' + (['/', '/calendar', '/schedule'].includes(path) ? '/index.html' : decodeURIComponent(path)))
      if (!target.startsWith(root + sep)) fail(404, 'Не найдено')
      try {
        if (!statSync(target).isFile()) fail(404, 'Не найдено')
        res.writeHead(200, { 'Content-Type': mime[extname(target)] || 'application/octet-stream', 'Cache-Control': path.startsWith('/assets/') ? 'public,max-age=31536000,immutable' : 'no-cache' })
        return res.end(method === 'HEAD' ? undefined : readFileSync(target))
      } catch (error) { if (error.status) throw error; fail(404, 'Сначала соберите приложение: npm run build') }
    }
    if (method === 'GET' && path === '/api/v1/config') return json(res, 200, { minPassword: minimumNewPassword, registrationEnabled: publicRegistration, googleConfigured })
    if (method === 'POST' && path === '/api/v1/public/share') {
      assertOrigin(req)
      const data = await body(req), raw = clean(data.token, 100)
      const share = get('SELECT * FROM calendar_shares WHERE token_hash=? AND (expires_at IS NULL OR expires_at>?)', hash(raw), Date.now())
      if (!share) fail(404, 'Ссылка недействительна или отозвана')
      const calendars = all('SELECT c.id,c.name,c.color,c.timezone FROM calendar_share_items i JOIN calendars c ON c.id=i.calendar_id WHERE i.share_id=? AND c.archived=0 ORDER BY c.name', share.id)
      if (!calendars.length) fail(404, 'В этой ссылке больше нет доступных календарей')
      const ids = calendars.map(item => item.id)
      const placeholders = ids.map(() => '?').join(',')
      const rows = all('SELECT e.*,c.name AS calendar_name,c.color AS calendar_color FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.user_id=? AND e.calendar_id IN (' + placeholders + ') AND e.deleted_at IS NULL ORDER BY e.start', share.user_id, ...ids)
      const events = rows.map(row => {
        const item = eventView(row)
        return {
          id: item.id, calendar_id: item.calendar_id, calendar_name: item.calendar_name,
          calendar_color: item.calendar_color, title: share.mode === 'busy' ? 'Занято' : item.title,
          description: share.mode === 'busy' ? '' : item.description,
          location: share.mode === 'busy' ? '' : item.location,
          start: item.start, end: item.end, all_day: item.all_day,
          color: item.color, timezone: item.timezone
        }
      })
      return json(res, 200, { share: { name: share.name, mode: share.mode }, calendars, events })
    }
    if (method === 'POST' && path === '/api/v1/login') {
      assertOrigin(req); rateLimit(req)
      const data = await body(req), handle = username(data.username), pass = password(data.password)
      const account = get("SELECT * FROM users WHERE username=? AND role='admin'", handle)
      if (!account || !validPassword(pass, account.password)) fail(401, 'Неверный логин или пароль')
      return login(req, res, account)
    }
    if (method === 'POST' && path === '/api/v1/register') {
      if (!publicRegistration) fail(404, 'Регистрация отключена')
      assertOrigin(req); rateLimit(req)
      const data = await body(req), handle = username(data.username), name = clean(data.name, 120), pass = newPassword(data.password)
      if (get('SELECT id FROM users WHERE username=?', handle)) fail(409, 'Такой логин уже зарегистрирован')
      const id = randomUUID(), storedPassword = passwordHash(pass), zone = timezone(data.timezone || 'UTC')
      tx(() => {
        run('INSERT INTO users(id,username,name,role,password) VALUES(?,?,?,?,?)', id, handle, name, 'admin', storedPassword)
        createCalendarRow(id, 'Личный', palette[0], zone, 1)
      })
      return login(req, res, get('SELECT * FROM users WHERE id=?', id))
    }
    const account = currentUser(req)
    if (method !== 'GET' && method !== 'HEAD') assertOrigin(req)
    if (method === 'GET' && path === '/api/v1/me') return json(res, 200, { user: accountView(account) })
    if (method === 'PATCH' && path === '/api/v1/me') {
      const data = await body(req), name = clean(data.name, 120)
      run('UPDATE users SET name=? WHERE id=?', name, account.id)
      return json(res, 200, { user: accountView(get('SELECT * FROM users WHERE id=?', account.id)) })
    }
    if (method === 'POST' && path === '/api/v1/logout') {
      const raw = sessionToken(req)
      if (raw) run('DELETE FROM sessions WHERE hash=?', hash(raw))
      return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0, req) })
    }
    if (method === 'GET' && path === '/api/v1/calendars') {
      return json(res, 200, { calendars: all('SELECT id,name,color,timezone,is_default,created_at,updated_at FROM calendars WHERE user_id=? AND archived=0 ORDER BY is_default DESC,name', account.id) })
    }
    if (method === 'POST' && path === '/api/v1/calendars') {
      const data = await body(req), name = clean(data.name, 80), color = validColor(data.color), zone = timezone(data.timezone || 'UTC')
      const calendar = createCalendarRow(account.id, name, color, zone)
      return json(res, 201, { calendar })
    }
    const calendarMatch = path.match(/^\/api\/v1\/calendars\/([a-f0-9-]{36})$/)
    if (calendarMatch && method === 'PATCH') {
      const data = await body(req), previous = ownedCalendar(account.id, calendarMatch[1])
      const name = data.name === undefined ? previous.name : clean(data.name, 80)
      const color = data.color === undefined ? previous.color : validColor(data.color)
      const zone = data.timezone === undefined ? previous.timezone : timezone(data.timezone)
      run('UPDATE calendars SET name=?,color=?,timezone=?,updated_at=? WHERE id=? AND user_id=?', name, color, zone, now(), previous.id, account.id)
      return json(res, 200, { calendar: get('SELECT id,name,color,timezone,is_default,created_at,updated_at FROM calendars WHERE id=?', previous.id) })
    }
    if (calendarMatch && method === 'DELETE') {
      const previous = ownedCalendar(account.id, calendarMatch[1])
      if (all('SELECT id FROM calendars WHERE user_id=? AND archived=0', account.id).length <= 1) fail(409, 'Оставьте хотя бы один календарь')
      run('UPDATE calendars SET archived=1,updated_at=? WHERE id=? AND user_id=?', now(), previous.id, account.id)
      run('DELETE FROM calendar_share_items WHERE calendar_id=?', previous.id)
      run('UPDATE google_calendar_links SET enabled=0 WHERE local_calendar_id=?', previous.id)
      return json(res, 200, { ok: true })
    }
    if (method === 'GET' && path === '/api/v1/events') {
      const events = all('SELECT e.*,c.name AS calendar_name,c.color AS calendar_color FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.user_id=? AND e.deleted_at IS NULL AND c.archived=0 ORDER BY e.start', account.id).map(eventView)
      return json(res, 200, { events })
    }
    if (method === 'POST' && path === '/api/v1/events') {
      const data = await body(req), event = insertEvent(account.id, data, data.id || randomUUID())
      return json(res, 201, { event })
    }
    if (method === 'POST' && path === '/api/v1/events/batch') {
      const data = await body(req)
      if (!Array.isArray(data.events) || !data.events.length || data.events.length > 52) fail(400, 'Можно создать от 1 до 52 событий за раз')
      const events = tx(() => data.events.map(item => insertEvent(account.id, item, item.id || randomUUID())))
      return json(res, 201, { events })
    }
    const eventMatch = path.match(/^\/api\/v1\/events\/([a-f0-9-]{36}|legacy-[a-f0-9-]+)$/)
    if (eventMatch && method === 'PATCH') {
      const data = await body(req)
      const revision = Number(req.headers['if-match'] || data.revision)
      return json(res, 200, { event: updateEvent(account.id, eventMatch[1], data, revision) })
    }
    if (eventMatch && method === 'DELETE') {
      const revision = Number(req.headers['if-match'] || url.searchParams.get('revision'))
      return json(res, 200, { deleted: deleteEvent(account.id, eventMatch[1], revision) })
    }
    if (method === 'POST' && path === '/api/v1/sync') {
      const data = await body(req)
      if (!Array.isArray(data.changes) || data.changes.length > 100) fail(400, 'Некорректная очередь изменений')
      const results = []
      for (const change of data.changes) {
        try { results.push(applyMutation(account.id, change)) }
        catch (error) {
          if (error.status === 409) {
            const current = change.event_id ? get('SELECT e.*,c.name AS calendar_name,c.color AS calendar_color FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE e.id=? AND e.user_id=? AND e.deleted_at IS NULL', change.event_id, account.id) : null
            results.push({ ok: false, conflict: true, mutation_id: change.mutation_id, current: eventView(current), message: error.message })
          } else results.push({ ok: false, mutation_id: change?.mutation_id, message: error.message || 'Ошибка синхронизации' })
        }
      }
      return json(res, 200, { results })
    }
    if (method === 'GET' && path === '/api/v1/shares') {
      const shares = all('SELECT id,name,mode,expires_at,created_at FROM calendar_shares WHERE user_id=? ORDER BY created_at DESC', account.id).map(share => ({
        ...share, calendars: all('SELECT c.id,c.name FROM calendar_share_items i JOIN calendars c ON c.id=i.calendar_id WHERE i.share_id=? AND c.archived=0 ORDER BY c.name', share.id)
      }))
      return json(res, 200, { shares })
    }
    if (method === 'POST' && path === '/api/v1/shares') {
      const data = await body(req), ids = [...new Set(data.calendar_ids || [])]
      if (!ids.length || ids.length > 30) fail(400, 'Выберите хотя бы один календарь')
      for (const id of ids) ownedCalendar(account.id, id)
      const mode = data.mode === 'busy' ? 'busy' : 'details'
      const expiryDays = data.expiry_days === null ? null : Number(data.expiry_days || 30)
      if (expiryDays !== null && ![7, 30, 90].includes(expiryDays)) fail(400, 'Срок ссылки: 7, 30 или 90 дней')
      const raw = token(), id = randomUUID(), expires = expiryDays === null ? null : Date.now() + expiryDays * 86400000
      tx(() => {
        run('INSERT INTO calendar_shares(id,user_id,token_hash,name,mode,expires_at,created_at) VALUES(?,?,?,?,?,?,?)', id, account.id, hash(raw), clean(data.name || 'Моё расписание', 80), mode, expires, now())
        for (const calendarId of ids) run('INSERT INTO calendar_share_items(share_id,calendar_id) VALUES(?,?)', id, calendarId)
      })
      return json(res, 201, { share: { id, name: clean(data.name || 'Моё расписание', 80), mode, expires_at: expires, calendars: ids }, token: raw, url: (publicOrigin || '') + publicBase + 'schedule#token=' + encodeURIComponent(raw) })
    }
    const shareMatch = path.match(/^\/api\/v1\/shares\/([a-f0-9-]{36})$/)
    if (shareMatch && method === 'PATCH') {
      const data = await body(req), share = get('SELECT * FROM calendar_shares WHERE id=? AND user_id=?', shareMatch[1], account.id)
      if (!share) fail(404, 'Ссылка не найдена')
      const ids = data.calendar_ids === undefined ? all('SELECT calendar_id FROM calendar_share_items WHERE share_id=?', share.id).map(x => x.calendar_id) : [...new Set(data.calendar_ids)]
      if (!ids.length || ids.length > 30) fail(400, 'Выберите хотя бы один календарь')
      for (const id of ids) ownedCalendar(account.id, id)
      const mode = data.mode === undefined ? share.mode : data.mode
      if (!['details', 'busy'].includes(mode)) fail(400, 'Некорректный режим доступа')
      tx(() => {
        if (data.name !== undefined) run('UPDATE calendar_shares SET name=? WHERE id=?', clean(data.name, 80), share.id)
        run('UPDATE calendar_shares SET mode=? WHERE id=?', mode, share.id)
        if (data.calendar_ids !== undefined) {
          run('DELETE FROM calendar_share_items WHERE share_id=?', share.id)
          for (const id of ids) run('INSERT INTO calendar_share_items(share_id,calendar_id) VALUES(?,?)', share.id, id)
        }
      })
      return json(res, 200, { ok: true })
    }
    if (shareMatch && method === 'DELETE') {
      run('DELETE FROM calendar_shares WHERE id=? AND user_id=?', shareMatch[1], account.id)
      return json(res, 200, { ok: true })
    }
    if (method === 'GET' && path === '/api/v1/google/status') {
      const connected = !!get('SELECT user_id FROM google_connections WHERE user_id=?', account.id)
      const links = all('SELECT id,google_calendar_id,google_summary,local_calendar_id,enabled,last_synced_at FROM google_calendar_links WHERE user_id=? ORDER BY google_summary', account.id)
      return json(res, 200, { configured: googleConfigured, connected, calendars: links })
    }
    if (method === 'GET' && path === '/api/v1/google/calendars') {
      return json(res, 200, { calendars: await googleCalendars(account.id) })
    }
    if (method === 'POST' && path === '/api/v1/google/connect') {
      if (!googleConfigured) fail(503, 'Google OAuth не настроен на сервере')
      const state = token(), verifier = token()
      run('DELETE FROM google_oauth_states WHERE user_id=?', account.id)
      run('INSERT INTO google_oauth_states(state_hash,user_id,verifier,expires_at) VALUES(?,?,?,?)', hash(state), account.id, verifier, Date.now() + 10 * 60000)
      const challenge = createHash('sha256').update(verifier).digest('base64url')
      const params = new URLSearchParams({
        client_id: googleClientId, redirect_uri: redirectUri, response_type: 'code',
        scope: 'https://www.googleapis.com/auth/calendar',
        access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256'
      })
      return json(res, 200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params.toString() })
    }
    if (method === 'POST' && path === '/api/v1/google/calendars') {
      const data = await body(req)
      if (!Array.isArray(data.calendars) || data.calendars.length > 50) fail(400, 'Некорректный список календарей Google')
      const availableGoogleCalendars = new Map((await googleCalendars(account.id)).map(item => [item.id, item]))
      const seen = new Set()
      const prepared = data.calendars.map(item => {
        if (!item || typeof item.google_calendar_id !== 'string' || item.google_calendar_id.length > 300) fail(400, 'Некорректный календарь Google')
        const external = item.google_calendar_id
        if (seen.has(external)) fail(400, 'Календарь Google выбран несколько раз')
        seen.add(external)
        const remoteCalendar = availableGoogleCalendars.get(external)
        if (!remoteCalendar || !['owner', 'writer'].includes(remoteCalendar.accessRole)) fail(403, 'Для двусторонней синхронизации нужны права редактора календаря Google')
        const summary = clean(remoteCalendar.summary || item.summary || external, 200)
        const existing = get('SELECT id,local_calendar_id FROM google_calendar_links WHERE user_id=? AND google_calendar_id=?', account.id, external)
        const requestedLocal = item.local_calendar_id ? ownedCalendar(account.id, item.local_calendar_id) : null
        const previousLocal = existing ? get('SELECT * FROM calendars WHERE id=? AND user_id=? AND archived=0', existing.local_calendar_id, account.id) : null
        const local = requestedLocal || previousLocal
        if (existing && local && local.id !== existing.local_calendar_id) {
          const linkedEvents = get('SELECT count(*) AS count FROM events WHERE user_id=? AND calendar_id=?', account.id, existing.local_calendar_id)?.count || 0
          if (linkedEvents) fail(409, 'В этом локальном календаре уже есть события. Сначала переместите их или выберите другой календарь')
        }
        return { external, remoteCalendar, summary, local, timezone: remoteCalendar.timeZone || item.timezone || 'UTC' }
      })
      const saved = []
      tx(() => {
        run('UPDATE google_calendar_links SET enabled=0 WHERE user_id=?', account.id)
        for (const item of prepared) {
          const local = item.local || createCalendarRow(account.id, 'Google · ' + item.summary.slice(0, 65), palette[(saved.length + 2) % palette.length], item.timezone)
          const existing = get('SELECT id FROM google_calendar_links WHERE user_id=? AND google_calendar_id=?', account.id, item.external)
          const id = existing?.id || randomUUID()
          run('INSERT INTO google_calendar_links(id,user_id,google_calendar_id,google_summary,local_calendar_id,enabled) VALUES(?,?,?,?,?,1) ON CONFLICT(user_id,google_calendar_id) DO UPDATE SET google_summary=excluded.google_summary,local_calendar_id=excluded.local_calendar_id,enabled=1',
            id, account.id, item.external, item.summary, local.id)
          saved.push({ google_calendar_id: item.external, google_summary: item.summary, local_calendar_id: local.id })
        }
      })
      return json(res, 200, { calendars: saved })
    }
    if (method === 'POST' && path === '/api/v1/google/sync') {
      const links = all('SELECT * FROM google_calendar_links WHERE user_id=? AND enabled=1', account.id)
      const results = []
      for (const link of links) results.push({ calendar: link.google_summary, ...(await syncGoogleLink(account.id, link)) })
      return json(res, 200, { results, synced_at: now() })
    }
    if (method === 'DELETE' && path === '/api/v1/google/connection') {
      run('DELETE FROM google_connections WHERE user_id=?', account.id)
      run('DELETE FROM google_oauth_states WHERE user_id=?', account.id)
      run('UPDATE google_calendar_links SET enabled=0 WHERE user_id=?', account.id)
      return json(res, 200, { ok: true })
    }
    fail(404, 'Не найдено')
  }

  const server = createServer((req, res) => handle(req, res).catch(error => {
    if (!error.status) console.error(error)
    if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : 'Ошибка сервера' })
    else res.end()
  }))
  server.on('close', () => { try { db.close() } catch {} })
  return server
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  createApp().listen(Number(process.env.PORT || 4173), process.env.HOST || '127.0.0.1', () => console.log('Calendar Ops listening'))
}
