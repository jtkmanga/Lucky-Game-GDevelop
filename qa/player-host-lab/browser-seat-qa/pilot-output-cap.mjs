// Application allowance, not the Railway billing meter. Give ample headroom
// for edge protocol overhead and proxy-originated responses.
export function outputAllowance(limit,onLimit){
 if(!Number.isSafeInteger(limit)||limit<=0||typeof onLimit!=='function')throw Error('OUTPUT_LIMIT');
 let used=0, stopped=false;
 return {claim(bytes){
  if(stopped)return false;
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>limit-used){
   stopped=true;onLimit();return false;
  }
  used+=bytes;return true;
 },read:()=>({used,stopped})};
}
