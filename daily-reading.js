// A Taipei issue date is separate from the source's publication/event date.
export const issueDate=(time=Date.now())=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(time);
export const countWords=s=>(s.match(/[A-Za-z]+(?:[-’'][A-Za-z]+)*/g)||[]).length;
const quoteRE=s=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function segments(body,words){
 const terms=new Map(words.map((w,i)=>[w.term.toLowerCase(),i]));
 const rx=new RegExp('\\b('+[...terms.keys()].sort((a,b)=>b.length-a.length).map(quoteRE).join('|')+')\\b','gi');
 let end=0,out=[];for(const m of body.matchAll(rx)){out.push(body.slice(end,m.index),{text:m[0],index:terms.get(m[0].toLowerCase())});end=m.index+m[0].length;}out.push(body.slice(end));return out;
}
export function checkLesson(x){
 if(!x||typeof x.title!=='string'||!x.title.trim()||typeof x.body!=='string'||countWords(x.body)<60||countWords(x.body)>500||!Array.isArray(x.words)||!x.words.length||x.words.length>40)throw Error('教材格式不完整');
 const seen=new Set();for(const w of x.words){
 if(!w||!['term','lemma','ipa','pos','zh','example','translation','level'].every(k=>typeof w[k]==='string'&&w[k].trim())||!['B1','B2','C1','C2'].includes(w.level)||!/^[- A-Za-z’']{1,65}$/.test(w.term)||seen.has(w.term.toLowerCase()))throw Error('詞彙資料不完整');
 seen.add(w.term.toLowerCase());}
 const order=[...new Set(segments(x.body,x.words).filter(v=>typeof v==='object').map(v=>v.index))];
 if(order.length!==x.words.length)throw Error('詞彙未對應到內文');return {...x,words:order.map(i=>x.words[i])};
}
async function getJSON(url){const ac=new AbortController(),t=setTimeout(()=>ac.abort(),12000);try{const r=await fetch(url,{signal:ac.signal,cache:'no-store',credentials:'omit'});if(!r.ok)throw Error('來源暫時無法讀取');return await r.json();}finally{clearTimeout(t);}}
const geoURL='https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson';
export function quakeLesson(feed,date,now=Date.now()){
 const events=(feed.features||[]).map(f=>f.properties).filter(p=>p?.type==='earthquake'&&Number.isFinite(p.mag)&&p.place&&Number.isFinite(p.time)&&p.time<=now&&now-p.time<=86400000&&/^https:\/\/earthquake\.usgs\.gov\//.test(p.url)).sort((a,b)=>b.mag-a.mag||b.time-a.time);
 if(!events.length)throw Error('未取得最近 24 小時的地震資料');const p=events[0],day=issueDate(p.time);
 const rows=[
 ['magnitude','/ˈmæɡnətuːd/','n.','規模','The magnitude tells us about the size of the earthquake.','規模讓我們了解地震的大小。','B2'],
 ['detect','/dɪˈtɛkt/','v.','偵測','The instrument can detect small movements.','這個儀器可以偵測細小的移動。','B2'],
 ['estimate','/ˈɛstəmət/','n.','估計值','The first estimate may change tomorrow.','初步估計值明天可能改變。','B1'],
 ['intensity','/ɪnˈtɛnsəti/','n.','強度；本文指震度','The intensity was different in the two towns.','兩個城鎮的震度不同。','B2']];
 return checkLesson({date,title:'Reading an Earthquake Report: '+p.place,source:'USGS · Earthquake Hazards Program',sourceDate:day,url:p.url,
 body:'On '+day+', the U.S. Geological Survey recorded an earthquake with a magnitude of '+p.mag+'. The location in the report is “'+p.place+'.” What does that number tell a reader? It describes the size of the event, but it does not tell us how strongly every person felt the ground move.\n\nInstruments detect waves that travel through the earth. Scientists use these signals to make an estimate of the size of the earthquake. As more signals arrive, the number in the report can change. That does not mean the event happened a second time.\n\nThere is another useful word: intensity. It describes the shaking at a particular place. Two towns can experience the same earthquake differently. When reading a report, look for the date, the location and the kind of number being reported before drawing a conclusion.',
 words:rows.map(([term,ipa,pos,zh,example,translation,level])=>({term,lemma:term,ipa,pos,zh,example,translation,level}))});
}
export function solarLesson(values,date,now=Date.now()){
 const rows=values.map(r=>({t:Date.parse(r.time_tag),speed:Math.round(Number(r.proton_speed))})).filter(r=>r.speed>0&&Number.isFinite(r.speed)&&r.t<=now&&now-r.t<86400000).sort((a,b)=>b.t-a.t);
 if(!rows.length)throw Error('無近期觀測');const {t,speed}=rows[0],moment=new Date(t).toISOString().slice(0,16).replace('T',' ');
 const terms=[
 ['stream','/striːm/','n.','一股連續的流動','A stream of water flows past the rocks.','一道水流流經岩石。','B1'],
 ['particle','/ˈpɑrtɪkəl/','n.','粒子','A particle of dust floated in the sunlight.','一顆灰塵在陽光中飄浮。','B2'],
 ['instrument','/ˈɪnstrəmənt/','n.','測量儀器','The instrument measures wind speed.','這個儀器測量風速。','B1'],
 ['forecast','/ˈfɔrˌkæst/','n.','預報','We checked the forecast before our trip.','出發前我們查看了預報。','B1']];
 return checkLesson({date,title:'How Fast Is the Solar Wind Today?',source:'NOAA · Space Weather Prediction Center',sourceDate:issueDate(t),url:'https://www.swpc.noaa.gov/products/real-time-solar-wind',
 body:'Imagine a stream moving through space. It carries matter from the Sun, and scientists call it the solar wind. A particle in this flow is much too small to see with your eyes. But a special instrument in space can measure how fast the flow is moving. At '+moment+' UTC, the speed in the NOAA data was about '+speed+' kilometers per second.\n\nThat number is one reading at one time. It does not tell you the speed of the air outside your window. It also does not tell you on its own whether you will see bright colors in the night sky. To make a space weather forecast, scientists need several kinds of measurements. When you compare two reports, check the time and the units before deciding what changed.',
 words:terms.map(([term,ipa,pos,zh,example,translation,level])=>({term,lemma:term,ipa,pos,zh,example,translation,level}))});
}
export async function buildIssue(date,gemini,hasKey){
 if(hasKey){try{
 const since=issueDate(Date.parse(date+'T12:00:00Z')-7*86400000);
 const topic=['climate','materials','ecology','energy','technology','agriculture','environment'][new Date(date+'T12:00:00Z').getUTCDay()];
 const query='FIRST_PDATE:['+since+' TO '+date+'] AND HAS_ABSTRACT:Y AND SRC:MED AND '+topic+' SORT_DATE:y';
 const data=await getJSON('https://www.ebi.ac.uk/europepmc/webservices/rest/search?'+new URLSearchParams({query,format:'json',resultType:'core',pageSize:'10'}));
 const paper=data.resultList?.result?.filter(p=>p.abstractText?.length>200&&p.title&&/^\d+$/.test(p.pmid)&&p.firstPublicationDate>=since&&p.firstPublicationDate<=date).sort((a,b)=>b.firstPublicationDate.localeCompare(a.firstPublicationDate))[0];
 if(paper){const result=checkLesson(await gemini.dailyLesson(paper.title,paper.abstractText.replace(/<[^>]*>/g,' ').slice(0,8000)));
 return {...result,date,source:paper.title,sourceDate:paper.firstPublicationDate,url:'https://europepmc.org/article/MED/'+paper.pmid};}
 }catch(e){if(e.message==='REQUEST_CANCELLED')throw e;}}
 const quake=async()=>quakeLesson(await getJSON(geoURL),date);
 const solar=async()=>solarLesson(await getJSON('https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json'),date);
 const feeds=Number(date.slice(-2))%2?[solar,quake]:[quake,solar];
 for(const feed of feeds){try{return await feed();}catch{}}
 if(date==='2026-12-12')return solarLesson([{time_tag:'2026-12-12T05:04:00Z',proton_speed:422}],date,Date.parse('2026-12-12T05:04:00Z'));
 throw Error('無近期來源');
}
export function attachDaily(root,{DB,AppStorage,Gemini,escapeHTML:e},initial=''){
 const archive=()=>DB.getReadingQuizHistory().filter(g=>g.dailyArticle?.words?.length).sort((a,b)=>b.date.localeCompare(a.date));
 const get=d=>archive().find(g=>g.date===d)?.dailyArticle;
 const write=(date,fn)=>{const h=DB.getReadingQuizHistory();let g=h.find(i=>i.date===date);if(!g){g={date,sessions:[]};h.unshift(g);}g.dailyArticle=fn(g.dailyArticle);DB.saveReadingQuizHistory(h);};
 const button=(act,label)=>'<button type="button" data-act="'+act+'">'+label+'</button>';
 const status=()=>'<p class="daily-status" role="status"></p>';
 function message(s){const p=root.querySelector('.daily-status');if(p)p.textContent=s;}
 const frame=(title,content)=>{root.innerHTML='<header><div><small>DAILY READING</small><h2>'+e(title)+'</h2></div><nav>'+button('today','今日文章')+button('log','閱讀記錄')+'</nav></header>'+content+status();};
 let active='',seq=0;
 function log(){active='';seq++;const rows=archive();frame('閱讀記錄',rows.length?rows.map(g=>'<button class="daily-row" data-date="'+e(g.date)+'"><small>'+e(g.date)+' · '+(g.dailyArticle.completed?'已讀':'閱讀中')+' · 已收錄 '+(g.dailyArticle.saved||[]).length+' / '+g.dailyArticle.words.length+' 詞</small><strong>'+e(g.dailyArticle.title)+'</strong></button>').join(''):'<p>尚無記錄。開啟今日文章後會自動保存。</p>');}
 function show(x){active=x.date;seq++;const owned=new Set(DB.getWords().map(w=>w.english.toLowerCase()));
 frame(x.title,'<small>'+e(x.date)+' 教材 · '+countWords(x.body)+' words · 詞彙級別為估計</small><div class="daily-body" lang="en">'+segments(x.body,x.words).map(v=>typeof v==='string'?e(v):'<a href="#daily-word-'+v.index+'" data-word="'+v.index+'"><strong><u>'+e(v.text)+'</u></strong><sup>*'+(v.index+1)+'</sup></a>').join('')+'</div><p>來源：'+(/^https:\/\//.test(x.url)?'<a href="'+e(x.url)+'" rel="noopener noreferrer" target="_blank">'+e(x.source)+'</a>':e(x.source))+' · '+e(x.sourceDate)+'</p><h3>文章詞彙</h3>'+x.words.map((w,i)=>{let has=owned.has(w.lemma.toLowerCase());return '<section class="daily-definition" tabindex="-1" id="daily-word-'+i+'"><strong>*'+(i+1)+' '+e(w.lemma)+'</strong> <small>'+e(w.level)+' · '+e(w.pos)+' · '+e(w.ipa)+'</small><p>'+e(w.zh)+'</p><p lang="en">'+e(w.example)+'</p><p>'+e(w.translation)+'</p><button type="button" data-save="'+i+'" '+(has?'disabled':'')+'>'+(has?'✓ 已在單字庫':'＋ 加入單字庫')+'</button></section>';}).join('')+button('done',x.completed?'✓ 已讀完':'標記已讀完'));}
 async function today(){const d=issueDate(),existing=get(d);if(existing){show(existing);return;}const token=++seq;active='';frame('取得今日文章','<p>正在讀取近期來源…</p>');root.querySelector('[data-act=today]').disabled=true;try{
 const x=await buildIssue(d,Gemini,!!DB.getApiKey());if(!root.isConnected||token!==seq)return;
 write(d,old=>old||{...x,saved:[],completed:false});await AppStorage.flush();if(root.isConnected&&token===seq)show(get(d));
 }catch{if(root.isConnected&&token===seq)frame('尚未取得今日文章','<p>請確認網路後點「今日文章」重試；已保存的教材仍可從閱讀記錄開啟。</p>');}}
 root.onclick=async ev=>{const b=ev.target.closest('button,a[data-word]');if(!b)return;
 if(b.dataset.word!==undefined){ev.preventDefault();const el=root.querySelector('#daily-word-'+b.dataset.word);el?.focus({preventScroll:true});el?.scrollIntoView({block:'start'});return;}
 if(b.dataset.act==='log')return log();if(b.dataset.act==='today')return today();if(b.dataset.date)return show(get(b.dataset.date));const x=get(active);if(!x)return;
 try{if(b.dataset.save!==undefined){const w=x.words[Number(b.dataset.save)];if(!DB.getWords().some(v=>v.english.toLowerCase()===w.lemma.toLowerCase()))DB.addWord({english:w.lemma,chinese:w.zh,partOfSpeech:w.pos,phonetic:w.ipa});
 write(x.date,a=>({...a,saved:[...new Set([...(a.saved||[]),w.lemma])]}));b.disabled=true;b.textContent='✓ 已在單字庫';await AppStorage.flush();message('已加入單字庫，可進入單字拼寫練習。');}
 else if(b.dataset.act==='done'){write(x.date,a=>({...a,completed:true}));await AppStorage.flush();if(active===x.date)show(get(x.date));}
 }catch{message('儲存失敗，請確認裝置儲存空間後再試。');if(b.dataset.save!==undefined){b.disabled=false;b.textContent='重新儲存';}}};
 if(initial==='log')log();else frame('每日英文新知','<p>閱讀 500 字以內的英文短文，點選標記詞彙查看解釋。</p>');
}
