// Authority always replies to the actor once. Only explicitly admitted missing
// links get additional copies. This helper is not wired into Production.
export function recipients(actor,wssSeats,liveSeats){
  const valid=i=>Number.isInteger(i)&&i>=0&&i<4;
  if(!valid(actor)||!liveSeats.includes(actor))throw Error('ACTOR_NOT_LIVE');
  if(!wssSeats.every(valid)||!liveSeats.every(valid))throw Error('BAD_SEAT');
  return [...new Set([actor,...wssSeats.filter(i=>liveSeats.includes(i))])];
}
export function fallbackSeats(actor,extra){
  if(!Number.isInteger(extra)||extra<0||extra>3)throw Error('BAD_FANOUT');
  return Array.from({length:extra},(_,i)=>(actor+i+1)%4);
}
