import { useEffect, useState } from 'react';
import { mockApi } from './api/mock';
import type { Snapshot } from './api/types';
type Tab = {id:string; title:string; pinned?:boolean};
export function App(){
 const [data,setData]=useState<Snapshot>(); const [tabs,setTabs]=useState<Tab[]>(()=>{try{return JSON.parse(localStorage.getItem('mast-next-tabs')||'[]')}catch{return []}}); const [active,setActive]=useState('map');
 useEffect(()=>{void mockApi.readSnapshot().then(setData); return mockApi.subscribe(setData)},[]);
 useEffect(()=>localStorage.setItem('mast-next-tabs',JSON.stringify(tabs.filter(t=>t.pinned))),[tabs]);
 const open=(id:string,title:string)=>{setTabs(t=>t.some(x=>x.id===id)?t:[...t,{id,title}]);setActive(id)};
 if(!data)return <div>Loading…</div>;
 return <div className="mn-app"><header className="mn-top"><strong>Mast</strong><span className="mn-muted">Next · Read-only</span><span className="mn-spacer"/><span>{data.vitals.working} working · {data.vitals.waiting} waiting · {data.vitals.idle} idle</span><button onClick={()=>open('inbox','Inbox')}>Inbox {data.decisions.length}</button><button>Layers</button></header><nav className="mn-tabs" aria-label="Tabs">{[{id:'map',title:'Map'},{id:'inbox',title:'Inbox'},...tabs.filter(t=>t.id!=='inbox')].map(t=><div className={'mn-tab '+(active===t.id?'mn-active':'')} key={t.id}><button onClick={()=>setActive(t.id)}>{t.title}</button>{t.id!=='map'&&t.id!=='inbox'&&<><button aria-label={(t.pinned?'Unpin ':'Pin ')+t.title} onClick={()=>setTabs(all=>all.map(x=>x.id===t.id?{...x,pinned:!x.pinned}:x))}>{t.pinned?'●':'○'}</button>{!t.pinned&&<button aria-label={'Close '+t.title} onClick={()=>{setTabs(all=>all.filter(x=>x.id!==t.id));setActive('map')}}>×</button>}</>}</div>)}</nav><main className="mn-main"><h1>All projects</h1><p className="mn-muted">Projects and their workflows</p><div className="mn-projects">{data.projects.map(p=><button className="mn-card" key={p.id} onClick={()=>open('project:'+p.id,p.name)}><strong>{p.name}</strong><span>{p.description}</span><span>{p.workflow.steps.map(s=>s.name).join(' → ')}</span></button>)}</div></main><footer className="mn-footer">Map <kbd>H</kbd>　 Inbox <kbd>I</kbd>　 Layers <kbd>L</kbd></footer></div>
}
