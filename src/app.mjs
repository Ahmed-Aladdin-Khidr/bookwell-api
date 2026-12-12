// Standard Request/Response handler shared by Node and the Workers deployment.
const headers={'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff','x-robots-tag':'noindex, nofollow'};
export function createApp({verifyIdentity,accounts}={}){
 return async function handle(request){
  const requestId=crypto.randomUUID();
  const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...headers,'x-request-id':requestId}});
  const error=(code,status)=>reply({code,requestId},status);
  const url=new URL(request.url);
  if(url.pathname==='/v1/health'&&request.method==='GET')return reply({status:'ok',contractVersion:'0.1.0'});
  if(!['/v1/session','/v1/me','/v1/clinics'].includes(url.pathname))return error('not_found',404);
  const expected={'/v1/session':['POST'],'/v1/me':['GET','PATCH'],'/v1/clinics':['POST']}[url.pathname];
  if(!expected.includes(request.method))return error('method_not_allowed',405);
  const match=/^Bearer ([^\s]+)$/.exec(request.headers.get('authorization')||'');
  if(!match)return error('sign_in_required',401);
  if(!verifyIdentity||!accounts)return error('service_not_ready',503);
  let identity;
  try{identity=await verifyIdentity(match[1]);}catch{return error('sign_in_required',401);}
  if(!identity?.uid||!identity.emailVerified)return error('verification_required',403);
  try{
   if(url.pathname==='/v1/session')return reply(await accounts.createSession(identity));
   if(url.pathname==='/v1/me'&&request.method==='GET')return reply(await accounts.getAccount(identity));
   // Mutation validation/transactions arrive with the profile and workspace features.
   return error('not_implemented',501);
  }catch{return error('temporarily_unavailable',503);}
 };
}
