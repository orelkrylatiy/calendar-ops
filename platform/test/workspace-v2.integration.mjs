import test from 'node:test'
import assert from 'node:assert/strict'
import {createApp} from '../server.mjs'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'

test('profiles, personal availability, weekly atomic series, derived subjects and archive safety',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'calendar-v2-')),dbPath=join(dir,'school.sqlite')
  let server,origin
  const stop=async()=>{if(server?.listening)await new Promise(resolve=>server.close(resolve))}
  const start=async()=>{server=createApp({dbPath,adminUser:'owner',adminPassword:'abcdef'});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));origin='http://127.0.0.1:'+server.address().port}
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true})});await start()
  const req=async(path,method='GET',body,cookie='')=>{const res=await fetch(origin+'/api/v1/'+path,{method,headers:{Origin:origin,'Content-Type':'application/json','X-Calendar-Client':'1',Cookie:cookie},...(body?{body:JSON.stringify(body)}:{})});return {status:res.status,data:await res.json(),cookie:res.headers.get('set-cookie')?.split(';')[0]}}
  const admin=(await req('login','POST',{username:'owner',password:'abcdef'})).cookie
  async function register(role,name){
    const inv=await req('invites','POST',{role,languages:['english','german']},admin)
    const result=await req('register','POST',{code:inv.data.code,username:name,name,password:'abcdef'})
    assert.equal(result.status,200);return result
  }
  const teacher=await register('tutor','teacher'),student=await register('student','student'),other=await register('student','other')
  const tid=teacher.data.user.id,sid=student.data.user.id
  assert.equal((await req('me','PATCH',{name:'New name'},student.cookie)).data.user.name,'New name')
  assert.equal((await req('me','PATCH',{avatar:'data:image/svg+xml;base64,abc'},student.cookie)).status,400)
  const avatar='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a4xkAAAAASUVORK5CYII='
  assert.equal((await req('me','PATCH',{avatar},student.cookie)).status,200)
  assert.equal((await req('me','GET',undefined,student.cookie)).data.user.avatar,avatar)
  assert.equal((await req('students/'+sid,'PATCH',{subject:'english'},admin)).status,200)
  assert.equal((await req('assignments','POST',{student_id:sid,tutor_id:tid},admin)).status,201)
  const day=(n,h)=>new Date(Date.UTC(2032,0,1+n, h)).toISOString()
  const data={start:day(0,9),end:day(0,12),repeats:[{start:day(7,9),end:day(7,12)},{start:day(14,9),end:day(14,12)}]}
  const open=await req('availability','POST',data,student.cookie)
  assert.equal(open.status,201);assert.equal(open.data.count,3)
  const block=await req('availability','POST',{start:day(0,10),end:day(0,11),kind:'blocked'},student.cookie)
  assert.equal(block.status,201)
  assert.equal((await req('availability','GET',undefined,student.cookie)).data.free.length,4)
  assert.equal((await req('availability','GET',undefined,teacher.cookie)).data.slots.length,0)
  assert.equal((await req('availability/'+open.data.slot.id,'DELETE',undefined,other.cookie)).status,404)
  const own=(await req('availability','GET',undefined,student.cookie)).data.slots.filter(s=>s.kind==='open')
  assert.equal((await req('availability/'+own[1].id+'?scope=future','DELETE',undefined,student.cookie)).status,200)
  assert.equal((await req('availability','GET',undefined,student.cookie)).data.slots.length,2)
  const payload={student_id:sid,start:day(0,12),end:day(0,13),color:'teal'}
  assert.equal((await req('lessons','POST',{...payload,subject:'german'},teacher.cookie)).status,400)
  const booking=await req('lessons','POST',{...payload,repeats:[{start:day(7,12),end:day(7,13)},{start:day(14,12),end:day(14,13)}]},teacher.cookie)
  assert.equal(booking.status,201);assert.equal(booking.data.count,3);assert.equal(booking.data.lesson.lesson_subject,'english');assert.equal(booking.data.lesson.status,'confirmed')
  const rows=(await req('lessons','GET',undefined,admin)).data.lessons
  assert.equal(rows.length,3);assert.equal(new Set(rows.map(l=>l.series_id)).size,1);assert.equal(rows[0].color,'teal')
  await stop();await start()
  assert.equal((await req('me','GET',undefined,student.cookie)).data.user.avatar,avatar)
  assert.equal((await req('me','GET',undefined,student.cookie)).data.user.name,'New name')
  assert.equal((await req('availability','GET',undefined,student.cookie)).data.slots.length,2)
  assert.equal((await req('lessons','GET',undefined,admin)).data.lessons[0].series_id,rows[0].series_id)
  assert.equal((await req('students/'+sid,'DELETE',undefined,admin)).status,409)
  assert.equal((await req('lessons','POST',{...payload,start:day(-7,12),end:day(-7,13),repeats:[{start:day(0,12),end:day(0,13)}]},teacher.cookie)).status,409)
  assert.equal((await req('lessons','GET',undefined,admin)).data.lessons.length,3)
  assert.equal((await req('lessons/'+rows[2].id,'PATCH',{payment_status:'paid'},teacher.cookie)).status,200)
  assert.equal((await req('lessons/'+rows[1].id+'?scope=future','DELETE',undefined,teacher.cookie)).status,409)
  assert.equal((await req('lessons','GET',undefined,admin)).data.lessons.filter(l=>l.status!=='cancelled').length,3)
  assert.equal((await req('lessons/'+rows[2].id,'PATCH',{payment_status:'unpaid'},admin)).status,200)
  assert.equal((await req('lessons/'+rows[1].id+'?scope=future','DELETE',undefined,teacher.cookie)).status,200)
  assert.equal((await req('lessons','GET',undefined,admin)).data.lessons.filter(l=>l.status!=='cancelled').length,1)
  assert.equal((await req('lessons/'+rows[0].id,'DELETE',undefined,teacher.cookie)).status,200)
  assert.equal((await req('students/'+sid,'DELETE',undefined,admin)).status,200)
  assert.equal((await req('me','GET',undefined,student.cookie)).status,401)
  assert.equal((await req('users','GET',undefined,admin)).data.users.some(u=>u.id===sid),false)
  assert.equal((await req('lessons','GET',undefined,admin)).data.lessons.length,3)
})
