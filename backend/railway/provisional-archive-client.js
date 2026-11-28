// Narrow QA client. Reuses v12 markup and renderer, no token persistence.
function createPreviousArchiveClient(repaint){
 let token=null,mode=null,rows=[],request=null,transient=false,retried=false;
 function cancel(){request?.abort();request=null;}
 function setSession(session){
  const next=typeof session?.access_token==='string'&&session.access_token?session.access_token:null;
  if(next===token)return;
  cancel();token=next;mode=null;rows=[];transient=false;retried=false;repaint();
 }
 function rowsFor(next){
  if(next===mode)return rows;
  cancel();mode=next;rows=[];transient=false;retried=false;
  start(next);
  return rows;
 }
 function retryOnExplicitOpen(){
  if(!transient||retried||!token||!mode)return;
  retried=true;transient=false;start(mode);
 }
 function start(next){
  if(!token||!['free','vip'].includes(next))return;
  const current=new AbortController();
  request=current;
  void (async ()=>{
   try{
    const response=await fetch('/api/leaderboard/previous?mode='+next,{
     cache:'no-store',mode:'same-origin',redirect:'error',signal:current.signal,
     headers:{Authorization:'Bearer '+token}
    });
    if(!response.ok){
     if(request===current&&response.status>=500&&response.status<600)transient=true;
     return;
    }
    const body=await response.json();
    if(request!==current||body?.provisional!==true||body?.status!=='available'||body.period?.mode!==next||
       !Array.isArray(body.rows)||body.rows.length>50||
       !body.rows.every((row,i)=>Array.isArray(row)&&row.length===4&&
         row[0]===(['🥇','🥈','🥉'][i]??String(i+1))&&row[1]==='👤'&&row[2]==='ผู้เล่น'&&
         typeof row[3]==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(row[3])))return;
    rows=body.rows;repaint();
   }catch(error){
    if(request===current&&error?.name!=='AbortError')transient=true;
   }
  })();
 }
 return {setSession,rowsFor,retryOnExplicitOpen};
}
