import {NextRequest,NextResponse} from 'next/server';
import {parseStatsQuery,buildStatsPayload,StatsParamsError} from '../lib/publication-stats';

export const dynamic='force-dynamic';

// Tiny in-memory rate limiter (per-instance; fine for a single Render instance).
const windowMs=60_000;
const maxPerWindow=60;
const hits=new Map<string,{count:number;reset:number}>();
function limited(ip:string):boolean{
 const now=Date.now();
 const entry=hits.get(ip);
 if(!entry||now>entry.reset){hits.set(ip,{count:1,reset:now+windowMs});return false;}
 entry.count++;
 if(hits.size>5000){for(const[k,v]of hits)if(now>v.reset)hits.delete(k);}
 return entry.count>maxPerWindow;
}

export async function GET(req:NextRequest){
 const ip=req.headers.get('x-forwarded-for')?.split(',')[0].trim()||'unknown';
 if(limited(ip))return NextResponse.json({error:'طلبات كثيرة — أعد المحاولة بعد دقيقة'},{status:429});
 try{
  const query=parseStatsQuery(req.nextUrl.searchParams);
  const payload=await buildStatsPayload(query);
  return NextResponse.json(payload,{headers:{'Cache-Control':'public, max-age=300, stale-while-revalidate=600'}});
 }catch(e){
  if(e instanceof StatsParamsError)return NextResponse.json({error:e.message},{status:400});
  return NextResponse.json({error:'تعذر إنشاء الإحصائيات'},{status:500});
 }
}
