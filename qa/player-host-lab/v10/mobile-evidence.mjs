// Local evidence contract only. It neither opens an endpoint nor proves provenance.
const choice=(v,values)=>values.includes(v);
const integer=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max;
const ms=v=>typeof v==='number'&&Number.isFinite(v)&&v>=0&&v<=300000;
const route=['host','srflx','prflx','wss','unavailable','unknown'];
export const scenarios=['foreground','lock-return','wifi-to-mobile','mobile-to-wifi','host-data-stall'];
const schema={
 evidence:v=>choice(v,['synthetic','private-device']),
 server:v=>choice(v,['isolated-local','railway-private-qa']),
 os:v=>choice(v,['android','ios','desktop-fixture']),
 network:v=>choice(v,['wifi','4g','5g','mixed','unknown']),
 peerNetwork:v=>choice(v,['same-carrier','cross-carrier','wifi-mixed','unknown']),
 scenario:v=>choice(v,scenarios),
 routeBefore:v=>choice(v,route),routeAfter:v=>choice(v,route),
 wssRepairMs:v=>v===null||ms(v), hostSwitchMs:v=>v===null||ms(v),
 firstPlayableMs:v=>v===null||ms(v), rtcRestoredMs:v=>v===null||ms(v),
 clock:v=>v==='observer-monotonic',
 revBefore:v=>integer(v,0,100000),revAfter:v=>integer(v,0,100000),
 epochBefore:v=>integer(v,1,100000),epochAfter:v=>integer(v,1,100000),
 signedReceiptVerified:v=>typeof v==='boolean', clientsAgree:v=>typeof v==='boolean',
 scoreCheck:v=>choice(v,['not-final','once','missing','duplicate','not-verified']),
 appProbes:v=>integer(v,0,100000),
 out:v=>choice(v,['played','blocked','incomplete']),
};
export function acceptEvidence(row){
 if(!row||typeof row!=='object'||Array.isArray(row))throw Error('EVIDENCE_OBJECT');
 const fields=Object.keys(schema);
 if(Object.keys(row).length!==fields.length||fields.some(k=>!Object.hasOwn(row,k)))throw Error('EVIDENCE_FIELDS');
 for(const k of fields)if(!schema[k](row[k]))throw Error('EVIDENCE_VALUE:'+k);
 if(row.server==='railway-private-qa'&&row.evidence==='synthetic')throw Error('SYNTHETIC_NOT_HOSTED');
 if(row.os==='desktop-fixture'&&row.evidence!=='synthetic')throw Error('DESKTOP_NOT_MOBILE');
 const switched=row.epochAfter===row.epochBefore+1;
 const integrity=row.revAfter>=row.revBefore&&
  (row.epochAfter===row.epochBefore||switched)&&
  (switched===(row.hostSwitchMs!==null))&&
  row.signedReceiptVerified&&row.clientsAgree&&
  ['not-final','once'].includes(row.scoreCheck);
 // Preserve failures/timeouts as observations, never convert them into passes.
 const verifiedPlayed=row.out==='played'&&integrity&&row.revAfter>row.revBefore&&row.firstPlayableMs!==null;
 return {...row,verifiedPlayed};
}
