import 'temporal-polyfill/global'
import Toastify from './vendor/toastify-es.js'
import './vendor/toastify.css'
import { createCalendar, createViewDay, createViewWeek, createViewMonthGrid, createViewList } from '@schedule-x/calendar/src'
import { createCurrentTimePlugin } from '@schedule-x/current-time/src'
import { createCalendarControlsPlugin } from '@schedule-x/calendar-controls/src'
import '../../packages/theme-default/src/calendar.scss'
import './style.css'
import { summarize, groupStats, monthBounds } from './analytics.js'

const root=document.querySelector('#app')
const embed=location.pathname==='/embed'
const shared=location.pathname==='/schedule'
const fullscreen=location.pathname==='/calendar'
let theme=localStorage.getItem('calendar-ops-theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')
let gridHeight=Number(localStorage.getItem('calendar-ops-grid-density-v2'))||1440
let compactEditor=localStorage.getItem('calendar-ops-editor')==='compact',peopleView=localStorage.getItem('calendar-ops-people')||'cards'
let minPassword=6, availabilityOpen=false, filtersOpen=false, suppressClickUntil=0
const applyTheme=()=>{document.documentElement.dataset.theme=theme}
applyTheme()
const themeButton=()=>button(theme==='dark'?'☀ Светлая':'☾ Тёмная',()=>{theme=theme==='dark'?'light':'dark';localStorage.setItem('calendar-ops-theme',theme);applyTheme();account?render():loginPage()},'secondary')
const roles={admin:'Администратор',tutor:'Репетитор',student:'Ученик'}
const statuses={tentative:'Предварительно',confirmed:'Подтверждено'}
const statusColors={tentative:['#64748b','#f8fafc','#334155'],confirmed:['#2563eb','#dbeafe','#1e3a8a'],completed:['#15803d','#dcfce7','#14532d'],cancelled:['#64748b','#f1f5f9','#475569'],no_show:['#b45309','#fef3c7','#78350f']}
const statusOf=l=>l.status==='tentative'?'tentative':'confirmed'
const activeLesson=l=>!['cancelled','no_show'].includes(l.status)
const occurred=l=>activeLesson(l)&&Date.parse(l.end)<=Date.now()
const lessonTypes={regular:'Обычное',trial:'Пробное'}
const lessonColors={auto:'Авто · по предмету',blue:'Синий',green:'Зелёный',amber:'Янтарный',rose:'Розовый',violet:'Фиолетовый',teal:'Бирюзовый'}
const colorPicker=(value='auto')=>{
  const hidden=el('input',{type:'hidden',name:'color',value}),label=el('span',{class:'color-picker-value'},lessonColors[value]||lessonColors.auto)
  const swatches=Object.entries(lessonColors).map(([id,name])=>el('button',{type:'button',class:'color-swatch color-swatch-'+id,title:name,'aria-label':name,'aria-pressed':String(id===value),onclick:()=>{hidden.value=id;label.textContent=name;swatches.forEach(node=>node.setAttribute('aria-pressed',String(node===swatches.find(x=>x.dataset.color===id))))}},el('span',{class:'color-swatch-dot'})))
  swatches.forEach((node,index)=>node.dataset.color=Object.keys(lessonColors)[index])
  return el('div',{class:'color-picker-field'},el('div',{class:'color-picker',role:'group','aria-label':'Цвет занятия'},swatches),label,hidden)
}
const subjects={unspecified:'Не указан',slovak:'Словацкий язык',italian:'Итальянский язык',german:'Немецкий язык',english:'Английский язык',spanish:'Испанский язык'}
const languages={...Object.fromEntries(Object.entries(subjects).filter(([id])=>id!=='unspecified')),slavic:'Славянские языки'}
const subjectLabel=value=>languages[value]||subjects.unspecified
const languageChecks=(selected=[])=>el('fieldset',{class:'payment-panel'},el('legend',{},'Языки репетитора'),Object.entries(languages).map(([id,label])=>el('label',{class:'receipt-option'},el('input',{type:'checkbox',name:'languages',value:id,...(selected.includes(id)?{checked:''}:{})}),label)))
const tutorLanguageOptions=id=>(account.role==='tutor'?(account.languages||[]):(users.find(u=>u.id===id)?.languages||[])).map(id=>[id,subjectLabel(id)])
const paymentStatuses={unpaid:'Не оплачено',paid:'Оплачено'}
const typeOf=l=>l.lesson_type==='trial'?'trial':'regular'
const money=cents=>new Intl.NumberFormat('ru-RU',{style:'currency',currency:'RUB',minimumFractionDigits:0,maximumFractionDigits:2}).format(cents/100)
const moneyInput=(name,value)=>{const node=el('input',{name,type:'number',min:'0',max:'1000000',step:'0.01',placeholder:'Не задано',value:value==null?'':String(value/100)});return node}
const toCents=value=>{if(value==='')return null;if(!/^\d+(?:\.\d{1,2})?$/.test(value))throw new Error('Сумма должна быть в рублях, не более двух знаков после запятой');const [rub,kopecks='']=value.split('.');const result=Number(rub)*100+Number(kopecks.padEnd(2,'0'));if(!Number.isSafeInteger(result)||result>100000000)throw new Error('Некорректная сумма');return result}
const paymentOf=l=>l.payment_status==='paid'?'paid':'unpaid'
const durationOf=l=>Math.round((Date.parse(l.end)-Date.parse(l.start))/60000)
const canEdit=()=>!!account&&['admin','tutor'].includes(account.role)&&!offline&&!embed&&!shared
const resetFilters=()=>{statsTutor='';statsSubject='';statsStudent='';selectedTutor='';selectedStudent='';selectedStatus='';selectedPayment='';selectedType='';selectedDate=null;availabilityMode=false;availabilityOpen=false;filtersOpen=false;calendarView=null}
const CACHE='calendar-ops-snapshot-v2'
try{localStorage.removeItem('calendar-ops-snapshot-v1');localStorage.removeItem('calendar-ops-snapshot-v1-enabled')}catch{}
let statsMonth=new Date().getFullYear()+'-'+String(new Date().getMonth()+1).padStart(2,'0'),statsTutor='',statsSubject='',statsStudent=''
let account=null, lessons=[], users=[], calendar=null, offline=false, view='calendar', selectedTutor='', selectedStudent='', selectedStatus='', selectedPayment='', selectedType='', slots=[], freeSlots=[], availabilityMode=false, selectedDate=null, calendarView=null, controls=null, authMode='login'
const el=(tag,attrs={},...children)=>{
  const node=document.createElement(tag)
  for(const [key,value] of Object.entries(attrs)){
    if(key.startsWith('on')) node.addEventListener(key.slice(2),value)
    else if(key==='class') node.className=value
    else if(key==='disabled') node.disabled=value
    else node.setAttribute(key,value)
  }
  for(const child of children.flat()) if(child!==null&&child!==undefined) node.append(child instanceof Node?child:document.createTextNode(String(child)))
  return node
}
const button=(text,handler,kind='secondary',disabled=false)=>el('button',{type:'button',class:kind,onclick:handler,disabled},text)
const field=(label,input)=>el('label',{},el('span',{},label),input)
const input=(name,type='text',attrs={})=>el('input',{name,type,required:'',...attrs})
const select=(name,options,value='')=>{
  const node=el('select',{name,required:''},options.map(([id,label])=>el('option',{value:id},label)));node.value=value;return node
}
let noticeTimer
function notice(message,type='info'){
  if(!message)return
  if(account&&!offline&&!embed&&!shared){
    const background={success:'#176b48',error:'#b42318',info:'#334155'}[type]||'#334155'
    Toastify({text:String(message),duration:type==='error'?5200:3600,gravity:'top',position:'right',close:true,stopOnFocus:true,escapeMarkup:true,ariaLive:type==='error'?'assertive':'polite',className:'calendar-toast calendar-toast-'+type,style:{background}}).showToast()
    return
  }
  const node=document.querySelector('#notice');if(node){node.textContent=message;node.classList.toggle('toast',!!account);clearTimeout(noticeTimer);if(account&&message)noticeTimer=setTimeout(()=>{node.textContent='';node.classList.remove('toast')},6500)}
}
function openDialog(dialog){
  const isOutside=e=>{const r=dialog.getBoundingClientRect();return e.target===dialog&&(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)}
  let outside=false
  dialog.addEventListener('pointerdown',e=>{outside=isOutside(e)})
  dialog.addEventListener('click',e=>{if(outside&&isOutside(e)&&!dialog.hasAttribute('data-required'))dialog.close();outside=false})
  document.body.append(dialog);dialog.addEventListener('close',()=>dialog.remove());dialog.showModal()
}
const utcOffset=value=>{const minutes=-new Date(value).getTimezoneOffset(), absolute=Math.abs(minutes);return 'UTC'+(minutes<0?'−':'+')+Math.floor(absolute/60)+(absolute%60?':'+String(absolute%60).padStart(2,'0'):'')}
const clockText=()=>{const now=new Date();return now.toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit',second:'2-digit'})+' ('+utcOffset(now)+')'}
const clock=()=>el('span',{class:'live-clock','aria-label':'Текущее время'},clockText())
setInterval(()=>{document.querySelectorAll('.live-clock').forEach(n=>{n.textContent=clockText()})},1000)
async function api(path,method='GET',data,headers={}){
  const res=await fetch('/api/v1/'+path,{method,headers:{'Content-Type':'application/json','X-Calendar-Client':'1',...headers},credentials:'same-origin',...(data?{body:JSON.stringify(data)}:{})})
  const result=await res.json()
  if(!res.ok) throw Object.assign(new Error(result.error||'Ошибка запроса'),{status:res.status})
  return result
}
function dropCache(){try{localStorage.removeItem(CACHE);localStorage.removeItem(CACHE+'-enabled')}catch{}}
function optedIn(){try{return localStorage.getItem(CACHE+'-enabled')==='1'}catch{return false}}
function snapshot(){if(!offline&&!embed&&!shared&&optedIn())try{localStorage.setItem(CACHE,JSON.stringify({account,lessons:lessons.map(l=>{const copy={...l};delete copy.price_cents;delete copy.payout_cents;return copy}),saved:new Date().toISOString()}))}catch{}}
function dispose(){if(calendar){selectedDate=controls?.getDate()||selectedDate;calendarView=controls?.getView()||calendarView;calendar.destroy();calendar=null;controls=null}}
function brand(){return el('div',{class:'brand'},el('span',{class:'mark','aria-hidden':'true'},'✳'),el('span',{},'calendar',el('b',{},'.ops')))}
function loginPage(){
  dispose();root.replaceChildren()
  const form=el('form',{class:'form'})
  const registration=authMode==='register'
  form.append(field('Логин',input('username','text',{autocomplete:'username'})),field('Пароль',input('password','password',{minlength:String(minPassword),autocomplete:registration?'new-password':'current-password'})))
  if(registration)form.prepend(field('Имя',input('name')),field('Пригласительный код',input('code','text',{minlength:'6',autocomplete:'one-time-code',value:new URLSearchParams(location.hash.slice(1)).get('invite')||''})))
  form.append(el('button',{class:'primary',type:'submit'},registration?'Создать аккаунт':'Войти'))
  form.addEventListener('submit',async e=>{e.preventDefault();const submit=form.querySelector('button[type=submit]');if(submit.disabled)return;submit.disabled=true;try{const data=Object.fromEntries(new FormData(form));await api(registration?'register':'login','POST',data);if(location.hash)history.replaceState(null,'',location.pathname+location.search);dropCache();dispose();view='calendar';resetFilters();await refresh()}catch(error){notice(error.message)}finally{submit.disabled=false}})
  root.append(el('main',{class:'login compact-login'},el('section',{class:'auth'},el('div',{class:'auth-inner'},brand(),themeButton(),el('h2',{},registration?'Присоединиться':'Войти в календарь'),el('p',{class:'muted'},registration?'Введите код и придумайте пароль.':'Расписание занятий и свободное время.'),form,button(registration?'Уже есть аккаунт':'У меня есть код',()=>{authMode=registration?'login':'register';loginPage()},'link'),el('p',{id:'notice',role:'status',class:'notice'})))))
}
const fmt=new Intl.DateTimeFormat('ru-RU',{dateStyle:'medium',timeStyle:'short'})
const dayFmt=new Intl.DateTimeFormat('ru-RU',{weekday:'short',day:'numeric',month:'short'})
const timeFmt=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',hourCycle:'h23'})
const timeRange=(start,end)=>timeFmt.format(new Date(start))+' ('+utcOffset(start)+') — '+timeFmt.format(new Date(end))+' ('+utcOffset(end)+')'
const dateRange=(start,end)=>fmt.format(new Date(start))+' ('+utcOffset(start)+') — '+fmt.format(new Date(end))+' ('+utcOffset(end)+')'
const localInput=value=>{const d=new Date(value);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16)}
const visible=(withStatus=true)=>lessons.filter(l=>activeLesson(l)&&(!selectedTutor||l.tutor_id===selectedTutor)&&(!selectedStudent||l.student_id===selectedStudent)&&(!withStatus||!selectedStatus||statusOf(l)===selectedStatus)&&(!selectedPayment||paymentOf(l)===selectedPayment)&&(!selectedType||typeOf(l)===selectedType))
const tutorOptions=()=>account?.role==='tutor'?[[account.id,account.name]]:users.filter(u=>u.role==='tutor').map(u=>[u.id,u.name])
const studentOptions=()=>{
  const roster=new Map(users.filter(u=>u.role==='student').map(u=>[u.id,u.name]))
  if(offline)for(const l of lessons)if(!roster.has(l.student_id))roster.set(l.student_id,l.student_name)
  return [...roster].sort((a,b)=>a[1].localeCompare(b[1],'ru'))
}
function statusBadge(status){return el('span',{class:'status-badge status-'+status},el('span',{class:'status-dot','aria-hidden':'true'}),statuses[status])}
function paymentBadge(lesson){return el('span',{class:'payment-badge payment-'+paymentOf(lesson)},paymentOf(lesson)==='paid'?'✓':'○',paymentStatuses[paymentOf(lesson)])}
function typeBadge(lesson){return el('span',{class:'type-badge type-'+typeOf(lesson)},lessonTypes[typeOf(lesson)]+' · '+durationOf(lesson)+' мин')}
function lessonDetails(lesson){
  const dialog=el('dialog',{class:'dialog details-dialog'})
  dialog.append(el('div',{class:'dialog-head'},el('h2',{},lesson.title),button('×',()=>dialog.close(),'icon')),el('div',{class:'lesson-badges'},statusBadge(statusOf(lesson)),typeBadge(lesson),shared?null:paymentBadge(lesson)),
    el('dl',{class:'detail-grid'},el('dt',{},'Дата и время'),el('dd',{},dateRange(lesson.start,lesson.end)),el('dt',{},'Репетитор'),el('dd',{},lesson.tutor_name),el('dt',{},'Ученик'),el('dd',{},lesson.student_name),el('dt',{},'Предмет'),el('dd',{},subjectLabel(lesson.subject)),shared?null:el('dt',{},'Чек'),shared?null:el('dd',{},lesson.receipt_received===1?'Получен':'Не отмечен')),button('Закрыть',()=>dialog.close(),'secondary'))
  openDialog(dialog)
}
function assignmentDialog(){
  if(!tutorOptions().length||!studentOptions().length){notice('Сначала пригласите преподавателя и ученика.');return}
  const dialog=el('dialog',{class:'dialog'})
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},'Закрепить ученика'),button('×',()=>dialog.close(),'icon')),field('Репетитор',select('tutor_id',tutorOptions(),selectedTutor||tutorOptions()[0][0])),field('Ученик',select('student_id',studentOptions(),selectedStudent||studentOptions()[0][0])),el('p',{class:'muted'},'Репетитор сможет создавать занятия с этим учеником.'),el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Закрепить'))
  form.addEventListener('submit',async e=>{e.preventDefault();try{await api('assignments','POST',Object.fromEntries(new FormData(form)));dialog.close();await refresh();notice('Ученик закреплён за репетитором.')}catch(error){form.querySelector('[role=alert]').textContent=error.message}})
  dialog.append(form);openDialog(dialog)
}
function lessonDialog(lesson,slot,slotEnd,exact=false){
  if(!canEdit()){if(lesson)lessonDetails(lesson);return}
  if(!tutorOptions().length){notice('Сначала добавьте репетитора в разделе «Участники».');return}
  if(!studentOptions().length){if(account.role==='tutor')notice('Попросите администратора закрепить ученика.');else studentDialog();return}
  const dialog=el('dialog',{class:'dialog lesson-editor'+(compactEditor?' compact-editor':'')})
  const next=slot!=null?new Date(slot):new Date(Math.ceil((Date.now()+3600000)/1800000)*1800000)
  const start=lesson?.start||next.toISOString(),end=lesson?.end||new Date(exact&&slotEnd?Date.parse(slotEnd):next.getTime()+3600000).toISOString()
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},lesson?'Изменить занятие':'Новое занятие'),button(compactEditor?'Развернуть':'Компактно',()=>{compactEditor=!compactEditor;localStorage.setItem('calendar-ops-editor',compactEditor?'compact':'full');dialog.classList.toggle('compact-editor',compactEditor);form.querySelector('.editor-switch').textContent=compactEditor?'Развернуть':'Компактно'},'editor-switch'),button('×',()=>dialog.close(),'icon')),
    account.role==='admin'?field('Репетитор',select('tutor_id',tutorOptions(),lesson?.tutor_id||selectedTutor||tutorOptions()[0][0])):null,
    field('Ученик',select('student_id',studentOptions().some(([id])=>id===lesson?.student_id)||!lesson?studentOptions():[[lesson.student_id,lesson.student_name],...studentOptions()],lesson?.student_id||selectedStudent||studentOptions()[0][0])),
    field('Предмет',select('subject',[])),el('p',{class:'subject-tag muted'}),
    field('Тип занятия',select('lesson_type',Object.entries(lessonTypes),lesson?typeOf(lesson):'regular')),field('Цвет',colorPicker(lesson?.color||'auto')),
    field('Продолжительность',select('duration_preset',[['30','30 минут'],['45','45 минут'],['60','60 минут'],['90','90 минут'],['custom','Своя продолжительность']],lesson&&![30,45,60,90].includes(durationOf(lesson))?'custom':String(lesson?durationOf(lesson):[30,45,60,90].includes((Date.parse(end)-Date.parse(start))/60000)?(Date.parse(end)-Date.parse(start))/60000:'custom'))),
    field('Дата занятия',input('lesson_date','date',{value:localInput(start).slice(0,10)})),
    el('div',{class:'date-fields'},field('Начало (24 ч)',input('start','text',{value:localInput(start).slice(11),pattern:'(?:[01][0-9]|2[0-3]):[0-5][0-9]',placeholder:'09:00',maxlength:'5'})),field('Конец (24 ч)',input('end','text',{value:localInput(end).slice(11),pattern:'(?:[01][0-9]|2[0-3]):[0-5][0-9]',placeholder:'10:00',maxlength:'5'}))),
    field('Напоминание в Telegram',select('reminder_minutes',[['none','Не напоминать'],['5','За 5 минут'],['10','За 10 минут'],['15','За 15 минут'],['30','За 30 минут'],['60','За 1 час'],['1440','За 1 день']],lesson?(lesson.reminder_minutes==null?'none':String(lesson.reminder_minutes)):'15')),
    el('p',{class:'form-hint'},'Напоминание отправится в Telegram репетитору и ученику, если они подключили бота.'),
    el('p',{class:'form-hint'},'Если конец раньше начала, занятие заканчивается на следующий день.'),
    !lesson?repeatFields():lesson.series_id?el('p',{class:'form-hint'},'Еженедельная серия · изменение только этого занятия'):null,
    field('Статус занятия',select('status',Object.entries(statuses),lesson?statusOf(lesson):'confirmed')),el('p',{class:'form-hint'},'По умолчанию занятие создаётся подтверждённым.'),
    el('fieldset',{class:'payment-panel'},el('legend',{},'Оплата'),account.role==='admin'?field('Стоимость занятия, ₽',moneyInput('price_cents',lesson?.price_cents)):null,account.role==='admin'?field('Выплата репетитору, ₽',moneyInput('payout_cents',lesson?.payout_cents)):null,field('Статус оплаты',select('payment_status',Object.entries(paymentStatuses),lesson?paymentOf(lesson):'unpaid')),el('label',{class:'receipt-option'},el('input',{type:'checkbox',name:'receipt_received',value:'1',...(lesson?.receipt_received===1?{checked:''}:{})}),'Чек получен'),el('p',{class:'form-hint'},'Ручная отметка, не банковское подтверждение.')),
    el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Сохранить'))
  const paymentPanel=form.querySelector('fieldset.payment-panel:not(.repeat-fields)')
  const extra=el('details',{class:'editor-extra'},el('summary',{},'Оплата и дополнительные параметры'));paymentPanel.replaceWith(extra);extra.append(paymentPanel)
  if(account.role==='tutor'&&lesson){if(paymentOf(lesson)==='paid')form.elements.payment_status.querySelector('option[value=unpaid]').disabled=true;if(lesson.receipt_received===1)form.elements.receipt_received.disabled=true}
  const tutorField=form.elements.tutor_id, subjectField=form.elements.subject
  const syncLanguages=()=>{
    const student=users.find(u=>u.id===form.elements.student_id.value),assigned=student?.subject,known=assigned&&assigned!=='unspecified'
    const sameStudent=lesson&&lesson.student_id===form.elements.student_id.value
    const current=account.role==='tutor'&&known?(sameStudent?lesson.subject:assigned):subjectField.value|| (sameStudent?lesson.subject:assigned)||''
    let opts=tutorLanguageOptions(tutorField?.value||account.id)
    if(account.role==='tutor'&&known)opts=opts.filter(([id])=>id===(sameStudent?lesson.subject:assigned))
    if(sameStudent&&lesson.tutor_id===(tutorField?.value||account.id)&&!opts.some(([id])=>id===lesson.subject))opts.unshift([lesson.subject,subjectLabel(lesson.subject)+' (история)'])
    subjectField.replaceChildren(...opts.map(([id,label])=>el('option',{value:id},label)))
    subjectField.value=opts.some(([id])=>id===current)?current:opts[0]?.[0]||''
    subjectField.setCustomValidity(opts.length?'':'Предмет ученика не назначен репетитору. Обратитесь к администратору.')
    const auto=account.role==='tutor'&&known&&opts.length===1
    subjectField.closest('label').hidden=auto;form.querySelector('.subject-tag').textContent=auto?'Предмет · '+subjectLabel(subjectField.value):''
  }
  tutorField?.addEventListener('change',syncLanguages);form.elements.student_id.addEventListener('change',()=>{subjectField.value='';syncLanguages()});syncLanguages()
  const syncRates=()=>{if(lesson||account.role!=='admin')return;const tutor=users.find(u=>u.id===tutorField.value);form.elements.price_cents.value=tutor?.default_price_cents==null?'':String(tutor.default_price_cents/100);form.elements.payout_cents.value=tutor?.default_payout_cents==null?'':String(tutor.default_payout_cents/100)}
  tutorField?.addEventListener('change',syncRates);syncRates()
  const dayField=form.elements.lesson_date,startField=form.elements.start,endField=form.elements.end,preset=form.elements.duration_preset
  const startTime=()=>new Date(dayField.value+'T'+startField.value)
  const endTime=()=>{const a=startTime(),b=new Date(dayField.value+'T'+endField.value);if(b<a)b.setDate(b.getDate()+1);return b}
  let duration=Date.parse(end)-Date.parse(start)
  const syncEnd=()=>{const a=startTime();if(Number.isFinite(a.getTime()))endField.value=localInput(new Date(a.getTime()+duration)).slice(11)}
  const syncPreset=()=>{const minutes=duration/60000;preset.value=[30,45,60,90].includes(minutes)?String(minutes):'custom'}
  dayField.addEventListener('change',syncEnd);startField.addEventListener('change',syncEnd)
  endField.addEventListener('change',()=>{const diff=endTime()-startTime();if(diff>0){duration=diff;syncPreset()}})
  preset.addEventListener('change',()=>{if(preset.value!=='custom'){duration=Number(preset.value)*60000;syncEnd()}else endField.focus()})
  form.addEventListener('submit',async e=>{e.preventDefault();const submit=form.querySelector('button[type=submit]');submit.disabled=true;try{
    const data=Object.fromEntries(new FormData(form));delete data.repeat_weeks;delete data.repeat_weekly;delete data.duration_preset;delete data.lesson_date;data.receipt_received=form.elements.receipt_received.checked?1:0;data.reminder_minutes=data.reminder_minutes==='none'?null:Number(data.reminder_minutes);data.start=startTime().toISOString();data.end=endTime().toISOString();if(lesson&&data.subject===lesson.subject&&(!data.tutor_id||data.tutor_id===lesson.tutor_id))delete data.subject
    if(account.role==='admin'){data.price_cents=toCents(data.price_cents);data.payout_cents=toCents(data.payout_cents)}
    if(lesson)data.revision=lesson.revision
    else data.repeats=weeklyRepeats(form,data.start,data.end)
    if(lesson&&data.payment_status===paymentOf(lesson))delete data.payment_status
    if(lesson&&data.receipt_received===(lesson.receipt_received??0))delete data.receipt_received
    const saved=await api('lessons'+(lesson?'/'+lesson.id:''),lesson?'PATCH':'POST',data);dialog.close();await refresh();notice(lesson?'Занятие обновлено':(saved.count>1?'Создано занятий: '+saved.count:'Занятие создано'),'success')
  }catch(error){form.querySelector('[role=alert]').textContent=error.message}finally{submit.disabled=false}})
  if(lesson)form.append(button('Обновить данные занятия',async()=>{dialog.close();await refresh()}))
  if(lesson&&paymentOf(lesson)!=='paid'&&lesson.receipt_received!==1)form.append(button('Удалить занятие',async()=>{deleteChoice(lesson.series_id,'занятие',async scope=>{try{await api('lessons/'+lesson.id+'?scope='+scope,'DELETE',undefined,{'If-Match':String(lesson.revision)});dialog.close();await refresh();notice(scope==='future'?'Серия занятий удалена':'Занятие удалено','success')}catch(error){form.querySelector('[role=alert]').textContent=error.message}})}))
  dialog.append(form);openDialog(dialog)
}
const canAvailability=()=>['tutor','student'].includes(account?.role)&&!offline&&!embed&&!shared
const availabilityOwner=()=>canAvailability()?account.id:selectedTutor||selectedStudent
const showAvailability=()=>!embed&&!offline&&!shared&&(availabilityOpen||availabilityMode)&&(canAvailability()||(account?.role==='admin'&&!!availabilityOwner()))
const canGrid=()=>canEdit()||availabilityMode&&canAvailability()
function attachOffsets(form){
  for(const name of ['start','end']){
    const node=form.elements[name],label=node.closest('label').querySelector('span'),base=label.textContent
    const update=()=>{const value=new Date(node.value);label.textContent=base+(Number.isFinite(value.getTime())?' ('+utcOffset(value)+')':'')}
    node.addEventListener('input',update);node.addEventListener('change',update);update()
  }
}
function repeatFields(){
  const check=el('input',{type:'checkbox',name:'repeat_weekly'}),weeks=el('input',{type:'number',name:'repeat_weeks',min:'2',max:'52',value:'12',disabled:true})
  check.addEventListener('change',()=>{weeks.disabled=!check.checked})
  return el('fieldset',{class:'payment-panel repeat-fields'},el('legend',{},'Повторение'),el('label',{class:'receipt-option'},check,'Каждую неделю'),field('Количество недель (включая первую)',weeks))
}
function weeklyRepeats(form,start,end){
  if(!form.elements.repeat_weekly?.checked)return []
  const count=Number(form.elements.repeat_weeks.value);if(!Number.isInteger(count)||count<2||count>52)throw new Error('Выберите от 2 до 52 недель')
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
  const a=Temporal.Instant.from(start).toZonedDateTimeISO(zone),b=Temporal.Instant.from(end).toZonedDateTimeISO(zone)
  return Array.from({length:count-1},(_,i)=>({start:new Date(a.add({weeks:i+1}).epochMilliseconds).toISOString(),end:new Date(b.add({weeks:i+1}).epochMilliseconds).toISOString()}))
}
function deleteChoice(series,noun,action){
  const dialog=el('dialog',{class:'dialog details-dialog'})
  const perform=async scope=>{dialog.close();await action(scope)}
  dialog.append(el('div',{class:'dialog-head'},el('h2',{},'Удалить '+noun+'?'),button('×',()=>dialog.close(),'icon')),el('p',{class:'muted'},series?'Выберите, удалить только эту запись или также все последующие в серии.':'Запись будет удалена из расписания.'),el('div',{class:'delete-options'},button('Только эту запись',()=>perform('one'),'secondary'),series?button('Эту и все следующие',()=>perform('future'),'primary'):null,button('Отмена',()=>dialog.close(),'secondary')))
  openDialog(dialog)
}
function slotDialog(slot=null,at=null,until=null){
  if(!canAvailability())return
  const dialog=el('dialog',{class:'dialog lesson-editor'+(compactEditor?' compact-editor':'')})
  const rounded=new Date(at??Date.now());if(at==null){rounded.setMinutes(0,0,0);if(rounded.getTime()<Date.now())rounded.setHours(rounded.getHours()+1)}
  const start=slot?.start||rounded.toISOString(),end=slot?.end||new Date(until??Date.parse(start)+3600000).toISOString()
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},slot?'Изменить интервал':'Свободное время'),button(compactEditor?'Развернуть':'Компактно',()=>{compactEditor=!compactEditor;localStorage.setItem('calendar-ops-editor',compactEditor?'compact':'full');dialog.classList.toggle('compact-editor',compactEditor);form.querySelector('.editor-switch').textContent=compactEditor?'Развернуть':'Компактно'},'editor-switch'),button('×',()=>dialog.close(),'icon')),
    field('Тип интервала',select('kind',[['open','Свободен'],['blocked','Занят / закрыт']],slot?.kind||'open')),
    field('Начало',input('start','datetime-local',{value:localInput(start)})),field('Конец',input('end','datetime-local',{value:localInput(end)})),!slot?repeatFields():slot.series_id?el('p',{class:'form-hint'},'Еженедельная серия · изменение только этого интервала'):null,el('p',{class:'form-hint'},'Занятия и закрытые интервалы исключаются из свободного времени.'),el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Сохранить доступность'))
  attachOffsets(form)
  const update=async(method,data,scope='one')=>{try{await api('availability'+(slot?'/'+slot.id:'' )+(method==='DELETE'?'?scope='+scope:''),method,data);dialog.close();await refresh()}catch(error){form.querySelector('[role=alert]').textContent=error.message}}
  form.addEventListener('submit',async e=>{e.preventDefault();const submit=form.querySelector('button[type=submit]');submit.disabled=true;try{const start=new Date(form.elements.start.value).toISOString(),end=new Date(form.elements.end.value).toISOString();await update(slot?'PATCH':'POST',{start,end,kind:form.elements.kind.value,repeats:weeklyRepeats(form,start,end)})}catch(error){form.querySelector('[role=alert]').textContent=error.message}finally{submit.disabled=false}})
  if(slot)form.append(button('Удалить интервал',()=>deleteChoice(slot.series_id,'интервал',scope=>update('DELETE',undefined,scope)),'secondary'))
  dialog.append(form);openDialog(dialog)
}
function availabilityPanel(host){
  const own=canAvailability(),owner=availabilityOwner()
  const relevant=slots.filter(s=>s.tutor_id===owner&&Date.parse(s.end)>Date.now()).sort((a,b)=>a.start.localeCompare(b.start))
  const free=freeSlots.filter(s=>s.tutor_id===owner&&Date.parse(s.end)>Date.now())
  const panel=el('section',{class:'availability-panel'},el('div',{class:'availability-heading'},el('div',{},el('h3',{},own?'Моё свободное время':'Свободное время · '+(users.find(u=>u.id===owner)?.name||'Участник')),el('p',{class:'muted'},own?'Выделите время в календаре или добавьте интервал.':'Занятия уже исключены из свободных интервалов.')),own?button('+ Интервал',()=>slotDialog()):null,button('×',()=>{availabilityOpen=false;availabilityMode=false;render()},'icon')))
  if(own)panel.append(button(availabilityMode?'Завершить выбор':'Выделять на календаре',()=>{availabilityMode=!availabilityMode;view='calendar';render()},availabilityMode?'primary':'secondary'))
  const list=own?relevant:free
  panel.append(el('div',{class:'availability-list'},list.length?list.map(slot=>el('div',{class:'availability-row'},el('span',{},(slot.kind==='blocked'?'Закрыто · ':'')+dateRange(slot.start,slot.end)+(slot.series_id?' · ↻':'')),own?button('Изменить',()=>slotDialog(slot)):button('Назначить',()=>lessonDialog(null,Date.parse(slot.start))))):el('p',{class:'muted'},'Нет будущих интервалов.')))
  host.append(panel)
}
function avatarNode(user){return el('span',{class:'avatar'},user.avatar?el('img',{src:user.avatar,alt:''}):user.name.slice(0,1).toUpperCase())}
async function profileDialog(){
  if(offline||shared||embed)return
  const dialog=el('dialog',{class:'dialog'}),preview=avatarNode(account),file=el('input',{type:'file',accept:'image/png,image/jpeg,image/webp'})
  const telegramPanel=el('section',{class:'telegram-settings'},el('h3',{},'Telegram'),el('p',{class:'muted'},'Проверяем подключение…'))
  let avatar=account.avatar||'',pending=false
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},'Мой профиль'),button('×',()=>dialog.close(),'icon')),preview,field('Имя',input('name','text',{value:account.name,maxlength:'120'})),field('Аватар',file),button('Убрать аватар',()=>{avatar='';preview.replaceChildren(account.name[0]);file.value=''}),field('Редактор',select('editor',[['full','Большая модалка'],['compact','Компактная справа']],compactEditor?'compact':'full')),field('Масштаб календаря',select('density',[['960','Компактный'],['1440','Обычный'],['1920','Крупный']],String(gridHeight))),canAvailability()?button('Моё свободное время',()=>{dialog.close();view='calendar';availabilityOpen=true;availabilityMode=true;calendarView='week';render()}):null,telegramPanel,el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Сохранить'))
  async function updateTelegramPanel(){
    const heading=el('h3',{},'Telegram')
    telegramPanel.replaceChildren(heading,el('p',{class:'muted'},'Загружаем настройки…'))
    try{
      const status=await api('telegram/status')
      if(!status.configured){
        telegramPanel.replaceChildren(heading,el('p',{class:'muted'},'Telegram-бот пока не настроен на сервере. Администратору нужно задать TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME, TELEGRAM_WEBHOOK_SECRET и публичный HTTPS-адрес webhook.'))
        if(status.connected)telegramPanel.append(button('Удалить старую привязку',async()=>{try{await api('telegram/link','DELETE');await updateTelegramPanel();notice('Привязка Telegram удалена','success')}catch(error){notice(error.message,'error')}},'secondary'))
        return
      }
      if(status.connected){
        telegramPanel.replaceChildren(heading,el('p',{},'Подключён'+(status.username?' · @'+status.username:'')),el('p',{class:'muted'},'Уведомления о новых, изменённых и отменённых занятиях будут приходить сюда.'),button('Отключить Telegram',async()=>{try{await api('telegram/link','DELETE');await updateTelegramPanel();notice('Telegram отключён','success')}catch(error){notice(error.message,'error')}},'secondary'))
        return
      }
      const create=button('Подключить Telegram',async()=>{
        create.disabled=true
        try{
          const link=await api('telegram/link','POST',{timezone:Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'})
          telegramPanel.replaceChildren(heading,el('p',{},'Ссылка действует 15 минут и используется один раз.'),el('a',{href:link.url,target:'_blank',rel:'noopener noreferrer',class:'telegram-link'},'Открыть Telegram'),button('Скопировать ссылку',async()=>{try{await navigator.clipboard.writeText(link.url);notice('Ссылка скопирована','success')}catch{notice('Не удалось скопировать ссылку','error')}},'secondary'))
        }catch(error){notice(error.message,'error');create.disabled=false}
      },'primary')
      telegramPanel.replaceChildren(heading,el('p',{class:'muted'},'Подключите личный Telegram, чтобы получать изменения занятий и напоминания, даже когда календарь закрыт.'),create)
    }catch(error){telegramPanel.replaceChildren(heading,el('p',{class:'muted'},error.message))}
  }
  file.addEventListener('change',async()=>{if(!file.files[0])return;pending=true;try{const image=await createImageBitmap(file.files[0]),canvas=document.createElement('canvas');canvas.width=96;canvas.height=96;const size=Math.min(image.width,image.height);canvas.getContext('2d').drawImage(image,(image.width-size)/2,(image.height-size)/2,size,size,0,0,96,96);image.close();avatar=canvas.toDataURL('image/jpeg',.8);preview.replaceChildren(el('img',{src:avatar,alt:''}))}catch{form.querySelector('[role=alert]').textContent='Не удалось прочитать изображение'}finally{pending=false}})
  form.addEventListener('submit',async e=>{e.preventDefault();if(pending)return;try{await api('me','PATCH',{name:form.elements.name.value,avatar});compactEditor=form.elements.editor.value==='compact';gridHeight=Number(form.elements.density.value)||1440;localStorage.setItem('calendar-ops-editor',compactEditor?'compact':'full');localStorage.setItem('calendar-ops-grid-density-v2',String(gridHeight));dialog.close();await refresh();notice('Профиль сохранён','success')}catch(error){form.querySelector('[role=alert]').textContent=error.message}})
  dialog.append(form);openDialog(dialog);void updateTelegramPanel()
}
function archiveParticipant(user){
  const dialog=el('dialog',{class:'dialog details-dialog'})
  dialog.append(el('div',{class:'dialog-head'},el('h2',{},'Удалить участника?'),button('×',()=>dialog.close(),'icon')),el('p',{},user.name+' будет удалён из активного списка и потеряет доступ. История занятий и оплат останется. Будущие занятия необходимо перенести или удалить заранее.'),el('p',{class:'notice',role:'alert'}),el('div',{class:'delete-options'},button('Удалить участника',async()=>{try{await api((user.role==='tutor'?'tutors/':'students/')+user.id,'DELETE');dialog.close();await refresh();notice('Участник удалён; история сохранена')}catch(error){dialog.querySelector('[role=alert]').textContent=error.message}},'primary'),button('Отмена',()=>dialog.close())))
  openDialog(dialog)
}
function studentProfile(student){
  const dialog=el('dialog',{class:'dialog details-dialog'})
  const items=lessons.filter(l=>l.student_id===student.id&&activeLesson(l))
  const history=items.filter(occurred).sort((a,b)=>b.start.localeCompare(a.start))
  const upcoming=items.filter(l=>!occurred(l)).sort((a,b)=>a.start.localeCompare(b.start))
  const admin=account.role==='admin'
  const notes=el('textarea',{name:'description',maxlength:'2000',rows:'5'},student.description||'')
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},student.name),button('×',()=>dialog.close(),'icon')),
    admin?field('Предмет',select('subject',Object.entries(subjects),student.subject||'unspecified')):el('p',{},subjectLabel(student.subject)),
    admin?field('Описание ученика',notes):el('p',{},student.description||'Описание не добавлено'),
    el('p',{},'Прошло по расписанию: '+history.length+' · Предстоит: '+upcoming.length),
    el('h3',{},'История занятий'),history.length?history.map(l=>el('p',{},dateRange(l.start,l.end)+' · '+l.title+' · '+l.tutor_name)):el('p',{class:'muted'},'Прошедших занятий нет'),
    el('h3',{},'Предстоящие занятия'),upcoming.length?upcoming.map(l=>el('p',{},dateRange(l.start,l.end)+' · '+l.title)):el('p',{class:'muted'},'Предстоящих занятий нет'),
    admin?el('button',{type:'submit',class:'primary'},'Сохранить'):null,el('p',{role:'alert',class:'notice'}))
  form.addEventListener('submit',async e=>{e.preventDefault();if(!admin)return;try{await api('students/'+student.id,'PATCH',{subject:form.elements.subject.value,description:notes.value});dialog.close();await refresh()}catch(error){form.querySelector('[role=alert]').textContent=error.message}})
  dialog.append(form);openDialog(dialog)
}
function editTutor(tutor){
  const dialog=el('dialog',{class:'dialog'}),form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},tutor.name),button('×',()=>dialog.close(),'icon')),languageChecks(tutor.languages),field('Стоимость занятия по умолчанию, ₽',moneyInput('default_price_cents',tutor.default_price_cents)),field('Выплата за занятие по умолчанию, ₽',moneyInput('default_payout_cents',tutor.default_payout_cents)),el('p',{class:'form-hint'},'Тарифы применяются к новым занятиям; старые суммы не меняются.'),el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Сохранить'))
  form.addEventListener('submit',async e=>{e.preventDefault();try{await api('tutors/'+tutor.id,'PATCH',{languages:new FormData(form).getAll('languages'),default_price_cents:toCents(form.elements.default_price_cents.value),default_payout_cents:toCents(form.elements.default_payout_cents.value)});dialog.close();await refresh()}catch(error){form.querySelector('[role=alert]').textContent=error.message}})
  dialog.append(form);openDialog(dialog)
}
function studentDialog(){
  if(account.role!=='admin')return
  const dialog=el('dialog',{class:'dialog'})
  const tutorSelect=select('tutor_id',[['','Без закрепления'],...tutorOptions()],selectedTutor);tutorSelect.required=false
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},'Добавить ученика'),button('×',()=>dialog.close(),'icon')),field('Имя',input('name','text',{maxlength:'120'})),field('Предмет',select('subject',Object.entries(subjects),'unspecified')),field('Описание ученика',el('textarea',{name:'description',maxlength:'2000',rows:'4'})),account.role==='admin'?field('Репетитор',tutorSelect):null,el('p',{class:'form-hint'},'Регистрация не нужна. Ученик сразу доступен для записи.'),el('p',{role:'alert',class:'notice'}),el('button',{type:'submit',class:'primary'},'Создать'))
  form.addEventListener('submit',async e=>{e.preventDefault();try{await api('students','POST',Object.fromEntries(new FormData(form)));dialog.close();await refresh();notice('Ученик добавлен')}catch(error){form.querySelector('[role=alert]').textContent=error.message}})
  dialog.append(form);openDialog(dialog)
}
function accessDialog(student){
  const dialog=el('dialog',{class:'dialog'}),out=el('div',{class:'invite-output',role:'status'})
  const issue=async(kind,method='POST')=>{try{
    const data=await api('students/'+student.id+'/access',method,{kind})
    if(method==='DELETE'){out.textContent='Доступ отозван';return}
    const link=location.origin+(kind==='share'?'/schedule#code=':'/#invite=')+encodeURIComponent(data.code)
    const value=el('input',{readonly:'',value:link,'aria-label':'Личная ссылка'})
    out.replaceChildren(el('p',{},kind==='share'?'Личная ссылка действует 30 дней. Любой, у кого она есть, видит расписание.':'Одноразовая ссылка действует 7 дней. Ученик сам задаст логин и пароль.'),kind==='claim'?el('p',{},'Код: '+data.code):null,value,button('Копировать',async()=>{try{await navigator.clipboard.writeText(link)}catch{value.select()}}))
  }catch(error){out.textContent=error.message}}
  dialog.append(el('div',{class:'dialog-head'},el('h2',{},student.name),button('×',()=>dialog.close(),'icon')),el('div',{class:'form'},button('Личная ссылка на расписание',()=>issue('share'),'primary'),button('Отозвать ссылку',()=>issue('share','DELETE')),student.guest?button('Пригласить создать аккаунт',()=>issue('claim')):null,student.guest?button('Отозвать приглашение',()=>issue('claim','DELETE')):null,out))
  openDialog(dialog)
}
function helpPanel(host){
  host.append(el('section',{class:'help-panel'},el('h2',{},'Как пользоваться календарём'),el('p',{},'Нажмите свободную ячейку или выделите мышью интервал. Правый клик на свободном времени также открывает создание. Нажмите занятие для подробностей. Перетащите событие мышью, чтобы изменить день или время; потяните верхний или нижний край, чтобы изменить длительность. Шаг — 15 минут.'),el('h3',{},'Репетитор'),el('p',{},'В профиле или кнопкой «Указать свободное время» включите режим выбора, выделите интервал и сохраните. Ученик тоже может отмечать время. Занятые уроками часы и закрытые интервалы автоматически исключаются. Для еженедельной серии выберите число недель.'),el('h3',{},'Ученики и оплата'),el('p',{},'Администратор создаёт и закрепляет учеников; репетитор работает только с назначенными учениками. Выберите его в занятии, отметьте договорённость и оплату. Администратор выдаёт личную ссылку или приглашение.'),el('h3',{},'Горячие клавиши'),el('p',{},'N — новое занятие, A — свободное время, Esc — закрыть диалог. Масштаб и формат редактора меняются в профиле. Кнопка «Сегодня» возвращает текущую дату.')))
}
function inviteDialog(){
  const dialog=el('dialog',{class:'dialog'})
  const form=el('form',{class:'form'},el('div',{class:'dialog-head'},el('h2',{},'Пригласить'),button('×',()=>dialog.close(),'icon')),field('Роль',select('role',[['tutor','Репетитор'],['student','Ученик']],'tutor')),languageChecks(),el('button',{class:'primary',type:'submit'},'Создать одноразовый код'),el('div',{class:'invite-output',role:'status'}))
  const syncRole=()=>{form.querySelector('fieldset').hidden=form.elements.role.value!=='tutor'};form.elements.role.addEventListener('change',syncRole);syncRole()
  form.addEventListener('submit',async e=>{e.preventDefault();const out=form.querySelector('.invite-output');try{const fd=new FormData(form);const data=await api('invites','POST',{role:fd.get('role'),languages:fd.getAll('languages')});out.replaceChildren(el('p',{},'Код действует 7 дней, используется один раз. Учитывается регистр символов.'),el('input',{readonly:'',value:data.code,'aria-label':'Пригласительный код'}),button('Копировать ссылку',async()=>{try{await navigator.clipboard.writeText(location.origin+'/#invite='+encodeURIComponent(data.code))}catch{out.querySelector('input').select()}}))}catch(error){out.textContent=error.message}})
  dialog.append(form);openDialog(dialog)
}
function card(l){return el('button',{type:'button',class:'lesson status-'+statusOf(l)+' type-'+typeOf(l)+' color-'+(l.color||'auto'),onclick:()=>lessonDialog(l)},el('span',{class:'muted'},timeRange(l.start,l.end)),el('strong',{},l.title),el('small',{},l.tutor_name+' · '+l.student_name+' · '+subjectLabel(l.subject)),el('div',{class:'lesson-badges'},statusBadge(statusOf(l)),typeBadge(l),shared?null:paymentBadge(l),!shared&&l.receipt_received===1?el('span',{class:'receipt-badge'},'Чек ✓'):null))}
function board(host){
  const groups=new Map()
  for(const lesson of visible()){const d=new Date(lesson.start),key=d.getFullYear()+'-'+d.getMonth()+'-'+d.getDate();if(!groups.has(key))groups.set(key,{date:d,lessons:[]});groups.get(key).lessons.push(lesson)}
  const grid=el('div',{class:'board'})
  for(const {date,lessons:items} of groups.values())grid.append(el('section',{class:'column'},el('h3',{},dayFmt.format(date),el('span',{},items.length)),items.map(card)))
  host.append(groups.size?grid:el('div',{class:'empty'},'Занятий пока нет.'))
}
function adminStats(host){
  const filters=el('div',{class:'stats-filters'},field('Месяц',input('stats_month','month',{value:statsMonth})),field('Репетитор',select('stats_tutor',[['','Все'],...tutorOptions()],statsTutor)),field('Язык',select('stats_subject',[['','Все'],...Object.entries(languages),['unspecified','Не указан']],statsSubject)),field('Ученик',select('stats_student',[['','Все'],...studentOptions()],statsStudent)))
  const change=(name,set)=>filters.querySelector('[name='+name+']').addEventListener('change',e=>{set(e.target.value);render()})
  filters.append(button('Показать месяц',()=>{const v=filters.querySelector('[name=stats_month]').value;if(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(v)){statsMonth=v;render()}else notice('Выберите месяц и год')}))
  change('stats_tutor',v=>statsTutor=v);change('stats_subject',v=>statsSubject=v);change('stats_student',v=>statsStudent=v)
  filters.append(button('Сбросить',()=>{statsMonth=localInput(new Date()).slice(0,7);statsTutor='';statsSubject='';statsStudent='';render()}))
  const now=Date.now(),bounds=monthBounds(statsMonth)
  const relevant=lessons.filter(l=>(!statsTutor||l.tutor_id===statsTutor)&&(!statsSubject||l.subject===statsSubject)&&(!statsStudent||l.student_id===statsStudent))
  const current=summarize(relevant,bounds.start,bounds.end,now)
  const next30=new Date(now);next30.setDate(next30.getDate()+30)
  const forecast=summarize(relevant,now,next30.getTime(),now)
  const allStudents=users.filter(u=>u.role==='student'),allTutors=users.filter(u=>u.role==='tutor')
  const school=summarize(lessons,bounds.start,bounds.end,now)
  const kpi=(label,value,hint)=>el('article',{class:'stats-kpi'},el('span',{class:'muted'},label),el('strong',{},value),el('small',{},hint))
  const metricMoney=(value,count)=>count?money(value):'—'
  host.append(el('div',{class:'stats-dashboard'},el('h2',{},'Обзор школы'),el('p',{class:'muted'},'Учёт по дате начала занятия · RUB (₽) · '+statsMonth),filters,
    el('section',{class:'stats-kpis'},kpi('Всего учеников',allStudents.length,'Вся школа, вне фильтров'),kpi('Всего репетиторов',allTutors.length,'Вся школа, вне фильтров'),kpi('Учеников за период',current.students,'С занятиями по фильтрам'),kpi('Занятий',current.count,current.elapsed+' прошло · '+current.upcoming+' предстоит'),kpi('Часы занятий',current.hours.toFixed(1),'По длительности записей'),kpi('Оплаченная выручка',metricMoney(current.paid,current.paidKnown),current.paidCount+' оплачено; по дате урока'),kpi('Не оплачено за прошедшие',metricMoney(current.debt,current.debtKnown),current.debtCount+' записей без оплаты'),kpi('Плановая выручка',metricMoney(current.revenue,current.priced),'Все активные записи месяца'),kpi('Плановые выплаты',metricMoney(current.payout,current.payoutKnown),'Расчётные, не фактические'),kpi('Валовая маржа плана',metricMoney(current.margin,current.bothKnown),'Только записи с обеими суммами'),kpi('Прогноз на 30 дней',metricMoney(forecast.revenue,forecast.priced),forecast.count+' записей · включая предварительные'),kpi('К получению за 30 дней',metricMoney(forecast.unpaid,forecast.unpaidKnown),'Из будущих неоплаченных записей')),
    el('p',{class:'stats-note'},'Стоимость заполнена для '+current.priced+' из '+current.count+' занятий; выплаты — '+current.payoutKnown+' из '+current.count+'. Прогноз включает только записанные занятия; неизвестные суммы не считаются нулём. Маржа не учитывает налоги и другие расходы. Оплата отмечается вручную.'),
    el('section',{class:'stats-section'},el('h3',{},'Динамика по месяцам'),monthlyChart(relevant,statsMonth,now)),
    el('section',{class:'stats-section'},el('h3',{},'По предметам'),statsTable(groupStats(relevant,bounds.start,bounds.end,now,l=>l.subject||'unspecified'),subjectLabel)),
    el('section',{class:'stats-section'},el('h3',{},'По репетиторам'),statsTable(groupStats(relevant,bounds.start,bounds.end,now,l=>l.tutor_id),id=>users.find(u=>u.id===id)?.name||lessons.find(l=>l.tutor_id===id)?.tutor_name||id)),
    el('section',{class:'stats-section'},el('h3',{},'По ученикам'),statsTable(groupStats(relevant,bounds.start,bounds.end,now,l=>l.student_id),id=>users.find(u=>u.id===id)?.name||lessons.find(l=>l.student_id===id)?.student_name||id)),
    el('section',{class:'stats-section'},el('h3',{},'Участники без занятий за период'),el('p',{},'Ученики: '+allStudents.filter(u=>!school.studentIds.has(u.id)).length+' из '+allStudents.length+' (вся школа)'),el('p',{},'Репетиторы: '+allTutors.filter(u=>!school.tutorIds.has(u.id)).length+' из '+allTutors.length+' (вся школа)'))))
}
function statsTable(rows,label){
  const moneyCell=(v,n)=>n?money(v):'—'
  return el('div',{class:'stats-table-scroll'},el('table',{class:'stats-table'},el('thead',{},el('tr',{},['Название','Ученики','Занятия','Часы','Оплачено','План','Выплаты','Маржа','Тарифы'].map(v=>el('th',{scope:'col'},v)))),el('tbody',{},rows.length?rows.map(({key,stats:s})=>el('tr',{},[label(key),s.students,s.count,s.hours.toFixed(1),moneyCell(s.paid,s.paidKnown),moneyCell(s.revenue,s.priced),moneyCell(s.payout,s.payoutKnown),moneyCell(s.margin,s.bothKnown),s.priced+'/'+s.count].map((v,i)=>el(i===0?'th':'td',i===0?{scope:'row'}:{},v)))):el('tr',{},el('td',{colspan:'9',class:'muted'},'Нет занятий за период')))))
}
function monthlyChart(lessons,month,now){
  const [year,m]=month.split('-').map(Number),months=Array.from({length:6},(_,i)=>{const d=new Date(year,m-1-5+i,1),key=localInput(d).slice(0,7),b=monthBounds(key);return {key,stats:summarize(lessons,b.start,b.end,now)}})
  const max=Math.max(1,...months.map(({stats:s})=>Math.max(s.paid,s.revenue)))
  return el('div',{class:'stats-chart'},months.map(({key,stats:s})=>el('div',{class:'stats-chart-row'},el('span',{},key),el('div',{class:'stats-bars'},el('div',{class:'stats-bar plan',style:'width:'+s.revenue/max*100+'%','aria-label':'План '+money(s.revenue)}),el('div',{class:'stats-bar paid',style:'width:'+s.paid/max*100+'%','aria-label':'Оплачено '+money(s.paid)})),el('small',{},s.priced?(s.paidKnown?money(s.paid):'—')+' / '+money(s.revenue):'Нет тарифов'))),el('p',{class:'muted'},'Синий — план; зелёный — оплачено. Суммы по дате урока.'))
}
function render(){
  dispose();root.replaceChildren()
  const admin=account.role==='admin'&&!offline&&!embed&&!shared
  const sidebar=el('aside',{class:'sidebar'},brand(),el('button',{type:'button',class:'workspace',onclick:profileDialog},avatarNode(account),el('div',{},el('strong',{},account.name),el('small',{},roles[account.role]))),el('nav',{},button('▦  Календарь',()=>{view='calendar';render()},view==='calendar'?'active':'nav'),button('▤  Доска',()=>{view='board';render()},view==='board'?'active':'nav'),!shared&&!embed?button('◫  Статистика',()=>{view='stats';render()},view==='stats'?'active':'nav'):null,button('?  Помощь',()=>{view='help';render()},view==='help'?'active':'nav'),(admin||account.role==='tutor')?button('♧  Участники',()=>{view='users';render()},view==='users'?'active':'nav'):null),el('div',{class:'sidebar-bottom'},themeButton(),el('span',{class:'muted'},offline?'● Офлайн':'● Подключено'),button(offline?'Закрыть офлайн':'Выйти',async()=>{dropCache();if(!offline)try{await api('logout','POST')}catch(error){notice(error.message);return}account=null;lessons=[];users=[];slots=[];freeSlots=[];offline=false;dispose();view='calendar';resetFilters();loginPage()},'nav')))
  const toolbar=el('div',{class:'toolbar'},el('div',{class:'workspace-title'},el('h1',{},view==='users'?'Участники':view==='board'?'Доска занятий':view==='stats'?'Статистика':view==='help'?'Помощь':'Расписание'),clock()),el('div',{class:'actions'},!embed&&!shared?button(fullscreen?'↙ В рабочее пространство':'↗ На весь экран',()=>{location.href=fullscreen?'/':'/calendar'}):null,(fullscreen||shared||embed)?themeButton():null,fullscreen?button('Профиль',profileDialog):null,admin&&view==='users'?button('+ Ученик',studentDialog,'primary'):null,admin&&view==='users'?button('Пригласить',inviteDialog):null,admin&&view==='users'?button('Закрепить ученика',assignmentDialog):null,canEdit()&&view!=='users'?button('+ Занятие',()=>lessonDialog(),'primary'):null))
  const main=el('main',{class:'workspace-main'},toolbar,el('div',{id:'notice',role:'status',class:'notice'},offline?'Офлайн-копия. Изменения недоступны.':'')) 
  if(view==='help'&&!embed&&!offline&&!shared){const toggle=el('input',{type:'checkbox'});toggle.checked=optedIn();toggle.addEventListener('change',()=>{if(toggle.checked){try{localStorage.setItem(CACHE+'-enabled','1');snapshot()}catch{notice('Хранилище недоступно')}}else dropCache()});main.append(el('label',{class:'offline-option'},toggle,'Сохранять расписание на этом устройстве для офлайн-доступа'))}
  if(!embed&&view==='stats'&&!admin)main.append(el('section',{class:'metrics'},...Object.entries(statuses).map(([status,label])=>el('button',{type:'button',class:'metric status-'+status+(selectedStatus===status?' selected':''),'aria-pressed':String(selectedStatus===status),onclick:()=>{selectedStatus=selectedStatus===status?'':status;render()}},statusBadge(status),el('strong',{},visible(false).filter(l=>statusOf(l)===status).length),el('span',{class:'sr-only'},label)))))
  const host=el('section',{class:'surface'})
  if(['calendar','board'].includes(view)){
    const filters=el('div',{class:'filter'})
    if(admin){const tutor=select('tutor_filter',[['','Все репетиторы'],...tutorOptions()],selectedTutor);tutor.addEventListener('change',()=>{selectedTutor=tutor.value;render()});filters.append(field('Репетитор',tutor))}
    if(account.role!=='student'&&!embed){const student=select('student_filter',[['','Все ученики'],...studentOptions()],selectedStudent);student.addEventListener('change',()=>{selectedStudent=student.value;render()});filters.append(field('Ученик',student))}
    const status=select('status_filter',[['','Все статусы'],...Object.entries(statuses)],selectedStatus);status.addEventListener('change',()=>{selectedStatus=status.value;render()});filters.append(field('Статус',status))
    const type=select('type_filter',[['','Все типы'],...Object.entries(lessonTypes)],selectedType);type.addEventListener('change',()=>{selectedType=type.value;render()});filters.append(field('Тип',type))
    const payment=select('payment_filter',[['','Вся оплата'],...Object.entries(paymentStatuses)],selectedPayment);payment.addEventListener('change',()=>{selectedPayment=payment.value;render()});if(!shared)filters.append(field('Оплата',payment))
    if(selectedTutor||selectedStudent||selectedStatus||selectedPayment||selectedType)filters.append(button('Сбросить',()=>{selectedTutor='';selectedStudent='';selectedStatus='';selectedPayment='';selectedType='';render()},'secondary'))
    const controlsBar=el('div',{class:'calendar-tools'},button(filtersOpen?'Скрыть фильтры':'Фильтры',()=>{filtersOpen=!filtersOpen;render()},'secondary'),!shared&&!embed&&canAvailability()?button(availabilityMode?'Закончить выбор':'Указать свободное время',()=>{availabilityMode=!availabilityMode;availabilityOpen=availabilityMode;view='calendar';render()},availabilityMode?'primary':'secondary'):null,admin&&(selectedTutor||selectedStudent)?button(availabilityOpen?'Скрыть свободное время':'Свободное время',()=>{availabilityOpen=!availabilityOpen;render()},'secondary'):null)
    host.append(controlsBar);if(filtersOpen||view==='board')host.append(filters);else if(admin){const quick=select('quick_tutor',[['','Все репетиторы'],...tutorOptions()],selectedTutor);quick.setAttribute('aria-label','Репетитор');quick.addEventListener('change',()=>{selectedTutor=quick.value;render()});controlsBar.prepend(quick)}
    if(!shared&&(filtersOpen||view==='board'))host.append(el('div',{class:'calendar-legend'},...Object.keys(statuses).map(statusBadge),el('span',{class:'type-badge type-trial'},'Пробное'),el('span',{class:'payment-badge payment-paid'},'✓ Оплачено'),el('span',{class:'payment-badge payment-unpaid'},'○ Не оплачено')))
  }
  if(availabilityOpen&&['calendar','board'].includes(view)&&!embed&&!offline&&!shared){
    if(showAvailability())availabilityPanel(host)
    else host.append(el('p',{class:'availability-hint'},'Выберите репетитора или ученика, чтобы увидеть свободное время.'))
  }
  main.append(host)
  root.append(el('div',{class:(embed||fullscreen||shared?'layout embedded':'layout')+(view==='calendar'?' calendar-layout':'')},(embed||fullscreen||shared)?null:sidebar,main))
  if(view==='users'&&!admin&&account.role!=='tutor'){view='calendar';render();return}
  if(view==='users'){host.append(el('div',{class:'people-tools'},button('Карточки',()=>{peopleView='cards';localStorage.setItem('calendar-ops-people',peopleView);render()},peopleView==='cards'?'primary':'secondary'),button('Список',()=>{peopleView='list';localStorage.setItem('calendar-ops-people',peopleView);render()},peopleView==='list'?'primary':'secondary')),el('div',{class:'people '+(peopleView==='cards'?'people-cards':'people-list')},users.map(u=>el('article',{},avatarNode(u),el('div',{},el('strong',{},u.name),el('small',{},u.guest?'Без аккаунта':u.role==='student'?'Аккаунт активирован':u.username||roles[u.role]),u.role==='student'?el('small',{},subjectLabel(u.subject)+' · '+(u.tutors?.map(t=>t.name).join(', ')||'Не закреплён')):null),el('span',{class:'pill'},roles[u.role]),admin&&u.role==='student'?button('Доступ',()=>accessDialog(u)):null,u.role==='student'?button('Карточка',()=>studentProfile(u)):null,admin&&u.role==='tutor'?button('Языки',()=>editTutor(u)):null,admin&&u.role==='tutor'?button('Расписание',()=>{selectedTutor=u.id;selectedStudent='';view='calendar';availabilityOpen=true;render()}):null,admin&&u.role==='student'?button('Расписание',()=>{selectedStudent=u.id;selectedTutor='';view='calendar';availabilityOpen=true;render()}):null,admin&&u.role!=='admin'?button('Удалить',()=>archiveParticipant(u)):null))));return}
  if(view==='help'){helpPanel(host);return}
  if(view==='stats'&&admin){adminStats(host);return}
  if(view==='stats'){host.append(el('div',{class:'metrics'},el('article',{},el('span',{class:'muted'},'Прошло по расписанию'),el('strong',{},lessons.filter(occurred).length)),el('article',{},el('span',{class:'muted'},'Предстоит'),el('strong',{},lessons.filter(l=>activeLesson(l)&&!occurred(l)).length)),...Object.entries(paymentStatuses).map(([key,label])=>el('article',{},el('span',{class:'muted'},label),el('strong',{},lessons.filter(l=>activeLesson(l)&&paymentOf(l)===key).length))),el('article',{},el('span',{class:'muted'},'Пробные'),el('strong',{},lessons.filter(l=>activeLesson(l)&&typeOf(l)==='trial').length))));return}
  if(view==='board'){board(host);return}
  const mount=el('div',{class:'calendar-host'+(canGrid()?' editable-grid':'')})
  const side=host.querySelector('.availability-panel'),calendarArea=el('div',{class:'calendar-area'+(side?' with-availability':'')},mount,side);host.append(calendarArea)
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC'
  controls=createCalendarControlsPlugin()
  const calendars=Object.fromEntries(Object.entries({...statusColors,open:['#15803d','#dcfce7','#14532d'],blocked:['#b91c1c','#fee2e2','#7f1d1d']}).map(([key,[main,container,onContainer]])=>[key,{colorName:key,lightColors:{main,container,onContainer},darkColors:{main,container:'#263142',onContainer:'#f0f3f8'}}]))
  calendar=createCalendar({locale:'ru-RU',timezone:zone,firstDayOfWeek:1,views:[createViewDay(),createViewWeek(),createViewMonthGrid(),createViewList()],defaultView:calendarView||(matchMedia('(max-width: 700px)').matches?'day':'week'),...(selectedDate?{selectedDate}:{}),plugins:[controls,createCurrentTimePlugin()],calendars,isDark:theme==='dark',weekOptions:{gridStep:60,gridHeight,timeAxisFormatOptions:{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}},
    backgroundEvents:showAvailability()&&!availabilityMode?[...freeSlots.filter(s=>s.tutor_id===availabilityOwner()).map(s=>({...s,kind:'open'})),...slots.filter(s=>s.tutor_id===availabilityOwner()&&s.kind==='blocked')].map(s=>({start:Temporal.Instant.from(s.start).toZonedDateTimeISO(zone),end:Temporal.Instant.from(s.end).toZonedDateTimeISO(zone),style:{backgroundColor:s.kind==='blocked'?(theme==='dark'?'#48252b':'#fee2e2'):(theme==='dark'?'#153b2a':'#dcfce7'),border:'1px dashed '+(s.kind==='blocked'?'#b91c1c':'#32794f'),pointerEvents:'none'},title:s.kind==='blocked'?'Закрыто':'Свободное время'})):[],
    events:visible().map(l=>({id:l.id,title:(account.role==='student'?l.tutor_name:l.student_name)+' · '+subjectLabel(l.subject)+(account.role==='admin'&&!selectedTutor?' · '+l.tutor_name:'')+(l.series_id?' ↻':''),calendarId:statusOf(l),_options:{additionalClasses:['lesson-event','status-'+statusOf(l),'type-'+typeOf(l),'payment-'+paymentOf(l),'subject-'+l.subject,'color-'+(l.color||'auto')]},start:Temporal.Instant.from(l.start).toZonedDateTimeISO(zone),end:Temporal.Instant.from(l.end).toZonedDateTimeISO(zone),description:[statuses[statusOf(l)],lessonTypes[typeOf(l)],shared?'':paymentStatuses[paymentOf(l)],l.tutor_name,l.student_name,subjectLabel(l.subject),timeRange(l.start,l.end)].filter(Boolean).join(' · ')})).concat(availabilityMode&&canAvailability()?slots.filter(s=>s.tutor_id===account.id).map(s=>({id:'slot-'+s.id,title:(s.kind==='blocked'?'Закрыто':'Свободен')+(s.series_id?' ↻':''),calendarId:s.kind,_options:{additionalClasses:['slot-event','slot-'+s.kind]},start:Temporal.Instant.from(s.start).toZonedDateTimeISO(zone),end:Temporal.Instant.from(s.end).toZonedDateTimeISO(zone)})):[]),
    callbacks:{onEventClick(event){if(Date.now()<suppressClickUntil)return;if(String(event.id).startsWith('slot-')&&canAvailability()){const slot=slots.find(s=>'slot-'+s.id===event.id);if(slot)slotDialog(slot);return}const lesson=lessons.find(l=>l.id===event.id);if(lesson)lessonDialog(lesson)},onClickDate(date){if(canGrid()){const at=Number(date.toPlainDateTime({hour:9}).toZonedDateTime(zone).epochMilliseconds);availabilityMode?slotDialog(null,at):lessonDialog(null,at)}},onClickDateTime(dateTime){if(Date.now()<suppressClickUntil)return;const at=Number(dateTime.round({smallestUnit:'minute',roundingIncrement:15,roundingMode:'floor'}).epochMilliseconds);if(availabilityMode&&canAvailability())slotDialog(null,at);else if(canEdit())lessonDialog(null,at)}}})
  calendar.render(mount)
  mount.addEventListener('click',e=>{if(!e.target.closest('.sx__today-button'))return;const today=Temporal.Now.plainDateISO(zone);controls?.setDate(today);selectedDate=today;requestAnimationFrame(()=>{const scroll=mount.querySelector('.sx__view-container'),grid=mount.querySelector('.sx__week-grid');if(scroll&&grid){const now=Temporal.Now.zonedDateTimeISO(zone),minute=now.hour*60+now.minute;scroll.scrollTo({top:Math.max(0,grid.offsetTop+grid.clientHeight*minute/1440-scroll.clientHeight/3),behavior:'smooth'})}})})
  installGridInteractions(mount,zone)
}
function installGridInteractions(mount,zone){
  const step=15, last=1440-step
  let drag=null,preview=null,saving=false
  const dateKey=ms=>Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone).toPlainDate().toString()
  const wallMinute=ms=>{const z=Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(zone);return z.hour*60+z.minute+z.second/60}
  const rawMinute=(day,y)=>{const rect=day.getBoundingClientRect();return Math.max(0,Math.min(1440,(y-rect.top)/rect.height*1440))}
  const floorMinute=(day,y)=>Math.min(last,Math.floor(rawMinute(day,y)/step)*step)
  const snapMinute=value=>Math.max(0,Math.min(1440,Math.round(value/step)*step))
  const at=(day,minute)=>Temporal.PlainDate.from(day.dataset.timeGridDate).add({days:minute===1440?1:0}).toPlainDateTime({hour:Math.floor(minute%1440/60),minute:minute%60}).toZonedDateTime(zone).epochMilliseconds
  const dayAt=x=>Array.from(mount.querySelectorAll('[data-time-grid-date]')).find(day=>{const r=day.getBoundingClientRect();return x>=r.left&&x<r.right})
  const create=(start,end)=>{if(availabilityMode&&canAvailability())slotDialog(null,start,end);else if(canEdit())lessonDialog(null,start,end?new Date(end).toISOString():undefined,!!end)}
  const cleanup=()=>{drag?.event?.classList.remove('drag-source');mount.classList.remove('grid-dragging');preview?.remove();preview=null;drag=null}
  const draw=(day,start,end,kind)=>{
    if(!preview)preview=el('div',{class:'range-preview '+(kind==='select'?'':'event-drag-preview')})
    if(preview.parentElement!==day)day.append(preview)
    const key=day.dataset.timeGridDate,top=dateKey(start)<key?0:wallMinute(start),bottom=dateKey(end)>key?1440:wallMinute(end)
    preview.style.top=top/1440*100+'%';preview.style.height=Math.max(step,bottom-top)/1440*100+'%'
    preview.textContent=timeFmt.format(new Date(start))+' – '+timeFmt.format(new Date(end))
  }
  const proposal=(d,e)=>{
    if(d.kind==='select'){
      const minute=floorMinute(d.day,e.clientY),start=at(d.day,Math.min(d.minute,minute)),end=at(d.day,Math.max(d.minute,minute)+step)
      return {day:d.day,start,end}
    }
    if(d.kind==='move'){
      const day=dayAt(e.clientX);if(!day)return null
      const rect=day.getBoundingClientRect();if(e.clientY<rect.top||e.clientY>rect.bottom)return null
      const minute=Math.min(last,snapMinute(rawMinute(day,e.clientY)-d.offset)),start=at(day,minute)
      return {day,start,end:start+(d.end-d.start)}
    }
    const boundary=at(d.day,snapMinute(rawMinute(d.day,e.clientY)))
    if(d.kind==='resize-end')return boundary>d.start?{day:d.day,start:d.start,end:boundary}:null
    return boundary<d.end?{day:d.day,start:boundary,end:d.end}:null
  }
  mount.addEventListener('pointerdown',e=>{
    if(!canGrid()||saving||e.button!==0||e.pointerType==='touch'||drag)return
    const day=e.target.closest('[data-time-grid-date]');if(!day)return
    const event=e.target.closest('.sx__event')
    if(event){
      if(availabilityMode||!event.classList.contains('sx__time-grid-event'))return
      const lesson=lessons.find(l=>l.id===event.dataset.eventId);if(!lesson)return
      const start=Date.parse(lesson.start),end=Date.parse(lesson.end),rect=event.getBoundingClientRect()
      const key=day.dataset.timeGridDate,startsHere=dateKey(start)===key,endsHere=dateKey(end)===key||(dateKey(end)===Temporal.PlainDate.from(key).add({days:1}).toString()&&wallMinute(end)===0)
      const edge=Math.min(7,rect.height/4)
      const kind=endsHere&&e.clientY>=rect.bottom-edge?'resize-end':startsHere&&e.clientY<=rect.top+edge?'resize-start':startsHere?'move':null
      if(!kind)return
      drag={day,event,lesson,kind,start,end,offset:rawMinute(day,e.clientY)-wallMinute(start),x:e.clientX,y:e.clientY,pointer:e.pointerId}
    }else drag={day,kind:'select',minute:floorMinute(day,e.clientY),x:e.clientX,y:e.clientY,pointer:e.pointerId}
    try{(event||day).setPointerCapture(e.pointerId)}catch{}
  })
  mount.addEventListener('pointermove',e=>{
    if(!canGrid()||availabilityMode&&!drag)return
    if(!drag){
      const event=e.target.closest('.sx__time-grid-event')
      if(event){const r=event.getBoundingClientRect(),edge=Math.min(7,r.height/4);event.style.cursor=e.clientY<=r.top+edge||e.clientY>=r.bottom-edge?'ns-resize':'grab'}
      return
    }
    if(e.pointerId!==drag.pointer||!drag.moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<5)return
    e.preventDefault();drag.moved=true;mount.classList.add('grid-dragging');drag.event?.classList.add('drag-source')
    const next=proposal(drag,e)
    if(!next){preview?.remove();preview=null;return}
    draw(next.day,next.start,next.end,drag.kind)
  })
  mount.addEventListener('pointerup',async e=>{
    if(!drag||e.pointerId!==drag.pointer)return
    const d=drag,moved=d.moved,next=moved?proposal(d,e):null;cleanup()
    if(!moved)return
    suppressClickUntil=Date.now()+500
    if(!next)return
    if(d.kind==='select'){create(next.start,next.end);return}
    if(next.start===d.start&&next.end===d.end)return
    saving=true
    try{await api('lessons/'+d.lesson.id,'PATCH',{start:new Date(next.start).toISOString(),end:new Date(next.end).toISOString(),revision:d.lesson.revision});await refresh();notice('Время занятия изменено')}
    catch(error){notice(error.message)}
    finally{saving=false}
  })
  mount.addEventListener('pointercancel',cleanup)
  mount.addEventListener('lostpointercapture',cleanup)
  mount.addEventListener('contextmenu',e=>{if(!canGrid()||saving||e.target.closest('.sx__event'))return;const day=e.target.closest('[data-time-grid-date]');if(day){e.preventDefault();create(at(day,floorMinute(day,e.clientY)))}})
  mount.addEventListener('pointerover',e=>{const event=e.target.closest('[data-event-id]');if(!event)return;const l=lessons.find(x=>x.id===event.dataset.eventId);if(l)event.title=[l.title,l.student_name,l.tutor_name,statuses[statusOf(l)],lessonTypes[typeOf(l)],shared?'':paymentStatuses[paymentOf(l)],subjectLabel(l.subject),timeRange(l.start,l.end)].filter(Boolean).join(' · ')})
}
async function refresh(){
  try{
    if(shared){const code=new URLSearchParams(location.hash.slice(1)).get('code')||'';const data=await api('shared-schedule','POST',{code});account={...data.student,role:'student'};lessons=data.lessons;users=[];render();return}
    const me=await api('me');if(account&&account.id!==me.user.id){dropCache();dispose();view='calendar';resetFilters()};account=me.user
    lessons=(await api('lessons')).lessons
    users=!embed?(account.role==='admin'?(await api('users')).users:account.role==='tutor'?(await api('students')).students:[]):[]
    const availability=!embed?await api('availability'):{slots:[],free:[]};slots=availability.slots;freeSlots=availability.free
    offline=false;snapshot();render()
  }catch(error){
    if(error.status===401){dropCache();account=null;lessons=[];users=[];slots=[];freeSlots=[];dispose();resetFilters();view='calendar';loginPage();return}
    if(!error.status&&!embed&&!shared){try{const saved=optedIn()&&JSON.parse(localStorage.getItem(CACHE));if(saved?.account){account=saved.account;lessons=saved.lessons;users=[];offline=true;view='board';render();notice('Офлайн-копия от '+fmt.format(new Date(saved.saved))+' · Только чтение');return}}catch{}}
    if(shared){root.replaceChildren(el('main',{class:'auth'},el('p',{role:'alert'},error.message)));return}
    loginPage();notice(error.message)
  }
}
window.addEventListener('online',()=>refresh())
window.addEventListener('offline',()=>{if(account&&!shared){offline=true;view='board';render()}})
if('serviceWorker'in navigator&&!embed&&!shared)navigator.serviceWorker.register('/sw.js').catch(()=>{})
window.addEventListener('keydown',e=>{if(!account||document.querySelector('dialog[open]')||e.ctrlKey||e.metaKey||e.altKey||['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName))return;if(e.key.toLowerCase()==='n'&&canEdit()){e.preventDefault();lessonDialog()}if(e.key.toLowerCase()==='a'&&canAvailability()){e.preventDefault();availabilityMode=!availabilityMode;availabilityOpen=availabilityMode;view='calendar';render()}})
if(new URLSearchParams(location.hash.slice(1)).has('invite'))authMode='register'
root.append(el('div',{class:'loading-shell','aria-label':'Загрузка календаря'},el('div',{}),el('div',{}),el('div',{})))
api('config').then(c=>{minPassword=c.minPassword}).catch(()=>{}).finally(refresh)
