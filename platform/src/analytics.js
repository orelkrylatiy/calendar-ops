// Amounts are integer kopecks (RUB); null means unknown, zero is a real free lesson.
export function monthBounds(key){
  if(typeof key!=='string'||!/^\d{4}-(0[1-9]|1[0-2])$/.test(key))throw new RangeError('Invalid calendar month')
  const [year,month]=key.split('-').map(Number)
  if(year<1000||year>9999)throw new RangeError('Invalid calendar year')
  return {start:new Date(year,month-1,1).getTime(),end:new Date(year,month,1).getTime()}
}
export function summarize(lessons,start,end,now=Date.now()){
  const rows=lessons.filter(l=>!['cancelled','no_show'].includes(l.status)&&Date.parse(l.start)>=start&&Date.parse(l.start)<end)
  const s={count:rows.length,elapsed:0,upcoming:0,hours:0,paid:0,paidKnown:0,paidCount:0,debt:0,debtKnown:0,debtCount:0,unpaid:0,unpaidKnown:0,revenue:0,priced:0,payout:0,payoutKnown:0,margin:0,bothKnown:0,studentIds:new Set(),tutorIds:new Set(),students:0}
  for(const l of rows){
    const past=Date.parse(l.end)<=now,paid=l.payment_status==='paid',price=Number.isSafeInteger(l.price_cents),payout=Number.isSafeInteger(l.payout_cents)
    s.studentIds.add(l.student_id);s.tutorIds.add(l.tutor_id);s.hours+=(Date.parse(l.end)-Date.parse(l.start))/3600000
    if(past)s.elapsed++;else s.upcoming++
    if(paid)s.paidCount++;else if(past)s.debtCount++
    if(price){s.priced++;s.revenue+=l.price_cents;if(paid){s.paid+=l.price_cents;s.paidKnown++}else{s.unpaid+=l.price_cents;s.unpaidKnown++;if(past){s.debt+=l.price_cents;s.debtKnown++}}}
    if(payout){s.payout+=l.payout_cents;s.payoutKnown++}
    if(price&&payout){s.margin+=l.price_cents-l.payout_cents;s.bothKnown++}
  }
  s.students=s.studentIds.size
  return s
}
export function groupStats(lessons,start,end,now,keyFor){
  const groups=new Map()
  for(const l of lessons){const key=keyFor(l);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(l)}
  return [...groups].map(([key,items])=>({key,stats:summarize(items,start,end,now)})).filter(x=>x.stats.count).sort((a,b)=>b.stats.revenue-a.stats.revenue||b.stats.count-a.stats.count)
}
