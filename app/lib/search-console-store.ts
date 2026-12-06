import 'server-only';
import {readDocument,writeDocument} from './storage';

// Stored snapshot written by scripts/sync-search-console.mjs (or a manual import).
// Holds ONLY public-safe aggregates — never OAuth tokens or per-user data.
export type SearchConsoleDay={date:string;clicks:number;impressions:number;ctr:number;position:number;is_final:boolean};
export type SearchConsoleSnapshot={
 enabled:boolean;
 property:string;
 search_type:string;
 aggregation_type:string;
 timezone:string;
 source_origin:string; // 'independent_google_oauth' | 'manual_import' | 'siteops_mirror'
 synced_at:string;
 last_complete_date:string;
 status:'ok'|'stale'|'error';
 error?:string;
 daily:SearchConsoleDay[];
};

const document='search-console.json';
const staleAfterMs=48*60*60*1000;

export async function readSearchConsole():Promise<SearchConsoleSnapshot|null>{
 const raw=await readDocument(document);
 if(raw===null)return null;
 try{return JSON.parse(raw) as SearchConsoleSnapshot;}catch{return null;}
}

export async function writeSearchConsole(next:SearchConsoleSnapshot):Promise<void>{
 await writeDocument(document,JSON.stringify(next,null,2));
}

export async function updateSearchConsoleSettings(change:{enabled?:boolean;property?:string}):Promise<SearchConsoleSnapshot>{
 const current=await readSearchConsole();
 const base:SearchConsoleSnapshot=current??{enabled:false,property:'',search_type:'web',aggregation_type:'byProperty',timezone:'America/Los_Angeles',source_origin:'',synced_at:'',last_complete_date:'',status:'ok',daily:[]};
 const next={...base,...change};
 await writeSearchConsole(next);
 return next;
}

// Public-safe view: everything the open JSON endpoint may expose.
export function publicSearchConsole(snapshot:SearchConsoleSnapshot|null){
 if(!snapshot||!snapshot.enabled){
  return {status:'not_configured',daily:[]};
 }
 const stale=snapshot.status==='error'||(snapshot.synced_at?Date.now()-Date.parse(snapshot.synced_at)>staleAfterMs:false);
 return{
  status:snapshot.status==='error'?'error':stale?'stale':'available',
  property:snapshot.property,
  search_type:snapshot.search_type||'web',
  aggregation_type:snapshot.aggregation_type||'byProperty',
  timezone:snapshot.timezone||'America/Los_Angeles',
  source_origin:snapshot.source_origin||'independent_google_oauth',
  generated_at:new Date().toISOString(),
  last_synced_at:snapshot.synced_at||null,
  last_complete_date:snapshot.last_complete_date||null,
  ...(snapshot.error?{error:snapshot.error}:{}),
  daily:snapshot.daily.map(d=>({date:d.date,clicks:d.clicks,impressions:d.impressions,ctr:d.ctr,position:d.position,is_final:d.is_final!==false})),
 };
}
