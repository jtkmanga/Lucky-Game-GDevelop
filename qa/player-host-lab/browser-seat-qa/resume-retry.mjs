// QA only: guard each reconnect episode with both a finite budget and backoff.
const delays=[0,800,1500,2400,3500,5000,6500,8000,10000,12000];
const WINDOW_MS=75000;
export function resumeRetry(now=()=>performance.now()){
 let count=0,next=0,expires=null,hadOffline=false;
 const reset=()=>{count=0;next=0;expires=null;};
 const exhausted=()=>count>=delays.length||(expires!==null&&now()>=expires);
 return {
  reset,
  network(online){
   if(!online)hadOffline=true;
   else if(hadOffline){hadOffline=false;reset();}
  },
  take(){
   if(hadOffline||exhausted()||now()<next)return false;
   expires??=now()+WINDOW_MS;count++;return true;
  },
  failed(){next=now()+(delays[count]??0);},
  exhausted
 };
}
