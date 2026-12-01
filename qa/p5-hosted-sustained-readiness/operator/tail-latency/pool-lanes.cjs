'use strict';
// Keep the approved local fixture budget at two sessions per listener.
function createPoolLanes(Pool,options){
 if(typeof Pool!=='function'||options?.max!==2)throw Error('local profile expects exactly 2 sessions');
 const newPool=suffix=>new Pool({...options,max:1,application_name:(options.application_name??'lucky-local')+suffix});
 const general=newPool('-bg'),turn=newPool('-turn');
 return {general,turn,close:()=>Promise.all([general.end(),turn.end()])};
}
module.exports={createPoolLanes};
