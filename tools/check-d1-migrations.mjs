import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
const root=path.resolve(import.meta.dirname,'..');
const directory=fs.mkdtempSync(path.join(os.tmpdir(),'bookwell-d1-migrations-'));
const cli=path.join(root,'node_modules/wrangler/bin/wrangler.js');
function run(args){
 const result=spawnSync(process.execPath,[cli,...args],{cwd:root,env:{...process.env,CI:'1',WRANGLER_SEND_METRICS:'false'},encoding:'utf8',timeout:120000});
 if(result.error||result.status!==0){process.stderr.write(result.stderr||'Local D1 migration command failed.\n');if(result.stdout)process.stderr.write(result.stdout);throw Error('local_d1_migration_failed');}
 return result.stdout;
}
try{
 run(['d1','migrations','apply','bookwell-api','--local','--persist-to',directory]);
 const checks=JSON.parse(run(['d1','execute','bookwell-api','--local','--persist-to',directory,'--command','PRAGMA foreign_key_check','--json']));
 if(!Array.isArray(checks)||checks.length!==1||checks[0].success!==true||checks[0].results?.length!==0)throw Error('local_d1_foreign_keys_failed');
 console.log('All current migrations applied in an isolated local D1 runtime; foreign keys valid. No remote database contacted.');
}finally{fs.rmSync(directory,{recursive:true,force:true});}
