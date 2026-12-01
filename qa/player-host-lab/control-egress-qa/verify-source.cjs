'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=process.env.LUCKY_SOURCE;
assert.ok(path.isAbsolute(root));
for(const [p,expect] of Object.entries(require('./source-lock.json'))){
 const b=fs.readFileSync(path.join(root,p));
 assert.equal(crypto.createHash('sha1').update('blob '+b.length+'\0').update(b).digest('hex'),expect,p);
}
