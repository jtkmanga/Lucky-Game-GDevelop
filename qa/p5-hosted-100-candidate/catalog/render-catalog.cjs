'use strict';
// Render offline only. No SQL execution or credential I/O.
const fs=require('node:fs');
const path=require('node:path');
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
function render(input,action){
 if(!input||!UUID.test(input.run??'')||input.ref!=='tpwmcozkzlvolehozzri'||
    !['postgres','lucky_catalog_qa'].includes(input.db)||
    !['prepare','retire','drop'].includes(action)||
    !Array.isArray(input.uids)||input.uids.length!==100||
    input.uids.some(u=>!UUID.test(u))||new Set(input.uids).size!==100)
  throw Error('P5_INVALID_CATALOG_MANIFEST');
 const role='lg_p5p_'+input.run.replaceAll('-','').slice(0,24);
 const tokens={DB:input.db,WRITER:role,RUN:input.run,
  UIDS:'ARRAY['+input.uids.toSorted().map(u=>"'"+u+"'").join(',')+']'};
 const sql=fs.readFileSync(path.join(__dirname,'catalog-'+action+'.sql.in'),'utf8')
  .replace(/@([A-Z]+)@/g,(_,k)=>{if(!Object.hasOwn(tokens,k))throw Error('Unknown template variable');return tokens[k];});
 return {role,sql};
}
module.exports={render};
