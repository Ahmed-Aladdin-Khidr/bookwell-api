import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {randomUUID} from 'node:crypto';
import {sqliteD1} from './support/sqlite-d1.mjs';
import {d1EventStore,validateEvents} from '../src/events.mjs';
import {createApp} from '../src/app.mjs';
const event=()=>({id:randomUUID(),session:randomUUID(),event:'action_success',screen:'signup',action:'signup',outcome:'success',duration:15,platform:'web',device:'mobile',language:'ar',mode:'browser'});
const fixture=()=>sqliteD1(fs.readdirSync(new URL('../migrations',import.meta.url)).filter(name=>/^\d{4}_[a-z_]+\.sql$/.test(name)).sort().map(name=>'migrations/'+name));
test('real SQL retains reviewed categories, preserves unknown attribution as null and deduplicates retries',async()=>{
 const db=fixture();try{
  const store=d1EventStore(db.database),unattributed=event(),campaign={...event(),campaign:'mvp_launch'};
  await store.append([unattributed,campaign],2000000000000);await store.append([campaign],2000000000000);
  const rows=db.sqlite.prepare('SELECT id,session_hash,campaign FROM product_events ORDER BY id').all();
  assert.equal(rows.length,2);assert.equal(rows.find(r=>r.id===unattributed.id).campaign,null);assert.equal(rows.find(r=>r.id===campaign.id).campaign,'mvp_launch');
  assert.ok(rows.every(r=>/^[a-f0-9]{64}$/.test(r.session_hash)));assert.ok(rows.every(r=>r.session_hash!==campaign.session&&r.session_hash!==unattributed.session));
  assert.throws(()=>db.sqlite.prepare('UPDATE product_events SET campaign=?').run('person@example.invalid'),/CHECK constraint failed/);
 }finally{db.close();}
});
test('HTTP rejects arbitrary campaign data atomically and privacy signals suppress attributed collection',async()=>{
 const db=fixture();try{
  const store=d1EventStore(db.database),app=createApp({eventStore:store});
  const send=(events,headers={})=>app(new Request('https://api.booking.aladdinpop.com/v1/events',{method:'POST',headers:{'content-type':'application/json',...headers},body:JSON.stringify({events})}));
  for(const extra of [{campaign:'person@example.invalid'},{campaign:'https://private.invalid'},{campaign:'arbitrary'},{utm_campaign:'mvp_launch'},{clickId:randomUUID()}]){
   assert.equal((await send([{...event(),campaign:'mvp_launch'},{...event(),...extra}])).status,400);
  }
  for(const headers of [{dnt:'1'},{'sec-gpc':'1'}])assert.equal((await send([{...event(),campaign:'notifications'}],headers)).status,204);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM product_events').get().n,0);
  for(const campaign of ['mvp_launch','scheduled_video','notifications','calendly','on_demand'])assert.equal(validateEvents({events:[{...event(),campaign}]}).length,1);
 }finally{db.close();}
});
test('existing event history stays unattributed and retains the same thirty-day cleanup',async()=>{
 const db=sqliteD1(['migrations/0001_product_events.sql']);try{
  const legacy=event();db.sqlite.prepare('INSERT INTO product_events(id,session_hash,event,screen,outcome,duration,platform,device,language,mode,received_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(legacy.id,'a'.repeat(64),legacy.event,legacy.screen,legacy.outcome,legacy.duration,legacy.platform,legacy.device,legacy.language,legacy.mode,1);
  db.sqlite.exec(fs.readFileSync(new URL('../migrations/0019_campaign_attribution.sql',import.meta.url),'utf8'));
  assert.equal(db.sqlite.prepare('SELECT campaign FROM product_events').get().campaign,null);
  await d1EventStore(db.database).prune(40*86400000);assert.equal(db.sqlite.prepare('SELECT COUNT(*) AS n FROM product_events').get().n,0);
 }finally{db.close();}
});
