// Bulk-import NEW episodes from source sites into the catalog as DRAFTS.
// - De-duplicates against existing sourceUrl values AND normalized titles.
// - Applies a safety filter (title+description) to keep content neutral/positive.
// - mics: sitemap + JSON-LD per episode page (plain fetch, concurrent).
// - thmanyah: sitemap via puppeteer + per-page scrape (browser tabs, concurrent).
//
//   node scripts/import-episodes.mjs                    -> mics into .data/catalog.json
//   node scripts/import-episodes.mjs --remote URL       -> push drafts to live catalog
//   node scripts/import-episodes.mjs --thmanyah         -> also scrape thmanyah (browser)
//   node scripts/import-episodes.mjs --limit N --dry    -> preview only

import {readFile,writeFile,mkdir} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';

const args=process.argv.slice(2);
const ri=args.indexOf('--remote');
const remote=ri>=0?args[ri+1]:null;
const doThmanyah=args.includes('--thmanyah');
const dry=args.includes('--dry');
const li=args.indexOf('--limit');
const limit=li>=0?parseInt(args[li+1]):Infinity;
const catalogFile=resolve('.data/catalog.json');
const UA={'User-Agent':'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36','Accept-Language':'ar,en;q=0.9'};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// ── safety filter: anything offensive to KSA / crown prince / heavy politics ──
const BLOCK=[
 'ولي العهد','بن سلمان','ابن سلمان','محمد بن سلمان','ال سعود','آل سعود','خاشقجي',
 'معارض','نظام الحكم','النظام السعودي','قمع','انتهاك','اعتقال','معتقل','اعدام','إعدام','تعذيب',
 'فساد حكومي','انقلاب','مظاهرات','احتجاج','ثورة','دكتاتور','حرب اليمن','الحوثي',
 'غزة','فلسطين','اسرائيل','إسرائيل','سياسة سعودية','حكومة سعودية','ترامب','بايدن','بوتين',
];
const norm=s=>(s||'').toLowerCase().replace(/[أإآ]/g,'ا').replace(/[^\p{L}\p{N} ]/gu,' ').replace(/\s+/g,' ').trim();
const blocked=e=>{
 const t=norm(`${e.title} ${e.description} ${e.show}`);
 return BLOCK.find(w=>t.includes(norm(w)))||'';
};

// ── mics: sitemap + JSON-LD ──
const MICS_STATIC=new Set(['','programs','about','join','podcast-idea','production','sponsorship','write','posts']);
async function micsUrls(){
 const xml=await(await fetch('https://micspod.com/sitemap.xml',{headers:UA,signal:AbortSignal.timeout(30000)})).text();
 const urls=[...xml.matchAll(/<loc>(https:\/\/micspod\.com\/([^<]+))<\/loc>/g)].map(m=>({url:m[1],slug:m[2].replace(/\/$/,'')}));
 return urls.filter(u=>u.slug&&!MICS_STATIC.has(u.slug)&&!u.slug.includes('/'));
}

async function micsEpisode({url,slug}){
 try{
  const html=await(await fetch(url,{headers:UA,signal:AbortSignal.timeout(25000)})).text();
  const ld=[...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
   .map(m=>{try{return JSON.parse(m[1]);}catch{return null;}}).filter(Boolean);
  const ep=ld.flatMap(j=>j['@graph']||[j]).find(n=>n['@type']==='PodcastEpisode');
  if(!ep)return{error:'no-ld'};
  const ogTitle=html.match(/<meta property="og:title" content="([^"]*)"/)?.[1]||'';
  const show=ogTitle.includes('|')?ogTitle.split('|').pop().trim().replace(/&quot;/g,'"'):(ep.partOfSeries?.name||'');
  const yt=[...html.matchAll(/(?:youtube(?:-nocookie)?\.com\/(?:embed|shorts)\/|youtu\.be\/)([\w-]{11})/g)].map(m=>m[1]);
  const min=ep.duration?Math.round(parseFloat(ep.duration.replace('PT','').replace('M','.').replace('S',''))||0):null;
  const durM=ep.duration?parseInt(ep.duration.match(/PT(\d+)M/)?.[1]||'0'):0;
  return{
   title:(ep.name||ogTitle.split('|')[0].trim()).replace(/&quot;/g,'"'),
   show,description:(ep.description||'').replace(/…$/,'').trim(),
   date:(ep.datePublished||'').slice(0,10),
   minutes:ep.duration?Math.max(1,Math.round(durM+((parseInt(ep.duration.match(/M(\d+)S/)?.[1]||'0'))/60))):null,
   image:ep.image||'',audioUrl:ep.associatedMedia?.contentUrl||'',
   videoUrl:yt.length?`https://www.youtube.com/embed/${yt[0]}`:'',
  };
 }catch(e){return{error:String(e).slice(0,80)};}
}

async function pool(items,size,fn){
 const out=[];let i=0;
 await Promise.all(Array.from({length:size},async()=>{
  while(i<items.length){const k=i++;out[k]=await fn(items[k]);if(k%50===0)process.stdout.write(` ${k}/${items.length}`);}
 }));
 return out;
}

// ── thmanyah: browser ──
async function thmanyahUrls(){
 let puppeteer;
 try{puppeteer=(await import('puppeteer-core')).default;}catch{return[];}
 const exe=process.env.THMANYAH_CHROME||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
 const browser=await puppeteer.launch({executablePath:exe,headless:'shell',args:['--no-sandbox','--disable-blink-features=AutomationControlled']});
 const page=await browser.newPage();
 try{
  await page.goto('https://thmanyah.com/sitemap.xml',{waitUntil:'domcontentloaded',timeout:45000});
  await sleep(6000);
  const xml=await page.evaluate(()=>document.documentElement.innerText||'');
  const urls=[...new Set([...xml.matchAll(/https:\/\/thmanyah\.com\/post\/[\w-]+/g)])];
  await browser.close();
  return urls.map(url=>({url,slug:url.split('/').pop()}));
 }catch(e){await browser.close();console.log('thmanyah sitemap ERR',e.message);return[];}
}

async function thmanyahEpisodes(targets){
 let puppeteer;
 try{puppeteer=(await import('puppeteer-core')).default;}catch{return targets.map(()=>({error:'no-puppeteer'}));}
 const exe=process.env.THMANYAH_CHROME||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
 const browser=await puppeteer.launch({executablePath:exe,headless:'shell',args:['--no-sandbox','--disable-blink-features=AutomationControlled']});
 const out=[];
 const work=async({url,slug})=>{
  const page=await browser.newPage();
  try{
   await page.setUserAgent(UA['User-Agent']);
   await page.goto(url,{waitUntil:'domcontentloaded',timeout:45000});
   await sleep(6000);
   const d=await page.evaluate(()=>{
    const pick=(sel)=>document.querySelector(sel)?.getAttribute('content')||'';
    return{html:document.documentElement.innerHTML,
     title:pick('meta[property="og:title"]')||document.title,desc:pick('meta[name="description"]')||pick('meta[property="og:description"]'),
     image:pick('meta[property="og:image"]'),date:pick('meta[property="article:published_time"]')};
   });
   const clean=d.html.replace(/\\u0026/g,'&').replace(/\\\//g,'/');
   const audio=clean.match(/https:\/\/api\.hosting\.thmanyah\.com\/episodeAudioFile\/\d+\/file\.mp3\?[\w=&%.\-]*/)?.[0]||'';
   const yt=[...d.html.matchAll(/(?:youtube(?:-nocookie)?\.com\/(?:embed|shorts)\/|youtu\.be\/)([\w-]{11})/g)].map(m=>m[1]);
   out.push({title:d.title.split('|')[0].split('-')[0].trim(),show:(d.title.split('|')[1]||'ثمانية').trim(),description:d.desc.trim(),date:(d.date||'').slice(0,10),minutes:null,image:d.image,audioUrl:audio?`https://www.saudi-podcasts.com/api/media?src=${encodeURIComponent(audio)}`:'',videoUrl:yt.length?`https://www.youtube.com/embed/${yt[0]}`:''});
  }catch(e){out.push({error:String(e).slice(0,80)});}
  await page.close();
 };
 await pool(targets,4,work);
 await browser.close();
 return out;
}

// ── assemble ──
const cat=JSON.parse(await readFile(catalogFile,'utf8'));
const haveSrc=new Set(cat.episodes.map(e=>e.sourceUrl).filter(Boolean));
const haveTitle=new Set(cat.episodes.map(e=>norm(e.title)));
const slugShow={maharat:'مهارات',msayan:'مسيان',jinaya:'جناية',asmar:'أسمار',alghurfa:'الغرفة','mumkin-natakalam':'ممكن نتكلم..',shams:'شمس','qabl-alghurub':'قبل الغروب','aistisharah-mae-sara':'استشارة مع سارة',hudu:'هدوء'};
const slugCat={maharat:'تعليمي',msayan:'لقاءات',jinaya:'قصص',asmar:'ثقافة وفنون',alghurfa:'تجاري','mumkin-natakalam':'اجتماعي',shams:'صحي','qabl-alghurub':'تعليمي','aistisharah-mae-sara':'علاقات',hudu:'صحي'};

function makeEpisode(id,d,source,sourceId,sourceUrl){
 return{id,title:d.title,show:d.show||slugShow[id.split('-').slice(0,-1).join('-')]||'بودكاست',category:slugCat[id.split('-').slice(0,-1).join('-')]||'أخرى',minutes:d.minutes,image:d.image||'',accent:'#9562ed',description:d.description,listens:0,source,sourceUrl,sourceId,authorId:'',status:'draft',publishedAt:d.date||new Date().toISOString().slice(0,10),contentType:'full',articleBody:'',imageAlt:d.title,audioUrl:d.audioUrl||'',videoUrl:d.videoUrl||'',seoTitle:'',seoDescription:'',focusKeyword:'',canonicalUrl:'',noIndex:false,pinned:false,featuredRank:0,popularPinned:false,popularRank:0,trendingPinned:false,trendingRank:0,views:0,updatedAt:new Date().toISOString()};
}

// ── gather urls ──
const micsAll=await micsUrls();
const micsNew=micsAll.filter(u=>!haveSrc.has(u.url));
console.log(`mics: ${micsAll.length} urls, ${micsNew.length} new`);
let thmNew=[];
if(doThmanyah){
 const thmAll=await thmanyahUrls();
 thmNew=thmAll.filter(u=>!haveSrc.has(u.url));
 console.log(`thmanyah: ${thmAll.length} urls, ${thmNew.length} new`);
}
let micsTargets=micsNew.slice(0,Math.min(limit,micsNew.length));
let thmTargets=thmNew.slice(0,Math.max(0,Math.min(limit-thmNew.length,thmNew.length)));
if(isFinite(limit))thmTargets=thmNew.slice(0,Math.max(0,limit));

// ── scrape ──
console.log('scraping mics…');
const micsData=await pool(micsTargets,6,micsEpisode);
const drafts=[],skipped=[];
const idUsed=new Set(cat.episodes.map(e=>e.id));
const pushDraft=(id,d,source,sourceId,url)=>{
 if(!d||d.error||!d.title){skipped.push({url,why:d?.error||'no-title'});return;}
 if(haveTitle.has(norm(d.title))){skipped.push({url,why:'title-dup'});return;}
 const flag=blocked({title:d.title,description:d.description,show:d.show});
 if(flag){skipped.push({url,why:'filtered:'+flag});return;}
 let uid=id,c=2;while(idUsed.has(uid))uid=id+'-'+(c++);
 idUsed.add(uid);haveTitle.add(norm(d.title));
 drafts.push(makeEpisode(uid,d,source,sourceId,url));
};
micsTargets.forEach((u,i)=>pushDraft('mics-'+u.slug,micsData[i],'مايكس','mics',u.url));

if(doThmanyah&&thmTargets.length){
 console.log('\nscraping thmanyah…');
 const thmData=await thmanyahEpisodes(thmTargets);
 thmTargets.forEach((u,i)=>pushDraft('thmanyah-'+u.slug,thmData[i],'ثمانية','thmanyah',u.url));
}

console.log(`\nDRAFTS: ${drafts.length} | skipped: ${skipped.length}`);
const why={};skipped.forEach(s=>{const k=s.why.split(':')[0];why[k]=(why[k]||0)+1;});
console.log('skip reasons:',why);
await mkdir('tmp',{recursive:true});
await writeFile('tmp/import-drafts.json',JSON.stringify({drafts,skipped},null,1));

if(!dry&&drafts.length){
 cat.episodes.push(...drafts);
 cat.revision=(cat.revision||0)+1;
 cat.updatedAt=new Date().toISOString();
 if(remote){
  const base=remote.replace(/\/+$/,'');
  const password=process.env.ADMIN_PASSWORD;if(!password){console.error('Set ADMIN_PASSWORD');process.exit(1);}
  const login=await fetch(`${base}/api/admin/session`,{method:'POST',headers:{'Content-Type':'application/json','Origin':base},body:JSON.stringify({username:process.env.ADMIN_USERNAME||'admin',password,action:'login'})});
  const cookie=(login.headers.get('set-cookie')||'').split(';')[0];
  const cur=await(await fetch(`${base}/api/admin/catalog`,{headers:{Cookie:cookie}})).json();
  const existing=new Set(cur.episodes.map(e=>e.sourceUrl));
  const fresh=drafts.filter(d=>!existing.has(d.sourceUrl));
  cur.episodes.push(...fresh);
  const put=await fetch(`${base}/api/admin/catalog`,{method:'PUT',headers:{'Content-Type':'application/json','Origin':base,'Cookie':cookie},body:JSON.stringify(cur)});
  if(!put.ok)throw Error('remote PUT failed '+put.status+' '+await put.text());
  console.log(`remote catalog updated: +${fresh.length} drafts (total ${cur.episodes.length})`);
 }else{
  await writeFile(catalogFile+'.import.bak',JSON.stringify(JSON.parse(await readFile(catalogFile,'utf8'))));
  await writeFile(catalogFile,JSON.stringify(cat));
  console.log(`catalog.json: +${drafts.length} drafts (total ${cat.episodes.length})`);
 }
}
