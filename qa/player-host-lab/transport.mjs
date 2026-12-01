import {requireThat} from './protocol.mjs';
const timeout=(p,ms,reason)=>new Promise((res,rej)=>{
  const id=setTimeout(()=>rej(Error(reason)),ms);
  Promise.resolve(p).then(x=>{clearTimeout(id);res(x);},e=>{clearTimeout(id);rej(e);});
});
function opened(channel){
  return channel.readyState==='open'?Promise.resolve():new Promise((resolve,reject)=>{
    channel.addEventListener('open',resolve,{once:true});
    channel.addEventListener('error',reject,{once:true});
  });
}
// Single-network prototype. No STUN, TURN or media. An injected authenticated
// signaler is required for remote browsers; default signaler is local harness.
export async function rtcPair(signal=async x=>x, rtcConfig={iceServers:[]},Peer=globalThis.RTCPeerConnection){
  const a=new Peer(rtcConfig),b=new Peer(rtcConfig);
  const fromHost=a.createDataChannel('lucky-room-v0',{ordered:true});
  const remote=new Promise(resolve=>b.addEventListener('datachannel',e=>resolve(e.channel),{once:true}));
  async function gathered(p, description){
    const events=[];
    p.addEventListener('icecandidate',e=>events.push(e.candidate?.type??'end'));
    p.addEventListener('icecandidateerror',e=>events.push(e.errorCode));
    await p.setLocalDescription(description);
    if(p.iceGatheringState!=='complete')await timeout(new Promise(resolve=>{
      function check(){if(p.iceGatheringState==='complete'){p.removeEventListener('icegatheringstatechange',check);resolve();}}
      p.addEventListener('icegatheringstatechange',check);check();
    }),4500,'ICE_GATHER_TIMEOUT').catch(e=>{throw Error(e.message+' '+p.iceGatheringState+' '+p.signalingState+' '+events.join(','));});
    return {type:p.localDescription.type,sdp:p.localDescription.sdp};
  }
  try{
    await b.setRemoteDescription(await signal(await gathered(a,await a.createOffer())));
    await a.setRemoteDescription(await signal(await gathered(b,await b.createAnswer())));
    const fromPeer=await timeout(remote,6000,'RTC_CHANNEL_TIMEOUT');
    await timeout(Promise.all([opened(fromHost),opened(fromPeer)]),6000,'RTC_OPEN_TIMEOUT');
    requireThat(fromHost.ordered&&fromPeer.ordered,'UNORDERED_CHANNEL');
    async function stats(){
      const report=await a.getStats();
      const id=[...report.values()].find(s=>s.type==='transport'&&s.selectedCandidatePairId)?.selectedCandidatePairId;
      const pair=report.get(id)??[...report.values()].find(s=>s.type==='candidate-pair'&&s.nominated&&s.state==='succeeded');
      return {local:report.get(pair?.localCandidateId)?.candidateType??null,
        remote:report.get(pair?.remoteCandidateId)?.candidateType??null,
        roundTripMs:Number.isFinite(pair?.currentRoundTripTime)?1000*pair.currentRoundTripTime:null,
        sent:pair?.bytesSent??null,received:pair?.bytesReceived??null};
    }
    return {host:fromHost,peer:fromPeer,stats,close(){a.close();b.close();}};
  }catch(e){a.close();b.close();throw e;}
}
// Explicit logic-only fallback; neither network nor RTC evidence.
export function memoryPair(){
  function socket(){
    const s=new EventTarget();s.readyState='open';s.bufferedAmount=0;return s;
  }
  const host=socket(),peer=socket();
  for(const [s,other] of [[host,peer],[peer,host]])s.send=data=>{
    if(s.readyState==='open')queueMicrotask(()=>{if(other.readyState==='open')other.dispatchEvent(new MessageEvent('message',{data}));});
  };
  return {host,peer,stats:async()=>({local:'MEMORY',remote:'MEMORY'}),close(){host.readyState=peer.readyState='closed';}};
}
