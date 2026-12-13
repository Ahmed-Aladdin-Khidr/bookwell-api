import validateBatch from '@aladdin/bookwell-contract/validators/usage-batch';
export function validateEvents(body) {
 if(!validateBatch(body))throw Error('invalid_events');
 return body.events.map(event=>({...event}));
}
export function d1EventStore(database) {
 return {async append(batch,now=Date.now()) {
  batch=validateEvents({events:batch});
  const statements=[];
  for(const event of batch){
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(event.session));
   const sessionHash=Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
   statements.push(database.prepare('INSERT OR IGNORE INTO product_events (id,session_hash,event,screen,outcome,duration,platform,device,language,mode,action,step,campaign,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)').bind(event.id,sessionHash,event.event,event.screen,event.outcome,event.duration,event.platform,event.device,event.language,event.mode,event.action??null,event.step??null,event.campaign??null,now));
  }
  await database.batch(statements);
 }, async prune(now=Date.now()) {
  await database.prepare('DELETE FROM product_events WHERE received_at < ?').bind(now-30*86400000).run();
 }};
}
