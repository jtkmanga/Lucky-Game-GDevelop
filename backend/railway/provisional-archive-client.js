// Narrow QA client. Reuses v12 markup and renderer, no token persistence.
function createPreviousArchiveClient(repaint){
 let token=null,mode=null,rows=[],request=null;
 function cancel(){request?.abort();request=null;}
 function setSession(session){
  const next=typeof session?.access_token==='string'&&session.access_token?session.access_token:null;
  if(next===token)return;
  cancel();token=next;mode=null;rows=[];repaint();
 }
 function rowsFor(next){
  if(next===mode)return rows;
  cancel();mode=next;rows=[];
  if(!token||!['free','vip'].includes(next))return rows;
  const current=new AbortController();
  request=current;
  void (async ()=>{
   try{
    const response=await fetch('/api/leaderboard/previous?mode='+next,{
     cache:'no-store',mode:'same-origin',redirect:'error',signal:current.signal,
     headers:{Authorization:'Bearer '+token}
    });
    if(!response.ok)return;
    const body=await response.json();
    if(request!==current||body?.provisional!==true||body?.status!=='available'||body.period?.mode!==next||
       !Array.isArray(body.rows)||body.rows.length>50||
       !body.rows.every((row,i)=>Array.isArray(row)&&row.length===4&&
         row[0]===(['🥇','🥈','🥉'][i]??String(i+1))&&row[1]==='👤'&&row[2]==='ผู้เล่น'&&
         typeof row[3]==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(row[3])))return;
    rows=body.rows;repaint();
   }catch{/* Do not fall back to the gameplay ledger. */}
  })();
  return rows;
 }
 return {setSession,rowsFor};
}
