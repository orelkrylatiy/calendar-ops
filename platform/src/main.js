import 'temporal-polyfill/global'
import { createCalendar, createViewDay, createViewWeek, createViewMonthGrid, createViewList } from '@schedule-x/calendar/src'
import { createCurrentTimePlugin } from '@schedule-x/current-time/src'
import { createCalendarControlsPlugin } from '@schedule-x/calendar-controls/src'
import '../../packages/theme-default/src/calendar.scss'
import './style.css'
import { saveSnapshot, loadLatestSnapshot, enqueueMutation, listMutations, removeMutation, clearUserData } from './offline-store.js'

const root = document.querySelector('#app')
const basePath = location.pathname.match(/^\/(?:calendar|calendar-ops)(?:\/|$)/)?.[0] || '/'
const route = location.pathname.startsWith(basePath) ? '/' + location.pathname.slice(basePath.length) : location.pathname
const appUrl = path => basePath + path.replace(/^\//, '')
const publicMode = route === '/schedule'
const publicToken = new URLSearchParams(location.hash.slice(1)).get('token') || ''
let account = null, calendars = [], events = [], shares = [], googleStatus = { configured: false, connected: false, calendars: [] }
let publicRegistrationEnabled = false, registrationMode = false, minimumPassword = 6
let calendar = null, controls = null, offline = false, currentPage = 'calendar', calendarView = matchMedia('(max-width: 700px)').matches ? 'day' : 'week', selectedDate = null
let visibleCalendarIds = new Set(), conflicts = [], pendingCount = 0, searchTerm = '', noticeTimer = null
let theme = localStorage.getItem('calendar-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
const applyTheme = () => { document.documentElement.dataset.theme = theme }
applyTheme()

const el = (tag, attrs = {}, ...children) => {
  const node = document.createElement(tag)
  for (const [key, value] of Object.entries(attrs)) {
    if (key === 'class') node.className = value
    else if (key === 'checked') node.checked = !!value
    else if (key === 'disabled') node.disabled = !!value
    else if (key === 'hidden') node.hidden = !!value
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value)
    else if (value !== null && value !== undefined) node.setAttribute(key, String(value))
  }
  for (const child of children.flat()) if (child !== null && child !== undefined) node.append(child instanceof Node ? child : document.createTextNode(String(child)))
  return node
}
const button = (label, action, kind = 'secondary', disabled = false) => el('button', { type: 'button', class: kind, onclick: action, disabled }, label)
const field = (label, control) => el('label', { class: 'field' }, el('span', {}, label), control)
const select = (name, options, value) => {
  const node = el('select', { name }, options.map(item => el('option', { value: item[0] }, item[1])))
  if (value !== undefined) node.value = value
  return node
}
const notify = (message, kind = 'info') => {
  let node = document.querySelector('#notice')
  if (!node) return
  node.textContent = message
  node.dataset.kind = kind
  clearTimeout(noticeTimer)
  noticeTimer = setTimeout(() => { if (node) node.textContent = '' }, 5000)
}
async function api(path, method = 'GET', data, headers = {}) {
  const response = await fetch(appUrl('api/v1/' + path), {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Calendar-Client': '1', ...headers },
    ...(data !== undefined ? { body: JSON.stringify(data) } : {})
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw Object.assign(new Error(result.error || 'Ошибка запроса'), { status: response.status })
  return result
}
const zonedInput = (value, zone) => Temporal.Instant.from(value).toZonedDateTimeISO(zone).toPlainDateTime().toString({ smallestUnit: 'minute' })
const dateInZone = (value, zone) => Temporal.Instant.from(value).toZonedDateTimeISO(zone).toPlainDate().toString()
const timeLabel = value => new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' }).format(new Date(value))
const dateTimeLabel = value => new Intl.DateTimeFormat('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
const calendarById = id => calendars.find(item => item.id === id)
const editable = () => !!account && !publicMode
const activeEvents = () => events.filter(event => !event.deleted_at && visibleCalendarIds.has(event.calendar_id) && (!searchTerm || [event.title, event.description, event.location].join(' ').toLowerCase().includes(searchTerm.toLowerCase())))
function disposeCalendar() {
  if (calendar) { calendar.destroy(); calendar = null; controls = null }
}
function modal(dialog) {
  document.body.append(dialog)
  dialog.addEventListener('close', () => dialog.remove(), { once: true })
  dialog.showModal()
}
function themeButton() {
  return button(theme === 'dark' ? 'Светлая тема' : 'Тёмная тема', () => {
    theme = theme === 'dark' ? 'light' : 'dark'
    localStorage.setItem('calendar-theme', theme)
    applyTheme()
    if (account || publicMode) render()
    else loginPage()
  })
}
function brand() {
  return el('div', { class: 'brand' }, el('span', { class: 'brand-mark' }, '◷'), el('span', {}, 'calendar', el('b', {}, '.ops')))
}
function loginPage() {
  disposeCalendar()
  root.replaceChildren()
  const registering = registrationMode && publicRegistrationEnabled
  const form = el('form', { class: 'login-form' },
    registering ? field('Ваше имя', el('input', { name: 'name', autocomplete: 'name', maxlength: '120', required: '' })) : null,
    field('Логин', el('input', { name: 'username', autocomplete: 'username', required: '', autofocus: '' })),
    field('Пароль', el('input', { name: 'password', type: 'password', autocomplete: registering ? 'new-password' : 'current-password', ...(registering ? { minlength: String(minimumPassword) } : {}), maxlength: '128', required: '' })),
    registering ? el('p', { class: 'muted' }, `Минимум ${minimumPassword} символов.`) : null,
    el('p', { class: 'form-error', role: 'alert' }),
    el('button', { class: 'primary', type: 'submit' }, registering ? 'Создать аккаунт' : 'Войти'))
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const submit = form.querySelector('button[type=submit]')
    submit.disabled = true
    try {
      const data = Object.fromEntries(new FormData(form))
      if (registering) data.timezone = timeZone()
      await api(registering ? 'register' : 'login', 'POST', data)
      registrationMode = false
      localStorage.removeItem('calendar-logged-out')
      await refresh()
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message }
    finally { submit.disabled = false }
  })
  root.append(el('main', { class: 'login-screen' }, el('section', { class: 'login-card' }, brand(),
    el('p', { class: 'eyebrow' }, 'YOUR TIME, YOUR RULES'),
    el('h1', {}, registering ? 'Создайте аккаунт.' : 'Всё в одном календаре.'),
    el('p', { class: 'muted' }, registering ? 'Ваш календарь будет доступен только вам.' : 'Личное расписание, удобный доступ и синхронизация.'),
    form,
    publicRegistrationEnabled ? button(registering ? 'Уже есть аккаунт? Войти' : 'Нет аккаунта? Зарегистрироваться', () => { registrationMode = !registering; loginPage() }) : null,
    themeButton())))
}
function colorDot(color) { return el('span', { class: 'color-dot', style: 'background:' + color }) }
function saveLocalSnapshot() {
  if (!account || publicMode) return
  return saveSnapshot({ userId: account.id, account, calendars, events, shares, googleStatus, conflicts })
}
async function refreshPublic() {
  try {
    if (!publicToken) throw new Error('В ссылке отсутствует токен доступа')
    const data = await api('public/share', 'POST', { token: publicToken })
    calendars = data.calendars
    events = data.events
    visibleCalendarIds = new Set(calendars.map(item => item.id))
    account = null
    render()
  } catch (error) {
    root.replaceChildren(el('main', { class: 'public-error' }, brand(), el('h1', {}, 'Расписание недоступно'), el('p', {}, error.message)))
  }
}
async function applyPendingToEvents() {
  if (!account) return
  const queue = await listMutations(account.id)
  for (const mutation of queue) {
    if (mutation.op === 'delete') {
      events = events.filter(item => item.id !== mutation.event_id)
      continue
    }
    if (!mutation.event) continue
    const index = events.findIndex(item => item.id === mutation.event_id)
    const local = { ...mutation.event, id: mutation.event_id, revision: index >= 0 ? events[index].revision : (mutation.base_revision || 0), source: 'local' }
    if (index >= 0) events[index] = { ...events[index], ...local }
    else events.push(local)
  }
}
async function syncPending(showMessage = true) {
  if (!account || offline || !navigator.onLine) return
  const queue = await listMutations(account.id)
  pendingCount = queue.length
  if (!queue.length) return
  let applied = 0, conflictCount = 0, failureCount = 0
  const byId = new Map(queue.map(item => [item.mutation_id, item]))
  for (let offset = 0; offset < queue.length; offset += 100) {
    const response = await api('sync', 'POST', { changes: queue.slice(offset, offset + 100) })
    for (const result of response.results || []) {
      const mutation = byId.get(result.mutation_id)
      if (!mutation) continue
      if (result.ok) {
        await removeMutation(result.mutation_id)
        applied += 1
        if (mutation.op === 'delete') events = events.filter(item => item.id !== mutation.event_id)
        else if (result.event) {
          const index = events.findIndex(item => item.id === result.event.id)
          if (index >= 0) events[index] = result.event
          else events.push(result.event)
        }
      } else if (result.conflict) {
        await removeMutation(result.mutation_id)
        conflicts.push({ event_id: mutation.event_id, local: mutation.event, remote: result.current, op: mutation.op })
        conflictCount += 1
      } else failureCount += 1
    }
  }
  pendingCount = (await listMutations(account.id)).length
  if (showMessage && (applied || conflictCount || failureCount)) {
    const message = 'Синхронизация: ' + applied + ' изменений' +
      (conflictCount ? ', конфликтов: ' + conflictCount : '') +
      (failureCount ? ', ошибок: ' + failureCount + ' — изменения оставлены в очереди' : '')
    notify(message, conflictCount || failureCount ? 'warning' : 'success')
  }
}
async function refresh() {
  if (publicMode) return refreshPublic()
  if (localStorage.getItem('calendar-logged-out') === '1') {
    account = null
    loginPage()
    return
  }
  try {
    const me = await api('me')
    if (account && account.id !== me.user.id) {
      disposeCalendar()
      currentPage = 'calendar'
      visibleCalendarIds.clear()
    }
    account = me.user
    const [calendarData, eventData, shareData, googleData] = await Promise.all([
      api('calendars'), api('events'), api('shares'), api('google/status')
    ])
    calendars = calendarData.calendars
    events = eventData.events
    shares = shareData.shares
    googleStatus = googleData
    if (!visibleCalendarIds.size) visibleCalendarIds = new Set(calendars.map(item => item.id))
    else visibleCalendarIds = new Set([...visibleCalendarIds].filter(id => calendars.some(item => item.id === id)))
    offline = false
    await syncPending(false)
    events = (await api('events')).events
    await applyPendingToEvents()
    pendingCount = (await listMutations(account.id)).length
    await saveLocalSnapshot()
    render()
    const params = new URLSearchParams(location.search)
    if (params.get('google')) {
      history.replaceState(null, '', location.pathname)
      notify(params.get('google') === 'connected' ? 'Google Calendar подключён' : 'Не удалось подключить Google Calendar', params.get('google') === 'connected' ? 'success' : 'warning')
    }
  } catch (error) {
    if (error.status === 401) {
      account = null; calendars = []; events = []; shares = []; conflicts = []
      loginPage()
      return
    }
    if (!error.status) {
      try {
        const snapshot = await loadLatestSnapshot()
        if (snapshot?.account) {
          account = snapshot.account
          calendars = snapshot.calendars || []
          events = snapshot.events || []
          shares = snapshot.shares || []
          googleStatus = snapshot.googleStatus || googleStatus
          conflicts = snapshot.conflicts || []
          visibleCalendarIds = new Set(calendars.map(item => item.id))
          offline = true
          currentPage = 'calendar'
          pendingCount = (await listMutations(account.id)).length
          render()
          notify('Офлайн-режим. Изменения сохраняются на устройстве.', 'warning')
          return
        }
      } catch {}
    }
    if (!account) loginPage()
    else { offline = true; render(); notify(error.message, 'warning') }
  }
}
function eventCalendarDate(value, allDay, zone) {
  if (allDay) return Temporal.PlainDate.from(value)
  return Temporal.Instant.from(value).toZonedDateTimeISO(zone)
}
function calendarColors() {
  return Object.fromEntries(calendars.map(item => [item.id, {
    colorName: item.id,
    lightColors: { main: item.color, container: item.color + '22', onContainer: '#171717' },
    darkColors: { main: item.color, container: '#252a34', onContainer: '#f5f5f5' }
  }]))
}
function calendarEvents() {
  const zone = timeZone()
  return activeEvents().map(event => ({
    id: event.id, title: event.title, calendarId: event.calendar_id,
    start: eventCalendarDate(event.start, event.all_day, zone),
    end: event.all_day
      ? Temporal.PlainDate.from(event.end).subtract({ days: 1 })
      : eventCalendarDate(event.end, false, zone),
    description: [event.location, event.description].filter(Boolean).join(' · '),
    _options: { additionalClasses: ['calendar-event', 'event-' + event.id] }
  }))
}
function createEventDialog(existing = null, suggestedStart = null, suggestedEnd = null) {
  if (!editable()) return
  const defaultCalendar = calendars.find(item => visibleCalendarIds.has(item.id)) || calendars[0]
  if (!defaultCalendar) return notify('Сначала создайте календарь')
  const zone = existing?.timezone || timeZone()
  const defaultStart = new Date(Math.ceil((Date.now() + 1800000) / 1800000) * 1800000).toISOString()
  const startInstant = existing && !existing.all_day ? existing.start : suggestedStart !== null ? new Date(suggestedStart).toISOString() : defaultStart
  const endInstant = existing && !existing.all_day ? existing.end : suggestedEnd !== null ? new Date(suggestedEnd).toISOString() : new Date(Date.parse(startInstant) + 3600000).toISOString()
  const startValue = existing?.all_day ? existing.start : zonedInput(startInstant, zone)
  const endValue = existing?.all_day ? existing.end : zonedInput(endInstant, zone)
  const timedStartValue = existing?.all_day
    ? zonedInput(Temporal.PlainDate.from(existing.start).toPlainDateTime({ hour: 9 }).toZonedDateTime(zone).toInstant().toString(), zone)
    : startValue
  const timedEndValue = existing?.all_day
    ? zonedInput(Temporal.PlainDate.from(existing.start).toPlainDateTime({ hour: 10 }).toZonedDateTime(zone).toInstant().toString(), zone)
    : endValue
  const form = el('form', { class: 'form event-form' })
  const dialog = el('dialog', { class: 'dialog event-dialog' })
  const calendarSelect = select('calendar_id', calendars.map(item => [item.id, item.name]), existing?.calendar_id || defaultCalendar.id)
  if (existing?.google_event_id) calendarSelect.disabled = true
  const allDay = el('input', { type: 'checkbox', name: 'all_day', checked: !!existing?.all_day })
  const timedFields = el('div', { class: 'time-fields' },
    field('Начало', el('input', { name: 'start_time', type: 'datetime-local', value: timedStartValue, required: '' })),
    field('Окончание', el('input', { name: 'end_time', type: 'datetime-local', value: timedEndValue, required: '' })))
  const allDayFields = el('div', { class: 'time-fields', hidden: !existing?.all_day },
    field('С даты', el('input', { name: 'start_date', type: 'date', value: existing?.all_day ? existing.start : dateInZone(startInstant, zone) })),
    field('По дату включительно', el('input', { name: 'end_date', type: 'date', value: existing?.all_day ? Temporal.PlainDate.from(existing.end).subtract({ days: 1 }).toString() : dateInZone(startInstant, zone) })))
  const repeat = select('repeat', [['none', 'Не повторять'], ['daily', 'Каждый день'], ['weekly', 'Каждую неделю'], ['monthly', 'Каждый месяц']], 'none')
  const repeatCount = el('input', { name: 'repeat_count', type: 'number', min: '2', max: '52', value: '4' })
  const repeatRow = el('div', { class: 'repeat-row' }, field('Повторение', repeat), field('Количество', repeatCount))
  repeatRow.hidden = !!existing
  form.append(
    el('div', { class: 'dialog-heading' }, el('div', {}, el('p', { class: 'eyebrow' }, existing ? 'EDIT EVENT' : 'NEW EVENT'), el('h2', {}, existing ? 'Изменить событие' : 'Новое событие')), button('×', () => dialog.close(), 'icon')),
    field('Название', el('input', { name: 'title', maxlength: '200', value: existing?.title || '', placeholder: 'Например, Встреча', required: '', autofocus: '' })),
    field('Календарь', calendarSelect),
    existing?.google_event_id ? el('p', { class: 'muted' }, 'Событие связано с Google Calendar. Перемещайте его в Google и затем синхронизируйте.') : null,
    field('Место', el('input', { name: 'location', maxlength: '300', value: existing?.location || '', placeholder: 'Необязательно' })),
    field('Описание', el('textarea', { name: 'description', maxlength: '5000', rows: '3', placeholder: 'Заметки к событию' }, existing?.description || '')),
    el('label', { class: 'checkbox-line' }, allDay, 'Весь день'),
    timedFields, allDayFields, repeatRow,
    field('Часовой пояс', el('input', { name: 'timezone', value: existing?.timezone || zone, maxlength: '100' })),
    el('p', { class: 'form-error', role: 'alert' }),
    el('div', { class: 'dialog-actions' }, existing ? button('Удалить событие', async () => {
      if (!confirm('Удалить это событие?')) return
      dialog.close()
      await queueEventChange('delete', existing, null)
    }, 'danger') : null, el('button', { type: 'submit', class: 'primary' }, 'Сохранить')))
  allDay.addEventListener('change', () => {
    timedFields.hidden = allDay.checked
    allDayFields.hidden = !allDay.checked
  })
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const submit = form.querySelector('button[type=submit]')
    submit.disabled = true
    try {
      const isAllDay = allDay.checked
      let start, end
      if (isAllDay) {
        start = form.elements.start_date.value
        const inclusiveEnd = form.elements.end_date.value
        if (!start || !inclusiveEnd || inclusiveEnd < start) throw new Error('Проверьте даты события')
        end = new Date(Date.parse(inclusiveEnd + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
      } else {
        const selectedZone = form.elements.timezone.value.trim()
        if (!selectedZone) throw new Error('Укажите часовой пояс')
        start = Temporal.PlainDateTime.from(form.elements.start_time.value).toZonedDateTime(selectedZone).toInstant().toString()
        end = Temporal.PlainDateTime.from(form.elements.end_time.value).toZonedDateTime(selectedZone).toInstant().toString()
      }
      if (start >= end) throw new Error('Окончание должно быть позже начала')
      const base = {
        calendar_id: calendarSelect.value, title: form.elements.title.value.trim(),
        description: form.elements.description.value, location: form.elements.location.value,
        start, end, all_day: isAllDay, color: calendarById(calendarSelect.value)?.color || defaultCalendar.color, timezone: form.elements.timezone.value.trim()
      }
      if (!base.title) throw new Error('Введите название события')
      if (existing) await queueEventChange('update', existing, { ...base, id: existing.id })
      else {
        const frequency = repeat.value, count = frequency === 'none' ? 1 : Math.max(2, Math.min(52, Number(repeatCount.value) || 4))
        const generated = []
        const startDate = isAllDay ? Temporal.PlainDate.from(start) : Temporal.Instant.from(start).toZonedDateTimeISO(base.timezone)
        const endDate = isAllDay ? Temporal.PlainDate.from(end) : Temporal.Instant.from(end).toZonedDateTimeISO(base.timezone)
        const period = index => frequency === 'daily' ? { days: index } : frequency === 'weekly' ? { weeks: index } : frequency === 'monthly' ? { months: index } : { days: 0 }
        for (let index = 0; index < count; index += 1) {
          const nextStart = startDate.add(period(index)), nextEnd = endDate.add(period(index))
          generated.push({
            ...base, id: crypto.randomUUID(),
            start: isAllDay ? nextStart.toString() : nextStart.toInstant().toString(),
            end: isAllDay ? nextEnd.toString() : nextEnd.toInstant().toString()
          })
        }
        for (const item of generated) await queueEventChange('create', null, item)
      }
      dialog.close()
      render()
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message }
    finally { submit.disabled = false }
  })
  dialog.append(form)
  modal(dialog)
}
async function queueEventChange(op, previous, value) {
  if (!account) return
  const id = previous?.id || value?.id || crypto.randomUUID()
  const mutation = {
    mutation_id: crypto.randomUUID(), op, event_id: id,
    base_revision: previous?.revision ?? 0,
    ...(value ? { event: value } : {})
  }
  if (op === 'create') {
    events.push({ ...value, id, revision: 0, source: 'local', created_at: new Date().toISOString(), updated_at: new Date().toISOString() })
  } else if (op === 'update') {
    events = events.map(item => item.id === id ? { ...item, ...value, updated_at: new Date().toISOString() } : item)
  } else events = events.filter(item => item.id !== id)
  try {
    await enqueueMutation(account.id, mutation)
    pendingCount = (await listMutations(account.id)).length
    await saveLocalSnapshot()
    if (navigator.onLine && !offline) {
      await syncPending()
      events = (await api('events')).events
      await applyPendingToEvents()
      pendingCount = (await listMutations(account.id)).length
      await saveLocalSnapshot()
    } else notify('Сохранено на устройстве. Синхронизация произойдёт при подключении.', 'warning')
  } catch (error) {
    if (error instanceof TypeError && navigator.onLine) { offline = true; currentPage = 'calendar' }
    notify('Не удалось завершить синхронизацию: ' + error.message, 'warning')
  }
  render()
}
function calendarDialog(existing = null) {
  if (!editable() || offline) return
  const dialog = el('dialog', { class: 'dialog' })
  const form = el('form', { class: 'form' },
    el('div', { class: 'dialog-heading' }, el('h2', {}, existing ? 'Настройки календаря' : 'Новый календарь'), button('×', () => dialog.close(), 'icon')),
    field('Название', el('input', { name: 'name', maxlength: '80', value: existing?.name || '', required: '' })),
    field('Цвет', el('input', { name: 'color', type: 'color', value: existing?.color || '#2563eb' })),
    field('Часовой пояс', el('input', { name: 'timezone', value: existing?.timezone || timeZone(), required: '' })),
    el('p', { class: 'form-error', role: 'alert' }),
    el('div', { class: 'dialog-actions' }, existing && !existing.is_default ? button('Архивировать', async () => {
      const linked = googleStatus.calendars?.some(item => item.local_calendar_id === existing.id && item.enabled)
      const warning = linked ? ' Синхронизация Google для этого календаря будет приостановлена.' : ''
      if (!confirm('Архивировать календарь? Его события сохранятся, но перестанут отображаться.' + warning)) return
      try { await api('calendars/' + existing.id, 'DELETE'); dialog.close(); await refresh() }
      catch (error) { form.querySelector('[role=alert]').textContent = error.message }
    }, 'danger') : null, el('button', { type: 'submit', class: 'primary' }, 'Сохранить')))
  form.addEventListener('submit', async event => {
    event.preventDefault()
    try {
      const data = Object.fromEntries(new FormData(form))
      await api('calendars' + (existing ? '/' + existing.id : ''), existing ? 'PATCH' : 'POST', data)
      dialog.close()
      await refresh()
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message }
  })
  dialog.append(form)
  modal(dialog)
}
function sharePanel(host) {
  const form = el('form', { class: 'form share-form' })
  const choices = el('div', { class: 'share-calendar-choices' }, calendars.map(item => el('label', { class: 'checkbox-line' },
    el('input', { type: 'checkbox', name: 'calendar_ids', value: item.id, checked: visibleCalendarIds.has(item.id) }), colorDot(item.color), item.name)))
  form.append(
    el('div', {}, el('p', { class: 'eyebrow' }, 'PUBLIC LINKS'), el('h2', {}, 'Общий доступ'), el('p', { class: 'muted' }, 'Создавай отдельные ссылки и выбирай, какие календари увидят другие. Ссылку можно отозвать в любой момент.')),
    field('Название ссылки', el('input', { name: 'name', value: 'Моё расписание', maxlength: '80', required: '' })),
    el('h3', {}, 'Показывать календари'), choices,
    field('Видимость', select('mode', [['details', 'Названия и подробности событий'], ['busy', 'Только свободно / занято']], 'details')),
    field('Срок действия', select('expiry_days', [['7', '7 дней'], ['30', '30 дней'], ['90', '90 дней'], ['never', 'Без срока']], '30')),
    el('p', { class: 'form-error', role: 'alert' }),
    el('button', { type: 'submit', class: 'primary' }, 'Создать ссылку'))
  form.addEventListener('submit', async event => {
    event.preventDefault()
    const data = new FormData(form), ids = data.getAll('calendar_ids')
    try {
      if (!ids.length) throw new Error('Выбери хотя бы один календарь')
      const result = await api('shares', 'POST', { name: data.get('name'), calendar_ids: ids, mode: data.get('mode'), expiry_days: data.get('expiry_days') === 'never' ? null : Number(data.get('expiry_days')) })
      const output = el('div', { class: 'share-created' }, el('strong', {}, 'Ссылка готова'), el('input', { readonly: '', value: result.url, 'aria-label': 'Ссылка на расписание' }), button('Копировать', async () => {
        try { await navigator.clipboard.writeText(result.url); notify('Ссылка скопирована', 'success') }
        catch { const input = output.querySelector('input'); input.select() }
      }, 'secondary'))
      form.querySelector('.share-created')?.remove()
      form.insertBefore(output, form.querySelector('button[type=submit]'))
      await loadShares()
      renderShareList()
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message }
  })
  host.append(form)
  const list = el('section', { class: 'share-list' })
  const renderShareList = () => {
    list.replaceChildren(el('h3', {}, 'Ссылки'))
    for (const share of shares) {
      const expired = !!share.expires_at && share.expires_at <= Date.now()
      const expiry = share.expires_at ? (expired ? 'Истекла ' : 'До ') + new Date(share.expires_at).toLocaleDateString('ru-RU') : 'Без срока'
      list.append(el('article', { class: 'share-item' },
        el('div', {}, el('strong', {}, share.name), el('small', {}, share.calendars.map(item => item.name).join(', ') + ' · ' + (share.mode === 'busy' ? 'Только занятость' : 'Подробности') + ' · ' + expiry)),
        button(expired ? 'Удалить' : 'Отозвать', async () => {
          if (!confirm(expired ? 'Удалить эту ссылку?' : 'Отозвать эту ссылку?')) return
          try { await api('shares/' + share.id, 'DELETE'); await loadShares(); renderShareList() }
          catch (error) { notify(error.message, 'warning') }
        }, 'danger')))
    }
    if (!shares.length) list.append(el('p', { class: 'muted' }, 'Пока нет ссылок.'))
  }
  renderShareList()
  host.append(list)
}
async function loadShares() { shares = (await api('shares')).shares }
async function googlePanel(host) {
  const panel = el('section', { class: 'settings-card google-panel' },
    el('p', { class: 'eyebrow' }, 'GOOGLE CALENDAR'), el('h2', {}, 'Синхронизация Google'))
  if (!googleStatus.configured) {
    panel.append(el('p', { class: 'muted' }, 'Интеграция готова в приложении, но не включена на сервере. Нужны OAuth Client ID, Client Secret и ключ шифрования токенов.'))
    host.append(panel)
    return
  }
  if (!googleStatus.connected) {
    panel.append(el('p', { class: 'muted' }, 'Подключи Google-аккаунт, выбери календари и синхронизируй события в обе стороны.'),
      button('Подключить Google Calendar', async () => {
        try {
          const result = await api('google/connect', 'POST', {})
          location.href = result.url
        } catch (error) { notify(error.message, 'warning') }
      }, 'primary'))
    host.append(panel)
    return
  }
  panel.append(el('p', { class: 'success-line' }, 'Google-аккаунт подключён.'),
    button('Выбрать календари Google', async () => {
      try { await googleCalendarPicker() } catch (error) { notify(error.message, 'warning') }
    }, 'primary'),
    button('Синхронизировать сейчас', async () => {
      const syncButton = panel.querySelector('[data-sync]')
      if (syncButton) syncButton.disabled = true
      try {
        const result = await api('google/sync', 'POST', {})
        await refresh()
        const summaries = (result.results || []).map(item =>
          item.calendar + ': +' + item.imported + ' импортировано, ' + item.pushed + ' отправлено, ' +
          item.pulled + ' обновлено, ' + item.deleted + ' удалено, ' + item.conflicts + ' конфликтов')
        const hasConflicts = (result.results || []).some(item => item.conflicts > 0)
        notify(summaries.length ? summaries.join(' · ') : 'Нет выбранных календарей для синхронизации', hasConflicts ? 'warning' : 'success')
      } catch (error) { notify(error.message, 'warning') }
      finally { if (syncButton) syncButton.disabled = false }
    }, 'secondary'),
    button('Отключить Google', async () => {
      if (!confirm('Отключить Google Calendar? Локальные события сохранятся.')) return
      try { await api('google/connection', 'DELETE'); await refresh() }
      catch (error) { notify(error.message, 'warning') }
    }, 'danger'))
  panel.querySelectorAll('button')[1]?.setAttribute('data-sync', '')
  if (googleStatus.calendars?.length) {
    panel.append(el('div', { class: 'google-links' }, googleStatus.calendars.filter(item => item.enabled).map(item => el('p', {}, colorDot(calendarById(item.local_calendar_id)?.color || '#64748b'), item.google_summary, el('small', {}, ' → ' + (calendarById(item.local_calendar_id)?.name || 'Календарь'))))))
  }
  host.append(panel)
}
async function googleCalendarPicker() {
  const response = await api('google/calendars')
  const external = response.calendars || []
  const dialog = el('dialog', { class: 'dialog wide-dialog' })
  const form = el('form', { class: 'form' })
  const linked = new Map((googleStatus.calendars || []).map(item => [item.google_calendar_id, item]))
  const rows = external.map(item => {
    const previous = linked.get(item.id)
    const canWrite = item.accessRole === 'owner' || item.accessRole === 'writer'
    const checkbox = el('input', { type: 'checkbox', name: 'selected', value: item.id, checked: !!previous && canWrite, disabled: !canWrite })
    const target = select('target-' + item.id, calendars.map(calendar => [calendar.id, calendar.name]), previous?.local_calendar_id || '')
    if (!previous) target.value = ''
    return el('div', { class: 'google-calendar-row' }, el('label', { class: 'checkbox-line' }, checkbox, item.summary, el('small', {}, item.primary ? 'Основной' : (canWrite ? item.accessRole : 'Только чтение — синхронизация недоступна'))),
      field('Синхронизировать с', target), el('input', { type: 'hidden', name: 'summary-' + item.id, value: item.summary }),
      el('input', { type: 'hidden', name: 'timezone-' + item.id, value: item.timeZone }))
  })
  form.append(el('div', { class: 'dialog-heading' }, el('h2', {}, 'Календари Google'), button('×', () => dialog.close(), 'icon')),
    el('p', { class: 'muted' }, 'Выбери календари для двусторонней синхронизации. Если не выбрать локальный календарь, он будет создан автоматически.'),
    ...rows, el('p', { class: 'form-error', role: 'alert' }), el('div', { class: 'dialog-actions' }, el('button', { type: 'submit', class: 'primary' }, 'Сохранить выбор')))
  form.addEventListener('submit', async event => {
    event.preventDefault()
    try {
      const selected = []
      for (const row of rows) {
        const id = row.querySelector('input[name=selected]').value
        if (!row.querySelector('input[name=selected]').checked) continue
        selected.push({
          google_calendar_id: id,
          summary: row.querySelector('input[name="summary-' + id + '"]').value,
          timezone: row.querySelector('input[name="timezone-' + id + '"]').value,
          local_calendar_id: row.querySelector('select').value || null
        })
      }
      await api('google/calendars', 'POST', { calendars: selected })
      dialog.close()
      await refresh()
    } catch (error) { form.querySelector('[role=alert]').textContent = error.message }
  })
  dialog.append(form)
  modal(dialog)
}
function settingsPage(host) {
  const calendarCard = el('section', { class: 'settings-card calendar-settings' },
    el('p', { class: 'eyebrow' }, 'MY CALENDARS'), el('h2', {}, 'Календари'),
    ...calendars.map(item => el('article', { class: 'share-item' },
      el('div', { class: 'calendar-setting-name' }, colorDot(item.color), el('strong', {}, item.name), item.is_default ? el('small', {}, 'Основной') : null),
      button('Изменить', () => calendarDialog(item), 'secondary', offline))),
    button('+ Новый календарь', () => calendarDialog(), 'secondary', offline))
  host.append(calendarCard)
  const profile = el('form', { class: 'settings-card form profile-form' },
    el('p', { class: 'eyebrow' }, 'ACCOUNT'), el('h2', {}, 'Профиль'),
    field('Имя', el('input', { name: 'name', value: account.name, maxlength: '120', required: '' })),
    el('p', { class: 'form-error', role: 'alert' }),
    el('button', { type: 'submit', class: 'primary' }, 'Сохранить имя'))
  profile.addEventListener('submit', async event => {
    event.preventDefault()
    try { await api('me', 'PATCH', { name: profile.elements.name.value }); await refresh(); notify('Профиль сохранён', 'success') }
    catch (error) { profile.querySelector('[role=alert]').textContent = error.message }
  })
  host.append(profile)
  const sharesCard = el('div', { class: 'settings-card' })
  sharePanel(sharesCard)
  host.append(sharesCard)
  void googlePanel(host)
  const offlineCard = el('section', { class: 'settings-card' },
    el('p', { class: 'eyebrow' }, 'OFFLINE FIRST'), el('h2', {}, 'Локальные данные'),
    el('p', { class: 'muted' }, 'События и календари кэшируются в IndexedDB. Новые и изменённые события можно сохранять без сети; очередь отправится автоматически после подключения.'))
  offlineCard.append(el('p', {}, 'Ожидают синхронизации: ' + pendingCount), button('Очистить локальную копию', async () => {
    if (!confirm('Удалить локальный кэш и очередь изменений? Серверные данные не затронутся.')) return
    await clearUserData(account.id)
    pendingCount = 0
    conflicts = []
    notify('Локальные данные очищены', 'success')
    render()
  }, 'danger'))
  host.append(offlineCard)
  if (conflicts.length) {
    const conflictPanel = el('section', { class: 'settings-card conflict-card' }, el('h2', {}, 'Конфликты синхронизации'), el('p', { class: 'muted' }, 'Один из событий был изменён и на этом устройстве, и на сервере. Выбери версию для сохранения.'))
    conflicts.forEach((conflict, index) => {
      const local = conflict.local || {}
      const remote = conflict.remote
      conflictPanel.append(el('article', { class: 'conflict-row' }, el('strong', {}, local.title || remote?.title || 'Событие'),
        button('Оставить мою версию', async () => {
          if (!remote) return
          await enqueueMutation(account.id, { mutation_id: crypto.randomUUID(), op: conflict.op === 'delete' ? 'delete' : 'update', event_id: conflict.event_id, base_revision: remote.revision, ...(conflict.op === 'delete' ? {} : { event: { ...local, id: conflict.event_id } }) })
          conflicts.splice(index, 1)
          await syncPending()
          await refresh()
        }, 'secondary'),
        button('Оставить серверную', () => {
          if (remote) events = events.map(item => item.id === remote.id ? remote : item)
          conflicts.splice(index, 1)
          saveLocalSnapshot()
          render()
        }, 'secondary')))
    })
    host.append(conflictPanel)
  }
  host.append(el('section', { class: 'settings-card' }, el('p', { class: 'eyebrow' }, 'SESSION'), button('Выйти из аккаунта', async () => {
    if (pendingCount && !confirm('Есть несинхронизированные изменения. Всё равно выйти и удалить локальную копию?')) return
    if (navigator.onLine) { try { await api('logout', 'POST', {}) } catch {} }
    localStorage.setItem('calendar-logged-out', '1')
    try { await clearUserData(account.id) } catch {}
    account = null; events = []; calendars = []; shares = []; loginPage()
  }, 'danger')))
}
function eventDetails(item) {
  const dialog = el('dialog', { class: 'dialog' })
  const calendarName = calendarById(item.calendar_id)?.name || item.calendar_name || 'Календарь'
  dialog.append(el('div', { class: 'dialog-heading' }, el('h2', {}, item.title), button('×', () => dialog.close(), 'icon')),
    el('p', { class: 'event-meta' }, calendarName + ' · ' + (item.all_day ? 'Весь день · ' + item.start : dateTimeLabel(item.start) + ' — ' + timeLabel(item.end))),
    item.location ? el('p', {}, '⌖ ' + item.location) : null,
    item.description ? el('p', { class: 'event-description' }, item.description) : null,
    button('Закрыть', () => dialog.close(), 'secondary'))
  modal(dialog)
}
function renderCalendarPage(host) {
  const toolbar = el('div', { class: 'calendar-toolbar' },
    el('div', { class: 'search-wrap' }, el('span', {}, '⌕'), el('input', { type: 'search', placeholder: 'Поиск событий', value: searchTerm, oninput: event => { searchTerm = event.target.value; const position = event.target.selectionStart; renderCalendarOnly(); const next = document.querySelector('.search-wrap input'); next?.focus(); if (next && position !== null) next.setSelectionRange(position, position) } })),
    field('Вид', select('view', [['day', 'День'], ['week', 'Неделя'], ['month', 'Месяц'], ['list', 'Список']], calendarView)),
    button('Сегодня', () => { selectedDate = Temporal.Now.plainDateISO(timeZone()); controls?.setDate(selectedDate) }))
  toolbar.querySelector('select[name=view]').addEventListener('change', event => { calendarView = event.target.value; renderCalendarOnly() })
  host.append(toolbar)
  if (calendars.length) {
    const filter = el('details', { class: 'mobile-calendar-filter' },
      el('summary', {}, 'Календари · ' + visibleCalendarIds.size + ' из ' + calendars.length),
      el('div', { class: 'mobile-calendar-options' },
        calendars.map(item => el('label', { class: 'checkbox-line' },
          el('input', { type: 'checkbox', checked: visibleCalendarIds.has(item.id), onchange: event => {
            if (event.target.checked) visibleCalendarIds.add(item.id); else visibleCalendarIds.delete(item.id)
            renderCalendarOnly()
          } }), colorDot(item.color), item.name)),
        editable() && !offline ? button('+ Новый календарь', () => calendarDialog(), 'secondary') : null))
    host.append(filter)
  }
  const calendarHost = el('div', { class: 'calendar-host' })
  host.append(calendarHost)
  const zone = timeZone()
  const selected = selectedDate || Temporal.Now.plainDateISO(zone)
  controls = createCalendarControlsPlugin()
  const defaultView = calendarView || (matchMedia('(max-width: 700px)').matches ? 'day' : 'week')
  calendar = createCalendar({
    locale: 'ru-RU', timezone: zone, firstDayOfWeek: 1,
    views: [createViewDay(), createViewWeek(), createViewMonthGrid(), createViewList()],
    defaultView, selectedDate: selected, plugins: [controls, createCurrentTimePlugin()],
    calendars: calendarColors(), events: calendarEvents(), isDark: theme === 'dark',
    weekOptions: { gridStep: 30, gridHeight: 1440, timeAxisFormatOptions: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } },
    callbacks: {
      onEventClick(event) { const item = events.find(value => value.id === event.id); if (item) { if (editable()) createEventDialog(item); else eventDetails(item) } },
      onClickDateTime(dateTime) { if (editable()) createEventDialog(null, Number(dateTime.epochMilliseconds)) },
      onClickDate(date) {
        if (!editable()) return
        const start = date.toPlainDateTime({ hour: 9 }).toZonedDateTime(zone).epochMilliseconds
        createEventDialog(null, Number(start))
      }
    }
  })
  calendar.render(calendarHost)
  installGridInteractions(calendarHost, zone)
}
function renderCalendarOnly() {
  if (currentPage !== 'calendar') return
  disposeCalendar()
  const host = document.querySelector('.calendar-content')
  if (host) { host.replaceChildren(); renderCalendarPage(host) }
}
function installGridInteractions(mount, zone) {
  let drag = null, preview = null
  const step = 15, last = 1440 - step
  const dayAt = x => Array.from(mount.querySelectorAll('[data-time-grid-date]')).find(day => {
    const rect = day.getBoundingClientRect()
    return x >= rect.left && x < rect.right
  })
  const rawMinute = (day, y) => {
    const rect = day.getBoundingClientRect()
    return Math.max(0, Math.min(1440, (y - rect.top) / rect.height * 1440))
  }
  const floorMinute = (day, y) => Math.min(last, Math.floor(rawMinute(day, y) / step) * step)
  const snapMinute = value => Math.max(0, Math.min(1440, Math.round(value / step) * step))
  const at = (day, minute) => Temporal.PlainDate.from(day.dataset.timeGridDate).add({ days: minute === 1440 ? 1 : 0 })
    .toPlainDateTime({ hour: Math.floor(minute % 1440 / 60), minute: minute % 60 }).toZonedDateTime(zone).epochMilliseconds
  const wallMinute = value => {
    const date = Temporal.Instant.fromEpochMilliseconds(value).toZonedDateTimeISO(zone)
    return date.hour * 60 + date.minute
  }
  const draw = (day, start, end) => {
    if (!preview) preview = el('div', { class: 'range-preview' })
    if (preview.parentElement !== day) day.append(preview)
    const top = wallMinute(start), bottom = wallMinute(end)
    preview.style.top = (top / 1440 * 100) + '%'
    preview.style.height = (Math.max(step, bottom - top) / 1440 * 100) + '%'
    preview.textContent = timeLabel(start) + ' – ' + timeLabel(end)
  }
  const cleanup = () => { preview?.remove(); preview = null; drag = null; mount.classList.remove('grid-dragging') }
  mount.addEventListener('pointerdown', event => {
    if (!editable() || event.button !== 0 || event.pointerType === 'touch' || drag) return
    const day = event.target.closest('[data-time-grid-date]')
    if (!day) return
    const itemNode = event.target.closest('[data-event-id]')
    if (itemNode) {
      const item = events.find(value => value.id === itemNode.dataset.eventId)
      if (!item || item.all_day) return
      const start = Date.parse(item.start), end = Date.parse(item.end), rect = itemNode.getBoundingClientRect()
      const edge = Math.min(8, rect.height / 4)
      const kind = event.clientY <= rect.top + edge ? 'resize-start' : event.clientY >= rect.bottom - edge ? 'resize-end' : 'move'
      drag = { day, item, kind, start, end, offset: rawMinute(day, event.clientY) - wallMinute(start), x: event.clientX, y: event.clientY, pointer: event.pointerId }
    } else drag = { day, kind: 'select', minute: floorMinute(day, event.clientY), x: event.clientX, y: event.clientY, pointer: event.pointerId }
    try { (itemNode || day).setPointerCapture(event.pointerId) } catch {}
  })
  mount.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.pointer) return
    if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 5) return
    event.preventDefault()
    drag.moved = true
    mount.classList.add('grid-dragging')
    let next
    if (drag.kind === 'select') {
      const minute = floorMinute(drag.day, event.clientY)
      next = { day: drag.day, start: at(drag.day, Math.min(drag.minute, minute)), end: at(drag.day, Math.max(drag.minute, minute) + step) }
    } else if (drag.kind === 'move') {
      const day = dayAt(event.clientX)
      if (!day) return
      const minute = Math.min(last, snapMinute(rawMinute(day, event.clientY) - drag.offset))
      const start = at(day, minute)
      next = { day, start, end: start + (drag.end - drag.start) }
    } else {
      const boundary = at(drag.day, snapMinute(rawMinute(drag.day, event.clientY)))
      next = drag.kind === 'resize-end' ? (boundary > drag.start ? { day: drag.day, start: drag.start, end: boundary } : null) :
        (boundary < drag.end ? { day: drag.day, start: boundary, end: drag.end } : null)
    }
    if (next) { drag.next = next; draw(next.day, next.start, next.end) }
  })
  mount.addEventListener('pointerup', async event => {
    if (!drag || event.pointerId !== drag.pointer) return
    const value = drag, moved = value.moved, next = value.next
    cleanup()
    if (!moved || !next) return
    if (value.kind === 'select') { createEventDialog(null, next.start, next.end); return }
    const start = new Date(next.start).toISOString(), end = new Date(next.end).toISOString()
    if (start === value.item.start && end === value.item.end) return
    await queueEventChange('update', value.item, { ...value.item, start, end })
  })
  mount.addEventListener('pointercancel', cleanup)
  mount.addEventListener('lostpointercapture', cleanup)
}
function render() {
  disposeCalendar()
  root.replaceChildren()
  if (publicMode) {
    const top = el('header', { class: 'public-header' }, brand(), el('span', {}, 'Только просмотр'))
    const content = el('main', { class: 'public-main' }, el('h1', {}, 'Расписание'), el('p', { class: 'muted' }, calendars.map(item => item.name).join(' · ')), el('section', { class: 'calendar-content' }))
    root.append(top, content)
    renderCalendarPage(content.querySelector('.calendar-content'))
    return
  }
  const sidebar = el('aside', { class: 'sidebar' }, brand(),
    el('div', { class: 'sidebar-heading' }, 'МОИ КАЛЕНДАРИ', editable() && !offline ? button('+', () => calendarDialog(), 'icon small-icon') : null),
    el('div', { class: 'calendar-list' }, calendars.map(item => el('label', { class: 'calendar-toggle' },
      el('input', { type: 'checkbox', checked: visibleCalendarIds.has(item.id), onchange: event => {
        if (event.target.checked) visibleCalendarIds.add(item.id); else visibleCalendarIds.delete(item.id)
        renderCalendarOnly()
      } }), colorDot(item.color), el('span', {}, item.name), editable() && !offline ? button('···', () => calendarDialog(item), 'icon tiny-icon') : null))),
    editable() && !offline ? button('+ Новый календарь', () => calendarDialog(), 'secondary full-button') : null,
    el('div', { class: 'sidebar-spacer' }),
    button('Календарь', () => { currentPage = 'calendar'; render() }, currentPage === 'calendar' ? 'active full-button' : 'nav full-button'),
    !offline ? button('Настройки', () => { currentPage = 'settings'; render() }, currentPage === 'settings' ? 'active full-button' : 'nav full-button') : null,
    themeButton(),
    button('Выйти', async () => {
      if (pendingCount && !confirm('Есть несинхронизированные изменения. Выйти?')) return
      if (navigator.onLine) { try { await api('logout', 'POST', {}) } catch {} }
      localStorage.setItem('calendar-logged-out', '1')
      try { await clearUserData(account.id) } catch {}
      account = null; calendars = []; events = []; loginPage()
    }, 'nav full-button'))
  const status = el('div', { class: 'status-strip ' + (offline ? 'offline' : '') },
    el('span', { class: 'status-light' }), offline ? 'Офлайн · изменения сохраняются локально' : pendingCount ? 'Ожидает синхронизации' : 'Синхронизировано',
    pendingCount ? el('span', { class: 'pending-count' }, pendingCount + ' в очереди') : null)
  const header = el('header', { class: 'topbar' },
    el('div', {}, el('p', { class: 'eyebrow' }, offline ? 'OFFLINE FIRST' : 'PERSONAL CALENDAR'), el('h1', {}, currentPage === 'settings' ? 'Настройки' : 'Мой календарь')),
    el('div', { class: 'topbar-actions' }, status, currentPage === 'calendar' ? button('+ Событие', () => createEventDialog(), 'primary') : null))
  const content = el('main', { class: 'main-content' })
  if (currentPage === 'calendar') {
    const calendarContent = el('section', { class: 'calendar-content' })
    content.append(calendarContent)
    renderCalendarPage(calendarContent)
  } else settingsPage(content)
  const mobileNav = el('nav', { class: 'mobile-nav' },
    button('◷ Календарь', () => { currentPage = 'calendar'; render() }, currentPage === 'calendar' ? 'active' : 'nav'),
    button(offline ? 'Выйти' : '⚙ Настройки', async () => {
      if (!offline) { currentPage = 'settings'; render(); return }
      if (pendingCount && !confirm('Есть несинхронизированные изменения. Выйти и удалить их с этого устройства?')) return
      if (navigator.onLine) { try { await api('logout', 'POST', {}) } catch {} }
      localStorage.setItem('calendar-logged-out', '1')
      try { await clearUserData(account.id) } catch {}
      account = null; events = []; calendars = []; shares = []; conflicts = []
      loginPage()
    }, currentPage === 'settings' ? 'active' : 'nav'))
  root.append(el('div', { class: 'app-shell' }, sidebar, el('div', { class: 'workspace' }, header, content), mobileNav),
    el('div', { id: 'notice', role: 'status', 'aria-live': 'polite', class: 'notice' }))
}
window.addEventListener('online', () => { offline = false; void refresh() })
window.addEventListener('offline', () => { if (account) { offline = true; currentPage = 'calendar'; render(); notify('Офлайн-режим включён', 'warning') } })
window.addEventListener('keydown', event => {
  if (!account || publicMode || document.querySelector('dialog[open]') || event.ctrlKey || event.metaKey || event.altKey || ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName)) return
  if (event.key.toLowerCase() === 'n') { event.preventDefault(); createEventDialog() }
  if (event.key.toLowerCase() === 't') { selectedDate = Temporal.Now.plainDateISO(timeZone()); controls?.setDate(selectedDate) }
})
if ('serviceWorker' in navigator && !publicMode) navigator.serviceWorker.register(appUrl('sw.js')).catch(() => {})
api('config').then(config => {
  publicRegistrationEnabled = config.registrationEnabled === true
  minimumPassword = Number(config.minPassword) || 6
}).catch(() => {}).finally(() => {
  if (publicMode) void refreshPublic()
  else void refresh()
})
