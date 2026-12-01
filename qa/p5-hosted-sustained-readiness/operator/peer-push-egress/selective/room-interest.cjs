'use strict';
// Optional best-effort routing hint; not an authorization or durability check.
// Missed subscriptions degrade to the database reconciliation path.
const uuid=s=>typeof s==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(s);
function createRoomInterest({maxRoomsPerListener=2800,maxListeners=16}={}){
 if(!Number.isSafeInteger(maxRoomsPerListener)||maxRoomsPerListener<1||maxRoomsPerListener>10000||
    !Number.isSafeInteger(maxListeners)||maxListeners<1||maxListeners>32)throw Error('invalid room routing limit');
 const owners=new Map(),rooms=new Map();
 const remove=(token,set,room)=>{
  set.delete(room);
  const group=rooms.get(room);
  group?.delete(token);
  if(!group?.size)rooms.delete(room);
 };
 return {
  addListener(token){
   if(owners.has(token))return true;
   if(owners.size>=maxListeners)return false;
   owners.set(token,new Set());return true;
  },
  removeListener(token){
   const found=owners.get(token);
   if(!found)return;
   for(const room of found)remove(token,found,room);
   owners.delete(token);
  },
  flip(token,frame){
   const found=owners.get(token),room=frame?.roomId;
   if(!found||!uuid(room)||frame.op!=='roomInterest'||typeof frame.on!=='boolean')return false;
   if(!frame.on){remove(token,found,room);return true;}
   if(found.has(room))return true;
   if(found.size>=maxRoomsPerListener)return false;
   found.add(room);
   if(!rooms.has(room))rooms.set(room,new Set());
   rooms.get(room).add(token);return true;
  },
  recipients(room,source){return [...(rooms.get(room)??[])].filter(token=>token!==source);},
  size:()=>({workers:owners.size,rooms:rooms.size})
 };
}
module.exports={createRoomInterest};
