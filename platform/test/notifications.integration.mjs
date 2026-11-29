import test from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../server.mjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('Telegram links are one-use, reminders survive a restart, lifecycle updates are delivered and /stop unlinks',async t=>{
  const directory=mkdtempSync(join(tmpdir(),'calendar-telegram-'))
  const dbPath=join(directory,'calendar.sqlite')
  const secret='a'.repeat(64),telegramCalls=[]
  let server=null,origin=''
  const telegramFetch=async(url,options)=>{
    const method=url.split('/').pop(),payload=JSON.parse(options.body)
    telegramCalls.push({method,payload})
    return {ok:true,status:200,json:async()=>({ok:true,result:{message_id:telegramCalls.length}})}
  }
  async function startServer(){
    server=createApp({dbPath,adminUser:'owner',adminPassword:'test-password-long',telegramBotToken:'123456:fake-token',telegramBotUsername:'calendar_ops_test_bot',telegramWebhookSecret:secret,telegramWebhookUrl:'https://calendar.example/api/telegram/webhook',telegramFetch,telegramWorkerEnabled:false,telegramAutoWebhook:false})
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
    origin='http://127.0.0.1:'+server.address().port
  }
  async function stopServer(){
    if(!server?.listening)return
    await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()))
    server=null
  }
  async function request(path,method='GET',data,cookie='',headers={}){
    const response=await fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json','X-Calendar-Client':'1',...(cookie?{Cookie:cookie}:{}),...headers},...(data!==undefined?{body:JSON.stringify(data)}:{})})
    return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]}
  }
  async function webhook(update,providedSecret=secret){
    return fetch(origin+'/api/telegram/webhook',{method:'POST',headers:{'Content-Type':'application/json','X-Telegram-Bot-Api-Secret-Token':providedSecret},body:JSON.stringify(update)})
  }
  t.after(async()=>{await stopServer();rmSync(directory,{recursive:true,force:true})})
  await startServer()
  const admin=await request('login','POST',{username:'owner',password:'test-password-long'})
  assert.equal(admin.status,200)
  async function register(role,username,languages=[]){
    const invite=await request('invites','POST',{role,languages},admin.cookie)
    assert.equal(invite.status,201)
    const result=await request('register','POST',{code:invite.data.code,name:username,username,password:'test-password-long'})
    assert.equal(result.status,200)
    return result
  }
  const tutor=await register('tutor','telegram-tutor',['english'])
  const student=await register('student','telegram-student')
  const start=new Date(Date.now()+14*60000).toISOString(),end=new Date(Date.parse(start)+3600000).toISOString()
  const created=await request('lessons','POST',{subject:'english',tutor_id:tutor.data.user.id,student_id:student.data.user.id,start,end,reminder_minutes:15},admin.cookie)
  assert.equal(created.status,201)
  assert.equal(created.data.lesson.reminder_minutes,15)
  const status=await request('telegram/status','GET',undefined,tutor.cookie)
  assert.equal(status.status,200)
  assert.equal(status.data.configured,true)
  assert.equal(status.data.connected,false)
  const link=await request('telegram/link','POST',{timezone:'Europe/Berlin'},tutor.cookie)
  assert.equal(link.status,201)
  assert.match(link.data.url,/^https:\/\/t\.me\/calendar_ops_test_bot\?start=/)
  assert.ok(Date.parse(link.data.expires_at)>Date.now())
  const payload=new URL(link.data.url).searchParams.get('start')
  const update={update_id:1001,message:{message_id:1,from:{id:123456789,is_bot:false,username:'calendar_tutor'},chat:{id:123456789,type:'private'},date:Math.floor(Date.now()/1000),text:'/start '+payload}}
  assert.equal((await webhook(update,'wrong-secret')).status,403)
  const connected=await webhook(update)
  assert.equal(connected.status,200)
  assert.equal((await request('telegram/status','GET',undefined,tutor.cookie)).data.connected,true)
  assert.match(telegramCalls[0].payload.text,/Telegram подключён/)
  const reused=await webhook({...update,update_id:1003})
  assert.equal(reused.status,200)
  assert.match(telegramCalls.at(-1).payload.text,/Ссылка недействительна или устарела/)
  await stopServer()
  await startServer()
  assert.equal((await request('telegram/status','GET',undefined,tutor.cookie)).data.connected,true)
  assert.equal(await server.runTelegramQueue(),1)
  const reminder=telegramCalls.find(x=>x.payload.text?.includes('Напоминание о занятии'))
  assert.ok(reminder,'the scheduled reminder should be sent after the server restarts')
  assert.match(reminder.payload.text,/Начало через \d+ мин\./)
  const berlinTime=new Intl.DateTimeFormat('ru-RU',{weekday:'short',day:'numeric',month:'long',hour:'2-digit',minute:'2-digit',timeZone:'Europe/Berlin'}).format(new Date(start))
  assert.ok(reminder.payload.text.includes(berlinTime),'reminder time should use the timezone selected during Telegram linking')
  const extraStart=new Date(Date.now()+180*60000).toISOString(),extraEnd=new Date(Date.parse(extraStart)+3600000).toISOString()
  const extra=await request('lessons','POST',{subject:'english',student_id:student.data.user.id,start:extraStart,end:extraEnd},tutor.cookie)
  assert.equal(extra.status,201)
  assert.equal(await server.runTelegramQueue(),1)
  assert.ok(telegramCalls.some(x=>x.payload.text?.startsWith('Новое занятие')),'new lessons created after linking should trigger a Telegram notification')
  const movedStart=new Date(Date.now()+90*60000).toISOString(),movedEnd=new Date(Date.parse(movedStart)+3600000).toISOString()
  const moved=await request('lessons/'+created.data.lesson.id,'PATCH',{revision:1,start:movedStart,end:movedEnd},tutor.cookie)
  assert.equal(moved.status,200)
  assert.equal(moved.data.lesson.reminder_minutes,15)
  assert.equal(await server.runTelegramQueue(),1)
  assert.ok(telegramCalls.some(x=>x.payload.text?.startsWith('Занятие изменено')))
  const removed=await request('lessons/'+created.data.lesson.id,'DELETE',undefined,tutor.cookie,{'If-Match':'2'})
  assert.equal(removed.status,200)
  assert.equal(removed.data.lesson.status,'cancelled')
  assert.equal(await server.runTelegramQueue(),1)
  assert.ok(telegramCalls.some(x=>x.payload.text?.startsWith('Занятие отменено')))
  assert.ok(telegramCalls.some(x=>x.payload.text?.startsWith('Занятие отменено')&&x.payload.text.includes('Статус: Отменено')))
  const repeatStart=new Date(Date.now()+4*3600000),repeatEnd=new Date(repeatStart.getTime()+3600000)
  const repeats=Array.from({length:2},(_,i)=>({start:new Date(repeatStart.getTime()+(i+1)*7*86400000).toISOString(),end:new Date(repeatEnd.getTime()+(i+1)*7*86400000).toISOString()}))
  const series=await request('lessons','POST',{subject:'english',student_id:student.data.user.id,start:repeatStart.toISOString(),end:repeatEnd.toISOString(),repeats},tutor.cookie)
  assert.equal(series.status,201);assert.equal(series.data.count,3)
  assert.equal(await server.runTelegramQueue(),1)
  assert.ok(telegramCalls.at(-1).payload.text.startsWith('Создана серия занятий'))
  assert.match(telegramCalls.at(-1).payload.text,/Занятий: 3/)
  const beforeSeriesDelete=telegramCalls.length
  const seriesDeleted=await request('lessons/'+series.data.lesson.id+'?scope=future','DELETE',undefined,tutor.cookie,{'If-Match':'1'})
  assert.equal(seriesDeleted.status,200)
  assert.equal(await server.runTelegramQueue(),1)
  const seriesMessages=telegramCalls.slice(beforeSeriesDelete)
  assert.equal(seriesMessages.length,1,'deleting a recurring series should create one Telegram summary, not one message per lesson')
  assert.ok(seriesMessages[0].payload.text.startsWith('Серия занятий отменена'))
  assert.match(seriesMessages[0].payload.text,/Отменено занятий: 3/)
  const stopped=await webhook({update_id:1002,message:{message_id:2,from:{id:123456789,is_bot:false},chat:{id:123456789,type:'private'},date:Math.floor(Date.now()/1000),text:'/stop'}})
  assert.equal(stopped.status,200)
  assert.equal((await request('telegram/status','GET',undefined,tutor.cookie)).data.connected,false)
  const callsAfterStop=telegramCalls.length
  assert.equal((await webhook({update_id:1002,message:{message_id:2,from:{id:123456789},chat:{id:123456789,type:'private'},text:'/stop'}})).status,200)
  assert.equal(telegramCalls.length,callsAfterStop,'duplicate Telegram update IDs must not trigger duplicate replies')
})

test('Telegram endpoints remain disabled until a bot and HTTPS webhook are configured',async t=>{
  const server=createApp({dbPath:':memory:',adminUser:'owner',adminPassword:'test-password-long',telegramBotToken:'',telegramBotUsername:'',telegramWebhookSecret:'',telegramWebhookUrl:'',telegramAutoWebhook:false,telegramWorkerEnabled:false})
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const origin='http://127.0.0.1:'+server.address().port
  const login=await fetch(origin+'/api/v1/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Calendar-Client':'1'},body:JSON.stringify({username:'owner',password:'test-password-long'})})
  const cookie=login.headers.get('set-cookie')?.split(';')[0]
  const status=await fetch(origin+'/api/v1/telegram/status',{headers:{Cookie:cookie}})
  assert.equal((await status.json()).configured,false)
  const link=await fetch(origin+'/api/v1/telegram/link',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json','X-Calendar-Client':'1',Cookie:cookie},body:JSON.stringify({timezone:'UTC'})})
  assert.equal(link.status,503)
})
