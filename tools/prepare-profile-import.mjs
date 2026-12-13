import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareProfileImport} from '../src/features/migration/profile-import-plan.mjs';

// Local files only. This operation never imports or connects to a provider/database.
export function prepareFiles(snapshotFile, uidFile, outputDirectory) {
 const root=fs.realpathSync(fileURLToPath(new URL('../',import.meta.url)));
 const output=path.resolve(outputDirectory);
 const parent=fs.realpathSync(path.dirname(output));
 if(output.startsWith(root+path.sep)||parent===root||parent.startsWith(root+path.sep)||fs.existsSync(output))throw Error('private_new_output_required');
 const read=(file)=>{
  let descriptor;
  try{descriptor=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}catch{throw Error('private_input_required');}
  try{
   const stat=fs.fstatSync(descriptor);
   if(!stat.isFile()||stat.size>2097152||(stat.mode&0o077)!==0)throw Error('private_input_required');
   const bytes=Buffer.alloc(2097153);let length=0;
   while(length<bytes.length){const count=fs.readSync(descriptor,bytes,length,bytes.length-length,null);if(!count)break;length+=count;}
   if(length>2097152)throw Error('private_input_required');
   return bytes.subarray(0,length).toString('utf8');
  }finally{fs.closeSync(descriptor);}
 };
 const snapshot=read(snapshotFile);let uids;
 try{uids=JSON.parse(read(uidFile));}catch{throw Error('private_uid_mapping_required');}
 const plan=prepareProfileImport(snapshot,uids);
 fs.mkdirSync(output,{mode:0o700});
 fs.writeFileSync(path.join(output,'private-profile-import-plan.json'),JSON.stringify(plan,null,2)+'\n',{mode:0o600,flag:'wx'});
 const receipt={format:1,sourceSha256:plan.sourceSha256,profiles:plan.accounts.length,sourceWritesFrozen:plan.sourceWritesFrozen,activationAccepted:false,databaseWrites:0};
 fs.writeFileSync(path.join(output,'receipt.json'),JSON.stringify(receipt,null,2)+'\n',{mode:0o600,flag:'wx'});
 return receipt;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{
  if(process.argv.length!==5)throw Error('usage');
  console.log(JSON.stringify(prepareFiles(...process.argv.slice(2))));
 }catch{console.error('Profile migration preparation failed; no database was contacted. Check private inputs, provenance and the new private output directory.');process.exitCode=1;}
}
