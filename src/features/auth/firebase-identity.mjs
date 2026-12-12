import {createRemoteJWKSet,jwtVerify} from 'jose';
const project='bookwell-77703';
// Fixed trusted source. Never follow jku/x5u or a URL supplied by a client/token.
const googleKeys=createRemoteJWKSet(new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'),{timeoutDuration:5000,cooldownDuration:30000,cacheMaxAge:3600000});
export function createFirebaseVerifier({keys=googleKeys,now=()=>Date.now()}={}){
 return async token=>{
  if(typeof token!=='string'||token.length<32||token.length>16384)throw Error('invalid_identity');
  const currentDate=new Date(now());
  const {payload,protectedHeader}=await jwtVerify(token,keys,{algorithms:['RS256'],issuer:`https://securetoken.google.com/${project}`,audience:project,requiredClaims:['sub','iat','exp','auth_time'],currentDate,clockTolerance:0});
  const time=Math.floor(currentDate.getTime()/1000);
  if(typeof protectedHeader.kid!=='string'||!protectedHeader.kid||protectedHeader.kid.length>128||payload.aud!==project||typeof payload.sub!=='string'||!payload.sub||payload.sub.length>128||!Number.isInteger(payload.iat)||payload.iat>time||!Number.isInteger(payload.auth_time)||payload.auth_time>time||payload.auth_time<0||payload.auth_time>payload.iat||typeof payload.email!=='string'||!payload.email||payload.email.length>254||!['google.com','password'].includes(payload.firebase?.sign_in_provider))throw Error('invalid_identity');
  return {uid:payload.sub,email:payload.email,emailVerified:payload.email_verified===true,name:typeof payload.name==='string'?payload.name.slice(0,100):'',authTime:payload.auth_time};
 };
}
export const verifyFirebaseIdentity=createFirebaseVerifier();
