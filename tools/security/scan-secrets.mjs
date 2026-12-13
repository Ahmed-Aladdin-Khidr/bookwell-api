#!/usr/bin/env node
// Pinned, dependency-free secret scan. Never prints scanner output or secret values.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {spawnSync} from 'node:child_process';
const version='8.30.1';
const artifacts={darwin_arm64:'b40ab0ae55c505963e365f271a8d3846efbc170aa17f2607f13df610a9aeb6a5',linux_x64:'551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb'};
const target=process.platform+'_'+process.arch,expected=artifacts[target];
if(!expected)throw Error('unsupported_scanner_platform');
const repo=path.resolve(process.argv[2]||'.');
const run=(command,args,options={})=>{const result=spawnSync(command,args,{encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024,...options});if(result.error)throw Error('security_command_failed');return result;};
if(run('git',['-C',repo,'rev-parse','--show-toplevel']).status!==0)throw Error('git_repository_required');
const cache=path.join(os.tmpdir(),'bookwell-security-tools');fs.mkdirSync(cache,{recursive:true,mode:0o700});
if(fs.statSync(cache).uid!==process.getuid?.())throw Error('owned_scanner_cache_required');
const archive=path.join(cache,`gitleaks-${version}-${target}.tar.gz`),hash=value=>crypto.createHash('sha256').update(value).digest('hex');
let cachedBytes;
try{const descriptor=fs.openSync(archive,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{cachedBytes=fs.readFileSync(descriptor);}finally{fs.closeSync(descriptor);}}catch(error){if(error.code!=='ENOENT')throw Error('scanner_cache_read_failed');}
if(cachedBytes&&hash(cachedBytes)!==expected)throw Error('scanner_cache_checksum_mismatch');
if(!cachedBytes){
 const response=await fetch(`https://github.com/gitleaks/gitleaks/releases/download/v${version}/gitleaks_${version}_${target}.tar.gz`,{signal:AbortSignal.timeout(30000)});
 if(!response.ok)throw Error('pinned_scanner_download_failed');
 const bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>25*1024*1024||hash(bytes)!==expected)throw Error('scanner_checksum_mismatch');
 const descriptor=fs.openSync(archive,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);try{fs.writeFileSync(descriptor,bytes);}finally{fs.closeSync(descriptor);}
}
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'bookwell-secret-scan-'));
try{
 const binary=path.join(temporary,'gitleaks'),extract=run('tar',['-xOf',archive,'gitleaks'],{encoding:null,maxBuffer:64*1024*1024});
 if(extract.status!==0||!extract.stdout?.length)throw Error('scanner_extract_failed');
 fs.writeFileSync(binary,extract.stdout,{mode:0o700});
 const report=path.join(temporary,'report.json');fs.writeFileSync(report,'[]',{mode:0o600});
 const scan=run(binary,['git','--redact=100','--no-banner','--log-level','error','--report-format','json','--report-path',report,'--log-opts=--all',... (fs.existsSync(path.join(repo,'.gitleaksignore'))?['--gitleaks-ignore-path',path.join(repo,'.gitleaksignore')]:[]),repo],{timeout:180000});
 if(![0,1].includes(scan.status))throw Error('secret_scan_execution_failed');
 const findings=JSON.parse(fs.readFileSync(report,'utf8'));
 if(!Array.isArray(findings))throw Error('unexpected_scanner_report');
 const shallow=run('git',['-C',repo,'rev-parse','--is-shallow-repository']).stdout.trim()==='true';
 console.log(JSON.stringify({scanner:'gitleaks',version,artifactSha256:expected,shallowRepository:shallow,findings:findings.map(item=>({rule:item.RuleID,file:item.File,line:item.StartLine,commit:item.Commit,fingerprint:item.Fingerprint})),secretValuesReturned:false},null,2));
 process.exitCode=findings.length?1:0;
}finally{fs.rmSync(temporary,{recursive:true,force:true});}
