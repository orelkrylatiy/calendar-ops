import test from 'node:test'
import assert from 'node:assert/strict'
import { summarize,groupStats,monthBounds } from '../src/analytics.js'
test('revenue, unpaid, margins, forecast and unknown prices are distinct',()=>{
  const b=monthBounds('2026-12'),now=new Date(2026,11,15).getTime()
  const row={start:new Date(2026,11,1,10).toISOString(),end:new Date(2026,11,1,11).toISOString(),status:'confirmed',student_id:'s',tutor_id:'t',subject:'german',price_cents:3000,payout_cents:2000,payment_status:'paid'}
  const items=[row,{...row,student_id:'s2',payment_status:'unpaid',price_cents:2000,payout_cents:null},{...row,price_cents:null,payout_cents:null},{...row,status:'cancelled'},{...row,status:'no_show'},{...row,start:new Date(2026,11,20,10).toISOString(),end:new Date(2026,11,20,11).toISOString(),payment_status:'unpaid',price_cents:0,payout_cents:0}]
  const s=summarize(items,b.start,b.end,now)
  assert.equal(s.count,4);assert.equal(s.students,2);assert.equal(s.elapsed,3);assert.equal(s.upcoming,1);assert.equal(s.paid,3000);assert.equal(s.debt,2000);assert.equal(s.revenue,5000);assert.equal(s.priced,3);assert.equal(s.margin,1000);assert.equal(s.bothKnown,2);assert.equal(s.hours,4)
  assert.equal(groupStats(items,b.start,b.end,now,l=>l.subject)[0].stats.count,4)
  assert.equal(summarize(items,now,b.end,now).priced,1)
})

test('month filters reject malformed periods',()=>{assert.throws(()=>monthBounds('2026-13'));assert.throws(()=>monthBounds(''));assert.throws(()=>monthBounds('0000-01'))})
