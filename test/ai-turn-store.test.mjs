import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './support/sqlite-d1.mjs';
import {d1AiTurns} from '../src/features/ai/d1-turns.mjs';
function fixture(t){
 const db=sqliteD1(['migrations/0002_accounts.sql','migrations/0020_ai_turns.sql']);t.after(db.close);
 for(const id of [1,2])db.sqlite.prepare('INSERT INTO accounts(id,firebase_uid,email,name)VALUES(?,?,?,?)').run(id,'synthetic-'+id,'synthetic'+id+'@example.invalid','Synthetic');
 let clock=1000,allowed=true;return {...db,store:d1AiTurns(db.database,{now:()=>clock,ttlMs:1000,authorizeAccess:async()=>allowed}),advance:()=>clock+=1000,revoke:()=>allowed=false};
}
const requestId='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',claim='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const input=()=>({accountId:1,requestId,fingerprint:'a'.repeat(64),envelope:{message:'Synthetic'},context:{actorKey:'synthetic_1'},accessScope:{kind:'public'}});
test('reserve is account-scoped idempotent and conflicting payload cannot reuse the request',async t=>{
 const f=fixture(t),a=await f.store.reserve(input()),b=await f.store.reserve(input());assert.equal(a.id,b.id);
 await assert.rejects(f.store.reserve({...input(),fingerprint:'b'.repeat(64)}),{code:'ai_request_conflict'});
 const c=await f.store.reserve({...input(),accountId:2});assert.notEqual(c.id,a.id);
 await assert.rejects(f.store.get(2,a.id),{code:'ai_turn_not_found'});
});
test('only one provider claim can win, including simultaneous attempts',async t=>{
 const f=fixture(t),turn=await f.store.reserve(input());
 const attempts=await Promise.allSettled([f.store.claim(1,turn.id,claim),f.store.claim(1,turn.id,crypto.randomUUID())]);assert.equal(attempts.filter(r=>r.status==='fulfilled').length,1);
 await assert.rejects(f.store.claim(1,turn.id,claim),{code:'ai_turn_not_claimable'});
});
test('completion requires exact claim; no request/context bodies survive completion',async t=>{
 const f=fixture(t),turn=await f.store.reserve(input());await f.store.claim(1,turn.id,claim);
 await assert.rejects(f.store.complete(1,turn.id,crypto.randomUUID(),{component:'slot_picker'}),{code:'ai_turn_changed'});
 const result=await f.store.complete(1,turn.id,claim,{component:'slot_picker'});assert.equal(result.state,'completed');
 const saved=f.sqlite.prepare('SELECT envelope_json,context_json,claim_token FROM ai_turns WHERE id=?').get(turn.id);assert.equal(saved.envelope_json,'{}');assert.equal(saved.context_json,'{}');assert.equal(saved.claim_token,null);
 await assert.rejects(f.store.complete(1,turn.id,claim,{}),{code:'ai_turn_changed'});
});
test('uncertain provider outcome is terminal, cannot silently retry or leak provider details',async t=>{
 const f=fixture(t),turn=await f.store.reserve(input());await f.store.claim(1,turn.id,claim);
 await assert.rejects(f.store.hold(1,turn.id,claim,'raw-provider-error-with-prompt'),{code:'invalid_ai_turn'});
 const held=await f.store.hold(1,turn.id,claim,'provider_result_uncertain');assert.deepEqual(held,{id:turn.id,state:'held',expiresAt:2000,code:'provider_result_uncertain'});
 await assert.rejects(f.store.claim(1,turn.id,crypto.randomUUID()),{code:'ai_turn_not_claimable'});
});
test('expiry clears sensitive state, blocks late completion and pruning removes the turn',async t=>{
 const f=fixture(t),turn=await f.store.reserve(input());await f.store.claim(1,turn.id,claim);f.advance();
 await assert.rejects(f.store.complete(1,turn.id,claim,{}),{code:'ai_turn_changed'});
 assert.equal((await f.store.get(1,turn.id)).state,'expired');assert.equal(f.sqlite.prepare('SELECT envelope_json FROM ai_turns').get().envelope_json,'{}');
 await f.store.prune();assert.equal(f.sqlite.prepare('SELECT count(*) AS n FROM ai_turns').get().n,0);
});
test('current access is rechecked even for a completed private result',async t=>{
 const f=fixture(t),turn=await f.store.reserve({...input(),accessScope:{kind:'clinic',clinicId:7}});
 await f.store.claim(1,turn.id,claim);await f.store.complete(1,turn.id,claim,{component:'schedule_list'});f.revoke();
 await assert.rejects(f.store.get(1,turn.id),{code:'ai_turn_not_found'});
});
