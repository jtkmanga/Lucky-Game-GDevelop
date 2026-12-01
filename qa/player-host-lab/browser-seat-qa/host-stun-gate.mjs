// Read-only diagnostic for the configured STUN endpoint. Exports no IP/port.
// A success proves STUN binding, not ICE connectivity to another device.
import {randomBytes} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {createSocket} from 'node:dgram';
import {pathToFileURL} from 'node:url';

const MAGIC=0x2112a442;
export const endpoint=Object.freeze({hostname:'stun.cloudflare.com',port:3478});
export function bindingRequest(){
 const tx=randomBytes(12),body=Buffer.alloc(20);
 body.writeUInt16BE(1);body.writeUInt32BE(MAGIC,4);tx.copy(body,8);
 return {tx,body};
}
export function checkBinding(message,tx){
 if(message.length<20||message.readUInt32BE(4)!==MAGIC||!message.subarray(8,20).equals(tx))return null;
 const kind=message.readUInt16BE(),length=message.readUInt16BE(2);
 if(length%4||message.length!==20+length)return {status:'invalid-response'};
 if(kind===0x0111)return {status:'stun-error'};
 if(kind!==0x0101)return null;
 let family;
 for(let i=20;i<message.length;){
  if(i+4>message.length)return {status:'invalid-response'};
  const type=message.readUInt16BE(i),n=message.readUInt16BE(i+2),start=i+4,end=start+n;
  i=start+Math.ceil(n/4)*4;
  if(end>message.length||i>message.length)return {status:'invalid-response'};
  if(type===0x0020){
   if(n!==8&&n!==20)return {status:'invalid-response'};
   const mapped=message[start+1];
   if(message[start]!==0||!((mapped===1&&n===8)||(mapped===2&&n===20)))return {status:'invalid-response'};
   family=mapped===1?'ipv4':'ipv6';
  }
 }
 return family?{status:'binding-ok',mappedFamily:family}:{status:'no-xor-mapped-address'};
}
const safeCodes=new Set(['EAI_AGAIN','ENOTFOUND','ENETUNREACH','EHOSTUNREACH','EACCES','EPERM','ECONNREFUSED','EAFNOSUPPORT','ETIME']);
const safeCode=e=>safeCodes.has(e?.code)?e.code:'other';

async function udpBinding(remote,port,timeoutMs,socketFactory){
 const begin=performance.now(),{tx,body}=bindingRequest();
 const socket=socketFactory(remote.family===6?'udp6':'udp4');
 return new Promise(resolve=>{
  let done=false;
  const finish=out=>{if(done)return;done=true;clearTimeout(timer);try{socket.close();}catch{}resolve({...out,elapsedMs:+(performance.now()-begin).toFixed(1)});};
  const timer=setTimeout(()=>finish({status:'udp-timeout'}),timeoutMs);
  socket.once('error',e=>finish({status:'udp-error',code:safeCode(e)}));
  socket.on('message',buf=>{const out=checkBinding(buf,tx);if(out)finish(out);});
  try{socket.connect(port,remote.address,err=>{
   if(done)return;
   if(err)return finish({status:'udp-error',code:safeCode(err)});
   try{socket.send(body,e=>{if(e)finish({status:'udp-error',code:safeCode(e)});});}
   catch(e){finish({status:'udp-error',code:safeCode(e)});}
  });}
  catch(e){finish({status:'udp-error',code:safeCode(e)});}
 });
}

export async function probeStun({hostname=endpoint.hostname,port=endpoint.port,resolveHost=lookup,timeoutMs=2500,socketFactory=createSocket}={}){
 let remotes=[],dnsTimer=null;
 try{
  remotes=await Promise.race([resolveHost(hostname,{all:true}),new Promise((_,rej)=>{dnsTimer=setTimeout(()=>rej(Object.assign(new Error('dns timeout'),{code:'ETIME'})),timeoutMs);})]);
 }catch(e){return {status:'dns-error',code:safeCode(e),udpAttempted:false};}
 finally{clearTimeout(dnsTimer);}
 const bounded=[4,6].map(family=>remotes.find(x=>x.family===family)).filter(Boolean);
 if(!bounded.length)return {status:'dns-no-address',udpAttempted:false};
 const attempts=await Promise.all(bounded.map(async remote=>({socketFamily:remote.family===6?'ipv6':'ipv4',...await udpBinding(remote,port,timeoutMs,socketFactory)})));
 return {status:attempts.some(x=>x.status==='binding-ok')?'binding-ok':'no-binding',udpAttempted:true,attempts};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 const out=await probeStun();
 console.log(JSON.stringify(out));
 process.exitCode=out.status==='binding-ok'?0:2;
}
