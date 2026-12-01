export const TURN_MS=20_000;
export const seats=['QA A','QA B','QA C','QA D'];
export function requireThat(value, reason){if(!value) throw Error(reason);}
export function entropy(seed){
  return ()=>{seed=(Math.imul(1664525,seed)+1013904223)>>>0;return seed/4294967296;};
}
export function starting(rules, now, seed){
  return {room:'free4-lab',epoch:1,host:0,rev:0,deadline:now+TURN_MS,
    game:rules.create(seats,'free',entropy(seed))};
}
export function apply(rules, old, event){
  requireThat(event.room===old.room&&event.epoch===old.epoch&&event.rev===old.rev+1,'SEQUENCE');
  requireThat(!old.game.over&&event.actor===old.game.current,'ACTOR');
  requireThat(event.kind==='roll'||event.kind==='skip','KIND');
  const game=structuredClone(old.game);
  if(event.kind==='roll')rules.turn(game,event.dice,entropy(event.salt));
  else rules.timeout(game);
  if(game.events.length>40)game.events=game.events.slice(-40);
  return {...old,rev:event.rev,deadline:event.deadline,game};
}
export function parseIntent(input){
  requireThat(input&&Object.getPrototypeOf(input)===Object.prototype&&
    Object.keys(input).sort().join(',')==='epoch,rev,room'&&input.room==='free4-lab'&&
    Number.isSafeInteger(input.epoch)&&Number.isSafeInteger(input.rev),'INTENT_FIELDS');
  return input;
}
export function nextSeat(live){
  const xs=[...new Set(live)].filter(n=>Number.isInteger(n)&&n>=0&&n<seats.length).sort((a,b)=>a-b);
  requireThat(xs.length>=3,'NO_MAJORITY');
  return xs[0];
}
export function checkSnapshot(previous,next){
  requireThat(next.room===previous.room&&next.epoch===previous.epoch+1&&next.rev>=previous.rev&&
    next.host!==previous.host,'SNAPSHOT_FENCE');
}
export function byteLength(msg){return new TextEncoder().encode(JSON.stringify(msg)).length;}
