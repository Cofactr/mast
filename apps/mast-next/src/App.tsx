import { useEffect, useState } from 'react';
import { mockApi } from './api/mock';
import type { Snapshot, Evidence } from './api/types';
import { Inbox, EvidenceView } from './Inbox';
import { MapView, Board } from './Projects';
import { ChatView, Review } from './Chat';
import { Vitals } from './Vitals';
type Tab = {id:string; title:string; pinned?:boolean};
export function App(){
 const [data,setData]=useState<Snapshot>(); const [tabs,setTabs]=useState<Tab[]>(()=>{try{return JSON.parse(localStorage.getItem('mast-next-tabs')||'[]')}catch{return []}}); const [active,setActive]=useState('map'); const [panel,setPanel]=useState(false); const [mapProject,setMapProject]=useState<string>();
 useEffect(()=>{void mockApi.readSnapshot().then(setData); return mockApi.subscribe(setData)},[]);
 useEffect(()=>localStorage.setItem('mast-next-tabs',JSON.stringify(tabs.filter(t=>t.pinned))),[tabs]);
 const open=(id:string,title:string)=>{setTabs(t=>t.some(x=>x.id===id)?t:[...t,{id,title}]);setActive(id)};
 if(!data)return <div>Loading…</div>;
 return <div className="mn-app"><header className="mn-top"><strong>Mast</strong><span className="mn-muted">Next · Read-only</span><span className="mn-spacer"/><Vitals vitals={data.vitals}/><button onClick={()=>setPanel(!panel)}>Inbox {data.decisions.length}</button><button onClick={()=>setActive("map")}>Layers</button></header><nav className="mn-tabs" aria-label="Tabs">{[{id:'map',title:'Map'},{id:'inbox',title:'Inbox'},...tabs.filter(t=>t.id!=='inbox')].map(t=><div className={'mn-tab '+(active===t.id?'mn-active':'')} key={t.id}><button onClick={()=>setActive(t.id)}>{t.title}</button>{t.id!=='map'&&t.id!=='inbox'&&<><button aria-label={(t.pinned?'Unpin ':'Pin ')+t.title} onClick={()=>setTabs(all=>all.map(x=>x.id===t.id?{...x,pinned:!x.pinned}:x))}>{t.pinned?'●':'○'}</button>{!t.pinned&&<button aria-label={'Close '+t.title} onClick={()=>{setTabs(all=>all.filter(x=>x.id!==t.id));setActive('map')}}>×</button>}</>}</div>)}</nav><div className="mn-body"><main className="mn-main">{active === 'inbox' ? <Inbox data={data} openEvidence={(e:Evidence)=>open('evidence:'+e.id,e.title)} /> : active.startsWith('evidence:') ? <EvidenceView evidence={data.decisions.flatMap(d=>d.evidence).find(e=>'evidence:'+e.id===active)!} /> : active.startsWith('chat:') ? <ChatView chat={data.chats.find(c=>'chat:'+c.id===active)!} openReview={()=>open('review','Code review')} /> : active==='review' ? <Review /> : active.startsWith('project:') ? <Board data={data} project={data.projects.find(p=>'project:'+p.id===active)!} openChat={(id,title)=>open('chat:'+id,title)} /> : <MapView data={data} project={data.projects.find(p=>p.id===mapProject)} selectProject={p=>setMapProject(p?.id)} openProject={p=>open('project:'+p.id,p.name)} />}</main>{panel&&<aside className="mn-panel"><Inbox data={data} close={()=>setPanel(false)} openEvidence={(e:Evidence)=>open('evidence:'+e.id,e.title)} /></aside>}</div><footer className="mn-footer">Map <kbd>H</kbd>　 Inbox <kbd>I</kbd>　 Layers <kbd>L</kbd></footer></div>
}
