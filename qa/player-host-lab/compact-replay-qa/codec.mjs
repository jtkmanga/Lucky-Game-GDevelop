import assert from 'node:assert/strict';
import {apply, TURN_MS} from '../protocol.mjs';

// No client controls these fields: use only authority-selected dice and salt.
export function encodeAction({dice=0,salt=0,deadline}) {
  assert.ok(Number.isInteger(dice)&&dice>=0&&dice<=6);
  assert.ok(Number.isInteger(deadline)&&deadline>=0);
  const b=Buffer.alloc(11);
  b.writeUInt8(dice,0); b.writeUInt32BE(salt,1); b.writeUIntBE(deadline,5,6);
  return b;
}
export function applyAction(rules,state,revision,b) {
  assert.equal(b.length,11); assert.ok(b[0]<=6);
  const deadline=b.readUIntBE(5,6);
  assert.ok(deadline>=state.deadline-TURN_MS);
  return apply(rules,state,{room:state.room,epoch:state.epoch,rev:revision,actor:state.game.current,
    kind:b[0]?'roll':'skip',dice:b[0],salt:b.readUInt32BE(1),deadline});
}
export function frame(rev,action) {
  const b=Buffer.alloc(15); b.writeUInt32BE(rev,0); action.copy(b,4); return b;
}
