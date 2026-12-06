// Syncs Google Search Console daily search-analytics into the private
// `search-console.json` storage document, which backs the public
// /publication-stats.json "search_console" section.
//
// Modes:
//   node scripts/sync-search-console.mjs                 -> live Google sync (OAuth)
//   node scripts/sync-search-console.mjs --import FILE [--origin manual_import|siteops_mirror]
//   node scripts/sync-search-console.mjs --enable | --disable
//   node scripts/sync-search-console.mjs --property sc-domain:example.com
//
// Credentials (never written into the public JSON):
//   env/.env: GSC_CLIENT_ID, GSC_CLIENT_SECRET, GSC_REFRESH_TOKEN, GSC_PROPERTY
//   or private storage doc `google-oauth.json`: {client_id,client_secret,refresh_token,property}
// Storage: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (env/.env) else local .data/.

import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {join,resolve} from 'node:path';

const args=process.argv.slice(2);
if(existsSync('.env'))for(const line of(await readFile('.env','utf8')).split(/\r?\n/)){const m=line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);if(m&&!(m[1]in process.env))process.env[m[1]]=m[2].replace(/^['"]|['"]$/g,'');}
const supabaseUrl=(process.env.SUPABASE_URL||'').replace(/\/$/,'');
const supabaseKey=process.env.SUPABASE_SERVICE_ROLE_KEY||'';
const bucket=process.env.SUPABASE_DOCUMENTS_BUCKET||'documents';
const dataDir=resolve(process.env.CATALOG_DATA_DIR||'.data');
const remote=!!(supabaseUrl&&supabaseKey);

async function readDoc(name){
 if(!remote){try{return await readFile(join(dataDir,name),'utf8');}catch(e){if(e.code==='ENOENT')return null;throw e;}}
 const r=await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${name}`,{headers:{apikey:supabaseKey,Authorization:'Bearer '+supabaseKey},cache:'no-store'});
 if(r.status===400||r.status===404)return null;
 if(!r.ok)throw Error(`download ${name}: ${r.status} ${await r.text()}`);
 return r.text();
}
async function writeDoc(name,value){
 if(!remote){await mkdir(dataDir,{recursive:true});await writeFile(join(dataDir,name),value);return;}
 const r=await fetch(`${supabaseUrl}/storage/v1/object/${bucket}/${name}`,{method:'POST',headers:{apikey:supabaseKey,Authorization:'Bearer '+supabaseKey,'Content-Type':'application/json','x-upsert':'true','Cache-Control':'no-cache'},body:value});
 if(!r.ok)throw Error(`upload ${name}: ${r.status} ${await r.text()}`);
}

const arg=i=>{const k=args.indexOf(i);return k>=0?args[k+1]:null;};

async function current(){
 const raw=await readDoc('search-console.json');
 return raw?JSON.parse(raw):{enabled:false,property:'',search_type:'web',aggregation_type:'byProperty',timezone:'America/Los_Angeles',source_origin:'',synced_at:'',last_complete_date:'',status:'ok',daily:[]};
}

// ── import mode: accept a trusted export (manual file or siteops mirror) ──
if(arg('--import')){
 const file=arg('--import');
 const origin=arg('--origin')||'manual_import';
 if(!['manual_import','siteops_mirror'].includes(origin))throw Error('--origin must be manual_import or siteops_mirror');
 const input=JSON.parse(await readFile(file,'utf8'));
 const rows=Array.isArray(input)?input:input.daily;
 if(!Array.isArray(rows)||!rows.length)throw Error('import file must contain a daily[] array');
 const snap=await current();
 const days=rows.map(r=>({date:r.date,clicks:+r.clicks||0,impressions:+r.impressions||0,ctr:+r.ctr||(+r.impressions?+r.clicks/+r.impressions:0),position:+r.position||0,is_final:r.is_final!==false}))
  .filter(r=>/^\d{4}-\d{2}-\d{2}$/.test(r.date)).sort((a,b)=>a.date.localeCompare(b.date));
 snap.daily=days;
 snap.last_complete_date=days.filter(d=>d.is_final).at(-1)?.date||'';
 snap.source_origin=origin;
 snap.synced_at=new Date().toISOString();
 snap.status='ok';
 if(arg('--property'))snap.property=arg('--property');
 if(args.includes('--enable'))snap.enabled=true;
 if(args.includes('--disable'))snap.enabled=false;
 await writeDoc('search-console.json',JSON.stringify(snap,null,2));
 console.log(`imported ${days.length} day(s) via ${origin}; last complete: ${snap.last_complete_date}`);
 process.exit(0);
}

// ── settings-only modes ──
if(args.includes('--enable')||args.includes('--disable')||arg('--property')){
 const snap=await current();
 if(args.includes('--enable'))snap.enabled=true;
 if(args.includes('--disable'))snap.enabled=false;
 if(arg('--property'))snap.property=arg('--property');
 await writeDoc('search-console.json',JSON.stringify(snap,null,2));
 console.log('settings saved:',{enabled:snap.enabled,property:snap.property});
 process.exit(0);
}

// ── live OAuth sync ──
async function oauthCreds(){
 const raw=await readDoc('google-oauth.json').catch(()=>null);
 const doc=raw?JSON.parse(raw):{};
 return{
  client_id:doc.client_id||process.env.GSC_CLIENT_ID||'',
  client_secret:doc.client_secret||process.env.GSC_CLIENT_SECRET||'',
  refresh_token:doc.refresh_token||process.env.GSC_REFRESH_TOKEN||'',
  property:doc.property||process.env.GSC_PROPERTY||'',
 };
}

const creds=await oauthCreds();
const snap=await current();
const property=arg('--property')||creds.property||snap.property;
if(!property){console.error('No GSC property configured. Set GSC_PROPERTY or use --property sc-domain:example.com');process.exit(1);}
if(!creds.refresh_token||!creds.client_id||!creds.client_secret){console.error('Google OAuth not configured — need client_id, client_secret and refresh_token (env or google-oauth.json doc). Keeping status=not_configured.');process.exit(2);}

const token=await fetch('https://oauth2.googleapis.com/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:creds.client_id,client_secret:creds.client_secret,refresh_token:creds.refresh_token,grant_type:'refresh_token'})});
if(!token.ok){snap.status='error';snap.error='oauth token refresh failed: '+token.status;await writeDoc('search-console.json',JSON.stringify(snap,null,2));throw new Error('OAuth refresh failed '+token.status+' '+await token.text());}
const access=(await token.json()).access_token;

const dayMs=86400000;
const today=new Date(Date.now()-dayMs).toISOString().slice(0,10);
const start=new Date(Date.parse(today+'T00:00:00Z')-30*dayMs).toISOString().slice(0,10);
const res=await fetch(`https://www.googleapis.com/webmasters/v3/sites/${encodeURIComponent(property)}/searchAnalytics/query`,{method:'POST',headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify({startDate:start,endDate:today,dimensions:['date'],type:snap.search_type||'web',aggregationType:'byProperty',rowLimit:25000,dataState:'all'})});
if(!res.ok){snap.status='error';snap.error='searchAnalytics query failed: '+res.status;snap.property=property;await writeDoc('search-console.json',JSON.stringify(snap,null,2));throw new Error('GSC query failed '+res.status+' '+(await res.text()).slice(0,300));}

const {rows=[]}=await res.json();
// GSC finalizes daily data ~2-3 days behind (Pacific Time).
const finalBefore=new Date(Date.now()-3*dayMs).toISOString().slice(0,10);
snap.daily=rows.map(r=>({date:r.keys[0],clicks:r.clicks,impressions:r.impressions,ctr:r.ctr,position:r.position,is_final:r.keys[0]<finalBefore})).sort((a,b)=>a.date.localeCompare(b.date));
snap.last_complete_date=snap.daily.filter(d=>d.is_final).at(-1)?.date||'';
snap.property=property;
snap.source_origin='independent_google_oauth';
snap.synced_at=new Date().toISOString();
snap.status='ok';
delete snap.error;
await writeDoc('search-console.json',JSON.stringify(snap,null,2));
console.log(`synced ${snap.daily.length} day(s) for ${property}; last complete: ${snap.last_complete_date}`);
