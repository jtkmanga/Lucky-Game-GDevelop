'use strict';
let state=null;
exports.arm=value=>{
 if(state!==null||!value?.m||!value.auth||!['a','b'].includes(value.side))throw Error('SGN8_BAD_CONTEXT');
 state=Object.freeze(value);
};
exports.get=()=>{if(!state)throw Error('SGN8_PRIVATE_ENTRY_REQUIRED');return state;};
