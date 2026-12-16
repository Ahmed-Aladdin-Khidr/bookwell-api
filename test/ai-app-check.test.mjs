import test from 'node:test';import assert from 'node:assert/strict';import {generateKeyPair,SignJWT} from 'jose';import {createAppCheckVerifier} from '../src/features/ai/app-check.mjs';
const {publicKey,privateKey}=await generateKeyPair('RS256');const now=Date.parse('2026-12-16T12:00:00Z'),number='123456789',app='1:123456789:android:fixture';
async function token(changes={}){return new SignJWT({iss:'https://firebaseappcheck.googleapis.com/'+number,aud:['projects/'+number],sub:app,iat:now/1000,exp:now/1000+60,...changes}).setProtectedHeader({alg:'RS256',typ:'JWT'}).sign(privateKey);}
const verify=createAppCheckVerifier({projectNumber:number,appIds:[app],verifyKeys:publicKey,now:()=>now});
const request=value=>new Request('https://api.example.invalid/v1/me/ai/turns',{headers:value?{'x-firebase-appcheck':value}:undefined});
test('accepts only cryptographically verified owned project/app attestation',async()=>{assert.equal(await verify({},request(await token())),true);});
for(const [name,changes]of Object.entries({issuer:{iss:'https://attacker.invalid'},audience:{aud:['projects/other']},app:{sub:'1:123456789:android:other'},expired:{exp:now/1000-1},future:{iat:now/1000+60}}))test('rejects '+name+' attestation',async()=>assert.equal(await verify({},request(await token(changes))),false));
test('missing/forged token and incomplete runtime configuration fail closed',async()=>{assert.equal(await verify({},request()),false);assert.equal(await verify({},request('forged')),false);assert.equal(await createAppCheckVerifier({})({},request(await token())),false);});
