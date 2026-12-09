import 'server-only';
import {readCatalog} from './catalog-store';
import {validPublicationDate} from './dates';
import {readSearchConsole,publicSearchConsole} from './search-console-store';

const defaultTimezone='Asia/Riyadh';
const maxRangeDays=31;
const defaultRangeDays=7;
const datePattern=/^\d{4}-\d{2}-\d{2}$/;
const dayMs=86400000;

export class StatsParamsError extends Error{}

function todayIn(tz:string):string{
 return new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
}

function validTimezone(tz:string):boolean{
 try{new Intl.DateTimeFormat('en-US',{timeZone:tz});return true;}catch{return false;}
}

function dayList(from:string,to:string):string[]{
 const out:string[]=[];
 for(let t=Date.parse(from+'T00:00:00Z');t<=Date.parse(to+'T00:00:00Z');t+=dayMs)out.push(new Date(t).toISOString().slice(0,10));
 return out;
}

export type StatsQuery={from:string;to:string;timezone:string;contentTypes:string[]|null};

export function parseStatsQuery(search:URLSearchParams):StatsQuery{
 const from=search.get('from')||'';
 const to=search.get('to')||'';
 const timezone=search.get('timezone')||defaultTimezone;
 if(!validTimezone(timezone))throw new StatsParamsError('timezone غير صالحة — استخدم صيغة IANA مثل Asia/Riyadh');
 if(!from!==!to)throw new StatsParamsError('أرسل from وto معًا أو اتركهما معًا');
 const raw=search.get('content_types');
 const contentTypes=raw?raw.split(',').map(s=>s.trim()).filter(Boolean):null;
 if(contentTypes&&!contentTypes.length)throw new StatsParamsError('content_types فارغة');
 let f=from,t=to;
 if(!f&&!t){t=todayIn(timezone);f=new Date(Date.parse(t+'T00:00:00Z')-(defaultRangeDays-1)*dayMs).toISOString().slice(0,10);}
 if(!datePattern.test(f)||!datePattern.test(t)||!validPublicationDate(f)||!validPublicationDate(t))throw new StatsParamsError('صيغة التاريخ غير صالحة — استخدم YYYY-MM-DD');
 if(f>t)throw new StatsParamsError('from يجب أن يسبق to أو يساويه');
 if((Date.parse(t)-Date.parse(f))/dayMs+1>maxRangeDays)throw new StatsParamsError(`أقصى فترة ${maxRangeDays} يومًا`);
 return{from:f,to:t,timezone,contentTypes};
}

export async function buildPublicationStats(q:StatsQuery){
 const catalog=await readCatalog();
 const days=dayList(q.from,q.to);
 const allPublished=catalog.episodes.filter(e=>e.status==='published');
 const inRange=allPublished.filter(e=>e.publishedAt&&e.publishedAt>=q.from&&e.publishedAt<=q.to);
 // effective content types: requested filter, else every type present across published
 // episodes — keeps the daily shape stable even for all-zero ranges
 const types=q.contentTypes??[...new Set(allPublished.map(e=>e.contentType||'full'))].sort();
 const counts=new Map<string,number>();
 for(const e of inRange){
  const type=e.contentType||'full';
  if(!types.includes(type))continue;
  const key=e.publishedAt!+'|'+type;
  counts.set(key,(counts.get(key)||0)+1);
 }
 const daily=days.flatMap(date=>types.map(content_type=>({date,published:counts.get(date+'|'+content_type)||0,content_type})));
 // v1.1: total_published is the ALL-TIME published count (not range-scoped)
 const total_published=allPublished.filter(e=>types.includes(e.contentType||'full')).length;
 const domain=catalog.settings.siteUrl.replace(/^https?:\/\//,'').replace(/^www\./,'').replace(/\/+$/,'');
 return{schema_version:'1.1',generated_at:new Date().toISOString(),timezone:q.timezone,from:q.from,to:q.to,site:{domain},content_types:types,total_published,daily};
}

export async function buildStatsPayload(q:StatsQuery){
 const [publication,snapshot]=await Promise.all([buildPublicationStats(q),readSearchConsole()]);
 return{...publication,search_console:publicSearchConsole(snapshot)};
}
