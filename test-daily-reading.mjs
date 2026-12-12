import test from 'node:test';
import assert from 'node:assert/strict';
import {issueDate,quakeLesson,solarLesson,segments,checkLesson} from './daily-reading.js';
import {createDataStore} from './data-store.js';
import {mergeCollections} from './data-merge.js';
import {BackupSchema} from './backup-schema.js';
const t=Date.parse('2026-12-11T16:01:00Z'),date='2026-12-12';
const feed={features:[{properties:{type:'earthquake',mag:3.5,place:'Test Coast',time:t,url:'https://earthquake.usgs.gov/example'}}]};
const lesson={...quakeLesson(feed,date,t),saved:['magnitude'],completed:true};
const archive=[{date,sessions:[],dailyArticle:lesson}];
test('Taipei rollover, fresh source only, 500-word limit',()=>{
 assert.equal(issueDate(t),date);assert.throws(()=>quakeLesson(feed,date,t+86400001));assert.throws(()=>checkLesson({...lesson,body:'word '.repeat(501)}));
 assert.equal(solarLesson([{time_tag:'2026-12-11T16:00:00Z',proton_speed:421}],date,t).words.length,4);
});
test('whole words link to the same number across case and repetitions',()=>{
 assert.deepEqual(segments('STREAM mainstream stream', [{term:'stream'}]).filter(x=>typeof x==='object').map(x=>x.index),[0,0]);
 assert.throws(()=>checkLesson({...lesson,words:[{...lesson.words[0],term:'missing'}]}));
});
test('reading CSV round-trip retains glossary, source and collection state without a quiz score',()=>{
 const cache=new Map();const db=createDataStore({AppStorage:{getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}});
 db.saveReadingQuizHistory(archive);const csv=db.exportReadingQuizCSV();db.saveReadingQuizHistory([]);assert.equal(db.importReadingQuizCSV(csv).added,1);assert.equal(db.importReadingQuizCSV(csv).added,0);assert.deepEqual(db.getReadingQuizHistory(),archive);
});
test('cloud merge unions progress for identical issue and retains local-only articles',()=>{
 const result=mergeCollections({readingQuizHistory:archive},{readingQuizHistory:[{date,sessions:[],dailyArticle:{...lesson,saved:['estimate'],completed:false}}]});
 assert.deepEqual(result.collections.readingQuizHistory[0].dailyArticle.saved,['magnitude','estimate']);assert.equal(result.collections.readingQuizHistory[0].dailyArticle.completed,true);
 assert.equal(BackupSchema.compare({schemaVersion:8,readingQuizHistory:archive},{schemaVersion:8}).cloudContainsLocal,false);
});
test('reader loads once, navigates to glossary, adds practice word once, persists across remount',async()=>{
 const {attachDaily}=await import('./daily-reading.js');let calls=0;const old=globalThis.fetch;
 const root={isConnected:true,innerHTML:'',querySelector(sel){return this.nodes[sel]||={};},nodes:{}};
 const cache=new Map(),storage={getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v),async flush(){}};
 const DB=createDataStore({AppStorage:storage,todayStr:()=>issueDate()});DB.getApiKey=()=>'';
 const deps={DB,AppStorage:storage,Gemini:{},escapeHTML:String};
 globalThis.fetch=async url=>{calls++;return {ok:true,json:async()=>url.includes('usgs')?{features:[{properties:{...feed.features[0].properties,time:Date.now()-1000}}]}:[{time_tag:new Date(Date.now()-1000).toISOString(),proton_speed:421}]};};
 const click=dataset=>root.onclick({target:{closest:()=>({dataset})},preventDefault(){}});
 try{attachDaily(root,deps);await click({act:'today'});const n=calls;assert.match(root.innerHTML,/daily-definition/);
 let jumped=false;root.nodes['#daily-word-0']={focus(){},scrollIntoView(){jumped=true;}};await click({word:'0'});assert.ok(jumped);
 await click({save:'0'});await click({save:'0'});assert.equal(DB.getWords().length,1);await click({act:'done'});
 attachDaily(root,deps,'log');assert.match(root.innerHTML,/已讀 · 已收錄 1/);await click({act:'today'});assert.equal(calls,n);assert.match(root.innerHTML,/已在單字庫/);
 }finally{globalThis.fetch=old;}
});
