import {NextRequest,NextResponse} from 'next/server';
import {authorized,sameOrigin} from '../../../lib/admin-auth';
import {readSearchConsole,updateSearchConsoleSettings,publicSearchConsole} from '../../../lib/search-console-store';

export const dynamic='force-dynamic';

// Admin view adds sync diagnostics (still no secrets — tokens live only in env/docs).
export async function GET(req:NextRequest){
 if(!await authorized(req))return NextResponse.json({error:'غير مصرح'},{status:401});
 const snapshot=await readSearchConsole();
 return NextResponse.json({...publicSearchConsole(snapshot),enabled:snapshot?.enabled??false,error_detail:snapshot?.error??null});
}

export async function PUT(req:NextRequest){
 if(!sameOrigin(req))return NextResponse.json({error:'طلب غير مسموح'},{status:403});
 if(!await authorized(req))return NextResponse.json({error:'غير مصرح'},{status:401});
 try{
  const body=await req.json();
  const change:{enabled?:boolean;property?:string}={};
  if(typeof body.enabled==='boolean')change.enabled=body.enabled;
  if(typeof body.property==='string'&&/^(sc-domain:|https?:\/\/)[\w.-]+/.test(body.property))change.property=body.property;
  const next=await updateSearchConsoleSettings(change);
  return NextResponse.json({...publicSearchConsole(next),enabled:next.enabled});
 }catch{return NextResponse.json({error:'طلب غير صالح'},{status:400});}
}
