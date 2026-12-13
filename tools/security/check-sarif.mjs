import fs from 'node:fs';
import path from 'node:path';
export function blockingFindings(sarif){
 if(!sarif||sarif.version!=='2.1.0'||!Array.isArray(sarif.runs)||!sarif.runs.length)throw Error('valid_security_sarif_required');
 const findings=[];
 for(const run of sarif.runs){if(!Array.isArray(run.results))throw Error('security_results_required');const components=[run.tool?.driver,...(run.tool?.extensions||[])];
  for(const result of run.results){const descriptor=result.rule,reference=descriptor?.toolComponent;
   let component=run.tool?.driver;
   if(reference?.index!==undefined){if(!Number.isInteger(reference.index)||reference.index<0)throw Error('security_component_required');component=run.tool?.extensions?.[reference.index];}
   else if(reference?.guid||reference?.name){const matches=components.filter(item=>item&&(reference.guid?item.guid===reference.guid:item.name===reference.name));if(matches.length!==1)throw Error('security_component_required');component=matches[0];}
   if(!component)throw Error('security_component_required');const rules=component.rules||[],index=descriptor?.index??result.ruleIndex;
   const rule=index===undefined?rules.find(rule=>rule.id===result.ruleId):rules[index];if(!rule||rule.id!==result.ruleId)throw Error('security_rule_metadata_required');const score=Number(rule.properties?.['security-severity']);
   if((Number.isFinite(score)&&score>=7)||result.level==='error')findings.push({rule:result.ruleId,level:result.level||'warning',score:Number.isFinite(score)?score:null});
  }
 }
 return findings;
}
if(process.argv[1]&&path.resolve(process.argv[1])===import.meta.filename){
 const folder=path.resolve(process.argv[2]||'security-results'),files=fs.readdirSync(folder).filter(name=>name.endsWith('.sarif'));
 if(!files.length)throw Error('security_scan_output_required');
 const findings=files.flatMap(file=>blockingFindings(JSON.parse(fs.readFileSync(path.join(folder,file),'utf8'))));
 console.log(JSON.stringify({securityReports:files.length,blockingFindings:findings,sourceSnippetsReturned:false}));process.exitCode=findings.length?1:0;
}
