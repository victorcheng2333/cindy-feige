import assert from 'node:assert/strict';
import {test} from 'node:test';
import '../plugin/extension/chat-sync.js';

function clock(){
  let time=0,seq=0;
  const events=[],timers=new Map();
  const service=CindyChatSync.create({
    send:id=>events.push([time,id]),
    set:(run,delay)=>{timers.set(++seq,{run,at:time+delay});return seq;},
    cancel:id=>timers.delete(id),
    now:()=>time,
  });
  const advance=ms=>{
    const end=time+ms;
    while(timers.size){
      const [id,next]=[...timers].sort((a,b)=>a[1].at-b[1].at)[0];
      if(next.at>end)break;
      timers.delete(id);time=next.at;next.run();
    }
    time=end;
  };
  return {events,advance,watch:service.watch};
}

test('idle read-back slows down and a visible change restores the fast schedule',t=>{
  const c=clock();
  c.watch('first');c.advance(120000);
  t.diagnostic('idle requests in 120s '+c.events.length);
  assert.deepEqual(c.events.slice(0,4).map(e=>e[0]),[4500,9000,13500,18000]);
  assert.equal(c.events.length,12);
  c.watch('first',{changed:true});
  c.advance(4500);
  assert.deepEqual(c.events.at(-1),[124500,'first']);
  c.watch('first',{working:true});
  c.advance(4500);
  assert.deepEqual(c.events.slice(-3).map(e=>e[0]),[126000,127500,129000]);
});

test('questions, tab changes and hidden views have independent schedules',()=>{
  const c=clock();
  c.watch('old',{waiting:true});c.advance(90000);
  assert.equal(c.events.length,20);
  c.watch(null);c.advance(90000);assert.equal(c.events.length,20);
  c.watch('new',{immediate:true});c.watch('new',{immediate:true});
  assert.deepEqual(c.events.at(-1),[180000,'new']);
  assert.equal(c.events.length,21);
  c.watch(null);c.advance(100000);assert.equal(c.events.length,21);
  c.watch('third',{immediate:true,working:true});c.advance(1500);
  assert.deepEqual(c.events.slice(-2),[[280000,'third'],[281500,'third']]);
});
