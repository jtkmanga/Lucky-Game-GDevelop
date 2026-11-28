'use strict';
const {ROLE,writerRoleForBinding}=require('../../backend/railway/staging-free4-scope.cjs');
function renderScopedSQL(template,bindingId){
 if(typeof template!=='string'||!template.includes(ROLE))throw Error('P5_SQL_TEMPLATE');
 return template.replaceAll(ROLE,writerRoleForBinding(bindingId));
}
module.exports={renderScopedSQL};
