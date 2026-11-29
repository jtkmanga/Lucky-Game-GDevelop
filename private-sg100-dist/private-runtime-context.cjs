'use strict';
let state=null;
exports.arm=value=>{
 if(state!==null||!value?.m||!value.auth||!['a','b'].includes(value.side))throw Error('SG100_BAD_CONTEXT');
 state=Object.freeze(value);
};
exports.get=()=>{if(!state)throw Error('SG100_PRIVATE_ENTRY_REQUIRED');return state;};
