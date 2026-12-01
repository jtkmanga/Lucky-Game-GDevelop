'use strict';
const canPulse=({active,closed,progressAt,now})=>
 active===true&&!closed&&Number.isFinite(progressAt)&&Number.isFinite(now)&&now>=progressAt&&now-progressAt<=1000;
module.exports={canPulse};
