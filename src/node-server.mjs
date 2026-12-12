import http from 'node:http';
import {createApp} from './app.mjs';
const handle=createApp();
const port=Number(process.env.PORT||8787);
http.createServer(async(req,res)=>{
 try{
  // The foundation exposes health only; account routes fail closed until adapters exist.
  const request=new Request('http://localhost:'+port+req.url,{method:req.method,headers:req.headers});
  const result=await handle(request);res.writeHead(result.status,Object.fromEntries(result.headers));res.end(await result.text());
 }catch{res.writeHead(400,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify({code:'invalid_request'}));}
}).listen(port,'127.0.0.1');
