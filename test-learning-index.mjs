import test from 'node:test';
import assert from 'node:assert/strict';
import {createDataStore} from './data-store.js';
import {mergeCollections} from './data-merge.js';
import {StorageBridge} from './storage.js';
import {sampleWords} from './learning-index.js';
import {issueDate,quakeLesson} from './daily-reading.js';
import {createDriveService} from './drive-service.js';
import {BackupSchema} from './backup-schema.js';
const now=Date.parse('2026-12-12T02:00:00Z'),date=issueDate(now);
const x={...quakeLesson({features:[{properties:{type:'earthquake',mag:3.5,place:'Test Coast',time:now,url:'https://earthquake.usgs.gov/example'}}]},date,now),saved:[],completed:false};
function fixture(n){
  const storage=new StorageBridge();
  storage.db={};storage.fallback=false;
  const writes=[];
  storage._putRecords=async entries=>{writes.push(entries);};
  const store=createDataStore({AppStorage:storage,todayStr:()=>date});
  storage.cache.set('readingQuizHistory',JSON.stringify(Array.from({length:n},(_,i)=>{
    const d=issueDate(now-i*86400000);return {date:d,sessions:[],dailyArticle:{...x,date:d}};
  })));
  return {storage,store,writes};
}
test('365-day archive: collecting writes one day and one vocabulary update together; V8 and CSV include the result',async()=>{
  const sizes=[];
  for(const n of [30,365]){
    const {store,storage,writes}=fixture(n);
    await store.commitDaily(date,0,0,x.body);
    assert.equal(writes.length,1);
    assert.deepEqual(writes[0].map(([k])=>k),['vocabWords','dailyProgress:'+date]);
    sizes.push(Buffer.byteLength(writes[0][1][1]));
    await store.commitDaily(date,0,undefined,x.body);
    const drive=createDriveService({AppStorage:storage,DB:store});
    const history=JSON.parse(drive._rawCollections().readingQuizHistory);
    assert.equal(history.length,n);
    assert.deepEqual(history[0].dailyArticle.saved,['magnitude']);
    assert.equal(history[0].dailyArticle.completed,true);
    const restored=fixture(0);
    restored.store.importReadingQuizCSV(store.exportReadingQuizCSV());
    assert.deepEqual(restored.store.article(date),history[0].dailyArticle);
    await storage.setItemsBatch({readingQuizHistory:'[]'});
    assert.equal(store.article(date),undefined);
    assert.ok(!storage.getItem('dailyProgress:'+date));
  }
  console.log('progress bytes (30, 365):',sizes);
  assert.equal(sizes[0],sizes[1]);assert.ok(sizes[0]<128);
});
test('failed or outdated daily save cannot commit a misleading progress mark',async()=>{
  const {store,storage}=fixture(1);
  storage._putRecords=async()=>{throw Error('STORAGE_WRITE_FAILED');};
  await assert.rejects(store.commitDaily(date,0,0,x.body),/STORAGE_WRITE_FAILED/);
  await assert.rejects(store.commitDaily(date,0,0,'another article'),/LOCAL_DATA_CHANGED/);
  assert.equal(store.wordCount(),0);
  assert.deepEqual(store.article(date).saved,[]);
});
test('same-day distinct lessons survive repeated merges and CSV export, progress stays distinct',async()=>{
  const local={readingQuizHistory:[{date,dailyArticle:x,sessions:[]}]};
  const incoming={readingQuizHistory:[{date,dailyArticle:{...x,body:x.body+' Another report.',title:'Another',completed:true},sessions:[]}]};
  const first=mergeCollections(local,incoming);
  const second=mergeCollections(first.collections,incoming);
  assert.equal(first.report.readingQuizHistory.conflicts,1);
  assert.equal(second.collections.readingQuizHistory[0].dailyVariants.length,1);
  assert.equal(local.readingQuizHistory[0].dailyVariants,undefined);
  const {store,storage}=fixture(0);
  await storage.setItemsBatch(second.writes);
  await store.commitDaily(date,1,2,incoming.readingQuizHistory[0].dailyArticle.body);
  const other=fixture(0);
  other.store.importReadingQuizCSV(store.exportReadingQuizCSV());
  assert.equal(other.store.dailyRows().length,2);
  assert.deepEqual(other.store.article(date,1).saved,['estimate']);
  assert.deepEqual(other.store.article(date).saved,[]);
  assert.equal(BackupSchema.compare({...second.collections,schemaVersion:8},{...local,schemaVersion:8}).cloudContainsLocal,false);
});
test('10k: bounded, isolated pages, Chinese and English searches, cache invalidation, known miss rates only',async()=>{
  const {store,storage}=fixture(0);
  const rows=Array.from({length:10000},(_,i)=>({english:'word'+i,id:String(i),chinese:'單字'+i,createdAt:date}));
  await storage.setItemsBatch({vocabWords:JSON.stringify(rows)});
  const initial=store.wordPage({sort:'createdAt'});
  assert.equal(initial.items.length,80);
  const next=store.wordPage({sort:'createdAt',offset:80,limit:160});
  assert.equal(next.items.length,80);
  assert.equal(new Set([...initial.items,...next.items].map(w=>w.id)).size,160);
  initial.items[0].english='changed';
  assert.equal(store.wordPage({query:'WORD9999'}).items[0].english,'word9999');
  assert.equal(store.wordPage({query:'單字9999'}).count,1);
  store.finishSpelling(rows.slice(0,5),[rows[1]],new Set(['1']));
  await storage.flush();
  assert.equal(store.wordPage({filter:'new'}).count,9995);
  assert.equal(store.wordPage({filter:'hard'}).items[0].id,'1');
  store.deleteWords(['1']);await storage.flush();
  assert.equal(store.hasWord('word1'),false);
});
test('weighted sample respects boosts, avoids duplicates and handles large CSV weights',()=>{
  const pool=[{id:1},{id:2},{id:1},{id:3,frequencyWeight:1000000000}];
  assert.deepEqual(sampleWords(pool,2,[2],()=>.5).map(w=>w.id),[3,2]);
  assert.equal(sampleWords(pool,50,[]).length,3);
});
