import test from 'node:test'
import assert from 'node:assert/strict'
import {createApp} from '../server.mjs'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('file-backed SQLite restart preserves assignments, rates, revisions, sessions, shares and audit',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'calendar-persist-')),dbPath=join(dir,'school.sqlite')
  let server,origin
  const stop=async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve))}
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true})})
  const start=async(first=false)=>{server=createApp({dbPath,...(first?{adminUser:'owner',adminPassword:'test-password-long'}:{})});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port}
  const req=async(path,method='GET',body,cookie='')=>{const res=await fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json','X-Calendar-Client':'1',Cookie:cookie},...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]}}
  await start(true)
  const admin=(await req('login','POST',{username:'owner',password:'test-password-long'})).cookie
  const invite=await req('invites','POST',{role:'tutor',languages:['german']},admin)
  const registration=await req('register','POST',{code:invite.data.code,name:'Tutor',username:'teacher',password:'test-password-long'})
  const tutor=registration.cookie,tid=registration.data.user.id
  assert.equal((await req('tutors/'+tid,'PATCH',{default_price_cents:300025,default_payout_cents:200050},admin)).status,200)
  const student=await req('students','POST',{name:'Student',description:'Level A2',subject:'german',tutor_id:tid},admin)
  const sid=student.data.student.id
  const shared=await req('students/'+sid+'/access','POST',{kind:'share'},admin)
  const base={subject:'german',student_id:sid,start:'2026-12-01T10:00:00Z'}
  assert.equal((await req('lessons','POST',{...base,start:'2026-02-30T10:00:00Z'},tutor)).status,400)
  const pair=await Promise.all([req('lessons','POST',base,tutor),req('lessons','POST',base,tutor)])
  assert.deepEqual(pair.map(x=>x.status).sort(),[201,409])
  const id=pair.find(x=>x.status===201).data.lesson.id,path='lessons/'+id
  const first=(await req('lessons','GET',undefined,admin)).data.lessons[0]
  assert.equal(first.price_cents,300025);assert.equal(first.payout_cents,200050);assert.equal(first.revision,1)
  assert.equal((await req(path,'PATCH',{revision:1,payment_status:'paid',receipt_received:1},tutor)).status,200)
  assert.equal((await req(path,'PATCH',{revision:1,start:'2026-12-01T09:00:00Z'},admin)).status,409)
  assert.equal((await req(path,'DELETE',undefined,admin)).status,409)
  assert.equal((await req('tutors/'+tid,'PATCH',{default_price_cents:400000},admin)).status,200)
  const slot=await req('availability','POST',{start:'2026-12-01T09:00:00Z',end:'2026-12-01T13:00:00Z'},tutor)
  assert.equal(slot.status,201)
  await stop();await start()
  assert.equal((await req('me','GET',undefined,admin)).status,200)
  const stored=(await req('lessons','GET',undefined,admin)).data.lessons[0]
  assert.equal(stored.id,id);assert.equal(stored.revision,2);assert.equal(stored.price_cents,300025);assert.equal(stored.payout_cents,200050);assert.equal(stored.payment_status,'paid');assert.equal(stored.receipt_received,1);assert.equal(stored.reminder_minutes,15)
  assert.equal((await req('students','GET',undefined,tutor)).data.students[0].description,'Level A2')
  assert.equal((await req('availability','GET',undefined,tutor)).data.slots[0].id,slot.data.slot.id)
  const share=await req('shared-schedule','POST',{code:shared.data.code})
  assert.equal(share.data.lessons[0].id,id);assert.equal(share.data.lessons[0].price_cents,undefined)
  assert.equal((await req(path,'PATCH',{revision:2,payment_status:'unpaid',receipt_received:0},admin)).status,200)
  assert.equal((await req(path,'DELETE',undefined,admin)).status,200)
  assert.equal((await req(path,'PATCH',{status:'confirmed'},admin)).status,409)
  const next=await req('lessons','POST',base,tutor);assert.equal(next.status,201)
  await stop()
  const db=new DatabaseSync(dbPath)
  try{
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok')
    assert.equal(db.prepare('PRAGMA foreign_key_check').all().length,0)
    assert.equal(db.prepare('SELECT price_cents FROM lessons WHERE id=?').get(next.data.lesson.id).price_cents,400000)
    assert.equal(db.prepare('SELECT status FROM lessons WHERE id=?').get(id).status,'cancelled')
    const audit=db.prepare('SELECT action,before,after FROM audit WHERE lesson_id=? ORDER BY id').all(id)
    assert.deepEqual(audit.map(x=>x.action),['created','updated','updated','deleted'])
    assert.equal(JSON.parse(audit[1].after).payment_status,'paid')
    assert.throws(()=>db.prepare('UPDATE lessons SET price_cents=-1 WHERE id=?').run(id))
  }finally{db.close()}
})
