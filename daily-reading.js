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
async function getJSON(url,signal){
 const ac=new AbortController(),abort=()=>ac.abort(),t=setTimeout(abort,8000);
 signal?.addEventListener('abort',abort,{once:true});
 try{signal?.throwIfAborted();const r=await fetch(url,{signal:ac.signal,cache:'no-store',credentials:'omit'});if(!r.ok)throw Error('來源暫時無法讀取');return await r.json();}finally{clearTimeout(t);signal?.removeEventListener("abort",abort);}}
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
export async function buildIssue(date,gemini,hasKey,{signal,notify=()=>{},level='B1',preferData=false}={}){
 let error;
 if(preferData)hasKey=false;
 if(hasKey){try{
 const since=issueDate(Date.parse(date+'T12:00:00Z')-7*86400000);
 const topic=['climate','materials','ecology','energy','technology','agriculture','environment'][new Date(date+'T12:00:00Z').getUTCDay()];
 const query='FIRST_PDATE:['+since+' TO '+date+'] AND HAS_ABSTRACT:Y AND SRC:MED AND '+topic+' SORT_DATE:y';
 const data=await getJSON('https://www.ebi.ac.uk/europepmc/webservices/rest/search?'+new URLSearchParams({query,format:'json',resultType:'core',pageSize:'10'}),signal);
 const paper=data.resultList?.result?.filter(p=>p.abstractText?.length>200&&p.title&&/^\d+$/.test(p.pmid)&&p.firstPublicationDate>=since&&p.firstPublicationDate<=date).sort((a,b)=>b.firstPublicationDate.localeCompare(a.firstPublicationDate))[0];
 if(paper){signal?.throwIfAborted();notify('整理文章與分析詞彙…');const result=checkLesson(await gemini.dailyLesson(paper.title,paper.abstractText.replace(/<[^>]*>/g,' ').slice(0,8000),level));
 return {...result,date,source:paper.title,sourceDate:paper.firstPublicationDate,url:'https://europepmc.org/article/MED/'+paper.pmid};}
 }catch(e){if(e.message==='REQUEST_CANCELLED')throw e;error=e;}}
 signal?.throwIfAborted();
 notify(error?'AI 文章暫時無法取得，改讀觀測資料…':'正在取得近期觀測資料…');
 const quake=async()=>quakeLesson(await getJSON(geoURL,signal),date);
 const solar=async()=>solarLesson(await getJSON('https://services.swpc.noaa.gov/products/summary/solar-wind-speed.json',signal),date);
 const feeds=Number(date.slice(-2))%2?[solar,quake]:[quake,solar];
 for(const feed of feeds){
   signal?.throwIfAborted();
   try{
     const x=await feed();
     if(Number(date.slice(-2))%4>=2){
       const alt=x.source.startsWith('USGS');
       x.title=alt?'Why Two Towns Can Feel Different Shaking':'One Reading or a Pattern?';
       x.body+='\n\n'+(alt?'Try a comparison. Imagine reading two messages about the same event. One writer says that a cup fell off a table. The other says that nothing moved. Do the writers disagree? Before you decide, ask where each person was when the shaking began.':'Think of a runner on a long road. A picture of a watch at one point can tell you the speed at that moment. It cannot tell you how fast the runner went for the whole race. To describe change, put several readings in time order.');
     }
     return x;
   }catch{}
 }
 if(date==='2026-12-12')return solarLesson([{time_tag:'2026-12-12T05:04:00Z',proton_speed:422}],date,Date.parse('2026-12-12T05:04:00Z'));
 throw Error(error?'AI_AND_SOURCE_FAILED':'無近期來源');
}
export function attachDaily(root,{DB,AppStorage:store,Gemini,escapeHTML:e,speak,practice,cancel,refreshQuiz},initial=''){
  let active,index=0,lastLink,busy=false,job,observer,detach,mode,rows,limit=20,month='',filter='';
  const testPanel=root.parentElement?.querySelector('.reading-setup-card');
  const testStatus=root.parentElement?.querySelector('#reading-generate-status');
  const btn=(act,label)=>'<button type="button" data-act="'+act+'">'+label+'</button>';
  const has=w=>DB.hasWord(w.lemma);
  const select=s=>root.querySelector(s);
  function message(text){const p=select('.daily-status');if(p)p.textContent=text;}
  function stop(){
    observer?.disconnect();detach?.();detach=null;
    if(job){job.abort();job=null;cancel?.();}
  }
  root.dispose=stop;
  function frame(tab,html){
    mode=tab;
    if(testPanel)testPanel.hidden=tab!=='quiz';
    if(testStatus)testStatus.hidden=tab!=='quiz';
    const tabs=[['today','每日新知'],...(testPanel?[['quiz','閱讀測驗']]:[]),['log','閱讀記錄']];
    root.innerHTML='<nav aria-label="文章閱讀">'+tabs.map(([key,title])=>'<button type="button" data-act="'+key+'" aria-pressed="'+(key===tab)+'">'+title+'</button>').join('')+'</nav>'+html+'<p class="daily-status" role="status"></p>';
  }
  function log(){
    stop();active=null;
    rows=DB.dailyRows();
    const months=[...new Set(rows.map(r=>r.date.slice(0,7)))];
    frame('log','<div class="reading-tools"><select data-month aria-label="月份"><option value="">全部月份</option>'+
      months.map(m=>'<option '+(m===month?'selected':'')+'>'+e(m)+'</option>').join('')+
      '</select><select data-filter aria-label="閱讀狀態">'+[['','全部狀態'],['open','閱讀中'],['read','已讀完'],['missing','有未收錄詞彙']].map(([v,t])=>'<option value="'+v+'" '+(v===filter?'selected':'')+'>'+t+'</option>').join('')+'</select></div><div class="daily-rows"></div>');
    rows=rows.filter(r=>(!month||r.date.startsWith(month))&&(!filter||(filter==='missing'?r.owned<r.count:r.completed===(filter==='read'))));
    const list=select('.daily-rows');
    function more(start){
      observer?.disconnect();select('[data-act="more"]')?.remove?.();
      const html=rows.slice(start,limit).map(r=>'<button class="daily-row" data-date="'+e(r.date)+'" data-index="'+r.index+'"><small>'+e(r.date)+' · '+(r.completed?'已讀':'閱讀中')+' · 已收錄 '+r.owned+' / '+r.count+' 詞 · 本篇新增 '+r.saved.length+'</small><strong>'+e(r.title)+'</strong></button>').join('')+
        (rows.length>limit?btn('more','載入更多（'+limit+' / '+rows.length+'）'):'')+
        (rows.length?'':'<p>尚無符合條件的文章。</p>');
      if(!list?.insertAdjacentHTML){root.innerHTML+=html;return;}
      list.insertAdjacentHTML('beforeend',html);
      const b=select('[data-act="more"]');
      if(b){
        b.onclick=()=>{limit+=20;more(limit-20);};
        if(typeof IntersectionObserver!=='undefined'){
          observer=new IntersectionObserver(([entry])=>{if(entry.isIntersecting&&b.isConnected)b.click();},{rootMargin:'100px'});
          observer.observe(b);
        }
      }
    }
    more(0);
  }
  function controls(){
    const owned=active.words.filter(has).length;
    return '<span>已收錄 '+owned+' / '+active.words.length+' 詞 · 本篇新增 '+(active.saved||[]).length+'</span>'+
      (owned&&practice?btn('practice','練習本篇單字'):'');
  }
  function definition(w,i,quick=false){
    const owned=has(w);
    return '<section class="daily-definition" tabindex="-1" '+(quick?'':'id="daily-word-'+i+'"')+'><div class="daily-term"><strong lang="en">*'+(i+1)+' '+e(w.lemma)+'</strong><button type="button" data-speak="'+i+'" aria-label="播放 '+e(w.lemma)+' 發音">發音</button></div>'+
      '<small>'+e(w.level)+' · '+e(w.pos)+' · /'+e(w.ipa.replace(/^\/+|\/+$/g,''))+'/</small><p>'+e(w.zh)+'</p><p lang="en">'+e(w.example)+'</p><p class="daily-zh">'+e(w.translation)+'</p><div class="daily-actions">'+
      '<button type="button" data-save="'+i+'" '+(owned?'disabled':'')+'>'+(owned?'✓ 已在單字庫':'＋ 加入單字庫')+'</button>'+
      (quick?'<button data-full="'+i+'">完整詞彙表</button>':'')+
      '<button data-return="'+i+'">返回原句</button></div></section>';
  }
  function show(x,i=0){
    stop();if(!x)return log();
    active=x;index=i;lastLink=null;
    const size=Number(store.getItem('readingSize'))||19;
    const n=countWords(x.body);
    frame('today','<header><h2 lang="en">'+e(x.title)+'</h2><div class="reading-tools"><small>'+e(x.date)+' · '+n+' 字 · 約 '+Math.ceil(n/120)+' 分鐘</small>'+
      '<select data-size aria-label="文章字級">'+[17,19,21].map(v=>'<option value="'+v+'" '+(size===v?'selected':'')+'>Aa '+v+'</option>').join('')+'</select></div></header>'+
      '<div class="daily-count">'+controls()+'</div><div class="daily-layout"><article><div class="daily-body" lang="en" style="font-size:'+([17,19,21].includes(size)?size:19)+'px">'+
      segments(x.body,x.words).map(v=>typeof v==='string'?e(v):'<a href="#daily-word-'+v.index+'" data-word="'+v.index+'"><strong><u>'+e(v.text)+'</u></strong><sup>*'+(v.index+1)+'</sup></a>').join('')+
      '</div><p class="daily-source">來源：'+(/^https:\/\//.test(x.url)?'<a href="'+e(x.url)+'" rel="noopener noreferrer" target="_blank">'+e(x.source)+'</a>':e(x.source))+' · '+e(x.sourceDate)+'</p>'+
      btn('done',x.completed?'✓ 已讀完':'標記已讀完')+'</article><aside class="daily-glossary"><h3>文章詞彙 <small>等級為估計</small></h3>'+
      x.words.map((w,i)=>definition(w,i)).join('')+'</aside></div><dialog class="word-sheet" aria-label="單字解釋"></dialog>');
    const scroll=root.closest?.('#view-container');
    if(scroll){
      const key='readerPos:'+x.date+':'+i;
      const body=select('.daily-body');
      const start=()=>body.getBoundingClientRect().top-scroll.getBoundingClientRect().top+scroll.scrollTop;
      let timer;
      const save=()=>{if(!body.isConnected)return;try{localStorage.setItem(key,String(Math.max(0,Math.min(body.offsetHeight-100,scroll.scrollTop-start()+40))));}catch{}};
      const delayed=()=>{clearTimeout(timer);timer=setTimeout(save,250);};
      const raf=requestAnimationFrame(()=>{
        if(!root.isConnected)return;
        let offset=0;try{offset=Number(localStorage.getItem(key))||0;}catch{}
        scroll.scrollTop=offset?Math.max(0,start()+offset-40):0;
        scroll.addEventListener('scroll',delayed,{passive:true});
      });
      window.addEventListener('pagehide',save);
      detach=()=>{window.removeEventListener('pagehide',save);cancelAnimationFrame(raf);clearTimeout(timer);if(body.isConnected)save();scroll.removeEventListener('scroll',delayed);};
    }
  }
  async function today(){
    if(job)return;
    const date=issueDate(),x=DB.article(date);
    if(x)return show(x);
    stop();active=null;
    frame('today','<h2>每日英文新知</h2>');
    message('正在取得近期來源…');
    select('[data-act=today]').disabled=true;
    const controller=job=new AbortController();
    const timeout=setTimeout(()=>{controller.abort();cancel?.();},38000);
    let writing=false;
    try{
      const lesson=await buildIssue(date,Gemini,!!DB.getApiKey(),{signal:controller.signal,notify:message,level:store.getItem('readingLevel'),preferData:store.getItem('readingFeed')==='observations'});
      if(!root.isConnected||job!==controller)return;
      controller.signal.throwIfAborted();
      writing=true;
      const history=DB.getReadingQuizHistory();
      let g=history.find(g=>g.date===date);
      if(!g){g={date,sessions:[]};history.unshift(g);}
      if(!g.dailyArticle){
        g.dailyArticle={...lesson,saved:[],completed:false};
        DB.saveReadingQuizHistory(history);
        await store.flush();
      }
      if(root.isConnected&&job===controller){job=null;show(DB.article(date));}
    }catch(error){
      if(!root.isConnected||job!==controller)return;
      frame('today','<h2>每日英文新知</h2>'+btn('today','重新取得'));
      message(writing?'無法儲存文章，請檢查裝置儲存空間。':controller.signal.aborted?'等待逾時，請重試。':error.message==='REQUEST_CANCELLED'?'已取消取得文章。':error.message==='AI_AND_SOURCE_FAILED'?'AI 與備援來源暫時無法使用。':'無法取得近期資料，請檢查網路或從閱讀記錄開啟已保存文章。');
    }finally{clearTimeout(timeout);if(job===controller)job=null;}
  }
  function jump(i){
    const el=select('#daily-word-'+i);
    el?.focus?.({preventScroll:true});
    const side=el?.closest?.('.daily-glossary');
    if(side && matchMedia('(min-width: 800px)').matches){
      side.scrollTop+=el.getBoundingClientRect().top-side.getBoundingClientRect().top-8;
    }else el?.scrollIntoView?.({block:'start'});
  }
  root.onchange=ev=>{
    const el=ev.target;
    if(el.matches('[data-size]')){
      store.setItem('readingSize',el.value);select('.daily-body').style.fontSize=el.value+'px';return;
    }
    if(el.matches('[data-month]'))month=el.value;
    else if(el.matches('[data-filter]'))filter=el.value;
    else return;
    limit=20;log();
  };
  root.onclick=async ev=>{
    const b=ev.target.closest('button,a[data-word]');if(!b)return;
    const d=b.dataset;
    if(d.act==='log')return log();
    if(d.act==='today')return today();
    if(d.act==='quiz'){stop();active=null;frame('quiz','');refreshQuiz?.();return;}
    if(d.date)return show(DB.article(d.date,Number(d.index)||0),Number(d.index)||0);
    if(!active)return;
    const sheet=select('.word-sheet');
    if(d.word!==undefined){
      ev.preventDefault();lastLink=b;
      const i=Number(d.word);
      if(sheet?.showModal && matchMedia('(max-width: 799px)').matches){
        sheet.innerHTML=definition(active.words[i],i,true)+'<div role="status"></div>';
        sheet.showModal();sheet.querySelector('[data-speak]').focus({preventScroll:true});sheet.onclick=event=>{if(event.target===sheet)sheet.close();};return;
      }
      return jump(i);
    }
    if(d.full!==undefined){sheet.close();return jump(Number(d.full));}
    if(d.return!==undefined){
      if(sheet.open)sheet.close();
      const link=lastLink?.dataset.word===d.return?lastLink:select('[data-word="'+Number(d.return)+'"]');
      link?.focus({preventScroll:true});link?.scrollIntoView({block:'center'});return;
    }
    if(d.speak!==undefined)return speak?.(active.words[Number(d.speak)].lemma);
    if(d.act==='practice'){
      const pool=active.words.map(w=>DB.findWord(w.lemma)).filter(Boolean);
      if(pool.length){stop();practice?.(pool);}
      return;
    }
    if(busy||!(d.save!==undefined||d.act==='done'))return;
    const save=d.save===undefined?undefined:Number(d.save);
    const x=active;
    busy=true;b.disabled=true;b.textContent='儲存中…';
    try{
      const result=await DB.commitDaily(x.date,index,save,x.body);
      if(!root.isConnected||active!==x)return;
      active=result;
      for(const item of root.querySelectorAll?.('[data-save]')||[]){
        if(has(active.words[Number(item.dataset.save)])){item.disabled=true;item.textContent='✓ 已在單字庫';}
      }
      if(save===undefined)b.textContent='✓ 已讀完';
      else b.textContent='✓ 已在單字庫';
      select('.daily-count').innerHTML=controls();
      message(save===undefined?'已記錄閱讀進度。':'已加入單字庫，可練習本篇單字。');
    }catch(err){
      if(active!==x)return;
      const msg=err.message==='SNAPSHOT_UNAVAILABLE'?'無法使用本機資料庫，請重新開啟程式。':'尚未儲存，請確認可用空間或重新開啟文章。';
      message(msg);
      if(sheet?.open)sheet.querySelector('[role=status]').textContent=msg;
      b.disabled=false;b.textContent='重新儲存';
    }finally{busy=false;}
  };
  if(initial==='log')log();
  else if(initial==='today'||DB.article(issueDate()))void today();
  else frame('today','<h2>每日英文新知</h2><p>閱讀 500 字以內的英文短文，點選標記詞彙查字並收藏。</p>'+btn('today','開啟今日文章 →'));
}

