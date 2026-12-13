import test from 'node:test';
import assert from 'node:assert/strict';
import {sealSecretRecord,openSecretRecord,pkceChallenge,hashOAuthState,createAuthorizationAttempt} from '../src/features/calendly/oauth-security.mjs';
const secret='ab'.repeat(32),scope={clinicId:7,practitionerId:12};
test('PKCE S256 matches RFC7636 vector and refuses weak verifiers',async()=>{
 assert.equal(await pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'),'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
 for(const value of ['', 'x'.repeat(42),'x'.repeat(129),' '.repeat(43)])await assert.rejects(()=>pkceChallenge(value));
});
test('authorization is exact-host, opaque state, ten-minute expiry and encrypted verifier',async()=>{
 const result=await createAuthorizationAttempt({clientId:'synthetic-client',secretKey:secret,scope,now:1000}),url=new URL(result.authorizationUrl);
 assert.equal(url.origin,'https://auth.calendly.com');assert.equal(url.pathname,'/oauth/authorize');assert.equal(result.expiresAt,601000);
 assert.equal(url.searchParams.get('redirect_uri'),'https://api.booking.aladdinpop.com/v1/integrations/calendly/callback');assert.equal(url.searchParams.get('code_challenge_method'),'S256');
 assert.equal(await hashOAuthState(url.searchParams.get('state')),result.stateHash);
 const {verifier}=await openSecretRecord(secret,scope,'oauth_attempt',result.sealedVerifier);
 assert.equal(await pkceChallenge(verifier),url.searchParams.get('code_challenge'));assert.equal(JSON.stringify(result).includes(verifier),false);
 const second=await createAuthorizationAttempt({clientId:'synthetic-client',secretKey:secret,scope,now:1000});assert.notEqual(second.stateHash,result.stateHash);
});
test('tokens round-trip with randomized nonces and cannot cross tenant, clinician, purpose or key',async()=>{
 const tokens={accessToken:'synthetic-access',refreshToken:'synthetic-refresh'},a=await sealSecretRecord(secret,scope,'oauth_tokens',tokens),b=await sealSecretRecord(secret,scope,'oauth_tokens',tokens);
 assert.notEqual(a.iv,b.iv);assert.notEqual(a.ciphertext,b.ciphertext);assert.equal(JSON.stringify(a).includes('synthetic'),false);
 assert.deepEqual(await openSecretRecord(secret,scope,'oauth_tokens',a),tokens);
 for(const [k,s,p] of [[secret,{...scope,clinicId:8},'oauth_tokens'],[secret,{...scope,practitionerId:13},'oauth_tokens'],[secret,scope,'oauth_attempt'],['cd'.repeat(32),scope,'oauth_tokens']])await assert.rejects(()=>openSecretRecord(k,s,p,a),{message:'calendly_security_validation_failed'});
});
test('tampering, malformed envelope, plaintext and unsafe scope fail without leaking secrets',async()=>{
 const a=await sealSecretRecord(secret,scope,'oauth_tokens',{token:'PRIVATE-TOKEN'});
 for(const value of [{...a,ciphertext:(a.ciphertext[0]==='A'?'B':'A')+a.ciphertext.slice(1)},{...a,iv:'a'},{...a,version:2},{...a,extra:1},{token:'PRIVATE-TOKEN'}])await assert.rejects(()=>openSecretRecord(secret,scope,'oauth_tokens',value),{message:'calendly_security_validation_failed'});
 for(const s of [{clinicId:0,practitionerId:12},{clinicId:7,practitionerId:'12'},{clinicId:7,practitionerId:Number.MAX_SAFE_INTEGER+1}])await assert.rejects(()=>sealSecretRecord(secret,s,'oauth_tokens',{}));
 await assert.rejects(()=>sealSecretRecord(secret,scope,'oauth_tokens',{token:'x'.repeat(17000)}));
 await assert.rejects(()=>sealSecretRecord('bad-key',scope,'oauth_tokens',{}));
});

test('invalid configuration, states and purposes fail closed before exposing authorization',async()=>{
 for(const now of [0,-1,1.5,NaN,Number.MAX_SAFE_INTEGER])await assert.rejects(()=>createAuthorizationAttempt({clientId:'synthetic-client',secretKey:secret,scope,now}));
 for(const clientId of ['', 'https://evil.invalid/', 'a'.repeat(257)])await assert.rejects(()=>createAuthorizationAttempt({clientId,secretKey:secret,scope,now:1}));
 for(const state of ['', 'a'.repeat(42), 'a'.repeat(44), '/'.repeat(43)])await assert.rejects(()=>hashOAuthState(state));
 await assert.rejects(()=>sealSecretRecord(secret,scope,'different_purpose',{}));
});
