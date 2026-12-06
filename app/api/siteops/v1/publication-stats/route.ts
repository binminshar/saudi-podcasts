import {NextRequest,NextResponse} from 'next/server';
import {parseStatsQuery,buildPublicationStats,StatsParamsError} from '../../../../lib/publication-stats';

export const dynamic='force-dynamic';

// Legacy-compatible alias: same publication-stats service, without the
// optional search_console section (old consumers never had it).
export async function GET(req:NextRequest){
 try{
  const query=parseStatsQuery(req.nextUrl.searchParams);
  const payload=await buildPublicationStats(query);
  return NextResponse.json(payload,{headers:{'Cache-Control':'public, max-age=300, stale-while-revalidate=600'}});
 }catch(e){
  if(e instanceof StatsParamsError)return NextResponse.json({error:e.message},{status:400});
  return NextResponse.json({error:'تعذر إنشاء الإحصائيات'},{status:500});
 }
}
