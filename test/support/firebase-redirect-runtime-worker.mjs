// Synthetic provider response; never sends a token or request outside workerd.
import {createLiveFirebaseVerifier} from '../../src/features/auth/firebase-liveness.mjs';
export default {async fetch(){
 const identity={uid:'synthetic-runtime',email:'qa@example.invalid',emailVerified:true,authTime:100};
 const verify=createLiveFirebaseVerifier({apiKey:'AIza'+'a'.repeat(35),verifyToken:async()=>identity,fetchApi:async(url,options)=>{
  const request=new Request(url,options);
  if(request.redirect!=='error')throw Error('redirects_must_be_rejected');
  return Response.json({users:[{localId:identity.uid,email:identity.email,emailVerified:true,validSince:'1'}]});
 }});
 try{await verify('synthetic-not-a-real-token');return Response.json({verified:true,externalRequests:0});}
 catch{return Response.json({verified:false,externalRequests:0},{status:503});}
}};
