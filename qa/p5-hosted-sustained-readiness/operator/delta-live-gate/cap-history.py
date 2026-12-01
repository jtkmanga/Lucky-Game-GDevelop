"""Mount previously verified 40-event display window into an offline Delta profile."""
from pathlib import Path
import sys
rail=Path(sys.argv[1])/'backend/railway'
p=rail/'secure-server.cjs';s=p.read_text()
def edit(a,b):
 global s
 assert s.count(a)==1,a
 s=s.replace(a,b)
edit('function verifiedRoomSnapshot(room){','''function recentDisplayState(game){
 if(!Array.isArray(game.events))throw Error('INVALID_DISPLAY_EVENTS');
 return game.events.length>40?{...game,events:game.events.slice(-40)}:game;
}
function verifiedRoomSnapshot(room){''')
edit('expectedGame=next;', 'expectedGame=recentDisplayState(next);')
edit('expectedRevision,game:next,turnWindowMs:', 'expectedRevision,game:expectedGame,turnWindowMs:')
edit('room.game=next;room.deadline=nextDeadline;', 'room.game=expectedGame;room.deadline=nextDeadline;')
p.write_text(s)
p=rail/'peer-turn-wire.cjs';s=p.read_text()
s=s.replace("""if(previous.map!==next.map||!isDeepStrictEqual(previous.board,board)||events.length<base||
   !previous.events.every((value,i)=>value===events[i]))return null;
 const append=events.slice(base);""","""if(previous.map!==next.map||!isDeepStrictEqual(previous.board,board))return null;
 let trim=0;
 while(trim<=Math.min(8,base)){
  const retained=base-trim;
  if(retained<=events.length&&previous.events.slice(trim).every((value,i)=>value===events[i]))break;
  trim++;
 }
 if(trim>Math.min(8,base))return null;
 const append=events.slice(base-trim);""")
s=s.replace('const envelope={base,append,fields};','const envelope={base,trim,append,fields};')
s=s.replace('const {base,append,fields}=envelope??{};','const {base,trim=0,append,fields}=envelope??{};')
s=s.replace('base!==previous.events.length||!Array.isArray(append)','base!==previous.events.length||!Number.isInteger(trim)||trim<0||trim>Math.min(8,base)||!Array.isArray(append)')
s=s.replace('events:[...previous.events,...append]','events:[...previous.events.slice(trim),...append]')
p.write_text(s)
