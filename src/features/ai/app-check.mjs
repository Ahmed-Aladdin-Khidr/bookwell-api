import {createRemoteJWKSet,jwtVerify} from 'jose';
const keys=createRemoteJWKSet(new URL('https://firebaseappcheck.googleapis.com/v1/jwks'),{timeoutDuration:5000,cacheMaxAge:21600000,cooldownDuration:30000});
/** Official project/app attestation, separate from account identity. VPN/IP
 * changes cannot mint an attestation or reset the account's durable budget.
 * No opaque fingerprinting, cross-site tracking or claim of perfect bot proof.
 */
export function createAppCheckVerifier({projectNumber,appIds,verifyKeys=keys,now=Date.now}={}){
 const ready=/^[0-9]{5,20}$/.test(projectNumber||'')&&Array.isArray(appIds)&&appIds.length>0&&appIds.every(x=>typeof x==='string'&&x.startsWith('1:'+projectNumber+':'));
 return async(_identity,request)=>{
  if(!ready)return false;const token=request.headers.get('x-firebase-appcheck');if(!token||token.length>8192)return false;
  try{const {payload,protectedHeader}=await jwtVerify(token,verifyKeys,{algorithms:['RS256'],typ:'JWT',issuer:'https://firebaseappcheck.googleapis.com/'+projectNumber,audience:'projects/'+projectNumber,requiredClaims:['sub','iat','exp'],currentDate:new Date(now()),clockTolerance:0});
   return protectedHeader.typ==='JWT'&&appIds.includes(payload.sub)&&Number.isSafeInteger(payload.iat)&&payload.iat<=Math.floor(now()/1000);
  }catch{return false;}
 };
}
