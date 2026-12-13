import test from 'node:test';import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';import {validateEvents,d1EventStore} from '../src/events.mjs';
const sample=()=>({id:randomUUID(),session:randomUUID(),event:'screen_view',screen:'signin',outcome:'none',duration:0,platform:'android',device:'mobile',language:'ar',mode:'native'});
test('all required platforms have the same bounded event shape',()=>{for(const platform of ['web','android','ios']){const event={...sample(),platform};assert.deepEqual(validateEvents({events:[event]}),[event]);}});
test('identity, form values, URLs, free-form errors and clinical details are rejected',()=>{for(const key of ['email','password','name','phone','url','token','notes','clinicId','patientId','message'])assert.throws(()=>validateEvents({events:[{...sample(),[key]:'private-value'}]}));for(const change of [{screen:'private@example.invalid'},{outcome:'Stack trace with token'},{duration:300001},{id:'not-an-id'}])assert.throws(()=>validateEvents({events:[{...sample(),...change}]}));assert.throws(()=>validateEvents({events:Array.from({length:21},sample)}));});
test('D1 receives a hashed session and idempotent categorical inserts',async()=>{const calls=[];const db={prepare:sql=>({bind:(...values)=>({sql,values})}),batch:async statements=>calls.push(...statements)};const event=sample();await d1EventStore(db).append([event],1234);assert.equal(calls.length,1);assert.match(calls[0].sql,/INSERT OR IGNORE/);assert.notEqual(calls[0].values[1],event.session);assert.match(calls[0].values[1],/^[a-f0-9]{64}$/);assert.equal(JSON.stringify(calls).includes(event.session),false);assert.equal(calls[0].values.at(-1),1234);});

test('tutorial outcomes are bounded events without arbitrary target text',()=>{for(const event of ['tutorial_start','tutorial_step','tutorial_skip','tutorial_complete'])assert.equal(validateEvents({events:[{...sample(),event,screen:'clinic_setup'}]})[0].event,event);});

test('event route respects opt-out and rejects unbounded bodies before storage',async()=>{
 const {createApp}=await import('../src/app.mjs');let writes=0;
 const handle=createApp({eventStore:{append:async()=>{writes++;}}});
 const send=(body,headers={})=>handle(new Request('https://api.example.invalid/v1/events',{method:'POST',headers:{'content-type':'application/json',...headers},body}));
 assert.equal((await send(JSON.stringify({events:[sample()]}),{dnt:'1'})).status,204);
 assert.equal((await send('x'.repeat(20001))).status,413);
 assert.equal((await send(JSON.stringify({events:[{...sample(),email:'private@example.invalid'}]}))).status,400);
 assert.equal(writes,0);
 assert.equal((await send(JSON.stringify({events:[sample()]}))).status,202);
 assert.equal(writes,1);
});
test('retention cleanup uses a thirty-day cutoff',async()=>{
 let cutoff;const store=d1EventStore({prepare:sql=>({bind:value=>({run:async()=>{assert.match(sql,/received_at < \?/);cutoff=value;}})})});
 await store.prune(40*86400000);assert.equal(cutoff,10*86400000);
});

test('tutorial action and step survive storage while arbitrary action names fail',async()=>{
 const event={...sample(),event:'tutorial_step',action:'tutorial',step:3};let values;
 await d1EventStore({prepare:()=>({bind:(...args)=>{values=args;return args;}}),batch:async()=>{}}).append([event]);
 assert.equal(values[10],'tutorial');assert.equal(values[11],3);
 assert.throws(()=>validateEvents({events:[{...event,action:'patient-name'}]}));
});
test('rate rejection and limiter errors never write events; DNT avoids limiter',async()=>{
 const {createApp}=await import('../src/app.mjs');let writes=0,calls=0;
 const send=limiter=>createApp({eventStore:{append:async()=>writes++},eventLimiter:limiter});
 const request=(dnt='0')=>new Request('https://api.example.invalid/v1/events',{method:'POST',headers:{'content-type':'application/json',dnt},body:JSON.stringify({events:[sample()]})});
 assert.equal((await send(async()=>{calls++;return false;})(request())).status,429);
 assert.equal((await send(async()=>{throw Error('limiter down');})(request())).status,503);
 assert.equal((await send(async()=>{calls++;return false;})(request('1'))).status,204);
 assert.equal(calls,1);assert.equal(writes,0);
});
test('Workers event collection fails closed without the required deployment bindings',async()=>{
 const {default:worker}=await import('../src/worker.mjs');
 const request=()=>new Request('https://api.example.invalid/v1/events',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({events:[sample()]})});
 assert.equal((await worker.fetch(request(),{DB:{}})).status,503);
 assert.equal((await worker.fetch(request(),{DB:{},EVENT_RATE_LIMITER:{limit:async()=>({success:true})}})).status,429);
});

test('discovery/publication categories reach only categorical D1 columns', async()=>{
 const event={...sample(),event:'action_success',screen:'clinic_publication',action:'publish_clinic',outcome:'success'};let values;
 await d1EventStore({prepare:()=>({bind:(...args)=>{values=args;return args;}}),batch:async()=>{}}).append([event]);
 assert.equal(values[3],'clinic_publication');assert.equal(values[10],'publish_clinic');
 for(const key of ['clinicId','slug','specialty','filter','inviteToken'])assert.throws(()=>validateEvents({events:[{...event,[key]:'private'}]}));
});
test('GPC opt-out skips validation, rate limiting and database storage', async()=>{
 const {createApp}=await import('../src/app.mjs');let calls=0;
 const handle=createApp({eventStore:{append:async()=>calls++},eventLimiter:async()=>{calls++;return true;}});
 const response=await handle(new Request('https://api.example.invalid/v1/events',{method:'POST',headers:{'sec-gpc':'1','content-type':'application/json'},body:'invalid-sensitive-data-not-collected'}));
 assert.equal(response.status,204);assert.equal(calls,0);
});

test('account exit verification checks and app errors use shared categories only',()=>{for(const [screen,action,event] of [['profile','sign_out','action_success'],['verification','check_verification','action_success'],['app',undefined,'app_error']]){const input={...sample(),screen,action,event};assert.equal(validateEvents({events:[input]})[0].screen,screen);assert.throws(()=>validateEvents({events:[{...input,message:'private provider error'}]}));}});


test('media-control events pass HTTP validation but never admit private call metadata',async()=>{
 const {createApp}=await import('../src/app.mjs');const persisted=[];
 const handle=createApp({eventStore:{append:async batch=>persisted.push(...batch)}});
 const send=(event,headers={})=>handle(new Request('https://api.booking.aladdinpop.com/v1/events',{method:'POST',headers:{'content-type':'application/json',origin:'https://bookwell-web.pages.dev',...headers},body:JSON.stringify({events:[event]})}));
 for(const platform of ['web','android','ios'])for(const action of ['mute_microphone','unmute_microphone','pause_camera','resume_camera']){
  const event={...sample(),event:'action_success',screen:'video',outcome:'success',action,platform,mode:platform==='web'?'browser':'native'};
  assert.equal((await send(event)).status,202);
  for(const key of ['sessionId','appointmentId','epoch','candidate','payload','deviceId','label'])assert.equal((await send({...event,[key]:'private'})).status,400);
  assert.equal((await send(event,{'sec-gpc':'1'})).status,204);
 }
 assert.equal(persisted.length,12);
 assert.ok(persisted.every(e=>e.screen==='video'));
});
