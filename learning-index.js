// The stored V8 article is immutable between imports. Only progress changes on a tap.
export const lessons = group => [group?.dailyArticle,...(group?.dailyVariants || [])].filter(x=>x?.words?.length);
export function mergeLessons(group,incoming) {
  let added=0;
  for(const x of lessons(incoming)) {
    const old=lessons(group).find(y=>y.body===x.body);
    if(old) {
      old.saved=[...new Set([...(old.saved||[]),...(x.saved||[])])];
      old.completed=!!(old.completed||x.completed);
    } else {
      if(!group.dailyArticle) group.dailyArticle=x;
      else (group.dailyVariants??=[]).push(x);
      added++;
    }
  }
  return added;
}

export function createLearningIndex(storage,read,todayStr,sentenceIdentity) {
  let wordRows,lookup,boostRows,boosts,groups,byDay,sorted,stats,statInputs;
  const key=date=>'dailyProgress:'+date;
  const normalize=s=>String(s||'').trim().toLowerCase();
  function words(){
    const rows=read('vocabWords');
    if(rows!==wordRows) {
      wordRows=rows;
      lookup=new Map(rows.map(w=>[normalize(w.english),w]));
      sorted=new Map();
    }
    return lookup;
  }
  function days(){
    const rows=read('readingQuizHistory');
    if(rows!==groups) {
      groups=rows;
      byDay=new Map(rows.filter(g=>g.dailyArticle).map(g=>[g.date,g]).sort(([a],[b])=>b.localeCompare(a)));
    }
    return byDay;
  }
  function deltas(date){
    const raw=storage.getItem(key(date));
    return raw ? JSON.parse(raw) : [];
  }
  function progress(x,i,patches) {
    const patch=patches[i];
    return !patch ? x : {...x,saved:[...new Set([...(x.saved||[]),...patch.saved])],completed:!!(x.completed||patch.completed)};
  }
  function article(date,i=0){
    const x=lessons(days().get(date))[i];
    return x && structuredClone(progress(x,i,deltas(date)));
  }
  function history(){
    const result=structuredClone(read('readingQuizHistory'));
    for(const g of result)if(g.dailyArticle){
      const updates=deltas(g.date);
      g.dailyArticle=progress(g.dailyArticle,0,updates);
      if(g.dailyVariants)g.dailyVariants=g.dailyVariants.map((v,i)=>progress(v,i+1,updates));
    }
    return result;
  }
  async function commit(date,i,wordIndex,expectedBody){
    const expectedRevision=storage.getStatus?.().revision;
    const x=article(date,i);
    if(!x || expectedBody!==x.body)throw Error('LOCAL_DATA_CHANGED');
    const changes={};
    if(wordIndex!==undefined) {
      const w=x.words[wordIndex],english=normalize(w.lemma);
      if(!words().has(english)){
        const next={id:globalThis.crypto?.randomUUID?.()||String(Date.now()),english,partOfSpeech:w.pos,chinese:w.zh,
          phonetic:w.ipa.replace(/^\/+|\/+$/g,''),wrongCount:0,frequencyWeight:1,createdAt:todayStr(),source:'daily',sourceDate:date};
        changes.vocabWords=JSON.stringify([...wordRows,next]);
        x.saved=[...new Set([...(x.saved||[]),w.lemma])];
      }
    } else x.completed=true;
    const patches=deltas(date);
    patches[i]={saved:x.saved||[],completed:!!x.completed};
    changes[key(date)]=JSON.stringify(patches);
    if(storage.setItemsBatch)await storage.setItemsBatch(changes,{expectedRevision});
    else {for(const [k,v] of Object.entries(changes))storage.setItem(k,v);await storage.flush();}
    return x;
  }
  function wordPage({sort,query='',filter='',limit=80,offset=0}){
    words();
    if(!sorted.has(sort)){
      const list=wordRows.map((w,n)=>({w,n,text:normalize(w.english+' '+w.chinese)}));
      const recent=(a,b)=>String(b.w.createdAt||'').localeCompare(String(a.w.createdAt||''))||b.n-a.n;
      list.sort(sort==='alpha'?(a,b)=>a.w.english.localeCompare(b.w.english):sort==='wrongCount'?(a,b)=>(b.w.wrongCount||0)-(a.w.wrongCount||0):recent);
      sorted.set(sort,list);
    }
    let list=sorted.get(sort);
    const q=normalize(query);
    if(q)list=list.filter(r=>r.text.includes(q));
    if(filter==='daily') {
      const known=new Set(dailyRows().flatMap(row=>row.saved.map(normalize)));
      list=list.filter(({w})=>w.source==='daily'||known.has(normalize(w.english)));
    }
    if(filter==='new')list=list.filter(({w})=>!w.attempts&&!w.wrongCount);
    if(filter==='hard')list=list.filter(({w})=>w.attempts&&w.misses/w.attempts>=0.3);
    if(filter==='recent')list=list.slice(0,30);
    return {count:list.length,total:wordRows.length,items:structuredClone(list.slice(offset,limit).map(r=>r.w))};
  }
  function dailyRows(){
    const rows=[],owned=words();
    for(const [date,g] of days()){
      const patches=deltas(date);
      lessons(g).forEach((item,index)=>{
        const x=progress(item,index,patches);
        rows.push({date,index,title:x.title,completed:!!x.completed,saved:[...(x.saved||[])],
          count:x.words.length,owned:x.words.filter(w=>owned.has(normalize(w.lemma))).length});
      });
    }
    return rows;
  }
  return {
    readingSessions:()=>read("readingQuizHistory").filter(g=>g.sessions?.length).map(g=>({date:g.date,sessions:structuredClone(g.sessions)})),
    dailyRows,article,commitDaily:commit,getReadingQuizHistory:history,wordPage,
    wordCount:()=>read('vocabWords').length,
    findWord:s=>structuredClone(words().get(normalize(s))),
    hasWord:s=>words().has(normalize(s)),
    isBoosted(id){
      const r=read('boostedWords');
      if(r!==boostRows){boostRows=r;boosts=new Set(r);}
      return boosts.has(id);
    },
    summary(){
      const inputs=['vocabWords','practiceHistory','readingQuizHistory','essayHistory','aiAskHistory','sentenceLog','importedSentences'].map(read);
      if(statInputs?.every((r,i)=>r===inputs[i]))return stats;
      statInputs=inputs;
      const [v,h,r,a,q,s,j]=inputs;
      let score=0,totalReading=0;
      for(const g of r)for(const session of g.sessions||[]){score+=Number(session.score)||0;totalReading++;}
      stats={totalSentences:new Set([...s,...j].map(sentenceIdentity)).size,totalWords:v.length,totalStats:h.length,totalReading,readingAvg:totalReading?Math.round(score/totalReading):0,
        totalEssay:a.reduce((n,g)=>n+(g.sessions||[]).length,0),totalAiAsk:q.length,aiCount:s.length,importedCount:j.length};
      return stats;
    }
  };
}

// Exponential race: one ticket per word, no materialised copies, bounded top-k heap.
export function sampleWords(pool,count,boostedIds,random=Math.random){
  const boosts=new Set(boostedIds),heap=[],seen=new Set();
  if(count<1)return [];
  for(const word of pool){
    if(seen.has(word.id))continue;
    seen.add(word.id);
    const rank=-Math.log(1-random())/(Math.max(1,Number(word.frequencyWeight)||1)*(boosts.has(word.id)?3:1));
    const node={word,rank};
    if(heap.length<count){
      let i=heap.length;
      while(i>0){const parent=(i-1)>>1;if(heap[parent].rank>=rank)break;heap[i]=heap[parent];i=parent;}
      heap[i]=node;
    }else if(rank<heap[0].rank){
      let i=0;
      while(i*2+1<heap.length){
        let child=i*2+1;if(heap[child+1]?.rank>heap[child].rank)child++;
        if(heap[child].rank<=rank)break;
        heap[i]=heap[child];i=child;
      }
      heap[i]=node;
    }
  }
  return heap.sort((a,b)=>a.rank-b.rank).map(node=>node.word);
}
