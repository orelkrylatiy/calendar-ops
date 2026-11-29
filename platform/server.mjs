import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes, randomUUID, scryptSync, timingSafeEqual, createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve, extname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const hash = value => createHash('sha256').update(value).digest('hex')
const token = () => randomBytes(32).toString('base64url')
// Human-entered codes use 36 random bits; session and reusable share tokens stay long.
const shortCode = () => randomBytes(5).toString('base64url').slice(0,6)
const subjects = ['unspecified','slovak','italian','german','english','spanish']
const languages = [...subjects.filter(x=>x!=='unspecified'),'slavic']
const labels={slovak:'Словацкий язык',slavic:'Славянские языки',italian:'Итальянский язык',german:'Немецкий язык',english:'Английский язык',spanish:'Испанский язык'}
const tutorLanguages=value=>{if(!Array.isArray(value)||!value.length||value.some(x=>!languages.includes(x)))fail(400,'Выберите языки репетитора');return [...new Set(value)]}
const amount=value=>{if(value===null)return null;if(!Number.isSafeInteger(value)||value<0||value>100000000)fail(400,'Некорректная сумма в копейках');return value}
const financialKeys=['price_cents','payout_cents']
const lessonView=(lesson,account)=>{if(account.role==='admin')return lesson;const copy={...lesson};for(const key of financialKeys)delete copy[key];return copy}
const description=value=>{if(typeof value!=='string'||value.trim().length>2000)fail(400,'Описание: до 2000 символов');return value.trim()}
const subject = value => {if(!subjects.includes(value))fail(400,'Выберите предмет');return value}
const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const passwordHash = password => {
  const salt = randomBytes(16).toString('hex')
  return salt + ':' + scryptSync(password, salt, 64).toString('hex')
}
const validPassword = (password, stored) => {
  const [salt, digest] = stored.split(':')
  return timingSafeEqual(scryptSync(password, salt, 64), Buffer.from(digest, 'hex'))
}
const username = value => {
  const name = typeof value === 'string' ? value.trim().toLowerCase() : ''
  if (!/^[a-z0-9._@+-]{3,80}$/.test(name)) fail(400, 'Логин: 3–80 латинских символов')
  return name
}
const password = (value,min=6) => {
  if (typeof value !== 'string' || value.length < min || value.length > 128) fail(400, 'Пароль: '+min+'–128 символов')
  return value
}
const clean = (value, max = 120) => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, 'Некорректное поле')
  return value.trim()
}
const date = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) fail(400, 'Нужна дата UTC ISO 8601')
  const normalized=new Date(value).toISOString()
  if(normalized!==(value.length===20?value.slice(0,-1)+'.000Z':value))fail(400,'Некорректная дата')
  return normalized
}
const publicUser = ({id, username, name, role, avatar}) => ({id, username, name, role,avatar:avatar||''})
const json = (res, status, value) => {
  res.writeHead(status, {'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'})
  res.end(JSON.stringify(value))
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail(415,'Требуется JSON')
  let size = 0
  const parts = []
  for await (const chunk of req) {
    size += chunk.length
    if (size > 65536) fail(413,'Запрос слишком большой')
    parts.push(chunk)
  }
  try {
    const data = JSON.parse(Buffer.concat(parts).toString('utf8'))
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error()
    return data
  } catch { fail(400,'Некорректный JSON') }
}
const mime = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.woff2':'font/woff2'}

// Half-open UTC ranges: subtract the union of booked intervals from each declared slot.
export function subtractBusy(slots,busy){
  const byTutor=new Map()
  for(const item of busy){if(!byTutor.has(item.tutor_id))byTutor.set(item.tutor_id,[]);byTutor.get(item.tutor_id).push(item)}
  const free=[]
  for(const slot of slots){
    let cursor=slot.start
    const relevant=(byTutor.get(slot.tutor_id)||[]).filter(b=>b.start<slot.end&&b.end>slot.start).sort((a,b)=>a.start.localeCompare(b.start))
    for(const b of relevant){
      if(b.start>cursor)free.push({tutor_id:slot.tutor_id,start:cursor,end:b.start})
      if(b.end>cursor)cursor=b.end
      if(cursor>=slot.end)break
    }
    if(cursor<slot.end)free.push({tutor_id:slot.tutor_id,start:cursor,end:slot.end})
  }
  return free
}
export function createApp({dbPath=process.env.CALENDAR_DB || resolve(here,'data/calendar.sqlite'), adminUser=process.env.CALENDAR_ADMIN_USER, adminPassword=process.env.CALENDAR_ADMIN_PASSWORD, secure=process.env.CALENDAR_SECURE_COOKIE==='1', origin=process.env.CALENDAR_ORIGIN, staticDir=resolve(here,'dist'), telegramBotToken=process.env.TELEGRAM_BOT_TOKEN||'', telegramBotUsername=process.env.TELEGRAM_BOT_USERNAME||'', telegramWebhookSecret=process.env.TELEGRAM_WEBHOOK_SECRET||'', telegramWebhookUrl=process.env.TELEGRAM_WEBHOOK_URL||'', telegramFetch=globalThis.fetch, telegramWorkerEnabled=true, telegramAutoWebhook=true, telegramPollIntervalMs=5000}={}) {
  const botUsername=String(telegramBotUsername).replace(/^@/,'')
  const publicOrigin=String(origin||'').replace(/\/$/,'')
  const webhookUrl=telegramWebhookUrl|| (publicOrigin?publicOrigin+'/api/telegram/webhook':'')
  const telegramConfigured=!!(telegramBotToken&&/^[A-Za-z0-9_]{5,32}$/.test(botUsername)&&/bot$/i.test(botUsername)&&/^[A-Za-z0-9_-]{32,256}$/.test(telegramWebhookSecret)&&webhookUrl.startsWith('https://')&&typeof telegramFetch==='function')
  if(dbPath !== ':memory:') mkdirSync(dirname(resolve(dbPath)),{recursive:true,mode:0o700})
  const db = new DatabaseSync(dbPath)
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
  CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY, username TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('admin','tutor','student')), password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS invites(hash TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('tutor','student')), expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS lessons(id TEXT PRIMARY KEY, title TEXT NOT NULL, tutor_id TEXT NOT NULL REFERENCES users(id), student_id TEXT NOT NULL REFERENCES users(id), start TEXT NOT NULL, end TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('tentative','confirmed','completed','cancelled','no_show')), CHECK(start<end));
  CREATE INDEX IF NOT EXISTS lesson_tutor ON lessons(tutor_id,start,end);
  CREATE INDEX IF NOT EXISTS lesson_student ON lessons(student_id,start,end);
  CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL, lesson_id TEXT NOT NULL, before TEXT, after TEXT, created TEXT NOT NULL);
  `)
  const get = (sql,...args) => db.prepare(sql).get(...args)
  const all = (sql,...args) => db.prepare(sql).all(...args)
  const run = (sql,...args) => db.prepare(sql).run(...args)
  let inTransaction=false
  const tx = fn => {
    if(inTransaction)return fn()
    db.exec('BEGIN IMMEDIATE');inTransaction=true
    try {const value=fn();db.exec('COMMIT');return value}
    catch(e){db.exec('ROLLBACK');throw e}
    finally{inTransaction=false}
  }
  const minPassword=6
  tx(()=>{
    const cols=new Set(all('PRAGMA table_info(users)').map(c=>c.name))
    if(!cols.has('avatar'))db.exec("ALTER TABLE users ADD COLUMN avatar TEXT NOT NULL DEFAULT ''")
    if(!cols.has('archived'))db.exec('ALTER TABLE users ADD COLUMN archived INTEGER NOT NULL DEFAULT 0 CHECK(archived IN (0,1))')
    if(!cols.has('description'))db.exec("ALTER TABLE users ADD COLUMN description TEXT NOT NULL DEFAULT ''")
    if(!cols.has('default_price_cents'))db.exec("ALTER TABLE users ADD COLUMN default_price_cents INTEGER CHECK(default_price_cents IS NULL OR (typeof(default_price_cents)='integer' AND default_price_cents BETWEEN 0 AND 100000000))")
    if(!cols.has('default_payout_cents'))db.exec("ALTER TABLE users ADD COLUMN default_payout_cents INTEGER CHECK(default_payout_cents IS NULL OR (typeof(default_payout_cents)='integer' AND default_payout_cents BETWEEN 0 AND 100000000))")
    if(!cols.has('languages'))db.exec("ALTER TABLE users ADD COLUMN languages TEXT NOT NULL DEFAULT '[]'")
    if(!all('PRAGMA table_info(invites)').some(c=>c.name==='languages'))db.exec("ALTER TABLE invites ADD COLUMN languages TEXT NOT NULL DEFAULT '[]'")
  })
  const withLanguages=u=>({...u,languages:JSON.parse(u.languages||'[]')})
  const accountView=u=>({...publicUser(u),...(u.role==='tutor'?{languages:JSON.parse(u.languages||'[]')}:{})})
  tx(()=>{if(!all('PRAGMA table_info(users)').some(c=>c.name==='guest'))db.exec('ALTER TABLE users ADD COLUMN guest INTEGER NOT NULL DEFAULT 0 CHECK(guest IN (0,1))')})
  tx(()=>{if(!all('PRAGMA table_info(users)').some(c=>c.name==='subject'))db.exec("ALTER TABLE users ADD COLUMN subject TEXT NOT NULL DEFAULT 'unspecified' CHECK(subject IN ('unspecified','slovak','italian','german','english','spanish'))")})
  db.exec(`CREATE TABLE IF NOT EXISTS student_access(hash TEXT PRIMARY KEY,student_id TEXT NOT NULL REFERENCES users(id),kind TEXT NOT NULL CHECK(kind IN ('claim','share')),expires INTEGER NOT NULL,UNIQUE(student_id,kind));`)
  const freshCode=()=>{
    for(let i=0;i<20;i++){const code=shortCode(), key=hash(code);if(!get('SELECT 1 FROM invites WHERE hash=?',key)&&!get('SELECT 1 FROM student_access WHERE hash=?',key))return code}
    fail(503,'Не удалось создать код, попробуйте ещё раз')
  }
  // Upgrade databases created by the original MVP without losing lesson IDs or audit history.
  if (!get("SELECT sql FROM sqlite_master WHERE type='table' AND name='lessons'").sql.includes("'tentative'")) {
    tx(()=>{
      db.exec(`CREATE TABLE lessons_v2(id TEXT PRIMARY KEY, title TEXT NOT NULL, tutor_id TEXT NOT NULL REFERENCES users(id), student_id TEXT NOT NULL REFERENCES users(id), start TEXT NOT NULL, end TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('tentative','confirmed','completed','cancelled','no_show')), CHECK(start<end));
        INSERT INTO lessons_v2 SELECT id,title,tutor_id,student_id,start,end,CASE WHEN status='scheduled' THEN 'confirmed' ELSE status END FROM lessons;
        DROP TABLE lessons;
        ALTER TABLE lessons_v2 RENAME TO lessons;
        CREATE INDEX lesson_tutor ON lessons(tutor_id,start,end);
        CREATE INDEX lesson_student ON lessons(student_id,start,end);`)
    })
  }
  tx(()=>{
    const columns=new Set(all('PRAGMA table_info(lessons)').map(c=>c.name))
    if(!columns.has('lesson_type')) db.exec("ALTER TABLE lessons ADD COLUMN lesson_type TEXT NOT NULL DEFAULT 'regular' CHECK(lesson_type IN ('regular','trial'))")
    if(!columns.has('payment_status')) db.exec("ALTER TABLE lessons ADD COLUMN payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK(payment_status IN ('unpaid','paid'))")
    if(!columns.has('color'))db.exec("ALTER TABLE lessons ADD COLUMN color TEXT NOT NULL DEFAULT 'auto' CHECK(color IN ('auto','blue','green','amber','rose','violet','teal'))")
    if(!columns.has('series_id'))db.exec('ALTER TABLE lessons ADD COLUMN series_id TEXT')
    if(!columns.has('revision'))db.exec('ALTER TABLE lessons ADD COLUMN revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1)')
    if(!columns.has('price_cents'))db.exec('ALTER TABLE lessons ADD COLUMN price_cents INTEGER CHECK(price_cents IS NULL OR (typeof(price_cents)=\'integer\' AND price_cents BETWEEN 0 AND 100000000))')
    if(!columns.has('payout_cents'))db.exec("ALTER TABLE lessons ADD COLUMN payout_cents INTEGER CHECK(payout_cents IS NULL OR (typeof(payout_cents)='integer' AND payout_cents BETWEEN 0 AND 100000000))")
    if(!columns.has('lesson_subject')){
      db.exec("ALTER TABLE lessons ADD COLUMN lesson_subject TEXT NOT NULL DEFAULT 'unspecified'")
      db.exec("UPDATE lessons SET lesson_subject=COALESCE((SELECT subject FROM users WHERE id=lessons.student_id),'unspecified')")
    }
    if(!columns.has('receipt_received')) db.exec('ALTER TABLE lessons ADD COLUMN receipt_received INTEGER NOT NULL DEFAULT 0 CHECK(receipt_received IN (0,1))')
    if(!columns.has('reminder_minutes')) db.exec('ALTER TABLE lessons ADD COLUMN reminder_minutes INTEGER CHECK(reminder_minutes IS NULL OR reminder_minutes IN (5,10,15,30,60,1440))')
  })
  db.exec(`CREATE TRIGGER IF NOT EXISTS lesson_amount_insert BEFORE INSERT ON lessons WHEN (NEW.price_cents IS NOT NULL AND (typeof(NEW.price_cents)!='integer' OR NEW.price_cents NOT BETWEEN 0 AND 100000000)) OR (NEW.payout_cents IS NOT NULL AND (typeof(NEW.payout_cents)!='integer' OR NEW.payout_cents NOT BETWEEN 0 AND 100000000)) BEGIN SELECT RAISE(ABORT,'invalid lesson amount'); END;
    CREATE TRIGGER IF NOT EXISTS lesson_amount_update BEFORE UPDATE OF price_cents,payout_cents ON lessons WHEN (NEW.price_cents IS NOT NULL AND (typeof(NEW.price_cents)!='integer' OR NEW.price_cents NOT BETWEEN 0 AND 100000000)) OR (NEW.payout_cents IS NOT NULL AND (typeof(NEW.payout_cents)!='integer' OR NEW.payout_cents NOT BETWEEN 0 AND 100000000)) BEGIN SELECT RAISE(ABORT,'invalid lesson amount'); END;`)
  db.exec(`CREATE TABLE IF NOT EXISTS availability(id TEXT PRIMARY KEY,tutor_id TEXT NOT NULL REFERENCES users(id),start TEXT NOT NULL,end TEXT NOT NULL,CHECK(start<end));
    CREATE INDEX IF NOT EXISTS availability_tutor ON availability(tutor_id,start,end);`)
  tx(()=>{const cols=new Set(all('PRAGMA table_info(availability)').map(c=>c.name));if(!cols.has('series_id'))db.exec('ALTER TABLE availability ADD COLUMN series_id TEXT');if(!cols.has('kind'))db.exec("ALTER TABLE availability ADD COLUMN kind TEXT NOT NULL DEFAULT 'open' CHECK(kind IN ('open','blocked'))")})
  db.exec('CREATE INDEX IF NOT EXISTS lesson_series ON lessons(series_id,start); CREATE INDEX IF NOT EXISTS availability_series ON availability(series_id,start)')
  db.exec(`CREATE TABLE IF NOT EXISTS tutor_students(tutor_id TEXT NOT NULL REFERENCES users(id), student_id TEXT NOT NULL REFERENCES users(id), PRIMARY KEY(tutor_id,student_id));
    INSERT OR IGNORE INTO tutor_students SELECT DISTINCT tutor_id,student_id FROM lessons;
    CREATE TABLE IF NOT EXISTS telegram_links(user_id TEXT PRIMARY KEY REFERENCES users(id),chat_id TEXT NOT NULL UNIQUE,username TEXT NOT NULL DEFAULT '',timezone TEXT NOT NULL DEFAULT 'UTC',connected_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS telegram_link_tokens(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id),expires INTEGER NOT NULL,used INTEGER NOT NULL DEFAULT 0 CHECK(used IN (0,1)),timezone TEXT NOT NULL DEFAULT 'UTC');
    CREATE INDEX IF NOT EXISTS telegram_link_user ON telegram_link_tokens(user_id,expires);
    CREATE TABLE IF NOT EXISTS telegram_outbox(id TEXT PRIMARY KEY,dedupe_key TEXT NOT NULL UNIQUE,user_id TEXT NOT NULL REFERENCES users(id),lesson_id TEXT REFERENCES lessons(id),lesson_signature TEXT,kind TEXT NOT NULL CHECK(kind IN ('created','updated','cancelled','reminder')),message TEXT NOT NULL,scheduled_at TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','cancelled')),attempts INTEGER NOT NULL DEFAULT 0,next_attempt TEXT NOT NULL,lease_until TEXT,sent_at TEXT,last_error TEXT,created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS telegram_outbox_due ON telegram_outbox(status,next_attempt,scheduled_at);
    CREATE INDEX IF NOT EXISTS telegram_outbox_user ON telegram_outbox(user_id,status);
    CREATE TABLE IF NOT EXISTS telegram_updates(update_id INTEGER PRIMARY KEY,received_at TEXT NOT NULL);`)
  tx(()=>{if(!all('PRAGMA table_info(telegram_link_tokens)').some(c=>c.name==='timezone'))db.exec("ALTER TABLE telegram_link_tokens ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'")})
  if (!get("SELECT id FROM users WHERE role='admin' LIMIT 1")) {
    if (!adminUser || !adminPassword) {db.close();throw new Error('Set CALENDAR_ADMIN_USER and CALENDAR_ADMIN_PASSWORD (6+ characters) for first start')}
    run('INSERT INTO users(id,username,name,role,password) VALUES(?,?,?,?,?)',randomUUID(),username(adminUser),'Администратор','admin',passwordHash(password(adminPassword,minPassword)))
  }
  const cookie = (value, age) => 'calendar_session='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+age+(secure?'; Secure':'')
  const sessionToken = req => (req.headers.cookie||'').match(/(?:^|;\s*)calendar_session=([A-Za-z0-9_-]+)/)?.[1]
  function user(req) {
    const raw = sessionToken(req)
    const account = raw && get('SELECT u.* FROM users u JOIN sessions s ON s.user_id=u.id WHERE s.hash=? AND s.expires>? AND u.archived=0',hash(raw),Date.now())
    if(!account) fail(401,'Войдите в аккаунт')
    return accountView(account)
  }
  function admin(account) {if(account.role!=='admin') fail(403,'Недостаточно прав')}
  function login(req,res,account) {
    const raw=token(), old=sessionToken(req)
    if(old) run('DELETE FROM sessions WHERE hash=?',hash(old))
    run('DELETE FROM sessions WHERE expires<=?',Date.now())
    run('INSERT INTO sessions VALUES(?,?,?)',hash(raw),account.id,Date.now()+86400000)
    res.setHeader('Set-Cookie',cookie(raw,86400))
    return json(res,200,{user:accountView(account)})
  }
  const attempts = new Map()
  function limit(req) {
    const now=Date.now(), ip=req.socket.remoteAddress
    if(attempts.size>2000) for(const [key,val] of attempts) if(val.until<now) attempts.delete(key)
    const old=attempts.get(ip)
    if(old && old.until>now) {if(++old.count>20) fail(429,'Попробуйте позже')}
    else {if(attempts.size>5000) fail(429,'Попробуйте позже');attempts.set(ip,{count:1,until:now+60000})}
  }
  const dummyHash=passwordHash(token())
  const selectLessons='SELECT l.*, t.name AS tutor_name, s.name AS student_name, l.lesson_subject AS subject FROM lessons l JOIN users t ON t.id=l.tutor_id JOIN users s ON s.id=l.student_id'
  const reminderChoices=[5,10,15,30,60,1440]
  const validTimezone=value=>{if(typeof value!=='string'||!value||value.length>100)fail(400,'Некорректный часовой пояс');try{new Intl.DateTimeFormat('ru-RU',{timeZone:value});return value}catch{fail(400,'Некорректный часовой пояс')}}
  const reminderSignature=lesson=>hash([lesson.id,lesson.title,lesson.lesson_subject,lesson.lesson_type,lesson.start,lesson.end,lesson.tutor_id,lesson.student_id,lesson.status,lesson.reminder_minutes??''].join('|'))
  const telegramDate=(value,zone)=>new Intl.DateTimeFormat('ru-RU',{weekday:'short',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',timeZone:zone}).format(new Date(value))
  const fullLesson=lesson=>({...lesson,tutor_name:get('SELECT name FROM users WHERE id=?',lesson.tutor_id)?.name||'Репетитор',student_name:get('SELECT name FROM users WHERE id=?',lesson.student_id)?.name||'Ученик'})
  function enqueueTelegram({userId,lessonId=null,signature=null,kind,message,scheduledAt=Date.now(),dedupeKey}){
    const at=new Date(scheduledAt).toISOString(),created=new Date().toISOString()
    run("INSERT OR IGNORE INTO telegram_outbox(id,dedupe_key,user_id,lesson_id,lesson_signature,kind,message,scheduled_at,status,attempts,next_attempt,created_at) VALUES(?,?,?,?,?,?,?,?,'pending',0,?,?)",randomUUID(),dedupeKey,userId,lessonId,signature,kind,message,at,at,created)
  }
  function telegramLessonMessage(lesson,userId,kind,zone){
    const heading={created:'Новое занятие',updated:'Занятие изменено',cancelled:'Занятие отменено',reminder:'Напоминание о занятии'}[kind]
    const counterpart=userId===lesson.tutor_id?'Ученик: '+lesson.student_name:'Репетитор: '+lesson.tutor_name
    const status=lesson.status==='cancelled'?'Отменено':lesson.status==='tentative'?'Предварительно':lesson.status==='completed'?'Завершено':lesson.status==='no_show'?'Не состоялось':'Подтверждено'
    const lines=[heading,lesson.title,telegramDate(lesson.start,zone)+' — '+telegramDate(lesson.end,zone),counterpart,'Статус: '+status]
    if(kind==='reminder')lines.splice(2,0,'Начало через '+lesson.reminder_minutes+' мин.')
    return lines.join('\n')
  }
  function queueLessonMessage(lesson,userId,kind){
    const link=get('SELECT timezone,connected_at FROM telegram_links WHERE user_id=?',userId)
    if(!link)return
    const full=fullLesson(lesson);if(kind==='cancelled')full.status='cancelled';const message=telegramLessonMessage(full,userId,kind,link.timezone||'UTC')
    enqueueTelegram({userId,lessonId:lesson.id,kind,message,dedupeKey:lesson.id+':'+kind+':'+lesson.revision+':'+userId})
  }
  function queueSeriesCreated(seriesId){
    const lessons=all(selectLessons+' WHERE l.series_id=? ORDER BY l.start',seriesId)
    if(!lessons.length)return
    const first=lessons[0],last=lessons[lessons.length-1]
    for(const userId of [...new Set([first.tutor_id,first.student_id])]){
      const link=get('SELECT timezone FROM telegram_links WHERE user_id=?',userId);if(!link)continue
      const counterpart=userId===first.tutor_id?'Ученик: '+first.student_name:'Репетитор: '+first.tutor_name
      const message=['Создана серия занятий',first.title,'Занятий: '+lessons.length,'Первое: '+telegramDate(first.start,link.timezone||'UTC'),'Последнее: '+telegramDate(last.start,link.timezone||'UTC'),counterpart].join('\n')
      enqueueTelegram({userId,lessonId:first.id,kind:'created',message,dedupeKey:'series:'+seriesId+':created:'+userId})
    }
  }
  function queueSeriesCancelled(lessons){
    if(!lessons.length)return
    const recipients=new Map()
    for(const lesson of lessons)for(const userId of new Set([lesson.tutor_id,lesson.student_id])){
      if(!recipients.has(userId))recipients.set(userId,[])
      recipients.get(userId).push(lesson)
    }
    for(const [userId,items] of recipients){
      const link=get('SELECT timezone FROM telegram_links WHERE user_id=?',userId);if(!link)continue
      const first=items[0],last=items.at(-1)
      const counterpart=userId===first.tutor_id?'Ученик: '+first.student_name:'Репетитор: '+first.tutor_name
      const message=['Серия занятий отменена',first.title,'Отменено занятий: '+items.length,'Первое: '+telegramDate(first.start,link.timezone||'UTC'),'Последнее: '+telegramDate(last.start,link.timezone||'UTC'),counterpart].join('\\n')
      enqueueTelegram({userId,lessonId:first.id,kind:'cancelled',message,dedupeKey:'series:'+first.series_id+':cancelled:'+first.start+':'+userId})
    }
  }
  function queueReminder(lesson,userId,link){
    if(lesson.reminder_minutes==null||lesson.status==='cancelled'||lesson.status==='no_show')return
    const start=Date.parse(lesson.start);if(!Number.isFinite(start)||start<=Date.now())return
    const signature=reminderSignature(lesson),scheduledAt=Math.max(Date.now(),start-lesson.reminder_minutes*60000)
    const full=fullLesson(lesson),message=telegramLessonMessage(full,userId,'reminder',link.timezone||'UTC')
    enqueueTelegram({userId,lessonId:lesson.id,signature,kind:'reminder',message,scheduledAt,dedupeKey:lesson.id+':reminder:'+signature+':'+userId+':'+link.connected_at})
  }
  function scheduleUserReminders(userId){
    const link=get('SELECT timezone,connected_at FROM telegram_links WHERE user_id=?',userId);if(!link)return
    const rows=all(selectLessons+" WHERE (l.tutor_id=? OR l.student_id=?) AND l.status NOT IN ('cancelled','no_show') AND l.reminder_minutes IS NOT NULL AND l.start>? ORDER BY l.start",userId,userId,new Date().toISOString())
    for(const lesson of rows)queueReminder(lesson,userId,link)
  }
  function notifyLessonChange(previous,lesson,skipEventNotification=false){
    const oldUsers=previous?[...new Set([previous.tutor_id,previous.student_id])]:[],newUsers=[...new Set([lesson.tutor_id,lesson.student_id])]
    const oldSignature=previous?reminderSignature(previous):null,newSignature=reminderSignature(lesson)
    if(previous&&oldSignature!==newSignature)run("UPDATE telegram_outbox SET status='cancelled' WHERE lesson_id=? AND kind='reminder' AND status IN ('pending','sending')",lesson.id)
    if(lesson.status==='cancelled'){
      run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE lesson_id=? AND kind IN ('created','updated','reminder') AND status IN ('pending','sending')",lesson.id)
      if(!skipEventNotification)for(const userId of oldUsers)queueLessonMessage(previous,userId,'cancelled')
      return
    }
    const fields=['title','start','end','tutor_id','student_id','status','lesson_type','lesson_subject','reminder_minutes']
    const eventChanged=!previous||fields.some(key=>(previous[key]??null)!==(lesson[key]??null))
    if(eventChanged&&!skipEventNotification){
      run("UPDATE telegram_outbox SET status='cancelled' WHERE lesson_id=? AND kind IN ('created','updated') AND status IN ('pending','sending')",lesson.id)
      if(!previous){for(const userId of newUsers)queueLessonMessage(lesson,userId,'created')}
      else{
        const oldSet=new Set(oldUsers),newSet=new Set(newUsers)
        for(const userId of oldUsers)if(!newSet.has(userId))queueLessonMessage(previous,userId,'cancelled')
        for(const userId of newUsers)queueLessonMessage(lesson,userId,oldSet.has(userId)?'updated':'created')
      }
    }
    if(!previous||oldSignature!==newSignature){
      for(const userId of newUsers){const link=get('SELECT timezone,connected_at FROM telegram_links WHERE user_id=?',userId);if(link)queueReminder(lesson,userId,link)}
    }
  }
  async function telegramCall(method,payload){
    if(!telegramConfigured)throw new Error('Telegram не настроен')
    const response=await telegramFetch('https://api.telegram.org/bot'+telegramBotToken+'/'+method,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload),signal:AbortSignal.timeout(10000)})
    const result=await response.json().catch(()=>null)
    if(!response.ok||!result?.ok)throw Object.assign(new Error(result?.description||'Ошибка Telegram API'),{status:result?.error_code||response.status,retryAfter:result?.parameters?.retry_after})
    return result.result
  }
  function processTelegramUpdate(update){
    const updateId=update?.update_id
    if(!Number.isSafeInteger(updateId)||updateId<0)return null
    const message=update.message,chatId=String(message?.chat?.id??'')
    return tx(()=>{
      run('DELETE FROM telegram_updates WHERE received_at<?',new Date(Date.now()-7*86400000).toISOString())
      const inserted=run('INSERT OR IGNORE INTO telegram_updates(update_id,received_at) VALUES(?,?)',updateId,new Date().toISOString())
      if(!inserted.changes)return null
      if(!message||!chatId||! /^-?\d{1,20}$/.test(chatId)||!Number.isSafeInteger(Number(chatId))||message.from?.is_bot)return null
      if(message.chat.type!=='private')return {chatId,text:'Для подключения откройте личный чат с ботом и повторите команду.'}
      const command=String(message.text||'').trim(),start=command.match(/^\/start(?:@[A-Za-z0-9_]+)?(?:\s+([A-Za-z0-9_-]{20,64}))?$/i)
      if(start){
        const payload=start[1]
        if(!payload)return {chatId,text:'Чтобы подключить уведомления, создайте ссылку в разделе «Мой профиль» календаря и откройте её в Telegram.'}
        const pending=get('SELECT user_id,timezone FROM telegram_link_tokens WHERE hash=? AND used=0 AND expires>?',hash(payload),Date.now())
        if(!pending)return {chatId,text:'Ссылка недействительна или устарела. Создайте новую ссылку в профиле календаря.'}
        const bound=get('SELECT user_id FROM telegram_links WHERE chat_id=?',chatId)
        if(bound&&bound.user_id!==pending.user_id)return {chatId,text:'Этот Telegram уже подключён к другому аккаунту календаря.'}
        const owner=get('SELECT name FROM users WHERE id=? AND archived=0',pending.user_id)
        if(!owner)return {chatId,text:'Аккаунт календаря больше недоступен. Создайте новую ссылку.'}
        const claimed=run('UPDATE telegram_link_tokens SET used=1 WHERE hash=? AND used=0 AND expires>?',hash(payload),Date.now())
        if(!claimed.changes)return {chatId,text:'Ссылка уже использована. Создайте новую ссылку в профиле календаря.'}
        const connectedAt=new Date().toISOString(),username=typeof message.from?.username==='string'?message.from.username.slice(0,64):''
        run('DELETE FROM telegram_links WHERE user_id=?',pending.user_id)
        run("UPDATE telegram_outbox SET status='cancelled' WHERE user_id=? AND status IN ('pending','sending')",pending.user_id)
        run('INSERT INTO telegram_links(user_id,chat_id,username,timezone,connected_at) VALUES(?,?,?,?,?)',pending.user_id,chatId,username,pending.timezone||'UTC',connectedAt)
        scheduleUserReminders(pending.user_id)
        return {chatId,text:'Готово, '+owner.name+'! Telegram подключён. Теперь сюда будут приходить уведомления о занятиях и выбранные напоминания. Отключить их можно в профиле календаря или командой /stop.'}
      }
      if(/^\/(?:stop|unlink)(?:@[A-Za-z0-9_]+)?$/i.test(command)){
        const link=get('SELECT user_id FROM telegram_links WHERE chat_id=?',chatId)
        if(!link)return {chatId,text:'Этот Telegram не подключён к календарю.'}
        run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE user_id=? AND status IN ('pending','sending')",link.user_id)
        run('DELETE FROM telegram_links WHERE user_id=?',link.user_id)
        run('DELETE FROM telegram_link_tokens WHERE user_id=?',link.user_id)
        return {chatId,text:'Уведомления отключены. Чтобы подключить их снова, создайте новую ссылку в профиле календаря.'}
      }
      if(/^\/help(?:@[A-Za-z0-9_]+)?$/i.test(command))return {chatId,text:'Я отправляю уведомления о создании, переносе и отмене занятий, а также напоминания перед началом. Подключение и настройка напоминаний доступны в профиле календаря. Для отключения отправьте /stop.'}
      return null
    })
  }
  let telegramDraining=false,closeRequested=false,databaseClosed=false,telegramTimer=null
  const closeDatabase=()=>{if(!databaseClosed){databaseClosed=true;db.close()}}
  async function drainTelegramOutbox(){
    if(!telegramConfigured||telegramDraining)return 0
    telegramDraining=true
    try{
      const now=new Date().toISOString(),lease=new Date(Date.now()+60000).toISOString()
      const jobs=tx(()=>{
        const due=all("SELECT o.*,l.chat_id,l.timezone FROM telegram_outbox o LEFT JOIN telegram_links l ON l.user_id=o.user_id WHERE (o.status='pending' AND o.next_attempt<=?) OR (o.status='sending' AND o.lease_until<=?) ORDER BY o.scheduled_at LIMIT 25",now,now),claimed=[]
        for(const row of due){
          if(!row.chat_id){run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE id=?",row.id);continue}
          const result=run("UPDATE telegram_outbox SET status='sending',attempts=attempts+1,lease_until=? WHERE id=? AND ((status='pending' AND next_attempt<=?) OR (status='sending' AND lease_until<=?))",lease,row.id,now,now)
          if(result.changes)claimed.push({...row,attempts:row.attempts+1})
        }
        run("DELETE FROM telegram_outbox WHERE status IN ('sent','failed','cancelled') AND created_at<?",new Date(Date.now()-90*86400000).toISOString())
        run('DELETE FROM telegram_link_tokens WHERE expires<?',Date.now())
        return claimed
      })
      let sent=0
      for(const job of jobs){
        const link=get('SELECT chat_id FROM telegram_links WHERE user_id=?',job.user_id)
        if(!link||link.chat_id!==job.chat_id){run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE id=?",job.id);continue}
        let reminderLesson=null
        if(job.kind==='reminder'){
          const lesson=get('SELECT * FROM lessons WHERE id=?',job.lesson_id)
          if(!lesson||lesson.status==='cancelled'||lesson.status==='no_show'||reminderSignature(lesson)!==job.lesson_signature){run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE id=?",job.id);continue}
          reminderLesson=lesson
        }
        try{
          let message=job.message
          if(reminderLesson){
            message=telegramLessonMessage(fullLesson(reminderLesson),job.user_id,'reminder',job.timezone||'UTC')
            const remaining=Math.max(0,Math.ceil((Date.parse(reminderLesson.start)-Date.now())/60000))
            message=message.replace(/Начало через \d+ мин\./,'Начало через '+remaining+' мин.')
          }
          await telegramCall('sendMessage',{chat_id:Number(job.chat_id),text:message,disable_web_page_preview:true})
          run("UPDATE telegram_outbox SET status='sent',sent_at=?,lease_until=NULL,last_error=NULL WHERE id=? AND status='sending'",new Date().toISOString(),job.id);sent++
        }catch(error){
          const retryable=!error.status||error.status===429||error.status>=500,attempt=job.attempts,delays=[15000,60000,300000,900000,3600000]
          const retry=retryable&&attempt<5,delay=Math.max(delays[Math.min(attempt-1,delays.length-1)],Number(error.retryAfter||0)*1000)
          run("UPDATE telegram_outbox SET status=?,next_attempt=?,lease_until=NULL,last_error=? WHERE id=? AND status='sending'",retry?'pending':'failed',new Date(Date.now()+(retry?delay:0)).toISOString(),String(error.message||'Telegram delivery failed').slice(0,500),job.id)
        }
      }
      return sent
    }finally{telegramDraining=false;if(closeRequested)closeDatabase()}
  }
  function saveLesson(account,data,id,seriesId=null,skipEventNotification=false) {
    if(!['admin','tutor'].includes(account.role)) fail(403,'Недостаточно прав')
    return tx(()=>{
      const previous=id?get('SELECT * FROM lessons WHERE id=?',id):null
      if(id&&(!previous||(account.role==='tutor'&&previous.tutor_id!==account.id))) fail(404,'Занятие не найдено')
      if(Object.hasOwn(data,'revision')&&(!Number.isSafeInteger(data.revision)||data.revision!==previous?.revision))fail(409,'Занятие уже изменено. Обновите календарь и повторите действие')
      if(previous?.status==='cancelled'){
        if(data.status==='cancelled')return lessonView(previous,account)
        fail(409,'Занятие удалено из расписания')
      }
      const input={...previous,...data}
      const tutor=clean(input.tutor_id ?? (account.role==='tutor'?account.id:undefined)), student=clean(input.student_id)
      if(account.role==='tutor'&&(tutor!==account.id||!get('SELECT 1 FROM tutor_students WHERE tutor_id=? AND student_id=?',account.id,student))) fail(403,'Ученик не закреплён за вами')
      const studentSubject=get('SELECT subject FROM users WHERE id=?',student)?.subject
      const changedStudent=!!previous&&student!==previous.student_id
      if(changedStudent&&(previous.payment_status==='paid'||previous.receipt_received===1||data.payment_status==='paid'||data.receipt_received===1))fail(409,'Сначала сбросьте оплату и отметку чека у прежнего ученика')
      const derive=account.role==='tutor'&&(!previous||changedStudent)&&studentSubject&&studentSubject!=='unspecified'
      if(account.role==='tutor'&&previous&&!changedStudent&&studentSubject&&studentSubject!=='unspecified'&&data.subject!==undefined&&data.subject!==previous.lesson_subject)fail(400,'Предмет занятия уже зафиксирован')
      if(derive&&data.subject!==undefined&&data.subject!==studentSubject)fail(400,'Предмет определяется карточкой ученика')
      const lessonSubject=derive?studentSubject:(data.subject??(changedStudent&&studentSubject&&studentSubject!=='unspecified'?studentSubject:previous?.lesson_subject)??(studentSubject==='unspecified'?undefined:studentSubject))
      if(!previous||changedStudent||data.subject!==undefined||tutor!==previous.tutor_id){
        if(!languages.includes(lessonSubject)||!JSON.parse(get("SELECT languages FROM users WHERE id=? AND role='tutor' AND archived=0",tutor)?.languages||'[]').includes(lessonSubject))fail(400,'Этот язык не назначен репетитору')
      }
      const title=previous&&!changedStudent&&data.subject===undefined?previous.title:labels[lessonSubject]
      if(account.role!=='admin'&&financialKeys.some(key=>Object.hasOwn(data,key)))fail(403,'Тарифы изменяет только администратор')
      const defaults=get('SELECT default_price_cents,default_payout_cents FROM users WHERE id=?',tutor)
      const price=amount(Object.hasOwn(data,'price_cents')?data.price_cents:previous?previous.price_cents:defaults?.default_price_cents??null)
      const payout=amount(Object.hasOwn(data,'payout_cents')?data.payout_cents:previous?previous.payout_cents:defaults?.default_payout_cents??null)
      const color=input.color??'auto'
      if(!['auto','blue','green','amber','rose','violet','teal'].includes(color))fail(400,'Некорректный цвет')
      const reminderMinutes=Object.hasOwn(data,'reminder_minutes')?data.reminder_minutes:previous?previous.reminder_minutes:15
      if(reminderMinutes!==null&&(!Number.isSafeInteger(reminderMinutes)||!reminderChoices.includes(reminderMinutes)))fail(400,'Некорректное напоминание')
      const type=input.lesson_type ?? 'regular', payment=input.payment_status ?? 'unpaid', receipt=input.receipt_received ?? 0
      if(!['regular','trial'].includes(type)) fail(400,'Некорректный тип занятия')
      if(!['paid','unpaid'].includes(payment)||![0,1].includes(receipt)) fail(400,'Некорректная отметка оплаты')
      if(previous&&previous.student_id!==student&&(previous.payment_status==='paid'||previous.receipt_received===1||payment==='paid'||receipt===1)) fail(409,'Сначала сбросьте оплату и отметку чека у прежнего ученика')
      const start=date(input.start), status=input.status ?? 'confirmed'
      if(status==='cancelled'&&(!previous||previous.payment_status==='paid'||previous.receipt_received===1||payment==='paid'||receipt===1))fail(409,'Перед удалением администратор должен отдельно снять отметки оплаты и чека после урегулирования платежа')
      if(account.role==='tutor'&&previous&&((previous.payment_status==='paid'&&payment!=='paid')||(previous.receipt_received===1&&receipt!==1)))fail(403,'Снять отметку оплаты или чека может только администратор')
      const end=date(input.end ?? (!previous?new Date(Date.parse(start)+60*60000).toISOString():undefined))
      if(start>=end || Date.parse(end)-Date.parse(start)>86400000) fail(400,'Проверьте длительность')
      if(!['tentative','confirmed','cancelled'].includes(status)&&status!==previous?.status) fail(400,'Некорректный статус')
      if(get('SELECT role FROM users WHERE id=? AND archived=0',tutor)?.role!=='tutor'||get('SELECT role FROM users WHERE id=? AND archived=0',student)?.role!=='student') fail(400,'Выберите преподавателя и ученика')
      if(status!=='cancelled'&&get("SELECT id FROM lessons WHERE status NOT IN ('cancelled','no_show') AND id!=? AND (tutor_id=? OR student_id=?) AND start<? AND end>?",id||'',tutor,student,end,start)) fail(409,'В это время преподаватель или ученик уже занят')
      const lessonId=id||randomUUID()
      if(id) run('UPDATE lessons SET title=?,tutor_id=?,student_id=?,start=?,end=?,status=?,lesson_type=?,payment_status=?,receipt_received=?,lesson_subject=?,price_cents=?,payout_cents=?,color=?,reminder_minutes=?,revision=revision+1 WHERE id=?',title,tutor,student,start,end,status,type,payment,receipt,lessonSubject,price,payout,color,reminderMinutes,id)
      else run('INSERT INTO lessons(id,title,tutor_id,student_id,start,end,status,lesson_type,payment_status,receipt_received,lesson_subject,price_cents,payout_cents,series_id,color,reminder_minutes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',lessonId,title,tutor,student,start,end,status,type,payment,receipt,lessonSubject,price,payout,seriesId,color,reminderMinutes)
      if(account.role==='admin') run('INSERT OR IGNORE INTO tutor_students VALUES(?,?)',tutor,student)
      const lesson=get('SELECT * FROM lessons WHERE id=?',lessonId)
      run('INSERT INTO audit(actor,action,lesson_id,before,after,created) VALUES(?,?,?,?,?,?)',account.id,id?(status==='cancelled'?'deleted':'updated'):'created',lessonId,previous?JSON.stringify(previous):null,JSON.stringify(lesson),new Date().toISOString())
      notifyLessonChange(previous,lesson,skipEventNotification)
      return lessonView(lesson,account)
    })
  }
  // Finite, explicitly dated weekly occurrences: one transaction, including conflicts.
  function occurrences(data){
    const repeats=data.repeats??[]
    if(!Array.isArray(repeats)||repeats.length>51)fail(400,'Не более 52 еженедельных записей')
    const firstStart=date(data.start),firstEnd=date(data.end??new Date(Date.parse(firstStart)+3600000).toISOString())
    const rows=[{start:firstStart,end:firstEnd}]
    for(const entry of repeats){
      if(!entry||typeof entry!=='object')fail(400,'Некорректное повторение')
      const start=date(entry.start),end=date(entry.end),delta=Date.parse(start)-Date.parse(rows.at(-1).start)
      if(Math.abs(delta-7*86400000)>2*3600000||Math.abs((Date.parse(end)-Date.parse(start))-(Date.parse(firstEnd)-Date.parse(firstStart)))>2*3600000)fail(400,'Повторение должно быть еженедельным')
      rows.push({start,end})
    }
    return rows
  }
  async function handle(req,res) {
    const url=new URL(req.url,'http://localhost'), path=url.pathname
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'self'")
    if(!path.startsWith('/api/')) {
      if(!['GET','HEAD'].includes(req.method)) fail(405,'Метод недоступен')
      const root=resolve(staticDir)
      const file=resolve(root,'.'+(path==='/'||path==='/embed'||path==='/calendar'||path==='/schedule'?'/index.html':decodeURIComponent(path)))
      if(!file.startsWith(root+sep)) fail(404,'Не найдено')
      try {
        if(!statSync(file).isFile()) fail(404,'Не найдено')
        res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':path.startsWith('/assets/')?'public,max-age=31536000,immutable':'no-cache'})
        return res.end(req.method==='HEAD'?undefined:readFileSync(file))
      } catch(e) {if(e.status) throw e;fail(404,'Сначала соберите приложение: npm run build')}
    }
    const method=req.method
    if(method==='POST'&&path==='/api/telegram/webhook'){
      if(!telegramConfigured)fail(503,'Telegram webhook не настроен')
      const supplied=String(req.headers['x-telegram-bot-api-secret-token']||''),expected=Buffer.from(telegramWebhookSecret),received=Buffer.from(supplied)
      if(expected.length!==received.length||!timingSafeEqual(expected,received))fail(403,'Недействительный Telegram webhook')
      const reply=processTelegramUpdate(await body(req))
      if(reply)try{await telegramCall('sendMessage',{chat_id:Number(reply.chatId),text:reply.text,disable_web_page_preview:true})}catch(error){console.error('Telegram webhook reply failed:',error.message)}
      return json(res,200,{ok:true})
    }
    if(!['GET','HEAD'].includes(method)) {
      const expected=origin||(secure?'https://':'http://')+req.headers.host
      if(req.headers['x-calendar-client']!=='1'||req.headers.origin!==expected) fail(403,'Недопустимый источник запроса')
    }
    if(method==='GET'&&path==='/api/v1/config')return json(res,200,{minPassword})
    if(method==='POST'&&path==='/api/v1/shared-schedule'){
      limit(req);const input=await body(req)
      const grant=get("SELECT student_id FROM student_access WHERE hash=? AND kind='share' AND expires>?",hash(clean(input.code,100)),Date.now())
      if(!grant)fail(404,'Ссылка недействительна или истекла')
      const student=get('SELECT id,name FROM users WHERE id=?',grant.student_id)
      const lessons=all(selectLessons+' WHERE l.student_id=? ORDER BY l.start',student.id).map(({id,title,start,end,status,lesson_type,tutor_name,student_name,subject,color})=>({id,title,start,end,status,lesson_type,tutor_name,student_name,subject,color}))
      return json(res,200,{student,lessons})
    }
    if(method==='POST'&&path==='/api/v1/login'){
      limit(req);const input=await body(req)
      const account=get('SELECT * FROM users WHERE username=? AND guest=0 AND archived=0',username(input.username))
      const ok=validPassword(password(input.password),account?.password||dummyHash)
      if(!account||!ok) fail(401,'Неверный логин или пароль')
      return login(req,res,account)
    }
    if(method==='POST'&&path==='/api/v1/register'){
      limit(req);const input=await body(req)
      const account=tx(()=>{
        const code=hash(clean(input.code,100)), claim=get("SELECT student_id FROM student_access WHERE hash=? AND kind='claim' AND expires>?",code,Date.now())
        if(claim){
          const handle=username(input.username),pass=passwordHash(password(input.password,minPassword))
          if(get('SELECT id FROM users WHERE username=?',handle))fail(409,'Логин занят')
          if(!get('SELECT id FROM users WHERE id=? AND guest=1 AND archived=0',claim.student_id))fail(400,'Аккаунт уже активирован')
          run('UPDATE users SET username=?,password=?,guest=0 WHERE id=?',handle,pass,claim.student_id)
          run('DELETE FROM student_access WHERE hash=?',code)
          return get('SELECT * FROM users WHERE id=?',claim.student_id)
        }
        const invite=get('SELECT * FROM invites WHERE hash=? AND used=0 AND expires>?',code,Date.now())
        if(!invite) fail(400,'Код недействителен или уже использован')
        const name=clean(input.name), handle=username(input.username), pass=passwordHash(password(input.password,minPassword))
        if(get('SELECT id FROM users WHERE username=?',handle)) fail(409,'Логин занят')
        const id=randomUUID()
        run('INSERT INTO users(id,username,name,role,password,languages) VALUES(?,?,?,?,?,?)',id,handle,name,invite.role,pass,invite.languages)
        run('UPDATE invites SET used=1 WHERE hash=?',code)
        return get('SELECT * FROM users WHERE id=?',id)
      })
      return login(req,res,account)
    }
    const account=user(req)
    if(method==='GET'&&path==='/api/v1/telegram/status'){
      const link=get('SELECT username,connected_at FROM telegram_links WHERE user_id=?',account.id)
      return json(res,200,{configured:telegramConfigured,connected:!!link,username:link?.username||'',connected_at:link?.connected_at||null,bot_username:telegramConfigured?botUsername:''})
    }
    if(method==='POST'&&path==='/api/v1/telegram/link'){
      if(!telegramConfigured)fail(503,'Telegram-бот ещё не настроен на сервере')
      const data=await body(req),zone=validTimezone(data.timezone??'UTC'),value=token(),expires=Date.now()+15*60000
      tx(()=>{run('DELETE FROM telegram_link_tokens WHERE user_id=?',account.id);run('INSERT INTO telegram_link_tokens(hash,user_id,expires,used,timezone) VALUES(?,?,?,0,?)',hash(value),account.id,expires,zone)})
      return json(res,201,{url:'https://t.me/'+botUsername+'?start='+value,bot_username:botUsername,expires_at:new Date(expires).toISOString(),timezone:zone})
    }
    if(method==='DELETE'&&path==='/api/v1/telegram/link'){
      tx(()=>{run('DELETE FROM telegram_link_tokens WHERE user_id=?',account.id);run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE user_id=? AND status IN ('pending','sending')",account.id);run('DELETE FROM telegram_links WHERE user_id=?',account.id)})
      return json(res,200,{ok:true})
    }
    if(method==='POST'&&path==='/api/v1/logout'){
      run('DELETE FROM sessions WHERE hash=?',hash(sessionToken(req)));res.setHeader('Set-Cookie',cookie('',0));return json(res,200,{ok:true})
    }
    if(method==='GET'&&path==='/api/v1/me') return json(res,200,{user:account})
    if(method==='PATCH'&&path==='/api/v1/me'){
      const data=await body(req),old=get('SELECT name,avatar FROM users WHERE id=?',account.id)
      const avatar=data.avatar===undefined?old.avatar:data.avatar
      if(typeof avatar!=='string'||avatar.length>48000||(avatar&&!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(avatar)))fail(400,'Некорректная аватарка')
      if(avatar){const [prefix,payload]=avatar.split(','),bytes=Buffer.from(payload,'base64');const valid=prefix.includes('/jpeg')?bytes[0]===255&&bytes[1]===216:prefix.includes('/png')?bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')):bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';if(!valid)fail(400,'Некорректное изображение')}
      run('UPDATE users SET name=?,avatar=? WHERE id=?',data.name===undefined?old.name:clean(data.name),avatar,account.id)
      return json(res,200,{user:accountView(get('SELECT * FROM users WHERE id=?',account.id))})
    }
    const archive=path.match(/^\/api\/v1\/(students|tutors)\/([a-f0-9-]{36})$/)
    if(method==='DELETE'&&archive){
      admin(account);const role=archive[1]==='students'?'student':'tutor',id=archive[2]
      tx(()=>{
        if(!get('SELECT id FROM users WHERE id=? AND role=? AND archived=0',id,role))fail(404,'Участник не найден')
        if(get("SELECT id FROM lessons WHERE (student_id=? OR tutor_id=?) AND status NOT IN ('cancelled','no_show') AND end>?",id,id,new Date().toISOString()))fail(409,'Сначала перенесите или удалите будущие занятия участника')
        run('UPDATE users SET archived=1 WHERE id=?',id);run('DELETE FROM sessions WHERE user_id=?',id);run('DELETE FROM student_access WHERE student_id=?',id);run('DELETE FROM telegram_link_tokens WHERE user_id=?',id);run("UPDATE telegram_outbox SET status='cancelled',lease_until=NULL WHERE user_id=? AND status IN ('pending','sending')",id);run('DELETE FROM telegram_links WHERE user_id=?',id)
      })
      return json(res,200,{ok:true})
    }
    const roster=(where='',...args)=>all("SELECT u.id,u.name,u.role,u.guest,u.subject,u.description,u.avatar FROM users u WHERE u.role='student' AND u.archived=0 "+where+" ORDER BY u.name",...args).map(u=>({...u,tutors:all("SELECT t.id,t.name FROM users t JOIN tutor_students ts ON t.id=ts.tutor_id WHERE ts.student_id=? AND t.archived=0"+(account.role==='tutor'?' AND t.id=?':'')+" ORDER BY t.name",u.id,...(account.role==='tutor'?[account.id]:[]))}))
    if(method==='GET'&&path==='/api/v1/users'){
      admin(account);return json(res,200,{users:all("SELECT id,username,name,role,guest,languages,default_price_cents,default_payout_cents,avatar FROM users WHERE role!='student' AND archived=0 ORDER BY name").map(withLanguages).concat(roster())})
    }
    if(method==='GET'&&path==='/api/v1/students'){
      if(account.role==='student') fail(403,'Недостаточно прав')
      const students=account.role==='admin'?roster():roster('AND EXISTS (SELECT 1 FROM tutor_students ts WHERE ts.student_id=u.id AND ts.tutor_id=?)',account.id)
      return json(res,200,{students})
    }
    if(method==='GET'&&path==='/api/v1/students/available'){
      admin(account)
      return json(res,200,{students:roster('AND NOT EXISTS (SELECT 1 FROM tutor_students ts WHERE ts.student_id=u.id)')})
    }
    const studentMatch=path.match(/^\/api\/v1\/students\/([a-f0-9-]{36})$/)
    if(method==='PATCH'&&studentMatch){
      admin(account);const data=await body(req)
      if(!get("SELECT id FROM users WHERE id=? AND role='student' AND archived=0",studentMatch[1]))fail(404,'Ученик не найден')
      const old=get('SELECT subject,description FROM users WHERE id=?',studentMatch[1])
      run('UPDATE users SET subject=?,description=? WHERE id=?',data.subject===undefined?old.subject:subject(data.subject),data.description===undefined?old.description:description(data.description),studentMatch[1])
      return json(res,200,{ok:true})
    }
    if(method==='POST'&&path==='/api/v1/students'){
      admin(account)
      const data=await body(req),name=clean(data.name),tutor=data.tutor_id==null||data.tutor_id===''?null:clean(data.tutor_id),language=subject(data.subject??'unspecified'),notes=description(data.description??'')
      const student=tx(()=>{
        if(tutor&&get('SELECT role FROM users WHERE id=? AND archived=0',tutor)?.role!=='tutor')fail(400,'Выберите репетитора')
        const id=randomUUID()
        run('INSERT INTO users(id,username,name,role,password,guest,subject,description) VALUES(?,?,?,?,?,1,?,?)',id,'guest-'+id,name,'student',passwordHash(token()),language,notes)
        if(tutor)run('INSERT INTO tutor_students VALUES(?,?)',tutor,id)
        return get('SELECT id,name,role,guest,subject,description FROM users WHERE id=?',id)
      })
      return json(res,201,{student})
    }
    const accessMatch=path.match(/^\/api\/v1\/students\/([a-f0-9-]{36})\/access$/)
    if(accessMatch&&['POST','DELETE'].includes(method)){
      admin(account)
      const student=get("SELECT id,guest FROM users WHERE id=? AND role='student' AND archived=0",accessMatch[1])
      if(!student)fail(404,'Ученик не найден')
      const {kind}=await body(req)
      if(!['claim','share'].includes(kind))fail(400,'Некорректный вид доступа')
      if(method==='DELETE'){run('DELETE FROM student_access WHERE student_id=? AND kind=?',student.id,kind);return json(res,200,{ok:true})}
      if(kind==='claim'&&!student.guest)fail(409,'Аккаунт уже активирован')
      const expires=Date.now()+(kind==='claim'?7:30)*86400000
      const code=tx(()=>{const value=kind==='claim'?freshCode():token();run('DELETE FROM student_access WHERE student_id=? AND kind=?',student.id,kind);run('INSERT INTO student_access VALUES(?,?,?,?)',hash(value),student.id,kind,expires);return value})
      return json(res,201,{code,expires:new Date(expires).toISOString()})
    }
    if(method==='POST'&&path==='/api/v1/assignments'){
      admin(account)
      const data=await body(req),tutor=clean(data.tutor_id),student=clean(data.student_id)
      tx(()=>{
        if(get('SELECT role FROM users WHERE id=? AND archived=0',tutor)?.role!=='tutor'||get('SELECT role FROM users WHERE id=? AND archived=0',student)?.role!=='student') fail(400,'Выберите преподавателя и ученика')
        run('INSERT OR IGNORE INTO tutor_students VALUES(?,?)',tutor,student)
      })
      return json(res,201,{ok:true})
    }
    const tutorMatch=path.match(/^\/api\/v1\/tutors\/([a-f0-9-]{36})$/)
    if(method==='PATCH'&&tutorMatch){
      admin(account);const data=await body(req)
      if(!get("SELECT id FROM users WHERE id=? AND role='tutor' AND archived=0",tutorMatch[1]))fail(404,'Репетитор не найден')
      const old=get('SELECT languages,default_price_cents,default_payout_cents FROM users WHERE id=?',tutorMatch[1])
      run('UPDATE users SET languages=?,default_price_cents=?,default_payout_cents=? WHERE id=?',data.languages===undefined?old.languages:JSON.stringify(tutorLanguages(data.languages)),data.default_price_cents===undefined?old.default_price_cents:amount(data.default_price_cents),data.default_payout_cents===undefined?old.default_payout_cents:amount(data.default_payout_cents),tutorMatch[1])
      return json(res,200,{ok:true})
    }
    if(method==='POST'&&path==='/api/v1/invites'){
      admin(account);const {role,languages:requested}=await body(req)
      if(!['tutor','student'].includes(role)) fail(400,'Некорректная роль')
      const expires=Date.now()+7*86400000
      const code=tx(()=>{const value=freshCode();run('INSERT INTO invites(hash,role,expires,languages) VALUES(?,?,?,?)',hash(value),role,expires,JSON.stringify(role==='tutor'?tutorLanguages(requested):[]));return value})
      return json(res,201,{code,expires:new Date(expires).toISOString(),role})
    }
    if(method==='GET'&&path==='/api/v1/availability'){
      const slots=account.role==='admin'?all('SELECT a.* FROM availability a JOIN users u ON u.id=a.tutor_id WHERE u.archived=0 ORDER BY a.start'):all('SELECT * FROM availability WHERE tutor_id=? ORDER BY start',account.id)
      const busy=account.role==='admin'?all("SELECT tutor_id,start,end FROM lessons WHERE status NOT IN ('cancelled','no_show') UNION ALL SELECT student_id AS tutor_id,start,end FROM lessons WHERE status NOT IN ('cancelled','no_show')"):all("SELECT ? AS tutor_id,start,end FROM lessons WHERE status NOT IN ('cancelled','no_show') AND (tutor_id=? OR student_id=?)",account.id,account.id,account.id)
      return json(res,200,{slots,free:subtractBusy(slots.filter(s=>s.kind==='open'),busy.concat(slots.filter(s=>s.kind==='blocked')))})
    }
    const slotMatch=path.match(/^\/api\/v1\/availability\/([a-f0-9-]{36})$/)
    if((method==='POST'&&path==='/api/v1/availability')||(slotMatch&&['PATCH','DELETE'].includes(method))){
      if(!['tutor','student'].includes(account.role))fail(403,'Свободное время меняет только его владелец')
      const data=method==='DELETE'?{}:await body(req)
      const result=tx(()=>{
        const id=slotMatch?.[1], previous=id?get('SELECT * FROM availability WHERE id=? AND tutor_id=?',id,account.id):null
        if(id&&!previous)fail(404,'Интервал не найден')
        if(method==='DELETE'){
          if(url.searchParams.get('scope')==='future'&&previous.series_id)run('DELETE FROM availability WHERE tutor_id=? AND series_id=? AND start>=?',account.id,previous.series_id,previous.start)
          else run('DELETE FROM availability WHERE id=?',id)
          return {ok:true}
        }
        const kind=data.kind??previous?.kind??'open'
        if(!['open','blocked'].includes(kind))fail(400,'Некорректный вид интервала')
        const rows=id?[{start:date(data.start??previous.start),end:date(data.end??previous.end)}]:occurrences(data)
        const series=rows.length>1?randomUUID():null
        const saved=[]
        for(const {start,end} of rows){
          if(start>=end||Date.parse(end)-Date.parse(start)>86400000||Date.parse(end)-Date.parse(start)<60000)fail(400,'Интервал должен быть от 1 минуты до 24 часов')
          if(get('SELECT id FROM availability WHERE tutor_id=? AND kind=? AND id!=? AND start<? AND end>?',account.id,kind,id||'',end,start))fail(409,'Интервал пересекается с существующим временем')
          const key=id||randomUUID()
          if(id)run('UPDATE availability SET start=?,end=?,kind=? WHERE id=?',start,end,kind,key)
          else run('INSERT INTO availability(id,tutor_id,start,end,kind,series_id) VALUES(?,?,?,?,?,?)',key,account.id,start,end,kind,series)
          saved.push(get('SELECT * FROM availability WHERE id=?',key))
        }
        return {slot:saved[0],count:saved.length}
      })
      return json(res,method==='POST'?201:200,result)
    }
    if(method==='GET'&&path==='/api/v1/lessons'){
      const clause=account.role==='admin'?'':account.role==='tutor'?' WHERE l.tutor_id=?':' WHERE l.student_id=?'
      const lessons=all(selectLessons+clause+' ORDER BY l.start',...(clause?[account.id]:[])).map(l=>lessonView(l,account))
      return json(res,200,{lessons})
    }
    if(method==='POST'&&path==='/api/v1/lessons'){
      const data=await body(req)
      if(data.repeats!==undefined&&!Array.isArray(data.repeats))fail(400,'Некорректное повторение')
      if(!data.repeats?.length)return json(res,201,{lesson:saveLesson(account,data)})
      const rows=occurrences(data),series=randomUUID()
      const saved=tx(()=>{const items=rows.map((row,i)=>saveLesson(account,{...data,...row,...(i?{payment_status:'unpaid',receipt_received:0}:{})},undefined,series,true));queueSeriesCreated(series);return items})
      return json(res,201,{lesson:saved[0],count:saved.length})
    }
    const match=path.match(/^\/api\/v1\/lessons\/([a-f0-9-]{36})$/)
    if(method==='DELETE'&&match){
      const revision=req.headers['if-match']
      const data={status:'cancelled',...(revision===undefined?{}:{revision:Number(revision)})}
      const lesson=tx(()=>{
        const existing=get('SELECT * FROM lessons WHERE id=?',match[1])
        const futureRows=existing&&url.searchParams.get('scope')==='future'&&existing.series_id?all(selectLessons+" WHERE l.series_id=? AND l.start>=? AND l.status!='cancelled' ORDER BY l.start",existing.series_id,existing.start):null
        const first=saveLesson(account,data,match[1],null,!!futureRows)
        if(futureRows){
          for(const row of futureRows)if(row.id!==first.id)saveLesson(account,{status:'cancelled'},row.id,null,true)
          queueSeriesCancelled(futureRows)
        }
        return first
      })
      return json(res,200,{lesson})
    }
    if(method==='PATCH'&&match) return json(res,200,{lesson:saveLesson(account,await body(req),match[1])})
    fail(404,'Не найдено')
  }
  const server=createServer((req,res)=>handle(req,res).catch(e=>{
    if(!e.status) console.error(e)
    if(!res.headersSent) json(res,e.status||500,{error:e.status?e.message:'Ошибка сервера'})
    else res.end()
  }))
  server.runTelegramQueue=drainTelegramOutbox
  server.on('close',()=>{closeRequested=true;if(telegramTimer)clearInterval(telegramTimer);if(!telegramDraining)closeDatabase()})
  if(telegramConfigured&&telegramAutoWebhook){
    queueMicrotask(()=>telegramCall('setWebhook',{url:webhookUrl,secret_token:telegramWebhookSecret,allowed_updates:['message'],max_connections:5}).then(()=>telegramCall('setMyCommands',{commands:[{command:'start',description:'Подключить календарь'},{command:'help',description:'Помощь'},{command:'stop',description:'Отключить уведомления'}]})).catch(error=>console.error('Telegram setup failed:',error.message)))
  }
  if(telegramConfigured&&telegramWorkerEnabled){telegramTimer=setInterval(()=>drainTelegramOutbox().catch(error=>console.error('Telegram delivery worker failed:',error.message)),Math.max(1000,Math.min(60000,telegramPollIntervalMs)));telegramTimer.unref();void drainTelegramOutbox().catch(error=>console.error('Telegram delivery worker failed:',error.message))}
  return server
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  createApp().listen(Number(process.env.PORT||4173),process.env.HOST||'127.0.0.1',()=>console.log('Calendar Ops listening'))
}
