import test from 'node:test';import assert from 'node:assert/strict';
import {generateKeyPair,SignJWT} from 'jose';import {createFirebaseVerifier} from '../src/features/auth/firebase-identity.mjs';
const {privateKey,publicKey}=await generateKeyPair('RS256');const now=1800000000;
const claims={sub:'synthetic-person',iat:now-10,exp:now+3500,auth_time:now-20,aud:'bookwell-77703',iss:'https://securetoken.google.com/bookwell-77703',email:'person@example.invalid',email_verified:true,firebase:{sign_in_provider:'password'},name:'Synthetic person',role:'owner',clinicId:99};
const token=(changes={},header={})=>new SignJWT({...claims,...changes}).setProtectedHeader({alg:'RS256',kid:'test-key',...header}).sign(privateKey);
const verify=createFirebaseVerifier({keys:publicKey,now:()=>now*1000});
test('verified Firebase claims produce only normalized identity, never client roles',async()=>{
 const identity=await verify(await token());assert.deepEqual(identity,{uid:'synthetic-person',email:'person@example.invalid',emailVerified:true,name:'Synthetic person',authTime:now-20});
 assert.equal((await verify(await token({firebase:{sign_in_provider:'google.com'}}))).uid,'synthetic-person');
});
test('wrong project/issuer, expired/future claims and invalid identity are rejected',async()=>{
 for(const change of [{aud:'other-project'},{aud:['bookwell-77703']},{iss:'https://accounts.google.com'},{exp:now-1},{iat:now+1},{auth_time:now+1},{auth_time:now-1},{auth_time:-1},{sub:''},{sub:'x'.repeat(129)},{email:null},{firebase:{sign_in_provider:'anonymous'}}])await assert.rejects(()=>token(change).then(verify));
 await assert.rejects(()=>verify('x'.repeat(16385)));await assert.rejects(()=>token({}, {kid:''}).then(verify));
});
test('unverified email remains unverified for the server authorization gate',async()=>{
 assert.equal((await verify(await token({email_verified:false}))).emailVerified,false);
 assert.equal((await verify(await token({email_verified:'true'}))).emailVerified,false);
});
test('forged signatures and unsigned tokens are rejected',async()=>{
 const foreign=await generateKeyPair('RS256');const forged=await new SignJWT(claims).setProtectedHeader({alg:'RS256',kid:'test-key'}).sign(foreign.privateKey);await assert.rejects(()=>verify(forged));
 const unsigned=Buffer.from(JSON.stringify({alg:'none',kid:'test-key'})).toString('base64url')+'.'+Buffer.from(JSON.stringify(claims)).toString('base64url')+'.';await assert.rejects(()=>verify(unsigned));
});
