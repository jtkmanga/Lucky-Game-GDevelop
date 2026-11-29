'use strict';
if(!process.send)throw Error('test child only');
process.on('SIGTERM',()=>{if(process.argv[2]!=='ignore')process.exit(0);});
process.send('ready');
setInterval(()=>{},1000);
