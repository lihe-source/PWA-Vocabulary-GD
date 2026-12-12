import {sampleWords} from './learning-index.js?v=V7_4_7';
import {attachDaily,issueDate} from './daily-reading.js?v=V7_4_7';
import {createDataStore} from './data-store.js?v=V7_4_7';
import {createGeminiService} from './gemini-service.js?v=V7_4_7';
import {createDriveService} from './drive-service.js?v=V7_4_7';
import {RequestCoordinator} from './request-coordinator.js?v=V7_4_7';
import {createModal,initViewport,groupSettings,decorateControls,loadZip,boundHistory} from './ui-controller.js?v=V7_4_7';
import { AppStorage } from './storage.js?v=V7_4_7';
import { BackupSchema } from './backup-schema.js?v=V7_4_7';
import { VersionManager } from './version-manager.js?v=V7_4_7';
import { TrendChart } from './chart-renderer.js?v=V7_4_7';
import { PUSH_CONFIG } from './push-config.js?v=V7_4_7';
import { ReminderManager, reminderErrorMessage } from './reminder-manager.js?v=V7_4_7';
import { StudyStreakManager, STUDY_ACTIVITY_TYPES, STUDY_DAYS_CSV_HEADER, mergeStudyDays } from './study-streak.js?v=V7_4_7';
import { Tasks } from './task-manager.js?v=V7_4_7';
import { request as netRequest, readableError } from './network.js?v=V7_4_7';
import { BackupWorker } from './backup-worker-client.js?v=V7_4_7';
import { DraftManager } from './draft-manager.js?v=V7_4_7';

// ===========================
// 英文單字複習 PWA - app.js V7_4_7
// V7.4.7：資料合併修正、模組化、背景處理及跨裝置 UI 改善
// ===========================

const APP_VERSION = 'V7_4_7';
const APP_DISPLAY_VERSION = 'V7.4.7';
const APP_CACHE_VERSION = 'Voc-PWA-V7_4_7';
const Theme = {
  get() { return AppStorage.getItem('uiTheme') || 'dark'; },
  apply(mode = this.get()) {
    const resolved = mode === 'system'
      ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
      : mode;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.dataset.themeMode = mode;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#10231b' : '#1a7a4a');
  },
  set(mode) { AppStorage.setItem('uiTheme', mode);this.apply(mode); },
  init() {
    this.apply();
    matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{if(this.get()==='system')this.apply('system');});
  }
};
Theme.init();
const canActivateAppUpdate = () => {
  const storageStatus = AppStorage.getStatus();
  if (Tasks.busy || storageStatus.pending || storageStatus.failed) return false;
  if (document.querySelector('#quiz-ghost-input, .essay-textarea, .reading-quiz-shell, .daily-body, .reading-loading, .ai-loading')) return false;
  const aiAskInput = document.querySelector('.aiask-textarea');
  return !String(aiAskInput?.value || '').trim();
};
const AppUpdater = new VersionManager({
  currentVersion: APP_VERSION,
  displayVersion: APP_DISPLAY_VERSION,
  cachePrefix: 'Voc-PWA-',
  versionUrl: './version.json',
  storage: AppStorage,
  canActivate: canActivateAppUpdate
});
const DailyReminder = new ReminderManager({ storage: AppStorage, config: PUSH_CONFIG });
const resumeAppUpdateWhenSafe = () => {
  if (Tasks.busy) return;
  void AppStorage.flush().then(() => {
    void AppUpdater.activateWaitingIfSafe();
    void AppUpdater.reloadIfSafe();
  }).catch(() => {});
};
Tasks.onChange(resumeAppUpdateWhenSafe);

// ===== Web Audio Sound Effects =====
// iOS/PWA note: speechSynthesis can interrupt Web Audio.  Keep one low-latency
// context, explicitly unlock it from user gestures, and resume it before every cue.
const Sound = {
  ctx: null,
  _unlockPromise: null,
  lastError: '',
  lastPlayed: '',
  lastPlayedAt: '',

  _getCtx() {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      this.lastError = '此瀏覽器不支援 Web Audio API';
      return null;
    }
    if (!this.ctx || this.ctx.state === 'closed') {
      // Use the same simple AudioContext construction as V6.6. On iOS standalone
      // PWAs this is more reliable than using latencyHint plus an extra master node.
      this.ctx = new AudioContextClass();
      this._lastWrongAt = null;
      this.ctx.onstatechange = () => this._emitStatus();
      this.lastError = '';
    }
    return this.ctx;
  },

  _emitStatus() {
    try {
      window.dispatchEvent(new CustomEvent('quiz-sound-state', { detail: this.getStatus() }));
    } catch {}
  },

  getStatus() {
    const supported = !!(window.AudioContext || window.webkitAudioContext);
    const state = this.ctx?.state || (supported ? 'not-created' : 'unsupported');
    return {
      supported,
      state,
      lastError: this.lastError,
      lastPlayed: this.lastPlayed,
      lastPlayedAt: this.lastPlayedAt
    };
  },

  // Call from a direct tap/click/key action. The silent oscillator primes the
  // audio route without relying on speechSynthesis or an asynchronous timer.
  unlock() {
    try {
      const ctx = this._getCtx();
      if (!ctx) return Promise.resolve(false);

      // A running context is already ready. Avoid creating a silent oscillator on
      // every question and every key press, which is costly on iOS PWAs.
      if (ctx.state === 'running') {
        this.lastError = '';
        return Promise.resolve(true);
      }

      // pointerdown/touch/keydown can describe the same physical gesture. Share
      // one resume attempt so suspended contexts do not accumulate audio nodes.
      if (this._unlockPromise) return this._unlockPromise;

      try {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.00001, ctx.currentTime);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime);
        osc.stop(ctx.currentTime + 0.015);
      } catch {}

      const resumed = ctx.resume();
      this._unlockPromise = Promise.resolve(resumed).then(() => {
        const ready = ctx.state === 'running';
        this.lastError = ready ? '' : `AudioContext 狀態：${ctx.state}`;
        this._emitStatus();
        return ready;
      }).catch(error => {
        this.lastError = error?.message || '無法啟用音效';
        this._emitStatus();
        return false;
      }).finally(() => {
        this._unlockPromise = null;
      });
      return this._unlockPromise;
    } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
      this._unlockPromise = null;
      this.lastError = error?.message || '音效初始化失敗';
      this._emitStatus();
      return Promise.resolve(false);
    }
  },

  // Keep the V6.6 synchronous fast path. When the context is already running,
  // the oscillator is scheduled immediately inside the user's input event.
  _withCtx(fn, label) {
    try {
      const ctx = this._getCtx();
      if (!ctx) return Promise.resolve(false);

      const play = () => {
        try {
          fn(ctx);
          this.lastPlayed = label;
          this.lastPlayedAt = new Date().toISOString();
          this.lastError = '';
          this._emitStatus();
          return true;
        } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
          this.lastError = error?.message || '音效播放失敗';
          this._emitStatus();
          return false;
        }
      };

      if (ctx.state === 'running') return Promise.resolve(play());

      // resume() is invoked synchronously from the current user action. Do not
      // await before calling it, otherwise iOS may discard the activation token.
      const resumed = ctx.resume();
      return Promise.resolve(resumed).then(() => {
        if (ctx.state !== 'running') {
          this.lastError = `AudioContext 狀態：${ctx.state}`;
          this._emitStatus();
          return false;
        }
        return play();
      }).catch(error => {
        this.lastError = error?.message || '無法恢復音效';
        this._emitStatus();
        return false;
      });
    } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
      this.lastError = error?.message || '音效播放失敗';
      this._emitStatus();
      return Promise.resolve(false);
    }
  },

  // Soft sine cues: a short attack avoids clicks; nodes disconnect after playback.
  _softTone(ctx, frequency, endFrequency, start, duration, volume) {
    const oscillator=ctx.createOscillator(),gain=ctx.createGain();
    oscillator.type='sine';oscillator.frequency.setValueAtTime(frequency,start);
    oscillator.frequency.exponentialRampToValueAtTime(endFrequency,start+duration*0.7);
    gain.gain.setValueAtTime(0,start);
    gain.gain.linearRampToValueAtTime(volume,start+0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001,start+duration-0.02);
    gain.gain.linearRampToValueAtTime(0,start+duration);
    oscillator.connect(gain);gain.connect(ctx.destination);
    oscillator.onended=()=>{oscillator.disconnect();gain.disconnect();};
    oscillator.start(start);oscillator.stop(start+duration+0.01);
  },
  playCorrect() {
    return this._withCtx(ctx=>{
      this._softTone(ctx,440,440,ctx.currentTime,0.22,0.13);
      this._softTone(ctx,554.37,554.37,ctx.currentTime+0.12,0.24,0.11);
    },'答對音效');
  },
  playWrong() {
    return this._withCtx(ctx=>{
      // Prevent closely repeated keyboard events from stacking error sounds.
      if(this._lastWrongAt!=null&&ctx.currentTime-this._lastWrongAt<0.3)return;
      this._lastWrongAt=ctx.currentTime;
      this._softTone(ctx,220,174.61,ctx.currentTime,0.30,0.12);
    },'答錯音效');
  },
  playResult(pct) {
    return this._withCtx(ctx=>{
      const notes=pct===100?[392,493.88,587.33,783.99]:pct>=80?[392,493.88,587.33]:pct>=60?[349.23,440,523.25]:pct>=40?[329.63,392]:pct>=20?[293.66,261.63]:[261.63,220];
      notes.forEach((frequency,index)=>this._softTone(ctx,frequency,frequency,ctx.currentTime+index*0.16,0.30,0.11));
    },'結算音效');
  }
};

// Prime/resume Web Audio from genuine user gestures. This is especially important
// after iOS speech synthesis or returning to the PWA from the background.
let lastQuizSoundPrimeAt = 0;
const primeQuizSound = () => {
  // Keep the global listeners dormant outside the spelling quiz.
  if (!document.getElementById('quiz-ghost-input')) return;
  if (Sound.ctx?.state === 'running') return;
  const now = Date.now();
  if (now - lastQuizSoundPrimeAt < 750) return;
  lastQuizSoundPrimeAt = now;
  void Sound.unlock();
};
if ('PointerEvent' in window) {
  document.addEventListener('pointerdown', primeQuizSound, { passive: true, capture: true });
} else {
  document.addEventListener('touchstart', primeQuizSound, { passive: true, capture: true });
}
document.addEventListener('keydown', primeQuizSound, { passive: true, capture: true });

// ===== ECDICT IndexedDB Module =====
const ECDICT = {
  DB_NAME: 'ecdict_db', DB_VERSION: 1,
  STORE_NAME: 'words', META_NAME: 'meta',
  _db: null,
  async openDB() {
    if (this._db) return this._db;
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(this.DB_NAME, this.DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(this.STORE_NAME)) {
          db.createObjectStore(this.STORE_NAME, { keyPath: 'word' }).createIndex('word', 'word', { unique: true });
        }
        if (!db.objectStoreNames.contains(this.META_NAME)) db.createObjectStore(this.META_NAME, { keyPath: 'key' });
      };
      req.onsuccess = (e) => { this._db = e.target.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },
  async getMeta() {
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.META_NAME, 'readonly');
        const req = tx.objectStore(this.META_NAME).get('info');
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  },
  async saveMeta(info) {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(this.META_NAME, 'readwrite');
      tx.objectStore(this.META_NAME).put({ key: 'info', ...info });
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  async clearAll() {
    const db = await this.openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction([this.STORE_NAME, this.META_NAME], 'readwrite');
      tx.objectStore(this.STORE_NAME).clear(); tx.objectStore(this.META_NAME).clear();
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  },
  // Parse full CSV text into records, correctly handling quoted fields with embedded newlines
  _parseCSVRecords(text) {
    const records = [];
    let i = 0; const n = text.length;
    let fields = []; let cur = ''; let inQ = false;
    while (i < n) {
      const ch = text[i];
      if (ch === '"') {
        if (inQ && text[i+1] === '"') { cur += '"'; i += 2; continue; }
        inQ = !inQ; i++; continue;
      }
      if (ch === ',' && !inQ) { fields.push(cur); cur = ''; i++; continue; }
      if (!inQ && (ch === '\r' || ch === '\n')) {
        fields.push(cur); cur = '';
        if (fields.some(f => f.trim())) records.push(fields);
        fields = [];
        if (ch === '\r' && (i + 1) < n && text[i+1] === '\n') i++;
        i++; continue;
      }
      cur += ch; i++;
    }
    if (cur || fields.length) { fields.push(cur); if (fields.some(f => f.trim())) records.push(fields); }
    return records;
  },
  _mapPos(posStr) {
    if (!posStr) return '';
    // ECDICT pos field format (per README): "n:46/v:54"
    //   Each segment = code:percentage, "/" separates multiple pos.
    //   Pick the code with the highest percentage as the primary pos.
    //
    // ECDICT single-letter codes (from BNC-derived scheme):
    //   n = noun      v = verb      a = adjective   r = adverb
    //   p = prep      c = conj      u = aux/modal   d = determiner
    //   m = numeral   q = classifier/meas
    // Two-letter codes also found in ECDICT:
    //   vt = transitive verb    vi = intransitive verb    ad = adverb
    const codeMap = {
      // ── ECDICT native codes ──
      'n':'n.', 'v':'v.', 'a':'adj.', 'r':'adv.',
      'p':'prep.', 'c':'conj.', 'u':'aux.', 'd':'det.',
      'm':'num.', 'q':'meas.',
      'vt':'v.', 'vi':'v.', 'ad':'adv.', 'pron':'pron.',
      // ── Full English words (for manually-added words) ──
      'noun':'n.', 'verb':'v.', 'adjective':'adj.', 'adj':'adj.',
      'adverb':'adv.', 'adv':'adv.', 'preposition':'prep.', 'prep':'prep.',
      'conjunction':'conj.', 'conj':'conj.', 'pronoun':'pron.',
      'auxiliary':'aux.', 'aux':'aux.', 'interjection':'interj.', 'interj':'interj.',
      'numeral':'num.', 'num':'num.', 'phrase':'phrase', 'phr':'phrase',
    };
    const p = posStr.trim();
    // Format A: "n:46/v:54" — pick code with highest percentage
    if (p.includes(':')) {
      let best = '', bestPct = -1;
      p.split('/').forEach(seg => {
        const m = seg.match(/^([a-z]+):([0-9]+)/i);
        if (m) {
          const code = m[1].toLowerCase();
          const pct  = parseInt(m[2]);
          const label = codeMap[code];
          if (label && pct > bestPct) { best = label; bestPct = pct; }
        }
      });
      if (best) return best;
    }
    // Format B: plain code "n" / "adj" / "vt"
    const first = p.toLowerCase().split(/[\/\s]/)[0].replace(/\.$/, '');
    return codeMap[first] || '';
  },
  _extractChinese(translationField, posField) {
    if (!translationField) return '';
    // ECDICT translation field: each line = "pos. 中文釋義", separated by literal "\n"
    // e.g. "n. 名詞釋義\nv. 動詞釋義\nvt. 及物動詞釋義"
    const lines = translationField.split(/\\n|\n/).map(s => s.trim()).filter(Boolean);
    if (lines.length === 0) return '';

    // Find the dominant raw pos code from posField "n:46/v:54" → "v"
    // Use the FULL raw code (e.g. "ad", "vt") so we can match "ad. " or "vt. " lines
    let targetCode = '';
    if (posField) {
      const ps = posField.trim();
      if (ps.includes(':')) {
        // "n:46/v:54" — pick code with highest percentage
        let bestCode = '', bestPct = -1;
        ps.split('/').forEach(seg => {
          const m = seg.match(/^([a-z]+):([0-9]+)/i);
          if (m && parseInt(m[2]) > bestPct) { bestPct = parseInt(m[2]); bestCode = m[1].toLowerCase(); }
        });
        targetCode = bestCode;
      } else {
        // plain "n" or "adj"
        targetCode = ps.toLowerCase().split(/[\/\s]/)[0].replace(/\.$/, '');
      }
    }

    // Try to match a translation line whose prefix equals targetCode (full match, e.g. "vt. " not just "v. ")
    // Also try the single-letter fallback in case targetCode is "ad" but line uses "r. "
    const adverbAliases = { 'ad': 'r', 'adv': 'r' };
    let bestLine = lines[0];
    if (targetCode) {
      // Escape for regex: targetCode is always letters only
      const tryMatch = (code) => lines.find(l => new RegExp('^' + code + '\\.\\s', 'i').test(l));
      bestLine = tryMatch(targetCode)
              || tryMatch(adverbAliases[targetCode] || '')
              || lines[0];
    }

    // Strip leading pos prefix ("n. ", "vt. ", "adj. " …)
    bestLine = bestLine.replace(/^[a-z]+\.\s*/i, '').trim();
    return bestLine.split(/[；;]/)[0].trim() || bestLine;
  },
  async importCSV(text, onProgress) {
    // Use record-aware parser to handle quoted fields with embedded newlines
    const records = this._parseCSVRecords(text);
    // Skip header row (first record)
    const dataRecords = records.slice(1);
    const total = dataRecords.length;
    await this.clearAll(); const db = await this.openDB();
    const BATCH = 2000; let count = 0; let batch = [];
    const writeBatch = (items) => new Promise((resolve, reject) => {
      const tx = db.transaction(this.STORE_NAME, 'readwrite');
      const store = tx.objectStore(this.STORE_NAME);
      items.forEach(item => store.put(item));
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
    for (let i = 0; i < dataRecords.length; i++) {
      const cols = dataRecords[i];
      const word = (cols[0] || '').trim().toLowerCase(); if (!word) continue;
      // ECDICT columns: word(0) phonetic(1) definition(2) translation(3) pos(4)
      //                 collins(5) oxford(6) tag(7) bnc(8) frq(9) exchange(10)
      const posRaw  = (cols[4] || '').trim();
      const transRaw = (cols[3] || '').trim();
      const chinese = this._extractChinese(transRaw, posRaw);
      if (!chinese) continue;
      batch.push({
        word,
        phonetic:    (cols[1] || '').trim(),
        chinese,
        pos:         this._mapPos(posRaw),
        frq:         parseInt(cols[9]) || 0,
        translation: transRaw
      });
      count++;
      if (batch.length >= BATCH) { await writeBatch(batch); batch = []; if (onProgress) onProgress(count, total); await new Promise(r => setTimeout(r, 0)); }
    }
    if (batch.length) await writeBatch(batch);
    if (onProgress) onProgress(count, total);
    await this.saveMeta({ count, importedAt: new Date().toISOString() });
    return count;
  },
  // If a record was imported with empty pos (old data), derive pos on-the-fly
  // from the translation field prefix lines (e.g. "n. 游泳\nv. 游过" → dominant pos)
  _enrichPos(record) {
    if (!record) return record;
    if (record.pos) return record;            // already has pos — nothing to do
    if (!record.translation) return record;   // no translation to derive from

    // Parse translation lines, count pos occurrences + Chinese definition richness
    // e.g. "n. 游泳；漂浮；潮流；眩晕\nv. 游泳；游过；漂浮"
    //   n: lines=1, defs=4   v: lines=1, defs=3  → n wins by def count
    // Secondary score: number of Chinese items (separated by ；/;) on all matching lines
    const lines = record.translation.split(/\\n|\n/).map(s => s.trim()).filter(Boolean);
    const tally = {};  // code → { lines, defs }
    lines.forEach(l => {
      const m = l.match(/^([a-z]+)\.\s+(.+)/i);
      if (m) {
        const c = m[1].toLowerCase();
        const defCount = (m[2].match(/[；;]/g) || []).length + 1;
        if (!tally[c]) tally[c] = { lines: 0, defs: 0 };
        tally[c].lines += 1;
        tally[c].defs  += defCount;
      }
    });
    // Pick best: primary sort by line count, secondary by def count
    let bestCode = '', bestScore = [-1, -1];
    Object.entries(tally).forEach(([code, stat]) => {
      const score = [stat.lines, stat.defs];
      if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
        bestScore = score; bestCode = code;
      }
    });
    if (bestCode) {
      const derived = this._mapPos(bestCode);
      if (derived) return { ...record, pos: derived };
    }
    return record;
  },
  async search(query, limit = 20) {
    if (!query) return [];
    const db = await this.openDB(); const q = query.toLowerCase().trim();
    return new Promise((resolve) => {
      const tx = db.transaction(this.STORE_NAME, 'readonly');
      const results = []; const range = IDBKeyRange.bound(q, q + '\uffff');
      const req = tx.objectStore(this.STORE_NAME).openCursor(range);
      req.onsuccess = (e) => {
        const cursor = e.target.result;
        if (cursor && results.length < limit) { results.push(this._enrichPos(cursor.value)); cursor.continue(); }
        else { resolve(results.sort((a, b) => (b.frq || 0) - (a.frq || 0))); }
      };
      req.onerror = () => resolve([]);
    });
  },
  async isLoaded() {
    // Check actual records in the store (meta may be missing for older imports)
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.STORE_NAME, 'readonly');
        const req = tx.objectStore(this.STORE_NAME).count();
        req.onsuccess = () => resolve(req.result > 0);
        req.onerror = () => resolve(false);
      });
    } catch { return false; }
  },
  async lookup(word) {
    try {
      const db = await this.openDB();
      return new Promise((resolve) => {
        const tx = db.transaction(this.STORE_NAME, 'readonly');
        const req = tx.objectStore(this.STORE_NAME).get(word.toLowerCase());
        req.onsuccess = () => resolve(this._enrichPos(req.result) || null);
        req.onerror = () => resolve(null);
      });
    } catch { return null; }
  }
};

// ===== DATA MANAGEMENT =====
const DB=createDataStore({AppStorage,getGemini:()=>Gemini,getStudyStreak:()=>StudyStreak,recordStudyActivity,STUDY_ACTIVITY_TYPES,STUDY_DAYS_CSV_HEADER,todayStr});
function getOrCreateVocabularyDeviceId() {
  let id = AppStorage.getItem('vocabDeviceId') || '';
  if (!id) {
    id = crypto.randomUUID?.() || `device-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    AppStorage.setItem('vocabDeviceId', id);
  }
  return id;
}

const StudyStreak = new StudyStreakManager({
  storage: AppStorage,
  getDeviceId: getOrCreateVocabularyDeviceId
});

function getStudyHistorySources() {
  return {
    history: DB.getHistory(),
    readingQuizHistory: DB.getReadingQuizHistory(),
    essayHistory: DB.getEssayHistory(),
    aiAskHistory: DB.getAiAskHistory()
  };
}

function refreshStudyStreakUI() {
  const summary = StudyStreak.getSummary();
  const values = {
    'streak-current-days': summary.current,
    'streak-longest-days': summary.longest,
    'streak-total-days': summary.totalDays,
    'settings-streak-current': summary.current,
    'settings-streak-longest': summary.longest,
    'settings-streak-total': summary.totalDays
  };
  Object.entries(values).forEach(([id, value]) => {
    const element = document.getElementById(id);
    if (element) element.textContent = String(value);
  });
  const todayState = document.getElementById('streak-today-state');
  if (todayState) {
    todayState.textContent = summary.practicedToday ? '今天已完成練習' : '今天尚未完成練習';
    todayState.classList.toggle('is-complete', summary.practicedToday);
  }
  const practicedDates = new Set(StudyStreak.getDays().map(day => day.date));
  document.querySelectorAll('.streak-day[title]').forEach(day => day.classList.toggle('is-done', practicedDates.has(day.getAttribute('title'))));
  const syncState = document.getElementById('study-streak-sync-status');
  if (syncState) {
    const state = StudyStreak.getSyncState();
    syncState.textContent = state.pending
      ? '本機有待同步的練習天數'
      : state.lastSync ? `練習天數已同步：${new Date(state.lastSync).toLocaleString('zh-TW')}` : '練習天數尚未同步';
  }
}

function recordStudyActivity(type, eventId = '') {
  StudyStreak.recordActivity(type, { eventId: `${getOrCreateVocabularyDeviceId()}:${eventId || Date.now()}` });
  refreshStudyStreakUI();
  queueMicrotask(() => GDrive.scheduleStudyStreakSync());
}

// ===== GEMINI API =====
const Requests=new RequestCoordinator(Tasks);
const Gemini=createGeminiService({DB,escapeRegex,requests:Requests});
// Yield between expensive backup/restore phases so Safari/iOS can repaint
// button progress and keep touch/scroll input responsive.
const yieldForUI = () => new Promise(resolve => {
  if (document.hidden || typeof requestAnimationFrame !== 'function') setTimeout(resolve, 0);
  else requestAnimationFrame(() => setTimeout(resolve, 0));
});

// ===== GOOGLE DRIVE SYNC =====
const GDrive=createDriveService({AppStorage,BackupSchema,BackupWorker,StudyStreak,getStudyHistorySources,getOrCreateVocabularyDeviceId,mergeStudyDays,Tasks,netRequest,refreshStudyStreakUI,yieldForUI,DB,APP_DISPLAY_VERSION});
// ===== UTILITIES =====
function showToast(msg, duration = 2200) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id='toast'; t.setAttribute('role','status'); t.setAttribute('aria-live','polite'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), duration);
}
function escapeHTML(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function nl2br(value) { return escapeHTML(value).replace(/\n/g, '<br>'); }
function escapeAttr(value) { return escapeHTML(value).replace(/`/g, '&#96;'); }
const Modal=createModal();
const Drafts = new DraftManager({storage:AppStorage});
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`;
}
function selectWords(count, mode, boostedIds) {
  const pool=mode==='newest'?DB.wordPage({sort:'createdAt',limit:Math.max(2*count,30)}).items:DB.getWords();
  return sampleWords(pool,count,boostedIds);
}
function ipa(text){return escapeHTML(String(text).trim().replace(/^\/+|\/+$/g,''));}
function escapeRegex(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
function highlightEn(text, word) {
  const safeText = escapeHTML(text);
  if (!word || !safeText) return safeText;
  const safeWord = escapeHTML(word);
  return safeText.replace(new RegExp(`(${escapeRegex(safeWord)})`, 'gi'), '<span class="hl-en">$1</span>');
}
function highlightZh(text, wordZh) {
  const safeText = escapeHTML(text);
  if (!wordZh || !safeText) return safeText;
  const tokens = String(wordZh).split(/[、，,；;／/\s]+/)
    .map(t => t.replace(/[（(）)【】「」『』""''<>]/g,'').trim())
    .filter(t => t.length >= 2)
    .map(t => escapeHTML(t));
  if (!tokens.length) return safeText;
  tokens.sort((a,b) => b.length - a.length);
  const pattern = tokens.map(t => escapeRegex(t)).join('|');
  return safeText.replace(new RegExp(`(${pattern})`, 'g'), '<span class="hl-zh">$1</span>');
}
const TTS = {
  _synth: window.speechSynthesis || null,
  _enabled: AppStorage.getItem('ttsEnabled') !== 'false',

  get enabled() { return this._enabled; },
  set enabled(v) { this._enabled = v; AppStorage.setItem('ttsEnabled', v); },

  cancelPending() {
    if (this._synth) this._synth.onvoiceschanged = null;
  },

  stop() {
    if (!this._synth) return;
    this._synth.onvoiceschanged = null;
    this._synth.cancel();
  },

  speak(text, rate = 0.85) {
    if (!this._synth || !this._enabled) return;
    this._synth.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US'; utter.rate = rate; utter.pitch = 1.0; utter.volume = 1.0;
    const voices = this._synth.getVoices();
    const preferred = voices.find(v => v.lang.startsWith('en') &&
      (v.name.includes('Samantha') || v.name.includes('Daniel') || v.name.includes('Karen') || v.name.includes('Moira'))
    ) || voices.find(v => v.lang.startsWith('en-US')) || voices.find(v => v.lang.startsWith('en'));
    if (preferred) utter.voice = preferred;
    this._synth.speak(utter);
  },

  speakWhenReady(text, rate = 0.85) {
    if (!this._synth || !this._enabled) return;
    const voices = this._synth.getVoices();
    if (voices.length > 0) {
      this.speak(text, rate);
    } else {
      this._synth.onvoiceschanged = () => { this.speak(text, rate); this._synth.onvoiceschanged = null; };
    }
  }
};

// ===== ROUTER — FIX: quiz guard applies to ALL nav clicks including practice =====
const Router = {
  currentView: 'home',
  quizActive: false,
  essayActive: false,
  navigate(view, params = {}, force = false) {
    // Block ALL navigation (even back to practice) when quiz is active
    if ((this.quizActive || this.essayActive) && !force) {
      const isEssay = this.essayActive && !this.quizActive;
      // If already on that view AND quiz is active → show warning
      Modal.show(`
        <div class="modal-handle"></div>
        <div class="modal-title">⚠️ ${isEssay ? "文章撰寫中" : "測驗進行中"}</div>
        <p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">
          ${isEssay ? "離開會中斷目前的文章撰寫，<br>草稿會保留在本機。" : "離開將會中斷目前的測驗，<br>進度將不會被記錄。"}確定要離開嗎？
        </p>
        <div class="modal-actions">
          <button class="modal-btn-cancel" id="stay-btn">${isEssay ? "繼續撰寫" : "繼續測驗"}</button>
          <button class="modal-btn-delete" id="leave-btn">${isEssay ? "離開撰寫" : "離開測驗"}</button>
        </div>
      `);
      document.getElementById('stay-btn').addEventListener('click', () => Modal.hide());
      document.getElementById('leave-btn').addEventListener('click', () => {
        Modal.hide(); this.quizActive = false; this.essayActive = false; this._doNavigate(view, params);
      });
      return;
    }
    this._doNavigate(view, params);
  },
  scrollPositions:new Map(),
  _doNavigate(view, params = {}) {
    const scroller=document.getElementById('view-container');
    const previous=scroller.firstElementChild;
    if(previous && this.currentView===view && view!=='practice' && !params.refresh &&
       previous.dataset.revision===String(AppStorage.revision) && view!=='stats') {
      scroller.scrollTop=0;return;
    }
    if(previous && this.currentView==='database' && previous.querySelector('#db-list') &&
       !Views.database.deleteMode && !Views.database.aiCorrectMode && !Tasks.busy && !AppStorage.getStatus().pending &&
       !previous.querySelector('.ai-loading') && previous.querySelectorAll('.db-word-card').length<=160){
      this.databaseCache={node:previous,revision:AppStorage.revision};
    }
    scroller.querySelector('.daily-reader')?.dispose?.();
    this.scrollPositions.set(this.currentView,scroller.scrollTop);
    if(this.currentView==='database')Views.database.innerTop=scroller.querySelector('.db-list-scroll')?.scrollTop||0;
    if(this.currentView==='home')Views.home.historyOpen=!!scroller.querySelector('.sentence-log-section')?.open;
    Requests.cancel();
    Views.stats.chartInstance?.destroy?.();
    if (this.currentView === 'practice') Views.practice?.cleanupQuiz?.();
    document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.toggle('active', btn.dataset.view === view));
    this.currentView = view;
    const container = document.getElementById('view-container');
    container.innerHTML = '';
    if(view==='database'&&this.databaseCache){
      const {node,revision}=this.databaseCache;this.databaseCache=null;
      if(revision===AppStorage.revision && !AppStorage.getStatus().failed){
        container.appendChild(node);
        node.querySelector('.db-list-scroll').scrollTop=Views.database.innerTop||0;
        container.scrollTop=this.scrollPositions.get(view)||0;window.updateScrollFabs?.();return;
      }
    }
    const viewDiv = document.createElement('div');
    viewDiv.dataset.revision=String(AppStorage.revision);
    viewDiv.id = `${view}-view`; viewDiv.className = 'view-enter';
    container.appendChild(viewDiv);
    if(view==='practice' && params.mode==='reading') Views.readingQuiz.render(viewDiv,params.daily);
    else if(view==='practice'&&params.mode==='essay') Views.essay.render(viewDiv);
    else if(view==='practice'&&params.mode==='aiask') Views.aiAsk.render(viewDiv);
    else Views[view].render(viewDiv, params);
    requestAnimationFrame(()=>{
      if(!viewDiv.isConnected)return;
      if(!viewDiv.querySelector('.daily-body'))scroller.scrollTop=params.mode||view==='practice'?0:this.scrollPositions.get(view)||0;
      decorateControls(viewDiv);
    });
    setTimeout(() => {
      window.updateScrollFabs?.();
      resumeAppUpdateWhenSafe();
    }, 0);
  }
};

// ===== VIEWS =====
const Views = {};

// ===========================
// HOME VIEW
// ===========================
Views.home = {
  render(container) {
    const streak = StudyStreak.getSummary();
    const daily=DB.article(issueDate());
    const dailyMeta=daily?(daily.completed?'已讀完':'閱讀中')+' · 已收錄 '+daily.words.filter(w=>DB.hasWord(w.lemma)).length+' / '+daily.words.length+' 詞':'點選取得今日文章';
    const practicedDates = new Set(StudyStreak.getDays().map(day => day.date));
    const weekdayNames = ['日','一','二','三','四','五','六'];
    const weekDots = Array.from({length:7},(_,index)=>{
      const date=new Date();date.setHours(12,0,0,0);date.setDate(date.getDate()-(6-index));
      const key=`${date.getFullYear()}-${String(date.getMonth()+1).padStart(2,'0')}-${String(date.getDate()).padStart(2,'0')}`;
      return `<span class="streak-day ${practicedDates.has(key)?'is-done':''}" title="${escapeAttr(key)}"><b>${weekdayNames[date.getDay()]}</b><i></i></span>`;
    }).join('');
    const googleConnected = navigator.onLine && GDrive.isSignedIn();
    const googleLabel=!navigator.onLine?'離線模式':googleConnected?'Google 已連線':GDrive.hasRememberedSession()?'帳號已記住・待授權':'本機模式';
    container.innerHTML = `
      <div class="home-layout">
        <div class="home-welcome">
          <div><h1>今天，練習一點英文</h1><p>持續學習，讓改變悄悄發生。</p></div>
          <span class="home-cloud-state ${googleConnected?'is-connected':''}">${googleLabel}</span>
        </div>
        <section class="study-streak-card" aria-labelledby="study-streak-title">
          <div class="study-streak-heading">
            <div class="study-streak-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></div>
            <div><div class="study-streak-title" id="study-streak-title">連續練習</div><div class="study-streak-today ${streak.practicedToday?'is-complete':''}" id="streak-today-state">${streak.practicedToday?'今天已完成練習':'今天尚未完成練習'}</div></div>
            <div class="study-streak-total"><strong><b id="streak-current-days">${streak.current}</b> 天</strong><span>累積 <b id="streak-total-days">${streak.totalDays}</b> 天</span></div>
          </div>
          <div class="streak-week" aria-label="最近七天練習狀態">${weekDots}</div>
          <div class="streak-longest">最長連續 <b id="streak-longest-days">${streak.longest}</b> 天</div>
        </section>
        <button class="home-start-card" data-nav="practice">
          <span><strong>準備好開始了嗎？</strong><small>${Views.practice.state.selectedCount} 個單字・約 ${Math.max(1,Math.ceil(Views.practice.state.selectedCount/2))} 分鐘</small><b>開始練習 →</b></span>
          <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2"><path d="M24 12c-5-5-12-5-17-3v27c5-2 12-2 17 3m0-27c5-5 12-5 17-3v27c-5-2-12-2-17 3V12z"/><path d="M12 17h7M12 23h7m10-6h7m-7 6h7"/></svg>
        </button>
        <div class="home-menu-grid">
          <button class="menu-card" data-nav="practice" data-practice-mode="quiz"><div class="menu-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/></svg></div><div class="menu-card-copy"><div class="menu-card-title">單字拼寫</div><div class="menu-card-sub">聽音拼字・加深記憶</div></div></button>
          <button class="menu-card" data-nav="practice" data-practice-mode="reading"><div class="menu-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg></div><div class="menu-card-copy"><div class="menu-card-title">文章閱讀</div><div class="menu-card-sub">閱讀理解・強化語感</div></div></button>
          <button class="menu-card" data-nav="practice" data-practice-mode="essay"><div class="menu-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8m-8 4h6"/></svg></div><div class="menu-card-copy"><div class="menu-card-title">文章撰寫</div><div class="menu-card-sub">練習表達・提升寫作</div></div></button>
          <button class="menu-card" data-nav="practice" data-practice-mode="aiask"><div class="menu-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/></svg></div><div class="menu-card-copy"><div class="menu-card-title">AI 問答</div><div class="menu-card-sub">即時解答・深入學習</div></div></button>
        </div>
        <button class="home-daily" data-nav="practice" data-practice-mode="reading" data-today="yes">
          <span><small>每日英文新知 · ${issueDate()}</small><strong>${daily?escapeHTML(daily.title):'今天讀一篇英文短文'}</strong></span>
          <span>${dailyMeta} →</span>
        </button>
        <div class="home-hero"  id="hero-card">
          <div class="hero-label"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 18h6M10 22h4"/><path d="M8 14a7 7 0 1 1 8 0c-1 1-1 2-1 2H9s0-1-1-2z"/></svg>今日例句</div>
          <div id="hero-content"><div class="hero-idle"><div>點右上角 ↻ 生成今日例句</div></div></div>
          <button class="hero-refresh-btn" id="hero-refresh" title="重新生成" aria-label="重新生成今日例句"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.5 9a9 9 0 0 1 14.9-3.4L23 10M1 14l4.6 4.4A9 9 0 0 0 20.5 15"/></svg></button>
        </div>
        <details class="sentence-log-section"><summary class="sentence-log-header"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8m-8 4h6"/></svg>每日例句記錄</summary><div id="sentence-log-content"></div></details>
      </div>`;
    container.querySelectorAll('[data-nav]').forEach(el => el.addEventListener('click', () => {
      Router.navigate(el.dataset.nav,{mode:el.dataset.practiceMode||'quiz',daily:!!el.dataset.today});
    }));
    const history=container.querySelector('.sentence-log-section');
    history.open=!!this.historyOpen;
    history.ontoggle=()=>{if(history.open)this.renderSentenceLog();};
    document.getElementById('hero-refresh')?.addEventListener('click', () => this.loadSentence(true));
    const cached = DB.getTodaySentenceAny();
    if (cached) this.displaySentence(cached);
    this.renderSentenceLog();refreshStudyStreakUI();
  },
  async loadSentence(forceNew) {
    const heroContent = document.getElementById('hero-content');
    if (!heroContent || this.sentenceBusy) return;
    // If not force, show cached and stop — user must press ↻ to generate
    if (!forceNew) {
      const cached = DB.getTodaySentenceAny();
      if (cached) { this.displaySentence(cached); }
      return;
    }
    // Check prerequisites before calling API
    if (!DB.getApiKey()) {
      heroContent.innerHTML = `<div style="font-size:13px;opacity:0.8">請先在設定頁填入 Gemini API Key</div>`;
      return;
    }
    const words = DB.getWords();
    if (!words.length) { heroContent.innerHTML = `<div style="font-size:13px;opacity:0.8">請先在資料庫新增單字</div>`; return; }
    this.sentenceBusy=true;const refresh=document.getElementById('hero-refresh');if(refresh)refresh.disabled=true;
    heroContent.innerHTML = `<div class="hero-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>正在生成例句...</span></div>`;
    try {
      const word = words[Math.floor(Math.random() * words.length)];
      const result = await Gemini.generateSentence(word);
      if (!result.en || !result.zh) throw new Error('Invalid');
      if (!document.getElementById('hero-content')) return;
      const entry = { date: todayStr(), wordEn: word.english, wordZh: word.chinese, wordPos: word.partOfSpeech, en: result.en, zh: result.zh };
      if(!heroContent.isConnected)return;
      DB.saveTodaySentence(entry); DB.saveSentenceToLog(entry);
      this.displaySentence(entry); this.renderSentenceLog();
    } catch(e) {
      if (e?.message === 'REQUEST_CANCELLED') {if(heroContent.isConnected)heroContent.textContent='已取消，可按右上角重新生成。';return;}
      if (!document.getElementById('hero-content')) return;
      let errText = '例句生成失敗，請點右上角重試';
      if (e.message === 'NO_API_KEY') errText = '請先在設定頁填入 Gemini API Key';
      else if (e.message === 'NETWORK_ERROR') errText = '網路連線失敗，請確認網路狀態後重試';
      else if (e.message === 'PARSE_ERROR') errText = 'AI 回應格式異常，請重試';
      else if (e.message) {
        const m = e.message;
        if (m.includes('quota') || m.includes('Quota') || m.includes('RESOURCE_EXHAUSTED')) errText = '⏳ API 配額已用盡，請稍後再試';
        else if (m.includes('API_KEY_INVALID') || m.includes('invalid')) errText = '🔑 API Key 無效，請重新確認';
        else if (m.includes('403') || m.includes('permission')) errText = '🔑 API Key 無權限，請確認設定';
        else if (m.includes('429')) errText = '⏳ 請求過於頻繁，請稍後再試';
        else errText = '⚠️ API 暫時無法使用，請稍後重試';
      }
      heroContent.innerHTML = `<div style="font-size:13px;opacity:0.85;line-height:1.6">${escapeHTML(errText)}<br><span style="font-size:11px;opacity:0.6">點右上角 ↻ 重試</span></div>`;
    } finally {this.sentenceBusy=false;if(refresh?.isConnected)refresh.disabled=false;}
  },
  displaySentence(entry) {
    const heroContent = document.getElementById('hero-content');
    if (!heroContent) return;
    const sourceTag = entry.source === 'csv'
      ? `<span class="hero-source-tag">📄 CSV</span>`
      : `<span class="hero-source-tag">✨ AI</span>`;
    heroContent.innerHTML = `
      <div class="hero-sentence">
        <div>${highlightEn(entry.en, entry.wordEn)}</div>
        <details class="translation"><summary>中文翻譯</summary><span class="zh-text">${highlightZh(entry.zh, entry.wordZh)}</span></details>
        <div style="margin-top:8px;display:flex;align-items:center;gap:6px">
          <span class="log-word-chip" style="margin:0">${escapeHTML(entry.wordEn)} <span style="opacity:0.6;font-size:10px">${escapeHTML(entry.wordPos||'')}</span></span>
          ${sourceTag}
        </div>
      </div>`;
  },
  renderSentenceLog(limit=5) {
    const logContent = document.getElementById('sentence-log-content');
    if (!logContent?.parentElement.open) return;
    const log = DB.getCombinedSentenceLog();
    if (!log.length) {
      logContent.innerHTML = `<div class="log-empty">尚無例句記錄<br><span style="font-size:12px">可生成 AI 例句，或在設定頁匯入 CSV 例句</span></div>`;
      return;
    }

    logContent.innerHTML = `<div class="sentence-log-scroll">${log.slice(0,limit).map(entry => `
      <div class="log-entry-card">
        <div class="log-entry-header">
          <span class="log-date">${escapeHTML(entry.date)}</span>
          <span class="log-word-chip">${escapeHTML(entry.wordEn)} <span style="opacity:0.6;font-size:10px">${escapeHTML(entry.wordPos||'')}</span></span>
          ${entry.source === 'csv' ? `<span class="log-source-csv">CSV</span>` : ''}
        </div>
        <div class="log-entry-en">${highlightEn(entry.en, entry.wordEn)}</div>
        <div class="log-entry-zh">${highlightZh(entry.zh, entry.wordZh)}</div>
      </div>`).join('')}</div>`;
    if(log.length>limit){
      const more=document.createElement('button');more.className='db-load-more';
      more.textContent='顯示更多例句（'+limit+' / '+log.length+'）';
      more.onclick=()=>this.renderSentenceLog(limit+10);logContent.append(more);
    }
  }
};


// ===========================
// PRACTICE MODE SELECTOR — shared by quiz / essay / AI ask
// ===========================
function renderPracticeModeSelector(currentMode = 'quiz') {
  const isQuiz = currentMode === 'quiz';
  const isEssay = currentMode === 'essay';
  const isReading = currentMode === 'reading';
  const isAiAsk = currentMode === 'aiask';
  return `
    <div class="practice-mode-bar">
      <select class="practice-mode-select" id="practice-mode-select" aria-label="選擇練習模式">
        <option value="quiz" ${isQuiz ? 'selected' : ''}>📝 單字拼寫</option>
        <option value="essay" ${isEssay ? 'selected' : ''}>✍️ 文章撰寫</option>
        <option value="reading" ${isReading ? 'selected' : ''}>📖 文章閱讀</option>
        <option value="aiask" ${isAiAsk ? 'selected' : ''}>💬 AI 詢問</option>
      </select>
    </div>`;
}

function bindPracticeModeSelector(container, currentMode = 'quiz') {
  decorateControls(container);
  const selector = container.querySelector('#practice-mode-select');
  if (!selector) return;
  selector.addEventListener('change', (e) => {
    container.querySelector('.daily-reader')?.dispose?.();
    const mode = e.target.value; Requests.cancel();
    if (mode === currentMode) return;
    Router.essayActive = false;
    Router.quizActive = false;
    if (mode === 'essay') Views.essay.render(container);
    else if (mode === 'reading') Views.readingQuiz.render(container);
    else if (mode === 'aiask') Views.aiAsk.render(container);
    else Views.practice.render(container);
  });
}

// ===========================
// PRACTICE VIEW
// ===========================
Views.practice = {
  state: { selectedCount: [5,10,15,20,25,30].includes(Number(AppStorage.getItem('practiceCount')))?Number(AppStorage.getItem('practiceCount')):10, selectedMode: AppStorage.getItem('practiceOrder')==='newest'?'newest':'all', phase: 'setup', words: [], currentIdx: 0, wrongWords: [], showAnswer: false, waitingRetype: false },
  _pendingWrongIds: new Set(),
  _ttsTimer: null,
  _retryTimer: null,
  _answerTimer: null,
  _resultTimer: null,
  _sessionSaveTimer: null,
  _pendingSessionSave: null,
  _canQueueAdvance: false,
  _queuedAdvance: false,
  _questionToken: 0,

  _clearTimer(name) {
    if (this[name] === null) return;
    clearTimeout(this[name]);
    this[name] = null;
  },

  _clearQuestionTimers() {
    this._clearTimer('_ttsTimer');
    this._clearTimer('_retryTimer');
    this._clearTimer('_answerTimer');
    this._clearTimer('_resultTimer');
    TTS.cancelPending();
  },

  _detachGhostHandlers(ghost) {
    if (!ghost) return;
    [
      ['beforeinput', '_beforeInputH'],
      ['input', '_inputH'],
      ['keydown', '_keydownH'],
      ['compositionstart', '_compositionStartH'],
      ['compositionend', '_compositionEndH']
    ].forEach(([type, key]) => {
      if (ghost[key]) ghost.removeEventListener(type, ghost[key]);
      ghost[key] = null;
    });
    if (this._enterNextH) {
      ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
    }
  },

  _focusGhost() {
    const ghost = this._ghost;
    if (!ghost?.isConnected || document.activeElement === ghost) return;
    try { ghost.focus({ preventScroll: true }); }
    catch { ghost.focus(); }
  },

  _recordWrong(word) {
    if (word?.id !== undefined && word?.id !== null) this._pendingWrongIds.add(String(word.id));
  },

  _flushWrongCounts() {
    if (!this._pendingWrongIds.size) return;
    DB.incrementWrongCounts([...this._pendingWrongIds]);
    this._pendingWrongIds.clear();
  },

  _persistPendingSession() {
    if (this._sessionSaveTimer !== null) {
      clearTimeout(this._sessionSaveTimer);
      this._sessionSaveTimer = null;
    }
    const save = this._pendingSessionSave;
    this._pendingSessionSave = null;
    if (save) save();
  },

  cleanupQuiz() {
    const ghost = this._ghost || document.getElementById('quiz-ghost-input');
    const hadActiveQuiz = !!ghost || this.state.phase === 'quiz';
    this._questionToken++;
    this._persistPendingSession();
    this._clearQuestionTimers();
    this._flushWrongCounts();
    this._detachGhostHandlers(ghost);
    if (ghost) {
      ghost.style.pointerEvents = 'none';
      ghost.blur();
      ghost.remove();
    }
    this._ghost = null;
    this._canQueueAdvance = false;
    this._queuedAdvance = false;
    if (hadActiveQuiz) TTS.stop();
    Router.quizActive = false;
    resumeAppUpdateWhenSafe();
  },

  render(container) {
    this.cleanupQuiz();
    this.state.phase = 'setup';
    this.renderSetup(container);
    setTimeout(resumeAppUpdateWhenSafe, 0);
  },
  renderSetup(container) {
    Router.quizActive = false;
    const totalWords = DB.wordCount();
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('quiz')}
      <div class="practice-setup">
        ${totalWords === 0 ? `<div class="no-api-warning"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>資料庫尚無單字，請先新增單字</div>` : ''}
        <div class="option-group">
          <div class="option-label">練習題數</div>
          <div class="option-chips">${[5,10,15,20,25,30].map(n=>`<button class="chip ${n===this.state.selectedCount?'selected':''}" data-count="${n}">${n}</button>`).join('')}</div>
          <div class="num-words-info">資料庫共 ${totalWords} 個單字</div>
        </div>
        <div class="option-group">
          <div class="option-label">出題順序</div>
          <div class="option-radio-group">
            <div class="radio-option ${this.state.selectedMode==='newest'?'selected':''}" data-mode="newest"><div class="radio-circle"></div><div><div class="radio-text">從最新加入開始</div><div class="radio-sub">依最近加入的單字優先出題</div></div></div>
            <div class="radio-option ${this.state.selectedMode==='all'?'selected':''}" data-mode="all"><div class="radio-circle"></div><div><div class="radio-text">全部隨機</div><div class="radio-sub">從題庫所有單字中隨機出題</div></div></div>
          </div>
        </div>
        <div class="option-group">
          <div class="option-label">唸單字延遲</div>
          <div class="option-chips">
            ${[0,300,600,1000,2000].map(ms => {
              const label = ms === 0 ? '立即' : ms < 1000 ? ms+'ms' : (ms/1000)+'s';
              const saved = DB.getTtsDelay();
              return `<button class="chip ${ms === saved ? 'selected' : ''}" data-tts-delay="${ms}">${label}</button>`;
            }).join('')}
          </div>
          <div class="num-words-info">進入單字練習後，系統唸出單字前的等待時間</div>
        </div>
        <button class="btn-primary" id="start-btn" ${totalWords===0?'disabled':''}>開始練習</button>
      </div>
    `;
    const state = this.state;
    container.querySelectorAll('[data-count]').forEach(btn => btn.addEventListener('click', () => {
      container.querySelectorAll('[data-count]').forEach(b=>b.classList.remove('selected')); btn.classList.add('selected'); state.selectedCount = parseInt(btn.dataset.count); AppStorage.setItem('practiceCount',String(state.selectedCount));
    }));
    container.querySelectorAll('[data-mode]').forEach(opt => opt.addEventListener('click', () => {
      container.querySelectorAll('[data-mode]').forEach(o=>o.classList.remove('selected')); opt.classList.add('selected'); state.selectedMode = opt.dataset.mode; AppStorage.setItem('practiceOrder',state.selectedMode);
    }));
    bindPracticeModeSelector(container, 'quiz');
    container.querySelectorAll('[data-tts-delay]').forEach(btn => {
      btn.addEventListener('click', () => {
        container.querySelectorAll('[data-tts-delay]').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
        DB.saveTtsDelay(parseInt(btn.dataset.ttsDelay));
      });
    });

    document.getElementById('start-btn').addEventListener('click', () => {
      void Sound.unlock(); // Prime AudioContext on user gesture before quiz starts
      const selected = selectWords(state.selectedCount, state.selectedMode, DB.getBoostedWords());
      if (!selected.length) { showToast('沒有可練習的單字'); return; }
      this.startWords(container,selected);
    });
  },
  startWords(container,selected){
    const state=this.state;
    state.words=selected;state.currentIdx=0;state.wrongWords=[];state.phase='quiz';
    state.showAnswer=false;state.waitingRetype=false;
    this._pendingWrongIds.clear();
    Router.quizActive=true;this.initQuizShell(container);
    document.getElementById('view-container').scrollTop=0;
    window.speechSynthesis?.getVoices();
    this.renderQuiz(container);
  },
  initQuizShell(container) {
    container.innerHTML = `
      <div class="progress-bar-wrap" id="quiz-progress-wrap">
        <div class="progress-label"><span id="progress-text">進度 1 / ${this.state.words.length}</span><span id="progress-pct">0%</span></div>
        <div class="progress-bar"><div class="progress-fill" id="progress-fill" style="transform:scaleX(0)"></div></div>
      </div>
      <div class="quiz-area">
        <div class="quiz-word-info" id="quiz-word-info"></div>
        <div class="letter-input-wrap" id="letter-wrap"></div>
      </div>
      <div class="quiz-actions" id="quiz-actions"></div>
    `;
    this._setupGhostInput();
  },
  _setupGhostInput() {
    let ghost = document.getElementById('quiz-ghost-input');
    if (!ghost) {
      ghost = document.createElement('input');
      ghost.id = 'quiz-ghost-input';
      // Keep a real input focused for the iOS keyboard, but make it visually inert.
      // type="text" avoids native search-field decoration work while typing.
      ghost.type = 'text';
      ghost.style.cssText = `position:fixed;left:50%;bottom:1px;width:1px;height:1px;opacity:0.01;border:0;padding:0;margin:0;outline:none;background:transparent;color:transparent;caret-color:transparent;font-size:16px;line-height:1;z-index:1;pointer-events:none;clip-path:inset(50%);transform:translateZ(0);-webkit-appearance:none;appearance:none;`;
      ghost.setAttribute('autocapitalize','none');
      ghost.setAttribute('autocorrect','off');
      ghost.setAttribute('autocomplete','off');
      ghost.setAttribute('spellcheck','false');
      ghost.setAttribute('inputmode','text');
      ghost.setAttribute('lang','en');
      ghost.setAttribute('enterkeyhint','done');
      ghost.setAttribute('name', 'quiz-' + Date.now()); // unique name prevents browser autocomplete
      document.getElementById('app').appendChild(ghost);
    }
    ghost.readOnly = false;
    this._ghost = ghost; return ghost;
  },
  renderQuiz(container) {
    this._clearQuestionTimers();
    const questionToken = ++this._questionToken;
    const state = this.state; const word = state.words[state.currentIdx];
    const total = state.words.length; const current = state.currentIdx + 1;
    const progress = Math.round((state.currentIdx / total) * 100);
    state.showAnswer = false; state.waitingRetype = false;
    const progressText = document.getElementById('progress-text');
    const progressPct = document.getElementById('progress-pct');
    const progressFill = document.getElementById('progress-fill');
    if (progressText) progressText.textContent = `進度 ${current} / ${total}`;
    if (progressPct) progressPct.textContent = `${progress}%`;
    if (progressFill) progressFill.style.transform = `scaleX(${progress / 100})`;
    const wordInfo = document.getElementById('quiz-word-info');
    if (wordInfo) {
      const ttsOn = TTS.enabled;
      wordInfo.innerHTML = `
        <div class="quiz-chinese">${escapeHTML(word.chinese)}</div>
        <div class="quiz-phonetic-row">
          <span class="quiz-pos">${escapeHTML(word.partOfSpeech)}</span>
          ${word.phonetic ? `<span class="quiz-phonetic">/${ipa(word.phonetic)}/</span>` : ''}
          <button class="tts-inline-btn ${ttsOn?'':'tts-off'}" id="tts-replay-btn" title="${ttsOn?'再聽一次':'發音已關閉'}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/>${ttsOn?`<path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`:`<line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>`}</svg>
          </button>
        </div>
        <div class="quiz-hint">${word.english.replace(/[^a-zA-Z]/g,'').length} 個字母</div>
      `;
      document.getElementById('tts-replay-btn')?.addEventListener('click', () => {
        this._clearTimer('_ttsTimer');
        TTS.cancelPending();
        if (TTS.enabled) {
          TTS.speakWhenReady(word.english, 0.75);
        } else {
          TTS.enabled = true;
          this.renderQuiz(container); // re-render to update icon state
        }
      });
    }
    const actionsEl = document.getElementById('quiz-actions');
    if (actionsEl) actionsEl.innerHTML = `<button class="btn-secondary" id="show-answer-btn">顯示答案</button>`;
    this.buildLetterBoxes(word, container);
    document.getElementById('show-answer-btn')?.addEventListener('click', () => this.showAnswer(word, container));
    // Track the timer so an old question can never begin speaking during a new one.
    // The first valid keystroke also cancels a delayed cue; the replay button remains available.
    const ttsDelay = DB.getTtsDelay();
    this._ttsTimer = setTimeout(() => {
      this._ttsTimer = null;
      if (questionToken !== this._questionToken || state.words[state.currentIdx] !== word) return;
      TTS.speakWhenReady(word.english, 0.82);
    }, ttsDelay);
  },
  buildLetterBoxes(word, container) {
    const wrap = document.getElementById('letter-wrap');
    const ghost = this._ghost;
    if (!wrap || !ghost) return;

    const wordParts = word.english.split(' ');
    const totalLetters = word.english.replace(/[^a-zA-Z]/g, '').length;
    const GAP = 4;
    const PADDING = 48;
    const maxWidth = (window.innerWidth || 390) - PADDING;
    const longestPartLetters = Math.max(...wordParts.map(part => part.replace(/[^a-zA-Z]/g, '').length || 1));
    const maxBoxSize = Math.floor((maxWidth - GAP * (longestPartLetters - 1)) / longestPartLetters);
    const boxSize = Math.max(20, Math.min(38, maxBoxSize));
    const fontSize = Math.round(boxSize * 0.52);
    const allBoxDivs = [];
    const fragment = document.createDocumentFragment();

    wordParts.forEach((part, wordIndex) => {
      if (wordIndex > 0) {
        const separator = document.createElement('div');
        separator.className = 'word-separator';
        separator.textContent = ' ';
        fragment.appendChild(separator);
      }
      const group = document.createElement('div');
      group.className = 'word-group';
      [...part].forEach(ch => {
        const box = document.createElement('div');
        if (/[a-zA-Z]/.test(ch)) {
          box.className = 'letter-box-vis';
          box.style.width = `${boxSize}px`;
          box.style.height = `${boxSize + 6}px`;
          box.style.fontSize = `${fontSize}px`;
          allBoxDivs.push(box);
        } else {
          box.className = 'letter-box-sep';
          box.textContent = ch;
          box.style.fontSize = `${Math.round(fontSize * 1.1)}px`;
          box.style.lineHeight = `${boxSize + 6}px`;
        }
        group.appendChild(box);
      });
      fragment.appendChild(group);
    });
    wrap.replaceChildren(fragment);

    // Remove handlers from the previous question/retry before binding the new ones.
    this._detachGhostHandlers(ghost);
    this._canQueueAdvance = false;
    this._queuedAdvance = false;

    let userInput = '';
    let renderedInput = null;
    let evaluating = false;
    let composing = false;
    const maxLen = totalLetters;
    const correctStr = this._norm(word.english);
    const prevCls = new Array(allBoxDivs.length).fill(null);
    const prevTxt = new Array(allBoxDivs.length).fill(null);

    ghost.value = '';
    ghost.maxLength = maxLen;

    const writeBox = (index, state, text) => {
      if (index < 0 || index >= allBoxDivs.length) return;
      const box = allBoxDivs[index];
      const className = state ? `letter-box-vis ${state}` : 'letter-box-vis';
      if (prevTxt[index] !== text) {
        box.textContent = text;
        prevTxt[index] = text;
      }
      if (prevCls[index] !== className) {
        box.className = className;
        prevCls[index] = className;
      }
    };

    const paintIndex = (index, value) => {
      if (index < value.length) writeBox(index, 'filled', value[index]);
      else if (index === value.length && index < allBoxDivs.length) writeBox(index, 'cursor cursor-active', '');
      else writeBox(index, '', '');
    };

    const updateDefaultVisual = () => {
      const next = userInput;
      const previous = renderedInput;
      if (previous === null) {
        for (let i = 0; i < allBoxDivs.length; i++) paintIndex(i, next);
      } else if (next.length === previous.length + 1 && next.startsWith(previous)) {
        // Common typing path: update only the old cursor/typed character and new cursor.
        paintIndex(previous.length, next);
        paintIndex(next.length, next);
      } else if (previous.length === next.length + 1 && previous.startsWith(next)) {
        // Common backspace path: update only the removed character/new cursor and old cursor.
        paintIndex(next.length, next);
        paintIndex(previous.length, next);
      } else {
        let firstChanged = 0;
        const commonLength = Math.min(previous.length, next.length);
        while (firstChanged < commonLength && previous[firstChanged] === next[firstChanged]) firstChanged++;
        const lastChanged = Math.min(allBoxDivs.length - 1, Math.max(previous.length, next.length));
        for (let i = firstChanged; i <= lastChanged; i++) paintIndex(i, next);
      }
      renderedInput = next;
    };

    const updateVisual = (state = 'default') => {
      if (state === 'correct') {
        for (let i = 0; i < allBoxDivs.length; i++) writeBox(i, 'correct', correctStr[i] || '');
        renderedInput = userInput;
        return;
      }
      if (state === 'wrong') {
        for (let i = 0; i < allBoxDivs.length; i++) writeBox(i, 'wrong', userInput[i] || '');
        renderedInput = userInput;
        return;
      }
      updateDefaultVisual();
    };

    const sanitizeInput = value => String(value || '').replace(/[^a-zA-Z]/g, '').slice(0, maxLen);
    const normalizeInput = value => sanitizeInput(value).toLowerCase();

    const evaluate = () => {
      if (userInput.length < maxLen || evaluating) return;
      evaluating = true;
      const snapshot = userInput;
      if (this.state.showAnswer) return;
      this._canQueueAdvance = snapshot === correctStr;
      // Run answer evaluation inside the native input event. This preserves the
      // iOS user-activation token so AudioContext.resume() and the cue can start
      // immediately after the final character, without adding input latency.
      if (!this.state.waitingRetype) {
        this._checkAnswer(word, snapshot, allBoxDivs, container, updateVisual, correctStr, maxLen);
      } else {
        this._checkRetype(word, snapshot, allBoxDivs, container, updateVisual, correctStr);
      }
    };

    const applyNativeValue = event => {
      if (this.state.showAnswer || evaluating) return;
      const raw = ghost.value;
      const sanitized = sanitizeInput(raw);
      const next = normalizeInput(sanitized);
      const isComposing = composing || !!event?.isComposing;

      // Preserve the keyboard's native casing. Write back only when characters were
      // actually removed, so auto-capitalisation cannot force an iOS text resync.
      if (!isComposing && raw !== sanitized) {
        ghost.value = sanitized;
        try { ghost.setSelectionRange(sanitized.length, sanitized.length); } catch {}
      }

      const isFirstValidInput = userInput.length === 0 && next.length > 0;
      if (next !== userInput) {
        userInput = next;
        updateDefaultVisual();
      }
      if (isFirstValidInput) {
        this._clearTimer('_ttsTimer');
        TTS.cancelPending();
      }
      if (isComposing) return;
      evaluate();
    };

    // Do not prevent normal insert/delete operations. Let WebKit update the real input
    // natively, then mirror its value to the visual boxes in the input event.
    ghost._beforeInputH = event => {
      if (this.state.showAnswer || evaluating) event.preventDefault();
    };
    ghost._inputH = event => applyNativeValue(event);
    ghost._compositionStartH = () => { composing = true; };
    ghost._compositionEndH = event => { composing = false; applyNativeValue(event); };
    ghost._keydownH = event => {
      if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
      if (userInput.length < maxLen) {
        event.preventDefault();
      } else if (evaluating && this._canQueueAdvance) {
        event.preventDefault();
        this._queuedAdvance = true;
      }
    };

    ghost.addEventListener('beforeinput', ghost._beforeInputH, { passive: false });
    ghost.addEventListener('input', ghost._inputH, { passive: true });
    ghost.addEventListener('compositionstart', ghost._compositionStartH, { passive: true });
    ghost.addEventListener('compositionend', ghost._compositionEndH, { passive: true });
    ghost.addEventListener('keydown', ghost._keydownH);

    ghost.style.pointerEvents = 'auto';
    wrap.style.cursor = 'text';
    wrap.onclick = event => {
      event.stopPropagation();
      this._focusGhost();
    };
    const quizArea = document.querySelector('.quiz-area');
    if (quizArea) quizArea.onclick = () => this._focusGhost();

    void Sound.unlock();
    this._focusGhost();
    updateDefaultVisual();
  },
  // Canonical answer normaliser — strips everything except a-z, lowercases
  _norm(s) { return (s || '').replace(/[^a-zA-Z]/g, '').toLowerCase(); },

  _checkAnswer(word, typed, allBoxDivs, container, updateVisual, correctStr, maxLen) {
    // Always recompute from the word itself — guards against any stale closure value
    const canonical = this._norm(word.english);
    const isCorrect = this._norm(typed) === canonical;
    const questionToken = this._questionToken;
    const isCurrentQuestion = () => questionToken === this._questionToken && this.state.words[this.state.currentIdx] === word;

    if (isCorrect) {
      // Start audio within the native input event, then move full-word colouring to
      // the next frame so the final typed letter is never delayed.
      void Sound.playCorrect();
      requestAnimationFrame(() => {
        if (!isCurrentQuestion()) return;
        updateVisual('correct');
        requestAnimationFrame(() => {
          if (isCurrentQuestion()) this.showNextBtn(word, container);
        });
      });
    } else {
      void Sound.playWrong();
      requestAnimationFrame(() => { if (isCurrentQuestion()) updateVisual('wrong'); });
      if (!this.state.wrongWords.find(w => w.id === word.id)) {
        this.state.wrongWords.push(word);
        this._recordWrong(word);
      }
      this._clearTimer('_retryTimer');
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        if (!isCurrentQuestion()) return;
        this.buildLetterBoxes(word, container);
        if (!document.getElementById('show-answer-btn')) {
          const actionsEl = document.getElementById('quiz-actions');
          if (actionsEl) { const btn = document.createElement('button'); btn.className='btn-secondary'; btn.id='show-answer-btn'; btn.textContent='顯示答案'; btn.addEventListener('click',()=>this.showAnswer(word,container)); actionsEl.prepend(btn); }
        }
      }, 800);
    }
  },
  _checkRetype(word, typed, allBoxDivs, container, updateVisual, correctStr) {
    const isCorrect = this._norm(typed) === this._norm(word.english);
    const questionToken = this._questionToken;
    const isCurrentQuestion = () => questionToken === this._questionToken && this.state.words[this.state.currentIdx] === word;
    if (isCorrect) {
      void Sound.playCorrect();
      this.state.waitingRetype = false;
      requestAnimationFrame(() => {
        if (!isCurrentQuestion()) return;
        updateVisual('correct');
        requestAnimationFrame(() => {
          if (isCurrentQuestion()) this.showNextBtn(word, container);
        });
      });
    } else {
      void Sound.playWrong();
      requestAnimationFrame(() => { if (isCurrentQuestion()) updateVisual('wrong'); });
      this._clearTimer('_retryTimer');
      this._retryTimer = setTimeout(() => {
        this._retryTimer = null;
        if (isCurrentQuestion()) this.buildLetterBoxes(word, container);
      }, 800);
    }
  },
  showAnswer(word, container) {
    this._clearQuestionTimers();
    // Invalidate any answer-colouring rAF queued by the final input event.
    const questionToken = ++this._questionToken;
    const state = this.state; state.showAnswer = true;
    // Count as wrong silently
    if (!state.wrongWords.find(w => w.id === word.id)) {
      state.wrongWords.push(word);
      this._recordWrong(word);
    }
    const correctStr = this._norm(word.english);
    const actionsEl  = document.getElementById('quiz-actions');
    const boxes      = document.querySelectorAll('.letter-box-vis');
    // Flash correct letters in red
    boxes.forEach((box,i) => { box.className='letter-box-vis wrong'; box.textContent=correctStr[i]||''; });
    if (!actionsEl) return;
    actionsEl.innerHTML = `<div class="answer-reveal answer-reveal-wrong"><div class="revealed-word revealed-word-wrong">${escapeHTML(word.english.toLowerCase())}</div><div class="reveal-hint">請重新輸入一次正確拼字</div></div>`;
    state.waitingRetype = true;
    // Keep input locked until rebuilding finishes. This removes the old 80 ms
    // window where fast retyping was accepted and then silently erased.
    this._answerTimer = setTimeout(() => {
      this._answerTimer = null;
      if (questionToken !== this._questionToken || state.words[state.currentIdx] !== word) return;
      state.showAnswer = false;
      this.buildLetterBoxes(word, container);
    }, 80);
  },
  showNextBtn(word, container) {
    const actionsEl = document.getElementById('quiz-actions');
    if (!actionsEl || this.state.words[this.state.currentIdx] !== word) return;
    if (this._ghost && this._enterNextH) {
      this._ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
    }
    const isLast = this.state.currentIdx + 1 >= this.state.words.length;
    actionsEl.innerHTML = `<div class="correct-answer-row">${escapeHTML(word.english.toLowerCase())}</div><button class="btn-primary" id="next-btn">${isLast ? '查看結果 →' : '下一題 → (Enter)'}</button>`;
    let advanced = false;
    const doNext = () => {
      if (advanced) return;
      advanced = true;
      this._clearQuestionTimers();
      if (this._ghost && this._enterNextH) this._ghost.removeEventListener('keydown', this._enterNextH);
      this._enterNextH = null;
      this.state.currentIdx++;
      if (this.state.currentIdx >= this.state.words.length) {
        Router.quizActive = false;
        const ghost = document.getElementById('quiz-ghost-input');
        this._detachGhostHandlers(ghost);
        if (ghost) { ghost.style.pointerEvents='none'; ghost.blur(); ghost.remove(); }
        this._ghost = null;
        this.renderResult(container);
      } else {
        this.renderQuiz(container);
      }
    };
    const advanceWasQueued = this._queuedAdvance;
    this._queuedAdvance = false;
    this._canQueueAdvance = false;
    if (advanceWasQueued) {
      doNext();
      return;
    }
    document.getElementById('next-btn')?.addEventListener('click', doNext);
    this._enterNextH = (e) => { if (e.key==='Enter') { e.preventDefault(); doNext(); } };
    if (this._ghost) {
      this._ghost.addEventListener('keydown', this._enterNextH);
      this._focusGhost();
    }
  },
  renderResult(container) {
    const state = this.state; const total = state.words.length; const wrongCount = state.wrongWords.length;
    const correctCount = total - wrongCount; const pct = total > 0 ? Math.round((correctCount/total)*100) : 0;
    state.phase = 'result';
    DB.finishSpelling(state.words,state.wrongWords,this._pendingWrongIds);
    this._pendingWrongIds.clear();
    const sessionDetails = state.wrongWords.map(w=>({english:w.english,partOfSpeech:w.partOfSpeech,chinese:w.chinese}));
    this._resultTimer = setTimeout(() => {
      this._resultTimer = null;
      void Sound.playResult(pct);
    }, 150);
    container.innerHTML = `
      <div class="result-view">
        <div class="result-score">
          <div class="result-circle"><div class="result-percent">${pct}%</div><div class="result-label">正確率</div></div>
          <div class="result-stats"><span class="stat-correct">✓ 正確 ${correctCount}</span><span style="color:var(--border)">|</span><span class="stat-wrong">✗ 錯誤 ${wrongCount}</span><span style="color:var(--border)">|</span><span>共 ${total} 題</span></div>
        </div>
        ${wrongCount > 0 ? `<div class="wrong-list-title">需要加強的單字（${wrongCount}個）</div>` : ''}
        ${wrongCount === 0 ? `<div style="text-align:center;padding:24px;color:var(--text-muted);font-weight:700">🎉 全部答對！太棒了！</div>`
          : state.wrongWords.map(w=>`
            <div class="wrong-word-card" data-id="${w.id}">
              <div class="wrong-word-en">${escapeHTML(w.english.toLowerCase())}</div>
              <div class="wrong-word-meta"><span class="wrong-word-pos">${escapeHTML(w.partOfSpeech)}</span><span class="wrong-word-zh">${escapeHTML(w.chinese)}</span></div>
              <button class="boost-btn ${DB.isBoosted(w.id)?'boosted':''}" data-boost="${w.id}">${DB.isBoosted(w.id)?'✓ 已加強練習':'⚡ 加入加強練習'}</button>
            </div>`).join('')}
        <div style="height:16px"></div>
        <button class="btn-primary" id="back-home-btn">回到主頁</button>
        <div style="height:8px"></div>
        <button class="btn-secondary" id="retry-btn">重新練習</button>
      </div>
    `;
    this._pendingSessionSave = () => DB.addPracticeSession(todayStr(), total, sessionDetails);
    this._sessionSaveTimer = setTimeout(() => this._persistPendingSession(), 0);
    container.querySelectorAll('[data-boost]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.boost; const isBoosted = DB.toggleBoost(id);
      btn.textContent = isBoosted?'✓ 已加強練習':'⚡ 加入加強練習'; btn.classList.toggle('boosted', isBoosted);
      showToast(isBoosted?'已加入加強練習清單':'已移除加強練習');
    }));
    document.getElementById('back-home-btn').addEventListener('click', () => Router.navigate('home'));
    document.getElementById('retry-btn').addEventListener('click', () => {
      this.cleanupQuiz();
      state.phase='setup';
      this.renderSetup(container);
    });
  }
};


// ===========================
// READING QUIZ VIEW
// ===========================
function readingDeps(){
  return {DB,AppStorage,Gemini,escapeHTML,cancel:()=>Requests.cancel(),speak:text=>TTS.speakWhenReady(text,0.82),
    refreshQuiz:()=>{const start=document.getElementById('reading-start-btn');if(start){start.disabled=!DB.getApiKey()||DB.wordCount()<5;const info=document.getElementById('reading-required');if(info){info.hidden=DB.wordCount()>=5;info.textContent='資料庫至少需要 5 個單字，目前只有 '+DB.wordCount()+' 個';}}},
    practice:pool=>{
      void Sound.unlock();
      if(Router.currentView!=='practice')Router.navigate('practice');
      Views.practice.startWords(document.getElementById('practice-view'),sampleWords(pool,pool.length,[]));
    }
  };
}
Views.readingQuiz = {
  state: { phase: 'setup', words: [], article: '', articleZh: '', questions: [], answers: {}, submitted: false, score: 0, correct: 0, translationLoading: false },

  _blankState() {
    return { phase: 'setup', words: [], article: '', articleZh: '', questions: [], answers: {}, submitted: false, score: 0, correct: 0, translationLoading: false };
  },

  render(container,daily=false) {
    this.state = this._blankState();
    this.renderSetup(container,daily);
  },

  renderSetup(container,daily=false) {
    Router.quizActive = false;
    const totalWords = DB.wordCount();
    const hasKey = !!DB.getApiKey();
    const canStart = totalWords >= 5 && hasKey;
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習</h1></div>
      ${renderPracticeModeSelector('reading')}
      <section class="daily-reader"></section>
      <div class="reading-setup-card">
        <div class="reading-setup-icon">📖</div>
        <div class="reading-setup-title">文章閱讀測驗</div>
        <div class="reading-setup-desc">
          系統會從目前資料庫隨機挑選 5 個單字，使用你在設定頁選擇的 AI 模型生成 200 字以內的小文章，並針對 5 個單字各出 1 題同義字選擇題。
        </div>
        <div class="reading-rule-grid">
          <div><strong>5</strong><span>個單字</span></div>
          <div><strong>5</strong><span>題測驗</span></div>
          <div><strong>20</strong><span>分 / 題</span></div>
          <div><strong>100</strong><span>滿分</span></div>
        </div>
        ${!hasKey ? `<div class="no-api-warning" style="margin-top:12px">請先在設定頁填入 Gemini API Key</div>` : ''}
        ${totalWords < 5 ? `<div class="no-api-warning" id="reading-required" style="margin-top:12px">資料庫至少需要 5 個單字，目前只有 ${totalWords} 個</div>` : ''}
        <button class="btn-primary" id="reading-start-btn" ${canStart ? '' : 'disabled'}>生成文章並開始測驗</button>
      </div>
      <div id="reading-generate-status"></div>
    `;
    attachDaily(container.querySelector('.daily-reader'),readingDeps(),daily?'today':'');
    bindPracticeModeSelector(container, 'reading');
    document.getElementById('reading-start-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('reading-start-btn');
      const status = document.getElementById('reading-generate-status');
      const selected = selectWords(5, 'all', DB.getBoostedWords());
      if (selected.length < 5) { showToast('資料庫至少需要 5 個單字'); return; }
      btn.disabled = true;
      if (status) status.innerHTML = `<div class="reading-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在生成閱讀文章與同義字測驗...</span></div>`;
      try {
        const result = await Gemini.generateReadingQuiz(selected);
        this.state = { ...this._blankState(), phase: 'quiz', words: selected, article: result.article, questions: result.questions, answers: {}, submitted: false, score: 0, correct: 0 };
        Router.quizActive = true;
        this.renderQuiz(container);
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') {if(btn?.isConnected)btn.disabled=false;return;}
        let msg = '文章閱讀測驗生成失敗，請稍後重試';
        if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
        else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
        else if (String(err.message || '').includes('quota') || String(err.message || '').includes('429')) msg = 'API 配額或請求頻率限制，請稍後再試';
        else if (String(err.message || '').includes('API') || String(err.message || '').includes('permission')) msg = 'API Key 或模型權限異常，請到設定頁確認';
        if (status) status.innerHTML = `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`;
        btn.disabled = false;
      }
    });
  },

  renderQuiz(container) {
    const state = this.state;
    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">文章閱讀測驗</h1></div>
      ${renderPracticeModeSelector('reading')}
      <div class="reading-quiz-shell">
        <div class="reading-article-card" id="reading-article-top">
          <div class="reading-section-title-row">
            <div class="reading-section-title">AI 生成文章</div>
            <button class="reading-article-zh-btn" id="reading-article-zh-btn" aria-expanded="false">顯示中文</button>
          </div>
          <div class="reading-hint">綠色粗體底線單字可點擊，會跳到下方對應題目。中文翻譯可展開在文章下方，方便上下對照。</div>
          <div class="reading-article" id="reading-article">${this._buildArticleHtml(state.article, state.words)}</div>
          <div class="reading-article-zh-panel" id="reading-article-zh-panel" hidden>
            <div class="reading-article-zh-panel-head">
              <span>中文翻譯</span>
              <span>可與上方英文文章對照閱讀</span>
            </div>
            <div class="reading-article reading-article-zh" id="reading-article-zh-content"></div>
          </div>
        </div>
        <div class="reading-questions-card">
          <div class="reading-section-title">同義字選擇題</div>
          <div class="reading-score-note">每題 20 分，共 100 分。請選出與題目單字最接近的英文同義字。</div>
          <div class="reading-question-list">
            ${state.questions.map((q, i) => this._questionHtml(q, i)).join('')}
          </div>
          <div class="reading-submit-row">
            <button class="btn-primary" id="reading-submit-btn" disabled>提交答案</button>
            <button class="btn-secondary" id="reading-regenerate-btn">重新生成</button>
          </div>
          <div id="reading-result-area"></div>
        </div>
      </div>
      <div style="height:20px"></div>
    `;
    bindPracticeModeSelector(container, 'reading');
    this._bindQuizEvents(container);
    setTimeout(() => window.updateScrollFabs?.(), 0);
  },

  _buildArticleHtml(article, words, options = {}) {
    const interactive = options.interactive !== false;
    const idPrefix = options.idPrefix || 'reading-word';
    let html = nl2br(article || '');
    (words || []).forEach((w, i) => {
      const safeWord = escapeHTML(w.english || w.word || '');
      if (!safeWord) return;
      const pattern = new RegExp(`\\b(${escapeRegex(safeWord)})\\b`, 'gi');
      let firstMatch = true;
      html = html.replace(pattern, (match) => {
        if (interactive) {
          const idAttr = firstMatch ? ` id="${idPrefix}-${i}"` : '';
          firstMatch = false;
          return `<button class="reading-word-token"${idAttr} data-q="${i}"><strong><u>${match}</u></strong></button>`;
        }
        return `<span class="reading-word-token reading-word-token-static"><strong><u>${match}</u></strong></span>`;
      });
    });
    return html;
  },

  _buildArticleZhHtml(text, words) {
    let html = nl2br(text || '');
    const tokens = [];
    (words || []).forEach(w => {
      String(w.chinese || '')
        .split(/[、，,；;／/\s]+/)
        .map(t => t.replace(/[（(）)【】「」『』“”"'<>]/g, '').trim())
        .filter(t => t.length >= 2)
        .forEach(t => tokens.push(t));
    });
    const unique = [...new Set(tokens)].sort((a, b) => b.length - a.length);
    unique.forEach(token => {
      const safeToken = escapeHTML(token);
      if (!safeToken) return;
      html = html.replace(new RegExp(`(${escapeRegex(safeToken)})`, 'g'), '<span class="reading-zh-token"><strong><u>$1</u></strong></span>');
    });
    return html;
  },

  _questionHtml(q, i) {
    const selected = this.state.answers[i];
    const submitted = this.state.submitted;
    const isCorrect = submitted && selected && selected.toLowerCase() === String(q.correctSynonym || '').toLowerCase();
    return `<div class="reading-question-card ${submitted ? (isCorrect ? 'correct' : 'wrong') : ''}" id="reading-question-${i}">
      <div class="reading-question-head">
        <div>
          <div class="reading-q-num">Q${i + 1}｜20 分</div>
          <div class="reading-q-word">${escapeHTML(q.word || '')}<span>${escapeHTML(q.partOfSpeech || '')}</span></div>
          <button class="reading-meaning-btn" data-q="${i}">顯示中文意思</button>
        </div>
        <div class="reading-question-actions">
          <button class="reading-return-word-btn" data-word-index="${i}">回到單字 ↑</button>
        </div>
      </div>
      <div class="reading-options">
        ${(q.options || []).map(opt => {
          const optSafe = escapeHTML(opt);
          const chosen = selected === opt;
          const correct = submitted && opt.toLowerCase() === String(q.correctSynonym || '').toLowerCase();
          const wrong = submitted && chosen && !correct;
          return `<button class="reading-option-btn ${chosen ? 'selected' : ''} ${correct ? 'correct' : ''} ${wrong ? 'wrong' : ''}" data-q="${i}" data-opt="${escapeAttr(opt)}" ${submitted ? 'disabled' : ''}>${optSafe}</button>`;
        }).join('')}
      </div>
      ${submitted ? `<div class="reading-answer-note ${isCorrect ? 'ok' : 'ng'}">${isCorrect ? '✓ 正確' : `✗ 答錯，正確同義字是 ${escapeHTML(q.correctSynonym || '')}`}</div>` : ''}
    </div>`;
  },

  _bindQuizEvents(container) {
    container.querySelectorAll('.reading-word-token').forEach(btn => {
      btn.addEventListener('click', () => this._scrollToQuestion(parseInt(btn.dataset.q)));
    });
    container.querySelectorAll('.reading-return-word-btn').forEach(btn => {
      btn.addEventListener('click', () => this._scrollToWord(parseInt(btn.dataset.wordIndex)));
    });
    container.querySelectorAll('.reading-meaning-btn').forEach(btn => {
      btn.addEventListener('click', () => this._showWordMeaning(parseInt(btn.dataset.q)));
    });
    document.getElementById('reading-article-zh-btn')?.addEventListener('click', () => this._toggleArticleTranslation());
    container.querySelectorAll('.reading-option-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const qIdx = parseInt(btn.dataset.q);
        this.state.answers[qIdx] = btn.dataset.opt;
        const card = document.getElementById(`reading-question-${qIdx}`);
        card?.querySelectorAll('.reading-option-btn').forEach(b => b.classList.toggle('selected', b === btn));
        this._updateSubmitState();
      });
    });
    document.getElementById('reading-submit-btn')?.addEventListener('click', () => this.submit(container));
    document.getElementById('reading-regenerate-btn')?.addEventListener('click', () => this.renderSetup(container));
  },

  _updateSubmitState() {
    const done = Object.keys(this.state.answers || {}).length >= 5;
    const btn = document.getElementById('reading-submit-btn');
    if (btn) btn.disabled = !done;
  },

  _scrollToQuestion(i) {
    const target = document.getElementById(`reading-question-${i}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  _scrollToWord(i) {
    const target = document.getElementById(`reading-word-${i}`);
    if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
  },

  _showFloating(title, bodyHtml, extraClass = '') {
    let overlay = document.getElementById('reading-floating-overlay');
    if (!overlay) {
      overlay = document.createElement('div');
      overlay.id = 'reading-floating-overlay';
      overlay.className = 'reading-floating-overlay';
      document.body.appendChild(overlay);
    }
    overlay.innerHTML = `<div class="reading-floating-card ${extraClass}" role="dialog" aria-modal="true">
      <div class="reading-floating-head">
        <div class="reading-floating-title">${escapeHTML(title)}</div>
        <button class="reading-floating-close" id="reading-floating-close" aria-label="關閉">×</button>
      </div>
      <div class="reading-floating-body">${bodyHtml}</div>
    </div>`;
    const close = () => overlay.classList.remove('show');
    overlay.classList.add('show');
    overlay.onclick = (e) => { if (e.target === overlay) close(); };
    document.getElementById('reading-floating-close')?.addEventListener('click', close);
  },

  _showWordMeaning(i) {
    const q = this.state.questions?.[i] || {};
    const w = this.state.words?.[i] || {};
    const word = q.word || w.english || '';
    const pos = q.partOfSpeech || w.partOfSpeech || '';
    const zh = q.chinese || w.chinese || '目前沒有中文意思';
    this._showFloating(`${word} 中文意思`, `<div class="reading-meaning-word">${escapeHTML(word)}${pos ? `<span>${escapeHTML(pos)}</span>` : ''}</div><div class="reading-meaning-zh">${escapeHTML(zh)}</div>`, 'reading-meaning-floating');
  },

  _setArticleTranslationPanel({ open, html = '', loading = false, errorHtml = '' } = {}) {
    const panel = document.getElementById('reading-article-zh-panel');
    const content = document.getElementById('reading-article-zh-content');
    const btn = document.getElementById('reading-article-zh-btn');
    if (!panel || !content || !btn) return;
    panel.hidden = !open;
    panel.classList.toggle('show', !!open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '收合中文' : '顯示中文';
    if (loading) {
      content.innerHTML = `<div class="reading-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在翻譯文章...</span></div>`;
    } else if (errorHtml) {
      content.innerHTML = errorHtml;
    } else if (html) {
      content.innerHTML = html;
    }
  },

  async _toggleArticleTranslation() {
    const panel = document.getElementById('reading-article-zh-panel');
    const btn = document.getElementById('reading-article-zh-btn');
    if (!panel || !btn) return;
    if (!panel.hidden && panel.classList.contains('show')) {
      this._setArticleTranslationPanel({ open: false });
      return;
    }
    if (this.state.articleZh) {
      this._setArticleTranslationPanel({
        open: true,
        html: this._buildArticleZhHtml(this.state.articleZh, this.state.words)
      });
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    this._setArticleTranslationPanel({ open: true, loading: true });
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (btn) btn.disabled = true;
    try {
      const zh = await Gemini.translateReadingArticle(this.state.article, this.state.words);
      this.state.articleZh = zh;
      this._setArticleTranslationPanel({
        open: true,
        html: this._buildArticleZhHtml(zh, this.state.words)
      });
    } catch (err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
      let msg = '文章翻譯失敗，請稍後重試';
      if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
      else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
      this._setArticleTranslationPanel({
        open: true,
        errorHtml: `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`
      });
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  submit(container) {
    if (this.state.submitted) return;
    let correct = 0;
    this.state.questions.forEach((q, i) => {
      const ans = this.state.answers[i] || '';
      if (ans.toLowerCase() === String(q.correctSynonym || '').toLowerCase()) correct++;
    });
    const score = correct * 20;
    this.state.correct = correct;
    this.state.score = score;
    this.state.submitted = true;
    Router.quizActive = false;
    DB.addReadingQuizSession({
      date: todayStr(),
      article: this.state.article,
      articleZh: this.state.articleZh || '',
      words: this.state.words,
      questions: this.state.questions,
      answers: this.state.answers,
      correct,
      total: 5,
      score,
      ts: Date.now()
    });
    Sound.playResult(score);
    this.renderQuiz(container);
    const result = document.getElementById('reading-result-area');
    const color = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
    if (result) {
      result.innerHTML = `<div class="reading-result-card">
        <div class="reading-result-score" style="color:${color}">${score}<span>/100</span></div>
        <div class="reading-result-text">答對 ${correct} / 5 題</div>
        <button class="btn-primary" id="reading-new-test-btn">再測一次</button>
      </div>`;
      document.getElementById('reading-new-test-btn')?.addEventListener('click', () => this.renderSetup(container));
      result.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }
};

// ===========================
// DATABASE VIEW
// ===========================
Views.database = {
  deleteMode: false, selectedIds: new Set(),
  aiCorrectMode: false, aiCorrectIds: new Set(),
  pageSize: 80,
  visibleCount: 80,
  sortMode: AppStorage.getItem('dbSortMode') || 'createdAt',
  render(container) { this.deleteMode = false; this.selectedIds = new Set(); this.aiCorrectMode = false; this.aiCorrectIds = new Set(); this.renderList(container); },
  query:'',filter:'',innerTop:0,
  _refreshWordList(container,offset=0) {
    const {items:words,count,total}=DB.wordPage({query:this.query,filter:this.filter,sort:this.sortMode,limit:this.visibleCount,offset});
    const dm  = this.deleteMode;  const sel = this.selectedIds;
    const acm = this.aiCorrectMode; const acs = this.aiCorrectIds;
    // Update badge
    const badge = container.querySelector('.word-count-badge');
    if (badge) badge.textContent = (count===total?total:count+' / '+total) + ' 個單字';
    const del=container.querySelector('#delete-toggle-btn'),correct=container.querySelector('#ai-correct-btn');
    if(del){del.disabled=!total;del.style.opacity=total?'':'0.4';}
    if(correct){correct.disabled=!total||!DB.getApiKey();correct.style.opacity=correct.disabled?'0.4':'';}
    // Update list
    const listEl = container.querySelector('#db-list');
    if (!listEl) return;
    if(!count && total){listEl.innerHTML='<div class="db-empty">找不到符合條件的單字</div>';return;}
    if (total === 0) {
      listEl.innerHTML = `<div class="db-empty"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="display:block;margin:auto"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg><div class="db-empty-title">資料庫是空的</div><div class="db-empty-sub">點選「新增」或從 ECDICT 搜尋加入單字</div></div>`;
      return;
    }
    if(!offset)listEl.replaceChildren();
    listEl.querySelector('#db-load-more')?.remove();
    const html = words.map(w => {
      const boosted = DB.isBoosted(w.id);
      return `<div class="db-word-card ${dm?'delete-mode':acm?'ai-correct-mode':''}" data-id="${escapeAttr(w.id)}">
        <div class="db-checkbox ${dm&&sel.has(w.id)?'checked':acm&&acs.has(w.id)?'checked ai-check':''}" data-id="${escapeAttr(w.id)}"></div>
        <div class="db-word-main">
          <div class="db-word-en">${escapeHTML(w.english)}${w.partOfSpeech?`<span class="db-word-pos">${escapeHTML(w.partOfSpeech)}</span>`:''}${boosted?'<span class="boost-badge">⚡</span>':''}</div>
          ${w.phonetic?`<div class="db-word-phonetic">/${ipa(w.phonetic)}/</div>`:''}
          <div class="db-word-zh">${escapeHTML(w.chinese)}</div>
          <div class="db-word-meta"><span>${({manual:'手動',csv:'CSV',daily:'每日閱讀',ai:'AI',dict:'字典'})[w.source]||'舊資料'}</span><span>${escapeHTML(w.createdAt||'—')}</span><span>答錯 ${Number(w.wrongCount)||0} 次${w.attempts?" · 近期錯誤率 "+Math.round(w.misses/w.attempts*100)+"%":""}</span>${(Number(w.frequencyWeight)||1)>1?`<span>加權${Number(w.frequencyWeight)}x</span>`:''}</div>
        </div>
        <div class="db-word-actions">
          <button class="db-tts-btn" data-tts="${escapeAttr(w.english)}" title="播放發音"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg></button>
          ${(!dm&&!acm)?`<button class="db-word-edit-btn" data-edit="${escapeAttr(w.id)}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/></svg></button>`:''}
        </div>
      </div>`;
    }).join('');
    listEl.insertAdjacentHTML('beforeend',html+(this.visibleCount<count?`<button class="db-load-more" id="db-load-more">載入更多（${this.visibleCount} / ${count}）</button>`:''));
    listEl.onclick=event=>{
      const target=event.target;
      if(target.closest('#db-load-more')){
        const start=this.visibleCount;this.visibleCount+=this.pageSize;this._refreshWordList(container,start);return;
      }
      const audio=target.closest('[data-tts]');
      if(audio){TTS.speakWhenReady(audio.dataset.tts,0.82);audio.classList.add('tts-playing');setTimeout(()=>audio.classList.remove('tts-playing'),1200);return;}
      const card=target.closest('.db-word-card');if(!card)return;
      const id=card.dataset.id;
      if(target.closest('[data-edit]')){
        const word=DB.getWords().find(w=>String(w.id)===id);
        if(word)this.showEditModal(word,container);return;
      }
      if(!dm&&!acm)return;
      const ids=dm?sel:acs;ids[ids.has(id)?'delete':'add'](id);
      const box=card.querySelector('.db-checkbox');
      box.classList.toggle('checked',ids.has(id));box.classList.toggle('ai-check',acm&&ids.has(id));
      const control=container.querySelector(dm?'#delete-toggle-btn':'#ai-correct-run-btn');
      control.textContent=(dm?'確認':'執行 AI 更正')+(ids.size?' ('+ids.size+')':'');
    };
  },

  async renderList(container) {
    const total=DB.wordCount();
    const lookupOpen=container.querySelector('.lookup-card')?.open??this.lookupOpen;
    const top=container.querySelector('.db-list-scroll')?.scrollTop??this.innerTop;
    const outer=container.parentElement?.scrollTop||0;
    const token=this.renderToken=Symbol();
    const dm = this.deleteMode; const sel = this.selectedIds;
    const acm = this.aiCorrectMode; const acs = this.aiCorrectIds;
    const ecdictMeta = await (this.metaPromise??=ECDICT.getMeta());
    if(!container.isConnected||token!==this.renderToken)return;
    const ecdictLoaded = ecdictMeta && ecdictMeta.count > 0;
    container.innerHTML = `
      <div class="section-header">
        <h1 class="section-title">資料庫</h1>
        <span class="word-count-badge">${total} 個單字</span>
      </div>
      <details class="lookup-card">
        <!-- Card header -->
        <summary class="lookup-card-header">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:16px;height:16px;flex-shrink:0"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
          <span>查詢及新增單字 · AI / ECDICT</span>
        </summary>
        <!-- Segmented tab control -->
        <div class="lookup-seg-wrap">
          <div class="lookup-seg">
            <button class="lookup-seg-btn" data-tab="ecdict">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
              <span class="lookup-seg-label">ECDICT</span>
              ${ecdictLoaded
                ? `<span class="lookup-seg-sub">${Math.round(ecdictMeta.count/10000)}萬字</span>`
                : `<span class="lookup-seg-sub unloaded">未載入</span>`}
            </button>
            <button class="lookup-seg-btn active" data-tab="ai">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/></svg>
              <span class="lookup-seg-label">AI 查詢</span>
              <span class="lookup-seg-sub">${(Gemini.AVAILABLE_MODELS.find(m=>m.id===DB.getModel())?.id || DB.getModel()).replace('gemini-','').replace('-it','')}</span>
            </button>
          </div>
        </div>
        <!-- ECDICT pane -->
        <div class="lookup-pane" id="pane-ecdict" style="display:none">
          ${ecdictLoaded
            ? `<div class="ecdict-search-wrap">
                <div class="ecdict-search-row">
                  <input class="ecdict-search-input" id="ecdict-search" placeholder="搜尋 ECDICT 單字..." autocorrect="off" autocapitalize="off" spellcheck="false">
                  <button class="ecdict-clear-btn" id="ecdict-clear-btn" title="清除" style="display:none">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </button>
                </div>
                <div class="ecdict-results" id="ecdict-results"></div>
               </div>
               <div class="ecdict-actions"><button class="btn-icon btn-ecdict-reload" id="ecdict-reload-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="23 4 23 10 17 10"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>重新載入 CSV</button></div>`
            : `<div class="ecdict-intro"><p>載入 ECDICT.csv 後可快速搜尋單字並新增至練習庫。<br>資料儲存於本機，無需網路。</p><button class="btn-ecdict-load" id="ecdict-load-btn"><svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 7C2 5.9 2.9 5 4 5H10L12 7H20C21.1 7 22 7.9 22 9V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V7Z" fill="#f5a623" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 10H22V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V10Z" fill="#ffc84a" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/></svg>選擇 ECDICT.csv 檔案</button></div>`}
          <div id="ecdict-progress" style="display:none"><div class="ecdict-progress-bar"><div class="ecdict-progress-fill" id="ecdict-progress-fill"></div></div><div class="ecdict-progress-text" id="ecdict-progress-text">準備中...</div></div>
        </div>
        <!-- AI pane -->
        <div class="lookup-pane" id="pane-ai">
          ${DB.getApiKey()
            ? `<div class="ai-search-wrap">
                <div class="ecdict-search-row">
                  <div class="ai-input-wrap">
                    <input class="ecdict-search-input" id="ai-word-input" placeholder="輸入英文單字查詢..." autocorrect="off" autocapitalize="off" spellcheck="false">
                    <button class="ecdict-clear-btn ai-clear-btn" id="ai-word-clear-btn" title="清除" style="display:none">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                    </button>
                  </div>
                  <button class="ai-search-btn" id="ai-search-btn" title="查詢">
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:16px;height:16px"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
                  </button>
                </div>
                <div id="ai-results"></div>
               </div>`
            : `<div class="ecdict-intro"><p>使用 Gemini AI 查詢單字，包含所有詞性與中文釋義。<br>請先在設定頁填入 Gemini API Key。</p><button class="btn-ecdict-load" id="ai-goto-settings-btn">前往設定</button></div>`}
        </div>
        <input type="file" id="ecdict-file-input" accept=".csv" style="display:none">
      </details>

      <div class="db-toolbar">
        <button class="btn-icon btn-add" id="add-word-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>新增</button>
        <button class="btn-icon btn-export" id="export-btn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出</button>
        <button class="btn-icon btn-import" id="import-btn"><svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M2 7C2 5.9 2.9 5 4 5H10L12 7H20C21.1 7 22 7.9 22 9V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V7Z" fill="#f5a623" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 10H22V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V10Z" fill="#ffc84a" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/></svg>匯入</button>
        <button class="btn-icon ${dm?'btn-delete-confirm':'btn-delete-toggle'}" id="delete-toggle-btn"${total===0?' disabled style="opacity:0.4;cursor:not-allowed"':''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>${dm?(sel.size>0?`確認(${sel.size})`:'確認'):'刪除'}</button>
        <button class="btn-icon ${acm?'btn-ai-correct-active':'btn-ai-correct'}" id="ai-correct-btn"${!DB.getApiKey()||total===0?' disabled style="opacity:0.4;cursor:not-allowed"':''}><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>${acm?'取消更正':'AI 更正'}</button>
        ${acm?`<button class="btn-icon btn-ai-correct-run" id="ai-correct-run-btn" style="background:var(--primary);color:#fff">${acs.size>0?`執行 AI 更正 (${acs.size})`:'執行 AI 更正'}</button>`:''}
      </div>
      <input type="file" id="csv-file-input" accept=".csv" style="display:none">
      <!-- 排序列 -->
      <div class="db-sort-bar">
        <span class="db-sort-label">排序：</span>
        <button class="db-sort-chip ${this.sortMode==='createdAt'?'active':''}" data-sort="createdAt">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
          建立時間
        </button>
        <button class="db-sort-chip ${this.sortMode==='alpha'?'active':''}" data-sort="alpha">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 6l8-3 8 3"/><path d="M4 10h16"/><path d="M4 14h16"/><path d="M4 18h16"/></svg>
          字首 A→Z
        </button>
        <button class="db-sort-chip ${this.sortMode==='wrongCount'?'active':''}" data-sort="wrongCount">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
          錯誤次數
        </button>
      </div>
      ${dm ? `<button id="db-back-to-top" class="db-back-to-top" title="回到頂部"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><polyline points="18 15 12 9 6 15"/></svg></button>` : ''}
      <div class="vocab-search">
        <input type="search" id="word-search" aria-label="搜尋單字庫" placeholder="搜尋單字庫 · 英文或中文" value="${escapeAttr(this.query)}">
        <select id="word-filter" aria-label="篩選單字庫">
          <option value="">全部單字</option><option value="recent">最近新增 30 筆</option>
          <option value="new">無練習紀錄</option><option value="hard">錯誤率 ≥ 30%</option><option value="daily">閱讀收藏</option>
        </select>
      </div>
      <div class="db-list-scroll"><div class="db-list" id="db-list"></div></div>
    `;
    const lookup=container.querySelector('.lookup-card');
    lookup.open=!!lookupOpen;
    lookup.ontoggle=()=>this.lookupOpen=lookup.open;
    const search=container.querySelector('#word-search'),filter=container.querySelector('#word-filter');
    filter.value=this.filter;
    const refresh=()=>{
      this.query=search.value;this.filter=filter.value;this.visibleCount=this.pageSize;
      if(this.filter==='recent'){
        this.sortMode='createdAt';
        container.querySelectorAll('[data-sort]').forEach(b=>b.classList.toggle('active',b.dataset.sort===this.sortMode));
      }
      this._refreshWordList(container);
      container.querySelector('.db-list-scroll').scrollTop=0;
    };
    let raf;
    search.oninput=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{if(search.isConnected)refresh();});};
    filter.onchange=refresh;
    this._refreshWordList(container);
    container.querySelector('.db-list-scroll').scrollTop=top;
    if(outer)container.parentElement.scrollTop=outer;
    else if(this.innerTop!==undefined && Router.currentView==='database')container.parentElement.scrollTop=Router.scrollPositions.get('database')||0;
    // ── Tab switching ──
    document.querySelectorAll('.lookup-seg-btn').forEach(tab => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.lookup-seg-btn').forEach(t => t.classList.remove('active'));
        tab.classList.add('active');
        const pane = tab.dataset.tab;
        document.getElementById('pane-ecdict').style.display = pane === 'ecdict' ? '' : 'none';
        document.getElementById('pane-ai').style.display = pane === 'ai' ? '' : 'none';
        if (pane === 'ai') setTimeout(() => document.getElementById('ai-word-input')?.focus(), 50);
      });
    });

    // ── Go to settings (when no API key) ──
    document.getElementById('ai-goto-settings-btn')?.addEventListener('click', () => Router.navigate('settings'));

    // ── AI word lookup ──
    const aiWordInput = document.getElementById('ai-word-input');
    const aiSearchBtn = document.getElementById('ai-search-btn');
    const aiResults   = document.getElementById('ai-results');



    const renderAIResults = (entries) => {
      if (!aiResults) return;
      if (!entries.length) {
        aiResults.innerHTML = '<div class="ecdict-no-result">查無結果，請確認單字拼寫</div>';
        return;
      }

      aiResults.innerHTML = entries.map((e, idx) => {
        const alreadyIn = DB.hasWord((e.english||'').toLowerCase());
        return `<div class="ai-result-card" data-idx="${idx}">
          <div class="ai-result-top">
            <span class="ai-result-word">${escapeHTML(e.english)}</span>
            ${e.phonetic ? `<span class="ai-result-phonetic">/${escapeHTML((e.phonetic||'').replace(/^\/+|\/+$/g,''))}/</span>` : ''}
            <span class="ai-result-pos-badge">${escapeHTML(e.pos||'')}</span>
          </div>
          <div class="ai-result-zh">${escapeHTML(e.chinese||'')}</div>
          ${e.example ? `<div class="ai-result-example">${escapeHTML(e.example)}</div>` : ''}
          ${alreadyIn
            ? `<button class="ecdict-add-btn added" disabled>✓ 已在詞庫</button>`
            : `<button class="ecdict-add-btn ai-add-btn" data-idx="${idx}">＋ 加入詞庫</button>`}
        </div>`;
      }).join('');

      // Bind add buttons
      aiResults.querySelectorAll('.ai-add-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const entry = entries[parseInt(btn.dataset.idx)];
          DB.addWord({
            english:      entry.english,
            partOfSpeech: entry.pos || '',
            chinese:      entry.chinese || '',
            source:'ai', phonetic: entry.phonetic || ''
          });
          btn.textContent = '✓ 已在詞庫';
          btn.classList.add('added');
          btn.disabled = true;
          showToast(`✓ 已加入「${entry.english}」${entry.pos ? ' ' + entry.pos : ''}`);
          // Clear the search input and hide ✕ button
          const _inp = document.getElementById('ai-word-input');
          const _clr = document.getElementById('ai-word-clear-btn');
          if (_inp) _inp.value = '';
          if (_clr) _clr.style.display = 'none';
          // Instantly update the word list below without re-rendering the whole page
          this._refreshWordList(container);
        });
      });
    };

    const doAISearch = async () => {
      if(aiSearchBtn?.disabled)return;
      const word = aiWordInput?.value.trim();
      if (!word) return;
      if (!aiResults) return;
      aiResults.innerHTML = '<div class="ai-loading"><span class="ai-spinner"></span>AI 查詢中...</div>';
      aiSearchBtn && (aiSearchBtn.disabled = true);
      try {
        const entries = await Gemini.lookupWord(word);
        if(!aiResults.isConnected || aiWordInput.value.trim()!==word)return;
        renderAIResults(entries);
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
        let msg = '查詢失敗，請稍後再試';
        const detail = String(err?.message || '');
        if (detail === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
        else if (detail === 'NETWORK_ERROR') msg = '網路錯誤，請確認連線';
        else if (/api key|apikey|invalid|permission|authentication/i.test(detail)) msg = 'API Key 無效或權限不足，請至設定頁確認';
        else if (/quota|rate limit/i.test(detail)) msg = '模型配額或速率限制已滿，請稍後再試或更換模型';
        else if (/user location is not supported|region|location|failed_precondition|REGION_UNSUPPORTED/i.test(detail)) msg = 'Gemini API 受目前網路/地區限制，已改用公開字典與翻譯備援；若仍失敗，請改用可支援 Gemini API 的網路或在設定頁更換 API Key';
        else if (/model|not found|not supported|deprecated/i.test(detail)) msg = '目前模型不可用，已嘗試 fallback；請到設定頁改選其他模型';
        aiResults.innerHTML = `<div class="ecdict-no-result">${msg}${detail && detail !== msg ? `<br><span style="font-size:11px;opacity:.65">${escapeHTML(detail)}</span>` : ''}</div>`;
      } finally {
        aiSearchBtn && (aiSearchBtn.disabled = false);
      }
    };

    aiSearchBtn?.addEventListener('click', doAISearch);
    aiWordInput?.addEventListener('keydown', e => { if (e.key === 'Enter') doAISearch(); });

    // X clear button for ai-word-input
    const aiWordClearBtn = document.getElementById('ai-word-clear-btn');
    aiWordInput?.addEventListener('input', () => {
      if (aiWordClearBtn) aiWordClearBtn.style.display = aiWordInput.value ? '' : 'none';
    });
    aiWordClearBtn?.addEventListener('click', () => {
      if (aiWordInput) { aiWordInput.value = ''; aiWordInput.focus(); }
      if (aiResults)   aiResults.innerHTML = '';
      if (aiWordClearBtn) aiWordClearBtn.style.display = 'none';
    });

    // ECDICT events
    const ecdictFileInput = document.getElementById('ecdict-file-input');
    const handleEcdictFile = async (file) => {
      if (!file) return;
      const progressEl = document.getElementById('ecdict-progress');
      const progressFill = document.getElementById('ecdict-progress-fill');
      const progressText = document.getElementById('ecdict-progress-text');
      if (progressEl) progressEl.style.display = 'block';
      const text = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = e => resolve(e.target.result); reader.onerror = reject; if(progressText) progressText.textContent='讀取檔案中...'; reader.readAsText(file, 'UTF-8'); });
      if(progressText) progressText.textContent = '解析中，請稍候...';
      try {
        const count = await ECDICT.importCSV(text, (loaded, total) => {
          const pct = Math.round((loaded/total)*100);
          if (progressFill) progressFill.style.width = pct+'%';
          if (progressText) progressText.textContent = `已處理 ${loaded.toLocaleString()} / ${total.toLocaleString()} 筆...`;
        });
        this.metaPromise=null;showToast(`✓ ECDICT 已載入 ${count.toLocaleString()} 個單字`, 3000);
        this.renderList(container);
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return; console.error(err); showToast('載入失敗，請確認檔案格式'); if(progressEl) progressEl.style.display='none'; }
    };
    ecdictFileInput?.addEventListener('change', async (e) => { const file = e.target.files[0]; e.target.value=''; await handleEcdictFile(file); });
    document.getElementById('ecdict-load-btn')?.addEventListener('click', () => ecdictFileInput.click());
    document.getElementById('ecdict-reload-btn')?.addEventListener('click', () => ecdictFileInput.click());
    // ECDICT search
    const ecdictSearchInput = document.getElementById('ecdict-search');
    const ecdictResults = document.getElementById('ecdict-results');
    const ecdictClearBtn = document.getElementById('ecdict-clear-btn');
    const clearEcdictSearch = () => {
      if (ecdictSearchInput) { ecdictSearchInput.value = ''; ecdictSearchInput.focus(); }
      if (ecdictResults) ecdictResults.innerHTML = '';
      if (ecdictClearBtn) ecdictClearBtn.style.display = 'none';
    };
    ecdictClearBtn?.addEventListener('click', clearEcdictSearch);

    let searchTimer = null;
    ecdictSearchInput?.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = ecdictSearchInput.value.trim();
      if (ecdictClearBtn) ecdictClearBtn.style.display = ecdictSearchInput.value ? 'flex' : 'none';
      if (!q) { ecdictResults.innerHTML=''; return; }
      searchTimer = setTimeout(async () => {
        const results = await ECDICT.search(q, 15);
        if (!ecdictResults?.isConnected || ecdictSearchInput.value.trim()!==q) return;
        if (!results.length) { ecdictResults.innerHTML=`<div class="ecdict-no-result">查無結果</div>`; return; }

        ecdictResults.innerHTML = results.map(r => `
          <div class="ecdict-result-item" data-word="${escapeAttr(r.word)}" data-pos="${escapeAttr(r.pos)}" data-zh="${encodeURIComponent(r.chinese||'')}" data-phonetic="${escapeAttr(r.phonetic||'')}">
            <div class="ecdict-result-word">${escapeHTML(r.word)}${r.phonetic?`<span class="ecdict-result-phonetic">/${ipa(r.phonetic)}/</span>`:''}</div>
            <div class="ecdict-result-zh">${escapeHTML(r.chinese)}</div>
            ${DB.hasWord(r.word)?`<button class="ecdict-add-btn added" disabled>✓ 已在詞庫</button>`:`<button class="ecdict-add-btn" data-add="${escapeAttr(r.word)}">＋ 加入詞庫</button>`}
          </div>`).join('');
        const POS_OPTIONS = [
          { code:'n.',     label:'n.     名詞' },
          { code:'v.',     label:'v.     動詞' },
          { code:'adj.',   label:'adj.  形容詞' },
          { code:'adv.',   label:'adv.  副詞' },
          { code:'prep.',  label:'prep. 介系詞' },
          { code:'conj.',  label:'conj. 連接詞' },
          { code:'pron.',  label:'pron. 代名詞' },
          { code:'aux.',   label:'aux.  助動詞' },
          { code:'num.',   label:'num.  數詞' },
          { code:'interj.',label:'interj. 感嘆詞' },
          { code:'',       label:'（不設定）' },
        ];
        ecdictResults.querySelectorAll('[data-add]').forEach(btn => btn.addEventListener('click', () => {
          const item = btn.closest('.ecdict-result-item');
          // If picker already open, close it
          if (item.querySelector('.ecdict-pos-picker')) {
            item.querySelector('.ecdict-pos-picker').remove();
            btn.style.display = '';
            return;
          }
          // Hide the add button and show pos picker
          btn.style.display = 'none';
          const suggested = item.dataset.pos || '';
          const picker = document.createElement('div');
          picker.className = 'ecdict-pos-picker';
          picker.innerHTML = `
            <div class="ecdict-pos-picker-label">選擇詞性後加入詞庫：</div>
            <div class="ecdict-pos-chips">
              ${POS_OPTIONS.map(o => `<button class="ecdict-pos-chip${o.code === suggested ? ' suggested' : ''}" data-pos="${o.code}">${o.label}</button>`).join('')}
            </div>
            <button class="ecdict-pos-cancel">取消</button>
          `;
          item.appendChild(picker);
          // Cancel
          picker.querySelector('.ecdict-pos-cancel').addEventListener('click', () => {
            picker.remove();
            btn.style.display = '';
          });
          // Select pos and add
          picker.querySelectorAll('.ecdict-pos-chip').forEach(chip => {
            chip.addEventListener('click', () => {
              const chosenPos = chip.dataset.pos;
              DB.addWord({ source:"dict",english: item.dataset.word, partOfSpeech: chosenPos, chinese: decodeURIComponent(item.dataset.zh), phonetic: item.dataset.phonetic });
              // Update button to "已在詞庫"
              picker.remove();
              btn.style.display = '';
              btn.textContent = '✓ 已在詞庫'; btn.classList.add('added'); btn.disabled = true;
              showToast(`✓ 已加入「${item.dataset.word}」${chosenPos ? ' ' + chosenPos : ''}`);
              // 清除搜尋欄並隱藏結果
              const si = document.getElementById('ecdict-search');
              const cb = document.getElementById('ecdict-clear-btn');
              const er = document.getElementById('ecdict-results');
              if (si) si.value = '';
              if (cb) cb.style.display = 'none';
              if (er) er.innerHTML = '';
              this._refreshWordList(container);
            });
          });
        }));
      }, 300);
    });
    // Back-to-top button (delete mode)
    document.getElementById('db-back-to-top')?.addEventListener('click', () => {
      // Scroll the main content area to top
      const scroller = document.getElementById('view-container');
      if (scroller) scroller.scrollTo({ top: 0, behavior: 'smooth' });
    });
    // Sort chips
    container.querySelectorAll('.db-sort-chip').forEach(btn => btn.addEventListener('click', () => {
      this.sortMode = btn.dataset.sort;
      this.visibleCount = this.pageSize;
      if(this.filter==='recent')this.filter='';
      AppStorage.setItem('dbSortMode', this.sortMode);
      this.renderList(container);
    }));
    // Toolbar events
    document.getElementById('add-word-btn')?.addEventListener('click', () => this.showAddModal(container));
    document.getElementById('export-btn')?.addEventListener('click', () => {
      if (!DB.wordCount()) { showToast('資料庫是空的'); return; }
      const blob = new Blob(['\uFEFF'+DB.exportCSV()], {type:'text/csv;charset=utf-8;'});
      const url = URL.createObjectURL(blob); const a = document.createElement('a');
      a.href=url; a.download=`vocab_${todayStr().replace(/\//g,'-')}.csv`; a.click(); URL.revokeObjectURL(url);
      showToast('✓ CSV 已匯出');
    });
    document.getElementById('import-btn')?.addEventListener('click', () => document.getElementById('csv-file-input').click());
    document.getElementById('csv-file-input')?.addEventListener('change', (e) => {
      const file = e.target.files[0]; if (!file) return;
      const reader = new FileReader();
      reader.onload = (ev) => {
        try { const result = DB.importCSV(ev.target.result); showToast(`✓ 已匯入 ${result.added} 個新單字${result.skipped>0?`，略過 ${result.skipped} 筆`:''}`); this.renderList(container); }
        catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return; showToast(err.message==='FORMAT_MISMATCH_VOCAB' ? '❌ 格式錯誤：請使用單字庫 CSV（可先匯出取得範本）' : '匯入失敗，請確認 CSV 格式', 3500); }
        e.target.value = '';
      };
      reader.readAsText(file, 'UTF-8');
    });

    document.getElementById('delete-toggle-btn')?.addEventListener('click', () => {
      if (dm && sel.size > 0) this.confirmDelete(container);
      else if (dm) { this.deleteMode=false; this.selectedIds.clear(); this.renderList(container); }
      else { this.deleteMode=true; this.aiCorrectMode=false; this.aiCorrectIds.clear(); this.renderList(container); }
    });
    document.getElementById('ai-correct-btn')?.addEventListener('click', () => {
      if (!DB.getApiKey()) { showToast('請先在設定頁填入 Gemini API Key'); return; }
      if (acm) { this.aiCorrectMode=false; this.aiCorrectIds.clear(); this.renderList(container); }
      else { this.aiCorrectMode=true; this.deleteMode=false; this.selectedIds.clear(); this.renderList(container); }
    });
    document.getElementById('ai-correct-run-btn')?.addEventListener('click', () => {
      if (this.aiCorrectIds.size === 0) { showToast('請先勾選要更正的單字'); return; }
      this.runAiCorrect(container);
    });
  },
  async runAiCorrect(container) {
    const ids = [...this.aiCorrectIds];
    const words = DB.getWords().filter(w => ids.includes(w.id));
    if (!words.length) return;

    // Show progress modal
    Modal.show(`<div class="modal-handle"></div>
      <div class="modal-title">AI 查詢中…</div>
      <div style="text-align:center;padding:20px 0">
        <span class="ai-spinner" style="width:32px;height:32px;border-width:3px;display:inline-block"></span>
        <div id="ai-correct-status" style="margin-top:12px;color:var(--text-secondary);font-size:14px">正在查詢 ${words.length} 個單字…</div>
      </div>`);

    const results = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const statusEl = document.getElementById('ai-correct-status');
      if (statusEl) statusEl.textContent = `查詢中 ${i+1} / ${words.length}：${w.english}`;
      try {
        const entries = await Gemini.lookupWord(w.english);
        results.push({ original: w, entries: (entries && entries.length) ? entries : null, error: null });
      } catch(e) {
      if (e?.message === 'REQUEST_CANCELLED') return;
        results.push({ original: w, entries: null, error: e.message || '查詢失敗' });
      }
    }
    Modal.hide();
    this.showAiCorrectConfirmModal(results, container);
  },

  showAiCorrectConfirmModal(results, container) {
    const hasData = results.filter(r => r.entries && r.entries.length);
    const noData  = results.filter(r => !r.entries);
    const POS_OPTS = ['n.','v.','adj.','adv.','prep.','conj.','pron.','aux.','num.','interj.'];

    Modal.show(`<div class="modal-handle"></div>
      <div class="modal-title">確認 AI 更正</div>
      <div style="font-size:12px;color:var(--text-secondary);margin-bottom:12px">
        取得 ${hasData.length} 筆建議${noData.length ? `，${noData.length} 筆查無結果` : ''}。
        可修改中文後按「確認修正」套用。
      </div>
      <div id="ai-correct-list" style="max-height:55vh;overflow-y:auto;display:flex;flex-direction:column;gap:10px">
        ${results.map(r => {
          if (!r.entries || !r.entries.length) {
            return `<div style="padding:10px;background:var(--surface);border-radius:8px;border:1px solid var(--border);opacity:0.6">
              <span style="font-weight:600;color:var(--text-primary)">${escapeHTML(r.original.english)}</span>
              <span style="margin-left:8px;font-size:12px;color:var(--danger)">❌ ${r.error || '查無結果'}</span>
            </div>`;
          }
          const rawPhonetic = (r.entries[0].phonetic || '').replace(/^\/+|\/+$/g, '');
          // Default to entry matching original pos, else first
          const defIdx = Math.max(0, r.entries.findIndex(e => e.pos === r.original.partOfSpeech));
          return `<div class="ai-correct-item" data-word-id="${escapeAttr(r.original.id)}" data-phonetic="${escapeAttr(rawPhonetic)}" style="padding:12px;background:var(--surface);border-radius:10px;border:1px solid var(--border)">
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:8px;flex-wrap:wrap">
              <span style="font-weight:700;font-size:15px;color:var(--text-primary)">${escapeHTML(r.entries[0].english)}</span>
              ${rawPhonetic ? `<span style="font-size:12px;color:var(--text-secondary)">/${rawPhonetic}/</span>` : ''}
              <span style="font-size:11px;color:var(--text-muted);margin-left:auto">原：${escapeHTML(r.original.partOfSpeech||'—')} ${escapeHTML(r.original.chinese)}</span>
            </div>
            <div style="display:flex;gap:8px;align-items:center;margin-bottom:6px">
              <span style="font-size:12px;color:var(--text-secondary);white-space:nowrap">詞性</span>
              <select class="ai-correct-pos" style="flex:1;padding:5px 8px;font-size:13px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text-primary)"
                data-all-entries="${encodeURIComponent(JSON.stringify(r.entries))}">
                ${r.entries.map((e, i) => `<option value="${i}" ${i===defIdx?'selected':''}>${escapeHTML(e.pos)}</option>`).join('')}
              </select>
            </div>
            <div style="display:flex;gap:8px;align-items:center">
              <span style="font-size:12px;color:var(--text-secondary);white-space:nowrap">中文</span>
              <input class="ai-correct-zh" type="text"
                style="flex:1;padding:5px 8px;font-size:13px;border:1px solid var(--border);border-radius:6px;background:var(--bg);color:var(--text-primary)"
                value="${escapeAttr(r.entries[defIdx].chinese)}">
            </div>
          </div>`;
        }).join('')}
      </div>
      <div style="display:flex;gap:8px;margin-top:14px">
        <button class="modal-btn-cancel" id="ai-cc-cancel" style="flex:1">取消</button>
        <button class="modal-btn-confirm" id="ai-cc-confirm" style="flex:2${!hasData.length?' opacity:0.4;pointer-events:none':''}">確認修正 ${hasData.length} 個</button>
      </div>`);

    // Wire: when pos changes, update chinese field
    document.querySelectorAll('.ai-correct-pos').forEach(sel => {
      sel.addEventListener('change', () => {
        const entries = JSON.parse(decodeURIComponent(sel.dataset.allEntries));
        const idx = parseInt(sel.value);
        const zhInput = sel.closest('.ai-correct-item').querySelector('.ai-correct-zh');
        if (zhInput && entries[idx]) zhInput.value = entries[idx].chinese;
      });
    });

    document.getElementById('ai-cc-cancel').addEventListener('click', () => {
      Modal.hide();
      this.aiCorrectMode = false; this.aiCorrectIds.clear();
      this.renderList(container);
    });

    document.getElementById('ai-cc-confirm').addEventListener('click', () => {
      let updated = 0;
      document.querySelectorAll('.ai-correct-item[data-word-id]').forEach(item => {
        const id = item.dataset.wordId;
        const phonetic = item.dataset.phonetic || '';
        const posSel = item.querySelector('.ai-correct-pos');
        const zhInput = item.querySelector('.ai-correct-zh');
        if (!posSel || !zhInput) return;
        const posText = posSel.options[posSel.selectedIndex]?.text || '';
        const chinese = zhInput.value.trim();
        if (!chinese) return;
        DB.updateWord(id, { phonetic, partOfSpeech: posText, chinese });
        updated++;
      });
      Modal.hide();
      this.aiCorrectMode = false; this.aiCorrectIds.clear();
      showToast(`✓ 已更正 ${updated} 個單字`);
      this.renderList(container);
    });
  },
  confirmDelete(container) {
    const count = this.selectedIds.size;
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">確認刪除</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">確定要刪除這 <strong style="color:var(--danger)">${count}</strong> 個單字嗎？</p><div class="modal-actions"><button class="modal-btn-cancel" id="cancel-del">取消</button><button class="modal-btn-delete" id="confirm-del">確認刪除 ${count} 個</button></div>`);
    document.getElementById('cancel-del').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-del').addEventListener('click', () => {
      DB.deleteWords([...this.selectedIds]); this.deleteMode=false; this.selectedIds.clear();
      Modal.hide(); showToast(`已刪除 ${count} 個單字`); this.renderList(container);
    });
  },
  showAddModal(container) {
    const posOptions = ['n.','v.','adj.','adv.','prep.','conj.','pron.','interj.','phrase'];
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">新增單字</div>
      <div class="form-group"><label class="form-label">英文單字 *</label><input class="form-input" id="new-en" placeholder="e.g. beautiful" autocorrect="off" autocapitalize="off" spellcheck="false" inputmode="text"></div>
      <div class="form-group"><label class="form-label">詞性 *</label><select class="form-select" id="new-pos">${posOptions.map(p=>`<option>${p}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">中文意思 *</label><input class="form-input" id="new-zh" placeholder="e.g. 美麗的"></div>
      <div class="form-group"><label class="form-label">音標（可選）</label><input class="form-input" id="new-phonetic" placeholder="e.g. bjuːtɪfəl" autocorrect="off" autocapitalize="off"></div>
      <div class="modal-actions"><button class="modal-btn-cancel" id="cancel-add">取消</button><button class="modal-btn-confirm" id="confirm-add">新增</button></div>`);
    document.getElementById('cancel-add').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-add').addEventListener('click', () => {
      const en=document.getElementById('new-en').value.trim(); const pos=document.getElementById('new-pos').value;
      const zh=document.getElementById('new-zh').value.trim(); const phonetic=document.getElementById('new-phonetic').value.trim();
      if (!en||!zh) { showToast('請填入英文和中文'); return; }
      DB.addWord({english:en,partOfSpeech:pos,chinese:zh,phonetic}); Modal.hide(); showToast('✓ 單字已新增'); this.renderList(container);
    });
    setTimeout(() => document.getElementById('new-en')?.focus(), 100);
  },
  showEditModal(word, container) {
    const posOptions = ['n.','v.','adj.','adv.','prep.','conj.','pron.','interj.','phrase'];
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">編輯單字</div>
      <div class="form-group"><label class="form-label">英文單字</label><input class="form-input" id="edit-en" value="${escapeAttr(word.english)}" autocorrect="off" autocapitalize="off" spellcheck="false"></div>
      <div class="form-group"><label class="form-label">詞性</label><select class="form-select" id="edit-pos">${posOptions.map(p=>`<option ${p===word.partOfSpeech?'selected':''}>${p}</option>`).join('')}</select></div>
      <div class="form-group"><label class="form-label">中文意思</label><input class="form-input" id="edit-zh" value="${escapeAttr(word.chinese)}"></div>
      <div class="form-group"><label class="form-label">音標（可選）</label><input class="form-input" id="edit-phonetic" value="${escapeAttr(word.phonetic||'')}" autocorrect="off" autocapitalize="off"></div>
      <div class="form-group"><label class="form-label">頻率加權</label><select class="form-select" id="edit-weight">${[1,2,3,5].map(n=>`<option value="${n}" ${n===(word.frequencyWeight||1)?'selected':''}>${n}x${n===1?' (預設)':''}</option>`).join('')}</select></div>
      <div style="font-size:12px;color:var(--text-muted);margin-bottom:12px">答錯次數：${word.wrongCount||0} 次</div>
      <div class="modal-actions"><button class="modal-btn-cancel" id="cancel-edit">取消</button><button class="modal-btn-confirm" id="confirm-edit">儲存</button></div>`);
    document.getElementById('cancel-edit').addEventListener('click', () => Modal.hide());
    document.getElementById('confirm-edit').addEventListener('click', () => {
      const en=document.getElementById('edit-en').value.trim(); const pos=document.getElementById('edit-pos').value;
      const zh=document.getElementById('edit-zh').value.trim(); const phonetic=document.getElementById('edit-phonetic').value.trim();
      const weight=parseInt(document.getElementById('edit-weight').value);
      if (!en||!zh) { showToast('請填入英文和中文'); return; }
      DB.updateWord(word.id,{english:en.toLowerCase(),partOfSpeech:pos,chinese:zh,phonetic,frequencyWeight:weight});
      Modal.hide(); showToast('✓ 已儲存'); this._refreshWordList(container);
    });
  }
};

// ===========================
// STATS VIEW — statistics display; CSV export lives in Settings
// ===========================

// ===========================
// ESSAY VIEW
// ===========================
Views.essay = {
  _mode: 'vocab',   // 'vocab' | 'ai'
  _topic: '',       // topic string (English)
  _topicZh: '',     // topic string (Chinese)
  _pool: [],        // selected vocab words

  render(container, keepMode) {
    if (!keepMode) { this._mode = 'vocab'; this._topic = ''; }
    const words  = DB.getWords();
    const hasKey = !!DB.getApiKey();
    this._pool = [...words].sort(() => Math.random() - 0.5).slice(0, 3);

    const modeVocabActive = this._mode === 'vocab';

    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="essay-back-btn">← 返回</button>
        <h1 class="section-title">文章撰寫</h1>
      </div>
      ${renderPracticeModeSelector('essay')}
      ${!hasKey ? '<div class="no-api-warning">請先在設定頁填入 Gemini API Key</div>' : ''}

      <div class="essay-mode-toggle">
        <button class="essay-mode-btn ${modeVocabActive?'active':''}" id="essay-mode-vocab">📚 單字題目</button>
        <button class="essay-mode-btn ${!modeVocabActive?'active':''}" id="essay-mode-ai">🤖 AI 出題</button>
      </div>

      <div id="essay-prompt-area">
        ${modeVocabActive ? this._buildVocabPrompt(words) : this._buildAiTopicArea()}
      </div>

      <div class="essay-input-card">
        <div class="essay-input-label">
          <span>撰寫文章</span>
          <span class="essay-char-count" id="essay-char-count">0 / 500</span>
        </div>
        <textarea class="essay-textarea" id="essay-textarea"
          placeholder="${modeVocabActive ? '請以上方 3 個單字為主題，撰寫一篇 500 字以內的英文文章...' : '請依照 AI 出題撰寫英文文章（500 字以內）...'}"
          maxlength="500"
          ${(modeVocabActive && words.length < 3) || !hasKey ? 'disabled' : ''}></textarea>
      </div>
      <button class="btn-primary" id="essay-submit-btn"
        ${(modeVocabActive && words.length < 3) || !hasKey || (!modeVocabActive && !this._topic) ? 'disabled' : ''}
        style="margin-top:12px">
        送出文章給 AI 批改
      </button>
      <div id="essay-result-area" style="margin-top:16px"></div>
      <div style="height:20px"></div>
    `;

    bindPracticeModeSelector(container, 'essay');

    // Mode toggle
    document.getElementById('essay-mode-vocab')?.addEventListener('click', () => {
      this._mode = 'vocab'; this._topic = ''; this._topicZh = '';
      Router.essayActive = false;
      this.render(container, true);
    });
    document.getElementById('essay-mode-ai')?.addEventListener('click', () => {
      this._mode = 'ai';
      Router.essayActive = false;
      this.render(container, true);
    });

    document.getElementById('essay-back-btn').addEventListener('click', () => { Router.essayActive = false; Views.practice.render(container); });

    // Vocab mode: reroll
    document.getElementById('essay-reroll')?.addEventListener('click', () => {
      Router.essayActive = false;
      this._mode = 'vocab'; this._topic = '';
      this.render(container, false);
    });

    // AI mode: generate topic
    document.getElementById('essay-gen-topic-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('essay-gen-topic-btn');
      const topicBox = document.getElementById('ai-topic-box');
      const submitBtn = document.getElementById('essay-submit-btn');
      const textarea = document.getElementById('essay-textarea');
      btn.disabled = true; btn.textContent = '⏳ 生成中...';
      if (topicBox) topicBox.textContent = '正在請 AI 出題...';
      // Use built-in curated bilingual topic list — no API call needed
      const _TOPICS = [
        {en:'What is one childhood memory that still makes you smile today?',zh:'哪一個童年記憶至今仍讓你微笑？'},
        {en:'If you could live in any country for a year, where would you go and why?',zh:'如果你可以在任何一個國家住一年，你會選哪裡？為什麼？'},
        {en:'How has technology changed the way people communicate with each other?',zh:'科技如何改變了人們互相溝通的方式？'},
        {en:'What is the most important lesson you have learned from a mistake?',zh:'你從一次錯誤中學到最重要的一課是什麼？'},
        {en:'Describe a food that reminds you of home or a special occasion.',zh:'描述一種讓你想起家鄉或特殊場合的食物。'},
        {en:'What does a perfect weekend look like to you?',zh:'你理想中的完美週末是什麼樣子？'},
        {en:'How do hobbies help people deal with stress in daily life?',zh:'嗜好如何幫助人們應對日常生活中的壓力？'},
        {en:'What is one skill you would like to learn, and how would it change your life?',zh:'你想學習哪項技能？它會如何改變你的生活？'},
        {en:'Do you think it is better to live in a big city or a small town? Why?',zh:'你認為住在大城市還是小鎮比較好？為什麼？'},
        {en:'Who is the most influential person in your life, and what have you learned from them?',zh:'誰是你生命中影響最深的人？你從他身上學到了什麼？'},
        {en:'How do you think the world will be different in 20 years from now?',zh:'你認為20年後的世界會有什麼不同？'},
        {en:'What is your favourite book, film, or TV show, and why does it matter to you?',zh:'你最喜歡的書、電影或電視節目是什麼？它對你有什麼意義？'},
        {en:'Is it more important to follow your passion or to earn a good salary?',zh:'追隨熱情更重要，還是賺取高薪更重要？'},
        {en:'Describe a place in nature that you love and explain why it is special to you.',zh:'描述一個你喜愛的大自然地點，並解釋為什麼它對你很特別。'},
        {en:'What does friendship mean to you, and what makes a good friend?',zh:'友誼對你意味著什麼？什麼樣的人才是好朋友？'},
        {en:'How can small daily habits lead to big changes over time?',zh:'微小的日常習慣如何隨著時間帶來重大改變？'},
        {en:'What is the best gift you have ever given or received, and why was it meaningful?',zh:'你送過或收過最好的禮物是什麼？為什麼它有意義？'},
        {en:'Would you prefer to travel alone or with others? What are the benefits of each?',zh:'你喜歡獨自旅行還是與他人同行？各有什麼好處？'},
        {en:'How important is it to learn from people who are different from you?',zh:'向與你不同的人學習有多重要？'},
        {en:'What is one tradition or celebration in your culture that you are proud of?',zh:'你文化中有哪個傳統或節日讓你感到自豪？'},
        {en:'If you could have dinner with anyone in history, who would you choose and what would you ask?',zh:'如果你可以與歷史上任何人共進晚餐，你會選誰？你會問什麼？'},
        {en:'How does music affect your mood and daily life?',zh:'音樂如何影響你的情緒和日常生活？'},
        {en:'What are the advantages and disadvantages of social media for young people?',zh:'社群媒體對年輕人有哪些優缺點？'},
        {en:'Describe a challenge you faced and how you overcame it.',zh:'描述一個你曾面對的挑戰，以及你如何克服它。'},
        {en:'What does success mean to you — and is it different from happiness?',zh:'成功對你意味著什麼——它和幸福有什麼不同嗎？'},
        {en:'How has learning English changed or helped you in your life?',zh:'學習英文如何改變或幫助了你的生活？'},
        {en:'What is one environmental issue you care about most, and what can individuals do to help?',zh:'你最關心哪個環境問題？個人可以做什麼來幫助？'},
        {en:'Do you think working from home is better than working in an office? Why?',zh:'你認為在家工作比在辦公室工作更好嗎？為什麼？'},
        {en:'What is something you believed as a child that you now know is not true?',zh:'你小時候相信的哪件事，現在才知道並不正確？'},
        {en:'How do animals or pets contribute to people\'s happiness and wellbeing?',zh:'動物或寵物如何為人們的快樂和健康做出貢獻？'},
        {en:'If you could change one thing about the education system, what would it be?',zh:'如果你可以改變教育制度中的一件事，那會是什麼？'},
        {en:'What does a healthy lifestyle look like to you, and how do you try to achieve it?',zh:'在你看來，健康的生活方式是什麼樣的？你如何努力實現它？'},
        {en:'Describe a moment when you felt truly proud of yourself.',zh:'描述一個讓你真正為自己感到驕傲的時刻。'},
        {en:'How do books and reading shape the way we think and understand the world?',zh:'書籍和閱讀如何塑造我們思考和理解世界的方式？'},
        {en:'What is the most interesting place you have ever visited, and what made it special?',zh:'你去過最有趣的地方是哪裡？是什麼讓它與眾不同？'},
        {en:'Is competition always healthy, or can it sometimes be harmful?',zh:'競爭是否總是健康的，還是有時可能有害？'},
        {en:'How can people maintain strong relationships with family and friends when they are busy?',zh:'忙碌的人如何維持與家人和朋友的緊密關係？'},
        {en:'What is one invention from the last 50 years that you think has helped people the most?',zh:'過去50年中，哪項發明你認為對人類最有幫助？'},
        {en:'How do you stay motivated when things get difficult or discouraging?',zh:'當事情變得困難或令人沮喪時，你如何保持動力？'},
        {en:'What role does creativity play in everyday life, and how do you express your own creativity?',zh:'創造力在日常生活中扮演什麼角色？你如何表達自己的創造力？'}
      ];
      // Pick a topic that hasn't been used recently (avoid repeats)
      if (!Views.essay._usedTopicIdxs) Views.essay._usedTopicIdxs = [];
      const available = _TOPICS.map((_,i)=>i).filter(i => !Views.essay._usedTopicIdxs.includes(i));
      if (available.length === 0) Views.essay._usedTopicIdxs = [];
      const pool2 = available.length > 0 ? available : _TOPICS.map((_,i)=>i);
      const idx = pool2[Math.floor(Math.random() * pool2.length)];
      Views.essay._usedTopicIdxs.push(idx);
      if (Views.essay._usedTopicIdxs.length > 10) Views.essay._usedTopicIdxs.shift();

      const picked = _TOPICS[idx];
      this._topic = picked.en;
      this._topicZh = picked.zh;
      if (topicBox) {
        topicBox.innerHTML =
          `<div style="font-weight:700;color:var(--text-primary);line-height:1.5;margin-bottom:5px">${escapeHTML(picked.en)}</div>` +
          `<div style="font-size:13px;color:var(--text-secondary);line-height:1.5">${escapeHTML(picked.zh)}</div>`;
      }
      if (textarea) textarea.disabled = false;
      if (submitBtn) submitBtn.disabled = false;
      btn.textContent = '🔄 換一題';
      btn.disabled = false;
    });

    const textarea = document.getElementById('essay-textarea');
    const charCount = document.getElementById('essay-char-count');
    const essayDraft = Drafts.get('essay');
    if (textarea && essayDraft) {
      textarea.value = essayDraft.slice(0, 500);
      charCount.textContent = `${textarea.value.length} / 500`;
      Router.essayActive = true;
    }
    textarea?.addEventListener('input', () => {
      const len = textarea.value.length;
      charCount.textContent = `${len} / 500`;
      charCount.style.color = len > 450 ? 'var(--danger)' : 'var(--text-muted)';
      Router.essayActive = len > 0;
      Drafts.save('essay', textarea.value);
    });

    document.getElementById('essay-submit-btn')?.addEventListener('click', async () => {
      const essay = textarea?.value.trim();
      if (!essay || essay.length < 30) { showToast('文章太短，請至少寫 30 個字元'); return; }
      const resultArea = document.getElementById('essay-result-area');
      const submitBtn = document.getElementById('essay-submit-btn');
      submitBtn.disabled = true; submitBtn.textContent = '⏳ AI 批改中...';
      resultArea.innerHTML = '<div class="essay-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在批改您的文章，請稍候...</span></div>';

      const isAiMode = this._mode === 'ai';
      const topic    = this._topic;
      const pool     = isAiMode ? [] : this._pool;

      try {
        const feedback = isAiMode
          ? await Gemini.reviewEssayFree(essay, topic)
          : await Gemini.reviewEssay(essay, pool);
        Router.essayActive = false;
        this._renderFeedback(resultArea, feedback, essay, pool, container);
        const annotatedHtml = Views.essay._buildAnnotatedEssay(essay, (feedback.grammar||[]).map((g,i)=>({...g,idx:i})));
        DB.addEssaySession({ date: todayStr(), words: pool, essay, feedback: JSON.stringify(feedback), score: feedback.score, annotatedHtml, essayMode: isAiMode?'ai':'vocab', topic: isAiMode?topic:'' });
        Drafts.remove('essay');
      } catch(e) {
      if (e?.message === 'REQUEST_CANCELLED') {if(submitBtn?.isConnected){submitBtn.disabled=false;submitBtn.textContent='重新送出';}return;}
        const raw = e.message || '';
        let msg = '❌ 批改失敗', detail = '';
        if (raw === 'NO_API_KEY')          msg = '🔑 請先在設定頁填入 Gemini API Key';
        else if (raw === 'NETWORK_ERROR')  msg = '🌐 網路連線失敗，請確認網路後重試';
        else if (raw.startsWith('PARSE_ERROR')) { msg = '⚠️ AI 回應格式無法解析'; detail = raw.replace('PARSE_ERROR: ',''); }
        else if (raw === 'EMPTY_RESPONSE') msg = '⚠️ AI 回傳空白回應，請重試';
        else if (raw.includes('quota') || raw.includes('RESOURCE_EXHAUSTED')) msg = '⏳ API 配額已用盡，請稍後再試';
        else if (raw.includes('API_KEY_INVALID') || raw.includes('invalid')) msg = '🔑 API Key 無效';
        else if (raw.includes('429')) msg = '⏳ 請求過於頻繁，請稍候再試';
        resultArea.innerHTML = `<div class="essay-error">${msg}${detail?`<div class="essay-error-detail">${detail}</div>`:''}<div class="essay-error-retry">請點下方按鈕重試</div></div>`;
        submitBtn.disabled = false; submitBtn.textContent = '重新送出';
      }
    });
  },

  _buildVocabPrompt(words) {
    if (words.length < 3) return '<div class="no-api-warning">單字庫需至少 3 個單字才能進行文章撰寫練習</div>';
    return `<div class="essay-words-card">
        <div class="essay-words-top">
          <div class="essay-words-label">請使用以下 3 個單字撰寫文章：</div>
          <button class="essay-reroll-inline" id="essay-reroll">🔀 換一組</button>
        </div>
        <div class="essay-chips-row">
          ${this._pool.map(w => `<div class="essay-chip-pill">
            <div class="essay-chip-top">
              <span class="essay-chip-en">${escapeHTML(w.english)}</span>
              ${w.partOfSpeech ? `<span class="essay-chip-pos">${escapeHTML(w.partOfSpeech)}</span>` : ''}
            </div>
            <div class="essay-chip-zh">${escapeHTML(w.chinese)}</div>
          </div>`).join('')}
        </div>
      </div>`;
  },

  _buildAiTopicArea() {
    const hasTopic = !!this._topic;
    return `<div class="essay-ai-topic-card">
        <div class="essay-ai-topic-label">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0"><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M4.22 4.22l2.12 2.12M17.66 17.66l2.12 2.12M2 12h3M19 12h3M4.22 19.78l2.12-2.12M17.66 6.34l2.12-2.12"/></svg>
          AI 出題
        </div>
        <div id="ai-topic-box" class="essay-ai-topic-box">
          ${hasTopic
            ? `<div style="font-weight:700;color:var(--text-primary);line-height:1.5;margin-bottom:5px">${escapeHTML(this._topic)}</div>`
              + (this._topicZh ? `<div style="font-size:13px;color:var(--text-secondary);line-height:1.5">${escapeHTML(this._topicZh)}</div>` : '')
            : '<span style="color:var(--text-muted)">點擊下方按鈕隨機出一道英文寫作題目</span>'}
        </div>
        <button class="btn-secondary" id="essay-gen-topic-btn" style="margin-top:8px;width:100%">
          ${hasTopic ? '🔄 換一題' : '🎲 隨機出題'}
        </button>
      </div>`;
  },

  _buildAnnotatedEssay(essay, grammar) {
    // Build annotated essay: replace each exact error with red-highlight + green correction
    // Process errors from longest to shortest to avoid overlap issues
    const errors = (grammar || []).filter(g => g.exact && essay.includes(g.exact));
    // Sort by position in essay (first occurrence)
    const sorted = errors.map((g, idx) => ({ ...g, idx, pos: essay.indexOf(g.exact) }))
                         .sort((a, b) => a.pos - b.pos);
    // Build HTML by scanning through essay
    let result = '';
    let cursor = 0;
    for (const g of sorted) {
      const pos = essay.indexOf(g.exact, cursor);
      if (pos < cursor) continue; // already consumed or not found
      // Plain text before this error
      result += this._escapeHtml(essay.slice(cursor, pos));
      // Annotated error
      result += `<a class="err-anchor" href="#err-detail-${g.idx}" id="err-text-${g.idx}">` +
        `<span class="err-orig">${this._escapeHtml(g.exact)}</span>` +
        `<span class="err-fix">${this._escapeHtml(g.corrected)}</span>` +
        `</a>`;
      cursor = pos + g.exact.length;
    }
    result += this._escapeHtml(essay.slice(cursor));
    return result;
  },

  _escapeHtml(str) {
    return str.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
              .replace(/"/g,'&quot;').replace(/\n/g,'<br>');
  },

  _renderFeedback(container, fb, essay, words, pageContainer) {
    const scoreColor = fb.score >= 8 ? 'var(--correct)' : fb.score >= 5 ? '#f5a623' : 'var(--danger)';
    const grammar = (fb.grammar || []).map((g, idx) => ({ ...g, idx }));

    // ── Word check badges ──
    const wordCheckHtml = (fb.wordCheck || words.map(w => ({ word: w.english, used: false, correct: false, note: '' }))).map(w =>
      `<span class="fb-badge ${w.used && w.correct ? 'fb-ok' : w.used ? 'fb-warn' : 'fb-missing'}">
        ${w.used && w.correct ? '✓' : w.used ? '△' : '✗'} ${this._escapeHtml(w.word || '')}
        ${w.note ? `<span class="fb-badge-note"> — ${this._escapeHtml(w.note)}</span>` : ''}
      </span>`).join('');

    // ── Annotated essay ──
    const annotatedEssay = this._buildAnnotatedEssay(essay, grammar);
    const hasErrors = grammar.filter(g => g.exact && essay.includes(g.exact)).length > 0;

    // ── Grammar detail cards (below essay) ──
    const grammarDetailHtml = grammar.length === 0
      ? '<div class="fb-ok-msg">✓ 未發現明顯文法錯誤</div>'
      : grammar.map(g => `
        <div class="err-detail-card" id="err-detail-${g.idx}">
          <div class="err-detail-header">
            <span class="err-detail-num">#${g.idx + 1}</span>
            <a class="err-back-link" href="#err-text-${g.idx}">↑ 回到文章</a>
          </div>
          <div class="err-detail-row">
            <span class="err-detail-label err-label-wrong">✗ 原文</span>
            <span class="err-detail-orig">${this._escapeHtml(g.exact || g.original || '')}</span>
          </div>
          <div class="err-detail-row">
            <span class="err-detail-label err-label-fix">✓ 修正</span>
            <span class="err-detail-fixed">${this._escapeHtml(g.corrected || '')}</span>
          </div>
          ${g.explanation ? `<div class="err-detail-exp">${this._escapeHtml(g.explanation)}</div>` : ''}
        </div>`).join('');

    // ── Suggestions ──
    const suggestHtml = (fb.suggestions || []).map(s => `<div class="essay-fb-suggest">💡 ${this._escapeHtml(s)}</div>`).join('');

    container.innerHTML = `
      <div class="essay-fb-card">
        <div class="essay-fb-score-row-top">
          <div class="essay-fb-score" style="color:${scoreColor}">${fb.score}<span class="essay-score-denom">/10</span></div>
          <div class="essay-fb-comment">${this._escapeHtml(fb.comment || '')}</div>
        </div>

        <div class="essay-fb-section-title">📋 單字使用</div>
        <div class="essay-fb-badges">${wordCheckHtml}</div>

        <div class="essay-fb-section-title">
          📄 批改文章
          ${hasErrors ? '<span class="err-legend"><span class="err-legend-r">紅字</span>=錯誤　<span class="err-legend-g">綠字</span>=修正（點紅字看詳解）</span>' : ''}
        </div>
        <div class="annotated-essay" id="annotated-essay">${annotatedEssay}</div>

        ${grammar.length > 0 ? `
        <div class="essay-fb-section-title" style="margin-top:20px">📝 文法詳解（${grammar.length} 處）</div>
        <div class="grammar-detail-list">${grammarDetailHtml}</div>` : `
        <div class="fb-ok-msg" style="margin-top:12px">✓ 未發現明顯文法錯誤</div>`}

        <div class="essay-fb-section-title" style="margin-top:20px">💬 文章建議</div>
        <div class="essay-fb-suggest-list">${suggestHtml}</div>

        <button class="btn-secondary" id="essay-retry-btn" style="margin-top:20px">再寫一篇</button>
      </div>
    `;
    document.getElementById('essay-retry-btn').addEventListener('click', () => { Router.essayActive = false; this.render(pageContainer, true); });

    // Smooth scroll for anchor links inside the feedback card
    container.querySelectorAll('a.err-anchor, a.err-back-link').forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        const target = document.querySelector(a.getAttribute('href'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  }
};

// ===========================
// AI ASK VIEW
// ===========================
Views.aiAsk = {
  // Generate YYMMDDHHMM id
  _makeId() {
    const d = new Date();
    const yy = String(d.getFullYear()).slice(2).padStart(2,'0');
    const mm = String(d.getMonth()+1).padStart(2,'0');
    const dd = String(d.getDate()).padStart(2,'0');
    const hh = String(d.getHours()).padStart(2,'0');
    const mn = String(d.getMinutes()).padStart(2,'0');
    return yy + mm + dd + hh + mn;
  },

  render(container) {
    const history = DB.getAiAskHistory();
    const hasKey  = !!DB.getApiKey();
    const model   = DB.getModel();
    const modelLabel = (Gemini.AVAILABLE_MODELS.find(m => m.id === model)?.label) || model;

    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="aiask-back-btn">← 返回</button>
        <h1 class="section-title">AI 詢問</h1>
      </div>
      ${renderPracticeModeSelector('aiask')}

      ${!hasKey ? '<div class="no-api-warning">請先在設定頁填入 Gemini API Key 才能使用 AI 詢問</div>' : ''}

      <div class="settings-card" style="margin-bottom:14px">
        <div class="aiask-input-label">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;flex-shrink:0"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          提問（英文文法、句子修改、單字用法…）
        </div>
        <div class="aiask-model-hint">模型：${escapeHTML(modelLabel)}</div>
        <textarea class="aiask-textarea" id="aiask-textarea"
          placeholder="e.g. How do I use 'however' correctly? &#10;Or: Please correct my sentence: I goed to the store yesterday."
          ${!hasKey ? 'disabled' : ''}></textarea>
        <div class="aiask-char-row">
          <span class="aiask-char-count" id="aiask-char-count">0 / 800</span>
          <button class="btn-primary" id="aiask-submit-btn" style="padding:8px 20px;font-size:13px" ${!hasKey ? 'disabled' : ''}>
            送出
          </button>
        </div>
        <div id="aiask-result-area" style="margin-top:10px"></div>
      </div>

      <div style="display:flex;align-items:center;justify-content:space-between;margin:4px 0 8px;padding:0 2px">
        <span style="font-size:13px;font-weight:700;color:var(--text-primary)">詢問記錄 <span style="font-weight:400;color:var(--text-muted)">${history.length} 筆</span></span>
        ${history.length > 1 ? `<button class="btn-sort-toggle" id="aiask-sort-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg>
          新→舊
        </button>` : ''}
      </div>
      <div id="aiask-history-list"></div>
      <div style="height:20px"></div>
    `;

    bindPracticeModeSelector(container, 'aiask');

    document.getElementById('aiask-back-btn')?.addEventListener('click', () => {
      Router.essayActive = false;
      Views.practice.render(container);
    });

    const textarea  = document.getElementById('aiask-textarea');
    const charCount = document.getElementById('aiask-char-count');
    const resultArea= document.getElementById('aiask-result-area');
    const submitBtn = document.getElementById('aiask-submit-btn');

    const askDraft = Drafts.get('aiAsk');
    if (textarea && askDraft) {
      textarea.value = askDraft.slice(0, 800);
      charCount.textContent = `${textarea.value.length} / 800`;
    }

    textarea?.addEventListener('input', () => {
      const len = textarea.value.length;
      charCount.textContent = `${len} / 800`;
      charCount.style.color = len > 720 ? 'var(--danger)' : 'var(--text-muted)';
      Drafts.save('aiAsk', textarea.value);
    });

    submitBtn?.addEventListener('click', async () => {
      const q = (textarea?.value || '').trim();
      if (!q) { showToast('請輸入問題'); return; }
      if (q.length > 800) { showToast('問題最多 800 字'); return; }

      submitBtn.disabled = true;
      resultArea.innerHTML = '<div class="ai-loading"><span class="ai-spinner"></span>AI 回覆中...</div>';

      try {
        const systemPrompt = `You are an English language tutor. Answer the user's English-related questions clearly and helpfully in Traditional Chinese (繁體中文), unless the user asks in English, in which case reply in English. When correcting sentences, show the corrected version and explain why. Be concise but thorough.`;
        const apiKey = DB.getApiKey();
        if (!apiKey) throw new Error('NO_API_KEY');
        const fullPrompt = systemPrompt + '\n\nUser question:\n' + q;
        const body = JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { temperature: 0.5, maxOutputTokens: 8192 }
        });
        let answer = ''; let lastErr = null;
        for (const model of Gemini._getModelList()) {
          try {
            const raw = await Gemini._callModel(model, body, apiKey);
            if (!raw) { lastErr = new Error('EMPTY_RESPONSE'); continue; }
            // Strip thinking tags if any
            answer = raw.replace(/<thinking>[\s\S]*?<\/thinking>/gi, '').trim();
            break;
          } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
            if (err.message === 'NETWORK_ERROR') throw err;
            if (err.fallback) { lastErr = err; continue; }
            throw err;
          }
        }
        if (!answer) throw (lastErr || new Error('API_ERROR'));
        const id = this._makeId();
        DB.addAiAskEntry({ id, question: q, answer, ts: Date.now() });
        Drafts.remove('aiAsk');

        resultArea.innerHTML = `
          <div class="aiask-answer-box">
            <div class="aiask-answer-label">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px;flex-shrink:0"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              AI 回覆
            </div>
            <div class="aiask-answer-text">${nl2br(answer)}</div>
          </div>`;

        if (textarea) textarea.value = '';
        if (charCount) { charCount.textContent = '0 / 800'; charCount.style.color = ''; }

        // Refresh history list
        this._renderHistoryList(container, DB.getAiAskHistory(), 'new');
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
        let msg = 'AI 回覆失敗，請稍後再試';
        if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 API Key';
        else if (err.message?.includes('NETWORK_ERROR')) msg = '網路錯誤';
        resultArea.innerHTML = `<div class="ecdict-no-result">${escapeHTML(msg)}</div>`;
      } finally {
        submitBtn.disabled = false;
      }
    });

    // Sort button
    let sortOrder = 'new';
    document.getElementById('aiask-sort-btn')?.addEventListener('click', () => {
      const btn = document.getElementById('aiask-sort-btn');
      sortOrder = sortOrder === 'new' ? 'old' : 'new';
      btn.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg> ${sortOrder === 'new' ? '新→舊' : '舊→新'}`;
      this._renderHistoryList(container, DB.getAiAskHistory(), sortOrder);
    });

    this._renderHistoryList(container, history, sortOrder);
  },

  _renderHistoryList(container, history, sortOrder) {
    const listEl = document.getElementById('aiask-history-list');
    if (!listEl) return;
    if (!history.length) {
      listEl.innerHTML = '<div style="text-align:center;padding:24px 0;color:var(--text-muted);font-size:13px">尚無詢問記錄</div>';
      return;
    }
    const items = sortOrder === 'old' ? [...history].reverse() : [...history];
    const visible=items.slice(0,this.historyLimit||40);
    listEl.innerHTML = visible.map((e, i) => {
      const id = e.id || '';
      const dateStr = id.length >= 10
        ? `20${id.slice(0,2)}/${id.slice(2,4)}/${id.slice(4,6)} ${id.slice(6,8)}:${id.slice(8,10)}`
        : '—';
      const preview = (e.question||'').slice(0, 70) + ((e.question||'').length > 70 ? '...' : '');
      return `<div class="essay-session-card aiask-card" data-idx="${i}" style="cursor:pointer">
        <div class="essay-session-date">${dateStr}</div>
        <div style="margin-top:4px;font-size:13px;color:var(--text-primary);line-height:1.5">${escapeHTML(preview)}</div>
      </div>`;
    }).join('');

    if(items.length>visible.length){const more=document.createElement('button');more.className='db-load-more';more.textContent=`載入更多（${visible.length} / ${items.length}）`;more.onclick=()=>{this.historyLimit=visible.length+40;this._renderHistoryList(container,history,sortOrder);};listEl.append(more);}
    listEl.querySelectorAll('.aiask-card').forEach((card, i) => {
      card.addEventListener('click', () => {
        const item = sortOrder === 'old' ? [...history].reverse()[i] : history[i];
        this._showDetail(container, item);
      });
    });
  },

  _showDetail(container, item) {
    const id = item.id || '';
    const dateStr = id.length >= 10
      ? `20${id.slice(0,2)}/${id.slice(2,4)}/${id.slice(4,6)} ${id.slice(6,8)}:${id.slice(8,10)}`
      : '—';
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="aiask-detail-back2">← 返回</button>
        <h1 class="section-title">AI 詢問記錄</h1>
      </div>
      <div style="margin-bottom:12px">
        <span style="font-size:13px;color:var(--text-muted)">📅 ${dateStr}</span>
      </div>
      <div class="settings-section-label" style="margin-top:0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        問題
      </div>
      <div class="settings-card" style="white-space:pre-wrap;font-size:14px;line-height:1.7;margin-bottom:0">${escapeHTML(item.question||'')}</div>
      <div class="settings-section-label" style="margin-top:12px">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        AI 回覆
      </div>
      <div class="settings-card" style="font-size:14px;line-height:1.8;margin-bottom:0">${nl2br(item.answer||'')}</div>
      <div style="height:20px"></div>`;
    document.getElementById('aiask-detail-back2')?.addEventListener('click', () => this.render(container));
  }
};

Views.stats = {
  period: 7, chartInstance: null, mode: 'quiz',
  render(container) { this.period = 7; this.mode = 'quiz'; this.renderStats(container); },
  renderStats(container) {
    const allHistory = DB.getHistory();
    const totalSessions = allHistory.length;
    const totalAnswered = allHistory.reduce((s,h)=>s+(h.total||0),0);
    const totalCorrect  = allHistory.reduce((s,h)=>s+(h.correct||0),0);
    const overallPct    = totalAnswered > 0 ? Math.round(totalCorrect/totalAnswered*100) : 0;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select">
          <option value="quiz" ${this.mode==="quiz"?"selected":""}>📝 單字練習</option>
          <option value="essay" ${this.mode==="essay"?"selected":""}>✍️ 文章撰寫</option>
          <option value="reading" ${this.mode==="reading"?"selected":""}>📖 文章閱讀</option>
          <option value="aiask" ${this.mode==="aiask"?"selected":""}>💬 AI 詢問</option>
        </select>
      </div>
      <div class="stats-period-chips">${[7,14,21,30].map(d=>`<button class="chip ${d===this.period?'selected':''}" data-period="${d}">${d+'天'}</button>`).join('')}</div>
      <div class="chart-card"><div class="card-header">答題趨勢</div><div class="chart-wrapper"><canvas id="stats-chart"></canvas></div></div>
      <div class="stats-table-card">
        <div class="stats-table-hint">點擊錯誤數字可查看答錯單字</div>
        <div class="stats-table-scroll">
          <table class="stats-table"><thead><tr><th>日期</th><th>總題數</th><th>正確</th><th>錯誤</th><th>正確率</th></tr></thead><tbody id="stats-tbody"></tbody></table>
        </div>
      </div>

      <!-- ★ 統計摘要：CSV 匯出功能已移至設定頁 -->
      <div class="stats-summary-card">
        <div class="stats-export-summary">
          <div class="stats-export-item"><div class="stats-export-num">${totalSessions}</div><div class="stats-export-label">練習次數</div></div>
          <div class="stats-export-sep"></div>
          <div class="stats-export-item"><div class="stats-export-num">${totalAnswered}</div><div class="stats-export-label">總答題數</div></div>
          <div class="stats-export-sep"></div>
          <div class="stats-export-item"><div class="stats-export-num" style="color:var(--primary)">${overallPct}%</div><div class="stats-export-label">整體正確率</div></div>
        </div>
        <div class="stats-export-note">CSV 匯出請至「設定 → 匯出統計資料」。</div>
      </div>

      <div style="height:20px"></div>
    `;
    document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
      this.mode = e.target.value;
      if (this.mode === 'essay') this.renderEssayStats(container);
      else if (this.mode === 'reading') this.renderReadingStats(container);
      else if (this.mode === 'aiask') this.renderAiAskStats(container);
      else this.renderStats(container);
    });
    // Hide period chips and chart when in essay mode (they'll be shown only for quiz)
    container.querySelectorAll('[data-period]').forEach(btn => btn.addEventListener('click', () => {
      this.period=parseInt(btn.dataset.period);
      container.querySelectorAll('[data-period]').forEach(b=>b.classList.remove('selected'));
      btn.classList.add('selected'); this.updateChart(allHistory);
    }));
    this.updateChart(allHistory);

  },
  updateChart(allHistory) {
    const labels=[]; const now=new Date();
    for(let i=this.period-1;i>=0;i--){ const d=new Date(now); d.setDate(d.getDate()-i); labels.push(`${d.getFullYear()}/${String(d.getMonth()+1).padStart(2,'0')}/${String(d.getDate()).padStart(2,'0')}`); }
    const dataMap={}; allHistory.forEach(h=>{dataMap[h.date]=h;});
    const totalData=labels.map(d=>dataMap[d]?.total||0); const correctData=labels.map(d=>dataMap[d]?.correct||0); const wrongData=labels.map(d=>dataMap[d]?.wrong||0);
    const accuracyData=labels.map((d,i)=>totalData[i]>0?Math.round((correctData[i]/totalData[i])*100):null);
    const shortLabels=labels.map(d=>d.slice(5));
    const tbody=document.getElementById('stats-tbody');
    if(tbody){
      // Reverse for display: newest date on top; chart keeps chronological order
      const revLabels=[...labels].reverse(); const revShort=revLabels.map(d=>d.slice(5));
      tbody.innerHTML=revLabels.map((d,i)=>{ const tot=dataMap[d]?.total||0; const cor=dataMap[d]?.correct||0; const wrg=dataMap[d]?.wrong||0; const pct=tot>0?Math.round((cor/tot)*100):'—'; const rec=dataMap[d]; const hasDetails=rec?.wrongWordDetails?.length>0; return `<tr><td class="date-cell">${revShort[i]}</td><td>${tot||'—'}</td><td class="correct-cell">${tot?cor:'—'}</td><td class="wrong-cell">${tot?(hasDetails?`<span class="wrong-clickable" data-date="${d}">${wrg} ▸</span>`:wrg):'—'}</td><td>${pct==='—'?'—':pct+'%'}</td></tr>`; }).join('');
      tbody.querySelectorAll('.wrong-clickable').forEach(el=>el.addEventListener('click',()=>{const rec=dataMap[el.dataset.date]; if(rec?.wrongWordDetails) this.showWrongModal(el.dataset.date,rec.wrongWordDetails);}));
    }
    if(this.chartInstance) this.chartInstance.destroy();
    const ctx=document.getElementById('stats-chart'); if(!ctx) return;
    this.chartInstance = TrendChart.create(ctx, {
      labels: shortLabels,
      correctData,
      wrongData,
      accuracyData
    });
  },
  renderEssayStats(container) {
    const history = DB.getEssayHistory();

    // Flatten all sessions into a single ordered list (newest first)
    const flatSessions = [];
    history.forEach(h => {
      (h.sessions || []).forEach((s, si) => {
        // Count how many sessions on the same date to label "1st / 2nd ..."
        const dayCount = (h.sessions||[]).length;
        flatSessions.push({ date: h.date, s, si, dayCount });
      });
    });
    // Sort oldest first (ascending by ts / date+si)
    flatSessions.sort((a, b) => {
      const ta = a.s.ts || 0, tb = b.s.ts || 0;
      if (ta !== tb) return tb - ta;
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      return b.si - a.si;
    });

    const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th','10th'];
    const ord = n => ordinals[n] || `${n+1}th`;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select">
          <option value="quiz">📝 單字練習</option>
          <option value="essay" selected>✍️ 文章撰寫</option>
          <option value="reading">📖 文章閱讀</option>
          <option value="aiask">💬 AI 詢問</option>
        </select>
      </div>
      ${flatSessions.length > 0 ? `<div class="rec-header-styled">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">次序</div>
        <div class="rec-header-content" style="text-align:center">題目</div>
        <div class="rec-header-score" style="text-align:center">分數</div>
        <div></div>
      </div>` : ''}
      <div class="rec-list-scroll"><div class="rec-list">
        ${flatSessions.length === 0
          ? '<div class="essay-stats-empty">尚無文章撰寫記錄<br><span style="font-size:12px;opacity:0.6">前往練習 → 文章撰寫開始練習</span></div>'
          : flatSessions.slice(0,this.essayHistoryLimit||40).map((item, fi) => {
              const { date, s, si } = item;
              let score = null;
              try { const f = s.feedback ? JSON.parse(s.feedback) : null; score = f?.score ?? null; } catch {}
              const scoreColor = score !== null ? (score>=8?'var(--correct)':score>=5?'#f5a623':'var(--danger)') : 'var(--text-muted)';
              const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '';
              const isAiMode  = (s.essayMode === 'ai');
              const wordList  = (s.words||[]).map(w=>w.english).join('、');
              // Build a meaningful display: show words + topic if available
              let promptStr, promptStyle;
              if (isAiMode) {
                const topicPart = s.topic ? s.topic.slice(0, 50) + (s.topic.length > 50 ? '…' : '') : '';
                const wordPart  = wordList ? `[${wordList}]` : '';
                promptStr = [topicPart, wordPart].filter(Boolean).join(' ') || '— AI 出題 —';
                promptStyle = 'font-style:italic;color:var(--primary)';
              } else {
                promptStr = wordList || '—';
                promptStyle = '';
              }
              const dateShort = date.replace(/\//g,'/');
              return `<div class="rec-row" data-fi="${fi}">
                <div class="rec-date">${dateShort}<br>${timeStr||'—'}</div>
                <div class="rec-ord">${ord(si)}${isAiMode?'<br><span class="essay-mode-tag">AI</span>':''}</div>
                <div class="rec-content" style="${promptStyle}">${escapeHTML(promptStr)}</div>
                <div class="rec-score" style="color:${scoreColor}">${score !== null ? score+'/10' : '—'}</div>
                <div class="rec-arrow">▸</div>
              </div>`;
            }).join('')}
      </div></div>
      <div style="height:20px"></div>
    `;

    document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
      this.mode = e.target.value;
      if (this.mode === 'quiz') this.renderStats(container);
      else if (this.mode === 'reading') this.renderReadingStats(container);
      else if (this.mode === 'aiask') this.renderAiAskStats(container);
    });

    container.querySelectorAll('.rec-row').forEach(row => {
      row.addEventListener('click', () => {
        const item = flatSessions[parseInt(row.dataset.fi)];
        if (item) this.renderEssaySessionDetail(container, item, flatSessions);
      });
    });
    if(flatSessions.length>(this.essayHistoryLimit||40)){const more=document.createElement('button');more.className='db-load-more';more.textContent=`載入更多（${this.essayHistoryLimit||40} / ${flatSessions.length}）`;more.onclick=()=>{this.essayHistoryLimit=(this.essayHistoryLimit||40)+40;const scroll=document.getElementById('view-container').scrollTop;this.renderEssayStats(container);document.getElementById('view-container').scrollTop=scroll;};container.querySelector('.rec-list').append(more);}
  },

  renderEssaySessionDetail(container, item, flatSessions) {
    const { date, s, si } = item;
    const ordinals = ['1st','2nd','3rd','4th','5th','6th','7th','8th','9th','10th'];
    const ord = n => ordinals[n] || `${n+1}th`;
    const wordList = (s.words||[]).map(w=>w.english).join('、');

    let fb = null; try { fb = s.feedback ? JSON.parse(s.feedback) : null; } catch {}
    const grammar = (fb?.grammar || []).map((g, i) => ({ ...g, idx: i }));
    const annotatedHtml = s.essay && grammar.length
      ? Views.essay._buildAnnotatedEssay(s.essay, grammar)
      : nl2br(s.essay || '');

    const scoreColor = fb?.score >= 8 ? 'var(--correct)' : fb?.score >= 5 ? '#f5a623' : 'var(--danger)';
    const wordCheckHtml = (fb?.wordCheck || (s.words||[]).map(w=>({word:w.english,used:false,correct:false}))).map(w =>
      `<span class="fb-badge ${w.used&&w.correct?'fb-ok':w.used?'fb-warn':'fb-missing'}">${w.used&&w.correct?'✓':'✗'} ${escapeHTML(w.word || '')}</span>`
    ).join('');
    const hasErrors = grammar.some(g => g.exact && (s.essay||'').includes(g.exact));
    const grammarHtml = grammar.length === 0
      ? '<div class="fb-ok-msg">✓ 未發現明顯文法錯誤</div>'
      : grammar.map(g => `
          <div class="err-detail-card" id="err-detail-${g.idx}">
            <div class="err-detail-header">
              <span class="err-detail-num">#${g.idx+1}</span>
              <a class="err-back-link" href="#err-text-${g.idx}">↑ 回到文章</a>
            </div>
            <div class="err-detail-row"><span class="err-detail-label err-label-wrong">✗ 原文</span><span class="err-detail-orig">${escapeHTML(g.exact||g.original||'')}</span></div>
            <div class="err-detail-row"><span class="err-detail-label err-label-fix">✓ 修正</span><span class="err-detail-fixed">${escapeHTML(g.corrected||'')}</span></div>
            ${g.explanation?`<div class="err-detail-exp">${nl2br(g.explanation)}</div>`:''}
          </div>`).join('');
    const suggestHtml = (fb?.suggestions||[]).map(sg => `<div class="essay-fb-suggest">💡 ${nl2br(sg)}</div>`).join('');
    const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW',{hour:'2-digit',minute:'2-digit',second:'2-digit'}) : '';

    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="essay-detail-back">← 返回列表</button>
        <h1 class="section-title" style="font-size:16px">${date} ${ord(si)}${timeStr ? ' · '+timeStr : ''}</h1>
      </div>
      <div class="essay-detail-card">
        ${s.essayMode === 'ai'
          ? '<div class="essay-detail-section-title">📌 題目</div>'
            + '<div style="font-size:14px;line-height:1.7;color:var(--text-primary);margin-bottom:4px;font-style:italic">'
            + escapeHTML(s.topic||'AI 出題') + '</div>'
            + (wordList ? '<div class="essay-detail-section-title">📖 使用單字</div>'
              + '<div class="essay-fb-badges">' + wordCheckHtml + '</div>' : '')
          : '<div class="essay-detail-section-title">📖 使用單字</div>'
            + '<div class="essay-fb-badges">' + wordCheckHtml + '</div>'}

        <div class="essay-detail-section-title">
          📝 撰寫的文章（含批改標注）
          ${hasErrors ? '<span class="err-legend"><span class="err-legend-r">紅字</span>=錯誤　<span class="err-legend-g">綠字</span>=修正（點紅字看詳解）</span>' : ''}
        </div>
        <div class="annotated-essay history-annotated">${annotatedHtml}</div>

        ${fb ? `
          <div class="essay-fb-score-row">
            <span>AI 評分</span>
            <span class="essay-detail-score" style="color:${scoreColor}">${fb.score}/10</span>
          </div>
          <div class="essay-fb-comment">${nl2br(fb.comment||'')}</div>
          ${grammar.length > 0 ? `
            <div class="essay-detail-section-title">📋 文法詳解（${grammar.length} 處）</div>
            <div class="grammar-detail-list">${grammarHtml}</div>` : '<div class="fb-ok-msg" style="margin-top:12px">✓ 未發現明顯文法錯誤</div>'}
          <div class="essay-detail-section-title">💬 文章建議</div>
          <div class="essay-fb-suggest-list">${suggestHtml}</div>
        ` : '<div class="essay-no-fb">無 AI 批改記錄</div>'}
      </div>
      <div style="height:20px"></div>
    `;

    document.getElementById('essay-detail-back').addEventListener('click', () => this.renderEssayStats(container));
    container.querySelectorAll('a.err-anchor, a.err-back-link').forEach(a => {
      a.addEventListener('click', e => {
        e.preventDefault();
        const target = document.querySelector(a.getAttribute('href'));
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    });
  },

  renderAiAskStats(container) {
    const history = DB.getAiAskHistory();
    const statsModeSel = `
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select">
          <option value="quiz">📝 單字練習</option>
          <option value="essay">✍️ 文章撰寫</option>
          <option value="reading">📖 文章閱讀</option>
          <option value="aiask" selected>💬 AI 詢問</option>
        </select>
      </div>`;

    if (history.length === 0) {
      container.innerHTML = `
        <div class="section-header"><h1 class="section-title">練習統計</h1></div>
        ${statsModeSel}
        <div class="db-empty" style="margin-top:32px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" style="display:block;margin:auto;width:40px;height:40px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
          <div class="db-empty-title" style="margin-top:10px">尚無 AI 詢問記錄</div>
          <div class="db-empty-sub">前往練習頁的「💬 AI 詢問」開始提問</div>
        </div>
        <div style="height:20px"></div>`;
      document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
        this.mode = e.target.value;
        if (this.mode === 'quiz') this.renderStats(container);
        else if (this.mode === 'essay') this.renderEssayStats(container);
        else if (this.mode === 'reading') this.renderReadingStats(container);
      });
      return;
    }

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      ${statsModeSel}
      <div style="display:flex;align-items:center;justify-content:space-between;margin:12px 0 8px;padding:0 2px">
        <span style="font-size:13px;color:var(--text-secondary)">共 ${history.length} 筆詢問</span>
        <button class="btn-sort-toggle" id="aiask-sort-btn">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg>
          新→舊
        </button>
      </div>
      <div class="rec-header-styled" id="aiask-list-header" style="display:none">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">次序</div>
        <div class="rec-header-content" style="text-align:center">問題</div>
        <div class="rec-header-score" style="text-align:center">類別</div>
        <div></div>
      </div>
      <div class="rec-list-scroll"><div id="aiask-list" class="rec-list"></div></div>
      <div style="height:20px"></div>`;

    document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
      this.mode = e.target.value;
      if (this.mode === 'quiz') this.renderStats(container);
      else if (this.mode === 'essay') this.renderEssayStats(container);
      else if (this.mode === 'reading') this.renderReadingStats(container);
    });

    let sortOrder = 'new';
    const renderList = () => {
      const listEl = document.getElementById('aiask-list');
      const headerEl = document.getElementById('aiask-list-header');
      if (!listEl) return;
      const items = sortOrder === 'new' ? [...history] : [...history].reverse();
      const visible=items.slice(0,this.aiHistoryLimit||40);
      listEl.innerHTML = visible.map((e, i) => {
        const preview = (e.question||'').slice(0, 70) + ((e.question||'').length > 70 ? '...' : '');
        const id2 = e.id || '';
        const d2 = id2.length >= 10 ? '20' + id2.slice(0,2) + '/' + id2.slice(2,4) + '/' + id2.slice(4,6) : '—';
        const t2 = id2.length >= 10 ? id2.slice(6,8) + ':' + id2.slice(8,10) : '';
        return '<div class="rec-row aiask-card" data-idx="' + i + '">'
          + '<div class="rec-date">' + d2 + '<br>' + t2 + '</div>'
          + '<div class="rec-ord" style="color:var(--text-muted)">—</div>'
          + '<div class="rec-content">' + escapeHTML(preview) + '</div>'
          + '<div class="rec-score" style="color:var(--text-muted)">—</div>'
          + '<div class="rec-arrow">▸</div>'
          + '</div>';
      }).join('');

      if (headerEl) headerEl.style.display = items.length > 0 ? '' : 'none';
      if(items.length>visible.length){const more=document.createElement('button');more.className='db-load-more';more.textContent=`載入更多（${visible.length} / ${items.length}）`;more.onclick=()=>{this.aiHistoryLimit=visible.length+40;renderList();};listEl.append(more);}
    listEl.querySelectorAll('.aiask-card').forEach((card, i) => {
        card.addEventListener('click', () => {
          const item = sortOrder === 'new' ? history[i] : [...history].reverse()[i];
          this.renderAiAskDetail(container, item);
        });
      });
    };

    document.getElementById('aiask-sort-btn')?.addEventListener('click', () => {
      const btn = document.getElementById('aiask-sort-btn');
      sortOrder = sortOrder === 'new' ? 'old' : 'new';
      btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:13px;height:13px"><path d="M3 6h18M7 12h10M11 18h2"/></svg> ' + (sortOrder === 'new' ? '新→舊' : '舊→新');
      renderList();
    });

    renderList();
  },

  renderAiAskDetail(container, item) {
    const id = item.id || '';
    const dateStr = id.length >= 10
      ? '20' + id.slice(0,2) + '/' + id.slice(2,4) + '/' + id.slice(4,6) + ' ' + id.slice(6,8) + ':' + id.slice(8,10)
      : '—';
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="aiask-detail-back">← 返回</button>
        <h1 class="section-title">AI 詢問記錄</h1>
      </div>
      <div style="margin-bottom:12px">
        <span style="font-size:13px;color:var(--text-muted)">📅 ${dateStr}</span>
      </div>
      <div class="settings-section-label" style="margin-top:0">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        問題
      </div>
      <div class="settings-card" style="white-space:pre-wrap;font-size:14px;line-height:1.7;margin-bottom:0">${escapeHTML(item.question||'')}</div>
      <div class="settings-section-label" style="margin-top:12px">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
        AI 回覆
      </div>
      <div class="settings-card" style="font-size:14px;line-height:1.8;margin-bottom:0">${nl2br(item.answer||'')}</div>
      <div style="height:20px"></div>`;
    document.getElementById('aiask-detail-back')?.addEventListener('click', () => this.renderAiAskStats(container));
  },


  renderReadingStats(container) {
    const history = DB.readingSessions();
    const flatSessions = [];
    history.forEach(h => (h.sessions || []).forEach((session, si) => flatSessions.push({ date: h.date, s: session, si })));
    flatSessions.sort((a, b) => (b.s.ts || 0) - (a.s.ts || 0) || b.date.localeCompare(a.date));
    const total = flatSessions.length;
    const avg = total ? Math.round(flatSessions.reduce((sum, x) => sum + (Number(x.s.score) || 0), 0) / total) : 0;

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">練習統計</h1></div>
      <div class="stats-mode-bar">
        <select class="stats-mode-select" id="stats-mode-select">
          <option value="quiz">📝 單字練習</option>
          <option value="essay">✍️ 文章撰寫</option>
          <option value="reading" selected>📖 文章閱讀</option>
          <option value="aiask">💬 AI 詢問</option>
        </select>
      </div>
      <details class="archive-panel"><summary>每日新知 · 閱讀記錄</summary><section class="daily-reader"></section></details>
      <div class="reading-stats-summary">
        <div><strong>${total}</strong><span>測驗次數</span></div>
        <div><strong>${avg}</strong><span>平均分數</span></div>
      </div>
      ${flatSessions.length > 0 ? `<div class="rec-header-styled">
        <div style="text-align:center">日期 / 時間</div>
        <div style="text-align:center">正確</div>
        <div class="rec-header-content" style="text-align:center">使用單字</div>
        <div class="rec-header-score" style="text-align:center">分數</div>
        <div></div>
      </div>` : ''}
      <div class="rec-list-scroll"><div class="rec-list">
        ${flatSessions.length === 0
          ? '<div class="essay-stats-empty">尚無文章閱讀測驗記錄<br><span style="font-size:12px;opacity:0.6">前往練習 → 文章閱讀測驗開始練習</span></div>'
          : flatSessions.slice(0,this.readingHistoryLimit||40).map((item, i) => {
              const s = item.s;
              const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : '';
              const words = (s.words || []).map(w => w.english || w.word || '').filter(Boolean).join('、') || '—';
              const score = Number(s.score) || 0;
              const scoreColor = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
              return `<div class="rec-row reading-stat-row" data-idx="${i}">
                <div class="rec-date">${escapeHTML(item.date)}<br>${escapeHTML(timeStr || '—')}</div>
                <div class="rec-ord">${Number(s.correct)||0}/${Number(s.total)||5}</div>
                <div class="rec-content">${escapeHTML(words)}</div>
                <div class="rec-score" style="color:${scoreColor}">${score}/100</div>
                <div class="rec-arrow">▸</div>
              </div>`;
            }).join('')}
      </div></div>
      <div style="height:20px"></div>
    `;

    const panel=container.querySelector('.archive-panel');
    panel.ontoggle=()=>{const root=panel.querySelector('.daily-reader');if(panel.open)attachDaily(root,readingDeps(),'log');else {root.dispose?.();root.replaceChildren();}};
    document.getElementById('stats-mode-select')?.addEventListener('change', (e) => {
      this.mode = e.target.value;
      if (this.mode === 'quiz') this.renderStats(container);
      else if (this.mode === 'essay') this.renderEssayStats(container);
      else if (this.mode === 'aiask') this.renderAiAskStats(container);
      else this.renderReadingStats(container);
    });
    container.querySelectorAll('.reading-stat-row').forEach(row => {
      row.addEventListener('click', () => {
        const item = flatSessions[parseInt(row.dataset.idx)];
        if (item) this.renderReadingSessionDetail(container, item);
      });
    });
    if(flatSessions.length>(this.readingHistoryLimit||40)){const more=document.createElement('button');more.className='db-load-more';more.textContent=`載入更多（${this.readingHistoryLimit||40} / ${flatSessions.length}）`;more.onclick=()=>{this.readingHistoryLimit=(this.readingHistoryLimit||40)+40;const scroll=document.getElementById('view-container').scrollTop;this.renderReadingStats(container);document.getElementById('view-container').scrollTop=scroll;};container.querySelector('.rec-list').append(more);}
  },

  renderReadingSessionDetail(container, item) {
    const s = item.s || {};
    const score = Number(s.score) || 0;
    const scoreColor = score >= 80 ? 'var(--correct)' : score >= 60 ? '#f5a623' : 'var(--danger)';
    const timeStr = s.ts ? new Date(s.ts).toLocaleTimeString('zh-TW', { hour:'2-digit', minute:'2-digit', second:'2-digit' }) : '';
    const answers = s.answers || {};
    const questions = s.questions || [];
    const baseWords = (Array.isArray(s.words) && s.words.length ? s.words : questions.map(q => ({ english: q.word || '', chinese: q.chinese || '', partOfSpeech: q.partOfSpeech || '' })));
    const readingWords = baseWords.map((w, i) => {
      const q = questions[i] || {};
      return {
        ...w,
        english: w.english || w.word || q.word || '',
        word: w.word || w.english || q.word || '',
        chinese: w.chinese || q.chinese || '',
        partOfSpeech: w.partOfSpeech || q.partOfSpeech || ''
      };
    });
    const wordSummary = readingWords.map(w => w.english || w.word || '').filter(Boolean).join('、');
    container.innerHTML = `
      <div class="section-header">
        <button class="back-link" id="reading-detail-back">← 返回列表</button>
        <h1 class="section-title" style="font-size:16px">${escapeHTML(item.date)} ${escapeHTML(timeStr ? ' · ' + timeStr : '')}</h1>
      </div>
      <div class="reading-detail-card">
        <div class="reading-result-score" style="color:${scoreColor}">${score}<span>/100</span></div>
        <div class="reading-result-text">答對 ${Number(s.correct)||0} / ${Number(s.total)||5} 題</div>
        ${wordSummary ? `<div class="essay-detail-section-title">📖 使用單字</div><div class="essay-fb-badges">${wordSummary.split('、').map(w => `<span class="fb-badge fb-ok">${escapeHTML(w)}</span>`).join('')}</div>` : ''}
        <div class="reading-section-title-row reading-history-article-title-row">
          <div class="essay-detail-section-title">AI 生成文章</div>
          <button class="reading-article-zh-btn" id="reading-stat-article-zh-btn" aria-expanded="false">顯示中文</button>
        </div>
        <div class="reading-article history-annotated">${Views.readingQuiz._buildArticleHtml(s.article || '', readingWords, { interactive: false })}</div>
        <div class="reading-article-zh-panel" id="reading-stat-article-zh-panel" hidden>
          <div class="reading-article-zh-panel-head">
            <span>中文翻譯</span>
            <span>可與上方英文文章對照閱讀</span>
          </div>
          <div class="reading-article reading-article-zh" id="reading-stat-article-zh-content"></div>
        </div>
        <div class="essay-detail-section-title">作答結果</div>
        <div class="reading-history-q-list">
          ${questions.map((q, i) => {
            const selected = answers[i] || '';
            const correct = String(q.correctSynonym || '');
            const ok = selected && selected.toLowerCase() === correct.toLowerCase();
            return `<div class="reading-history-q ${ok ? 'ok' : 'ng'}">
              <div class="reading-history-q-head"><strong>Q${i + 1}. ${escapeHTML(q.word || '')}</strong><span>${ok ? '✓ 20分' : '✗ 0分'}</span></div>
              <div class="reading-history-q-line">你的答案：${escapeHTML(selected || '—')}</div>
              <div class="reading-history-q-line">正確同義字：${escapeHTML(correct || '—')}</div>
            </div>`;
          }).join('')}
        </div>
      </div>
      <div style="height:20px"></div>
    `;
    document.getElementById('reading-detail-back')?.addEventListener('click', () => this.renderReadingStats(container));
    document.getElementById('reading-stat-article-zh-btn')?.addEventListener('click', () => this.showReadingStatTranslation(item, readingWords));
  },

  _setReadingStatTranslationPanel({ open, html = '', loading = false, errorHtml = '' } = {}) {
    const panel = document.getElementById('reading-stat-article-zh-panel');
    const content = document.getElementById('reading-stat-article-zh-content');
    const btn = document.getElementById('reading-stat-article-zh-btn');
    if (!panel || !content || !btn) return;
    panel.hidden = !open;
    panel.classList.toggle('show', !!open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.textContent = open ? '收合中文' : '顯示中文';
    if (loading) {
      content.innerHTML = `<div class="reading-loading"><div class="loading-dots"><span></span><span></span><span></span></div><span>AI 正在翻譯文章...</span></div>`;
    } else if (errorHtml) {
      content.innerHTML = errorHtml;
    } else if (html) {
      content.innerHTML = html;
    }
  },

  async showReadingStatTranslation(item, readingWords) {
    const s = item?.s || {};
    const panel = document.getElementById('reading-stat-article-zh-panel');
    const btn = document.getElementById('reading-stat-article-zh-btn');
    if (!panel || !btn) return;
    if (!panel.hidden && panel.classList.contains('show')) {
      this._setReadingStatTranslationPanel({ open: false });
      return;
    }
    if (!s.article) {
      this._setReadingStatTranslationPanel({ open: true, errorHtml: '<div class="essay-error">此筆紀錄沒有文章內容，無法翻譯。</div>' });
      return;
    }
    if (s.articleZh) {
      this._setReadingStatTranslationPanel({
        open: true,
        html: Views.readingQuiz._buildArticleZhHtml(s.articleZh, readingWords)
      });
      panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }
    this._setReadingStatTranslationPanel({ open: true, loading: true });
    panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    if (btn) btn.disabled = true;
    try {
      const zh = await Gemini.translateReadingArticle(s.article, readingWords);
      s.articleZh = zh;
      const history = DB.getReadingQuizHistory();
      const day = history.find(h => h.date === item.date);
      const target = day?.sessions?.find(x => String(x.id || x.ts || '') === String(s.id || s.ts || '') || (x.ts && s.ts && Number(x.ts) === Number(s.ts)));
      if (target) {
        target.articleZh = zh;
        DB.saveReadingQuizHistory(history);
      }
      this._setReadingStatTranslationPanel({
        open: true,
        html: Views.readingQuiz._buildArticleZhHtml(zh, readingWords)
      });
    } catch (err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
      let msg = '文章翻譯失敗，請稍後重試';
      if (err.message === 'NO_API_KEY') msg = '請先在設定頁填入 Gemini API Key';
      else if (err.message === 'NETWORK_ERROR') msg = '網路連線失敗，請確認連線後重試';
      this._setReadingStatTranslationPanel({
        open: true,
        errorHtml: `<div class="essay-error">${escapeHTML(msg)}<div class="essay-error-detail">${escapeHTML(err.message || '')}</div></div>`
      });
    } finally {
      if (btn) btn.disabled = false;
    }
  },

  showWrongModal(date, wrongWordDetails) {
    Modal.show(`<div class="modal-handle"></div><div class="modal-title">${escapeHTML(date)} 答錯的單字</div><div style="font-size:13px;color:var(--text-muted);margin-bottom:12px">共 ${wrongWordDetails.length} 個</div><div style="max-height:55vh;overflow-y:auto;">${wrongWordDetails.map(w=>`<div class="wrong-word-card" style="margin-bottom:8px"><div class="wrong-word-en">${escapeHTML(w.english)}</div><div class="wrong-word-meta"><span class="wrong-word-pos">${escapeHTML(w.partOfSpeech)}</span><span class="wrong-word-zh">${escapeHTML(w.chinese)}</span></div></div>`).join('')}</div><div style="margin-top:16px"><button class="modal-btn-cancel" id="close-wrong-modal" style="width:100%">關閉</button></div>`);
    document.getElementById('close-wrong-modal').addEventListener('click', () => Modal.hide());
  }
};

// ===========================
// SETTINGS VIEW — v1.4 layout
// ===========================
Views.settings = {
  render(container) {
    const savedKey    = DB.getApiKey();
    const hasKey      = !!savedKey;
    const savedModel  = DB.getModel();
    const clientId    = DB.getGDriveClientId();
    const folderId    = DB.getGDriveFolderId();
    const signedIn    = GDrive.isSignedIn();
    const sessionStatus = GDrive.getSessionStatus();
    const remembered  = sessionStatus === 'remembered';
    const email       = GDrive.getUserEmail();
    const emailLabel  = email || 'Google 帳戶';
    const lastSync    = DB.getGDriveLastSync();
    const autoSync    = DB.getGDriveAutoSync();
    const versionState = AppUpdater.getState();
    const storageState = AppStorage.getStatus();
    const themeMode = Theme.get();
    const soundState = Sound.getStatus();
    const reminderSettings = DailyReminder.getSettings();
    const reminderCapabilities = DailyReminder.getCapabilities();
    const reminderStatusClass = reminderSettings.enabled && reminderCapabilities.permission === 'granted'
      ? 'is-enabled'
      : reminderCapabilities.permission === 'denied' ? 'has-error' : '';
    const reminderStatusText = !reminderCapabilities.supported
      ? '此瀏覽器不支援 Web Push'
      : reminderCapabilities.needsInstall
        ? '請先加入 iPhone 主畫面，再由主畫面開啟'
        : !reminderCapabilities.backendConfigured
          ? '推播後端尚未設定'
          : reminderCapabilities.permission === 'denied'
            ? 'iOS 通知權限已關閉'
            : reminderSettings.enabled
              ? `已啟用，每日 ${reminderSettings.time} 提醒`
              : '尚未啟用每日提醒';

    const svgG  = '<svg viewBox="0 0 24 24" width="16" height="16" style="flex-shrink:0"><path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/><path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/><path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"/><path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/></svg>';
    const svgUp = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px"><polyline points="16 16 12 12 8 16"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.39 18.39A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/></svg>';
    const svgDn = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" style="width:14px;height:14px"><polyline points="8 17 12 21 16 17"/><line x1="12" y1="12" x2="12" y2="21"/><path d="M20.88 18.09A5 5 0 0 0 18 9h-1.26A8 8 0 1 0 3 16.3"/></svg>';

    if(!container.isConnected)return;
    const scroll=container.parentElement.scrollTop;
    const drafts=[...container.querySelectorAll('input[id]:not([type=file]):not([type=checkbox])')].filter(el=>el.value!==el.defaultValue).map(el=>[el.id,el.value]);
    const studyDays         = StudyStreak.getDays();
    const streakSummary     = StudyStreak.getSummary();
    const streakSyncState   = StudyStreak.getSyncState();
    const dateTag           = todayStr().replace(/\//g,'-');
    const compactDateTag    = todayStr().replace(/\D/g,'');

    container.innerHTML = `
      <div class="section-header"><h1 class="section-title">設定</h1></div>
      <div class="settings-wrap">

        <!-- ★ 1. Google Drive 同步狀態（最上方） -->
        <div class="settings-section-label" style="margin-top:0">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
          Google Drive 雲端同步
        </div>
        <div class="settings-card">
          ${(signedIn || remembered) ? `
            <div class="fb-status-row">
              <div class="fb-status-dot ${signedIn ? 'connected' : 'disconnected'}"></div>
              <span class="fb-status-text">${signedIn ? '已登入' : '已記住帳號・使用雲端功能時授權'}：${escapeHTML(emailLabel)}</span>
            </div>
            ${lastSync ? '<div class="fb-last-sync" style="margin-bottom:10px">上次同步：' + lastSync + '</div>' : ''}
            <div class="settings-btn-row" style="margin-bottom:10px">
              <button class="btn-fb-upload" id="gd-upload-btn" style="flex:1">${svgUp} 上傳備份</button>
              <button class="btn-fb-download" id="gd-download-btn" style="flex:1">${svgDn} 還原備份</button>
            </div>
            <label class="fb-auto-sync-row">
              <input type="checkbox" id="gd-auto-sync"${autoSync ? ' checked' : ''}>
              <span>每次開啟 APP 自動同步（雲端資料較多才自動還原）</span>
            </label>
            <div class="study-streak-sync-row">
              <div class="study-streak-sync-copy">
                <strong>跨裝置練習天數</strong>
                <small id="study-streak-sync-status">${streakSyncState.pending ? '本機有待同步的練習天數' : streakSyncState.lastSync ? '練習天數已同步：' + escapeHTML(new Date(streakSyncState.lastSync).toLocaleString('zh-TW')) : '練習天數尚未同步'}</small>
              </div>
              <button class="btn-secondary" id="gd-streak-sync-btn" type="button">立即同步</button>
            </div>
            <div class="settings-action-grid">
            <button class="btn-secondary" id="local-recovery-btn" >本機復原點</button>
            <button class="btn-fb-signout-bottom" id="gd-signout-btn" >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
              登出 Google
            </button>
            </div>
            ${remembered ? '<div class="settings-tip" style="margin-top:8px">開啟 APP 後會直接進入主畫面並嘗試無畫面續登入；上傳/還原也不需要先另外按登入。僅在 Google 判定授權已失效時才會顯示官方授權畫面。</div>' : ''}
          ` : `
            <div class="fb-status-row" style="margin-bottom:8px">
              <div class="fb-status-dot disconnected"></div>
              <span class="fb-status-text">${clientId ? '尚未登入 Google' : '請先在下方填入 OAuth Client ID'}</span>
            </div>
            ${clientId ? '<button class="btn-fb-signin" id="gd-signin-btn" style="width:100%;padding:9px 12px;font-size:13px">' + svgG + ' 使用 Google 帳號登入</button>' : ''}
            <div class="settings-tip" style="margin-top:8px;margin-bottom:0">登入後可將資料備份至 Google Drive，也可在雲端資料較多時自動同步到本機。設定請見下方。</div>
          `}
        </div>

        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="5"/><path d="M12 1v2m0 18v2M4.2 4.2l1.4 1.4m12.8 12.8 1.4 1.4M1 12h2m18 0h2M4.2 19.8l1.4-1.4M18.4 5.6l1.4-1.4"/></svg>
          外觀主題
        </div>
        <div class="settings-card theme-setting-card">
          <div><strong>介面顯示</strong><small>選擇後立即套用並記住設定</small></div>
          <select id="ui-theme-select" class="form-select" aria-label="外觀主題">
            <option value="dark" ${themeMode==='dark'?'selected':''}>深色</option>
            <option value="light" ${themeMode==='light'?'selected':''}>淺色</option>
            <option value="system" ${themeMode==='system'?'selected':''}>跟隨系統</option>
          </select>
        </div>

        <!-- 2. 一鍵匯出全部 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:15px;height:15px"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4" stroke-width="1.5"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.2"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.2"/></svg>
          一鍵匯出全部
        </div>
        <div class="settings-card">
          <div class="one-click-export-desc">同時匯出單字庫、例句庫、統計資料、練習天數、文章閱讀測驗、文章撰寫與 AI 詢問記錄，方便備份或跨裝置移轉。</div>
          <div class="one-click-summary-grid one-click-summary-grid-compact">
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
              <div class="oc-stat-num"><span data-stat="totalWords">…</span></div><div class="oc-stat-label">單字</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              <div class="oc-stat-num"><span data-stat="totalSentences">…</span></div><div class="oc-stat-label">例句</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
              <div class="oc-stat-num"><span data-stat="totalStats">…</span></div><div class="oc-stat-label">統計</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 4h20v14H6l-4 4V4z"/><path d="M7 9h10"/><path d="M7 13h6"/></svg>
              <div class="oc-stat-num"><span data-stat="totalReading">…</span></div><div class="oc-stat-label">閱讀測驗</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>
              <div class="oc-stat-num"><span data-stat="totalEssay">…</span></div><div class="oc-stat-label">文章</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              <div class="oc-stat-num"><span data-stat="totalAiAsk">…</span></div><div class="oc-stat-label">AI 詢問</div>
            </div>
            <div class="oc-stat-cell">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2s1 4-2 6c-2 1-3-1-3-1s-4 4-2 9a6 6 0 0 0 12 0c1-4-2-7-5-8 1-2 0-4 0-6z"/></svg>
              <div class="oc-stat-num" id="settings-streak-total">${streakSummary.totalDays}</div><div class="oc-stat-label">練習天數</div>
            </div>
          </div>
          <div class="settings-action-grid settings-transfer-actions">
          <button class="btn-one-click-export" id="one-click-export-btn">
            <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:20px;height:20px"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4" stroke-width="1.5"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.2"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.2"/></svg>
            匯出全部
          </button>
          <button class="btn-one-click-import" id="one-click-import-btn">
            <svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg" style="width:20px;height:20px"><path d="M2 7C2 5.9 2.9 5 4 5H10L12 7H20C21.1 7 22 7.9 22 9V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V7Z" fill="#f5a623" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/><path d="M2 10H22V18C22 19.1 21.1 20 20 20H4C2.9 20 2 19.1 2 18V10Z" fill="#ffc84a" stroke="#d4891a" stroke-width="1.5" stroke-linejoin="round"/></svg>
            匯入 CSV／ZIP
          </button>
          </div>
          <div class="one-click-import-hint">可選取各類資料 CSV（包含練習天數），或直接選取備份 ZIP 檔一鍵還原</div>
        </div>

        <!-- 3. 折疊資訊：預設收合 -->
        <div class="settings-section-label settings-collapse-group-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M3 4h18"/><path d="M3 10h18"/><path d="M3 16h18"/><path d="M3 22h18"/></svg>
          資料狀態與管理
        </div>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/><path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/></svg>
              單字資料庫
            </span>
            <span class="settings-collapse-count"><span data-stat="totalWords">…</span> 個</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-stat="totalWords">…</span></div>
              <div class="settings-stat-label">個單字</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-vocab-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-vocab-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>
              每日例句
            </span>
            <span class="settings-collapse-count"><span data-stat="totalSentences">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num"><span data-stat="aiCount">…</span></div>
                <div class="sentence-stat-label">AI 生成</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#3366cc"><span data-stat="importedCount">…</span></div>
                <div class="sentence-stat-label">CSV 匯入</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#e67e00"><span data-stat="totalSentences">…</span></div>
                <div class="sentence-stat-label">合計（去重）</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-sentences-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-sentences-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
              練習統計
            </span>
            <span class="settings-collapse-count"><span data-stat="totalStats">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-stat="totalStats">…</span></div>
              <div class="settings-stat-label">筆練習記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-stats-settings-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-stats-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M13 2s1 4-2 6c-2 1-3-1-3-1s-4 4-2 9a6 6 0 0 0 12 0c1-4-2-7-5-8 1-2 0-4 0-6z"/></svg>
              累積練習天數
            </span>
            <span class="settings-collapse-count">${streakSummary.totalDays} 天</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" id="settings-streak-current">${streakSummary.current}</div>
                <div class="sentence-stat-label">目前連續</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" id="settings-streak-longest" style="color:#e67e00">${streakSummary.longest}</div>
                <div class="sentence-stat-label">歷史最久</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num">${studyDays.reduce((sum, day) => sum + (Number(day.sessionCount) || 0), 0)}</div>
                <div class="sentence-stat-label">練習事件</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-study-days-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="2" width="20" height="20" rx="2"/><path d="M12 4v11m0 0-4-4m4 4 4-4"/><path d="M6 19h12"/></svg>匯出 CSV
              </button>
            </div>
            <div class="settings-tip" style="margin-top:9px;margin-bottom:0">完成單字測驗、閱讀測驗、文章 AI 批改或 AI 詢問即記錄；同一天只計為 1 個練習日。</div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M2 4h20v14H6l-4 4V4z"/><path d="M7 9h10"/><path d="M7 13h6"/></svg>
              文章閱讀測驗
            </span>
            <span class="settings-collapse-count"><span data-stat="totalReading">…</span> 次</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="sentence-stats-row">
              <div class="sentence-stat-box">
                <div class="sentence-stat-num"><span data-stat="totalReading">…</span></div>
                <div class="sentence-stat-label">測驗次數</div>
              </div>
              <div class="sentence-stat-box">
                <div class="sentence-stat-num" style="color:#e67e00"><span data-stat="readingAvg">…</span></div>
                <div class="sentence-stat-label">平均分數</div>
              </div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-reading-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-reading-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 9.5-9.5z"/></svg>
              文章撰寫
            </span>
            <span class="settings-collapse-count"><span data-stat="totalEssay">…</span> 篇</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-stat="totalEssay">…</span></div>
              <div class="settings-stat-label">篇練習記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-essay-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-essay-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <details class="settings-collapsible-card">
          <summary class="settings-collapse-summary">
            <span class="settings-collapse-title">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>
              AI 詢問
            </span>
            <span class="settings-collapse-count"><span data-stat="totalAiAsk">…</span> 筆</span>
            <span class="settings-collapse-chevron">⌄</span>
          </summary>
          <div class="settings-card settings-collapse-body">
            <div class="settings-stat-row">
              <div class="settings-stat-num"><span data-stat="totalAiAsk">…</span></div>
              <div class="settings-stat-label">筆詢問記錄</div>
            </div>
            <div class="settings-btn-row">
              <button class="btn-icon btn-export" id="export-aiask-btn" style="flex:1">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" xmlns="http://www.w3.org/2000/svg"><rect x="2" y="2" width="20" height="20" rx="2" fill="#5b8dd9" stroke="#3a6bc4"/><rect x="6" y="2" width="12" height="8" rx="1" fill="#a8c4f0" stroke="#3a6bc4" stroke-width="1.5"/><rect x="9" y="3.5" width="4" height="5" rx="0.5" fill="#3a6bc4" stroke="none"/><rect x="4" y="13" width="16" height="7" rx="1" fill="#d6e8ff" stroke="#3a6bc4" stroke-width="1.5"/></svg>匯出 CSV
              </button>
              <button class="btn-danger-sm" id="clear-aiask-btn">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/><path d="M9 6V4h6v2"/></svg>清除全部
              </button>
            </div>
          </div>
        </details>

        <!-- 6. Google Drive 設定（Client ID / Folder ID） -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><circle cx="12" cy="12" r="10"/><path d="M12 8v4l3 3"/></svg>
          Google Drive 設定
        </div>
        <div class="settings-card">
          <div class="api-subsection-label" style="margin-bottom:4px">OAuth Client ID</div>
          <div class="form-group" style="margin-bottom:8px">
            <input type="text" class="form-input" id="gd-client-id-input" value="${escapeAttr(clientId)}" placeholder="xxxxxx.apps.googleusercontent.com" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="api-subsection-label" style="margin-bottom:4px">Google Drive 資料夾 ID（選填）</div>
          <div class="form-group" style="margin-bottom:8px">
            <input type="text" class="form-input" id="gd-folder-id-input" value="${escapeAttr(folderId)}" placeholder="留空則儲存到 Drive 根目錄" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false">
          </div>
          <div class="settings-btn-row">
            <button class="btn-primary" id="gd-save-cfg-btn" style="flex:1">儲存 Drive 設定</button>
          </div>
          <div class="settings-tip" style="margin-top:10px;margin-bottom:0">需在 Google Cloud Console 建立 OAuth 2.0 用戶端 ID（類型：網頁應用程式），並將本站網址加入授權來源。資料夾 ID 可從 Drive 資料夾網址中取得（/folders/ 後面的部分）。</div>
        </div>

        <div class="settings-section-label">練習偏好</div>
        <div class="settings-card preference-fields">
          <label>預設題數<select data-pref="practiceCount">${[5,10,15,20,25,30].map(n=>`<option value="${n}">${n} 題</option>`).join('')}</select></label>
          <label>發音延遲<select data-pref="ttsDelay">${[0,300,600,1000,2000].map(n=>`<option value="${n}">${n?n/1000+' 秒':'立即'}</option>`).join('')}</select></label>
        </div>
        <div class="settings-section-label">閱讀偏好</div>
        <div class="settings-card preference-fields">
          <label>文章字級<select data-pref="readingSize"><option>17</option><option>19</option><option>21</option></select></label>
          <label>AI 文章難度<select data-pref="readingLevel"><option>B1</option><option>B2</option></select></label>
          <label>優先來源<select data-pref="readingFeed"><option value="auto">研究新知優先</option><option value="observations">自然觀測</option></select></label>
          <p class="settings-tip">文章難度與來源從下次產生新文章時套用。研究新知需設定 Gemini 金鑰。</p>
        </div>
        <!-- 7. Gemini API 金鑰設定 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/></svg>
          Gemini API 金鑰設定
        </div>
        <div class="settings-card">
          <div class="key-status" style="margin-bottom:6px">
            <div class="key-status-dot ${hasKey?'saved':'unsaved'}"></div>
            <span>${hasKey?'已儲存 Gemini Key':'尚未設定 Gemini Key'}</span>
          </div>
          <div class="form-group">
            <div class="input-with-toggle">
              <input type="password" class="form-input" id="api-key-input" value="${escapeAttr(savedKey)}" placeholder="AIza...（Google AI Studio）">
              <button class="toggle-visibility" id="toggle-vis"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg></button>
            </div>
          </div>
          <div class="settings-btn-row">
            <button class="btn-primary" id="save-key-btn" style="flex:1">儲存</button>
            <button class="btn-secondary" id="clear-key-btn" style="flex:1" ${hasKey?"":"hidden"}>清除</button>
          </div>
          <div class="model-dropdown-row">
            <label class="model-dropdown-label">AI 模型</label>
            <select class="model-dropdown-select" id="gemini-model-select">
              ${Gemini.AVAILABLE_MODELS.map(m =>
                `<option value="${escapeHTML(m.id)}" ${savedModel===m.id?'selected':''}>${escapeHTML(m.label)}${m.tag ? '（' + escapeHTML(m.tag) + '）' : ''}</option>`
              ).join('')}
            </select>
          </div>
          <a class="api-link" href="https://aistudio.google.com/app/apikey" target="_blank">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
            取得 Gemini Key（Google AI Studio）
          </a>
          <div class="settings-tip" style="margin-bottom:0">免費方案每天有配額限制，每日例句每天只生成一次以節省配額。所有 Key 僅儲存於本機裝置。</div>
        </div>

        <!-- 每日學習提醒 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"/><path d="M10 21h4"/></svg>
          每日學習提醒
        </div>
        <div class="settings-card reminder-card">
          <div class="reminder-status ${reminderStatusClass}" id="reminder-status" role="status" aria-live="polite">
            <span class="reminder-status-dot"></span>
            <span id="reminder-status-text">${escapeHTML(reminderStatusText)}</span>
          </div>
          <label class="reminder-time-row" for="daily-reminder-time">
            <span>
              <strong>每日提醒時間</strong>
              <small>使用目前裝置時區：${escapeHTML(reminderSettings.timeZone)}</small>
            </span>
            <input type="time" id="daily-reminder-time" class="reminder-time-input" value="${escapeAttr(reminderSettings.time)}" step="60">
          </label>
          <div class="reminder-next-row">
            <span>下次提醒</span>
            <strong id="reminder-next-time">${escapeHTML(DailyReminder.getNextReminderLabel())}</strong>
          </div>
          <div class="reminder-actions">
            <button class="btn-primary" id="enable-reminder-btn" type="button">儲存並啟用</button>
            <button class="btn-secondary" id="test-reminder-btn" type="button"${(!reminderSettings.enabled || reminderCapabilities.permission !== 'granted') ? ' disabled' : ''}>傳送測試通知</button>
            <button class="btn-secondary reminder-disable-btn" id="disable-reminder-btn" type="button"${!reminderSettings.enabled ? ' disabled' : ''}>關閉提醒</button>
          </div>
          ${!reminderCapabilities.backendConfigured ? '<div class="reminder-warning">部署完成後，請先在 <code>push-config.js</code> 填入 Worker 網址。</div>' : ''}
          ${reminderCapabilities.needsInstall ? '<div class="reminder-warning">iPhone 必須先從瀏覽器分享選單選擇「加入主畫面」，再由主畫面圖示開啟。</div>' : ''}
          <div class="settings-tip reminder-tip">設定會綁定這台裝置，不會跟著 Google Drive 備份移轉。PWA 關閉後仍可通知；實際顯示時間可能受網路、專注模式或通知摘要影響。</div>
        </div>

        <!-- 版本號 + 檢查更新 -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
          版本資訊
        </div>
        <div class="settings-card" style="text-align:center">
          <div class="version-info-grid">
            <div><span>當前版本</span><strong>${APP_DISPLAY_VERSION}</strong></div>
            <div><span>最新版本</span><strong id="latest-version-value">${escapeHTML(versionState.latestVersion)}</strong></div>
            <div><span>資料儲存</span><strong>${storageState.mode === 'indexeddb' ? 'IndexedDB V8' : '相容模式'}</strong></div>
          </div>
          <div id="version-last-check" class="version-last-check">${versionState.lastCheckedAt ? '最後檢查：' + new Date(versionState.lastCheckedAt).toLocaleString('zh-TW') : '尚未檢查更新'}</div>
          <button class="btn-secondary" id="check-update-btn" style="width:100%;margin-bottom:8px">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:14px;height:14px;margin-right:6px"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>
            檢查更新
          </button>
          <div id="update-status" style="font-size:12px;color:var(--text-muted);min-height:16px"></div>
        </div>

        <!-- 8. 音效測試（設定頁最下方） -->
        <div class="settings-section-label" style="margin-top:16px">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="width:15px;height:15px"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
          音效測試
        </div>
        <div class="settings-card sound-test-card">
          <div class="sound-test-status ${soundState.state === 'running' ? 'is-running' : ''}" id="sound-test-status" role="status" aria-live="polite">
            ${!soundState.supported ? '此瀏覽器不支援 Web Audio API' : soundState.state === 'running' ? '音效已啟用（AudioContext：running）' : '音效尚未啟用，請點擊下方任一測試按鈕'}
          </div>
          <div class="sound-test-grid">
            <button class="btn-secondary sound-test-btn" id="test-correct-sound-btn" type="button" aria-label="試播答對音效">✓ 答對</button>
            <button class="btn-secondary sound-test-btn" id="test-wrong-sound-btn" type="button" aria-label="試播答錯音效">✕ 答錯</button>
            <button class="btn-primary sound-test-btn sound-test-wide" id="test-result-sound-btn" type="button" aria-label="試播滿分結算音效">♫ 結算</button>
          </div>
          <div class="settings-tip sound-test-tip">請先將 iPhone 的媒體音量調高，再逐一點擊測試。狀態顯示為 running 但仍聽不到時，請關閉靜音模式後再測試。</div>
        </div>

        <div style="height:12px"></div>
      </div>

      <input type="file" id="one-click-import-input" accept=".csv,.zip" multiple style="display:none">
    `;

    document.getElementById('ui-theme-select')?.addEventListener('change',event=>{
      Theme.set(event.target.value);
      showToast('✓ 外觀主題已更新');
    });

    groupSettings(container,AppStorage);
    const prefs={practiceCount:Views.practice.state.selectedCount,ttsDelay:DB.getTtsDelay(),readingSize:19,readingLevel:'B1',readingFeed:'auto'};
    for(const el of container.querySelectorAll('[data-pref]')){
      const key=el.dataset.pref;
      el.value=key==='ttsDelay'?String(DB.getTtsDelay()):AppStorage.getItem(key)||String(prefs[key]);
      el.onchange=()=>{
        if(key==='ttsDelay')DB.saveTtsDelay(Number(el.value));
        else AppStorage.setItem(key,el.value);
        if(key==='practiceCount')Views.practice.state.selectedCount=Number(el.value);
      };
    }
    for(const [id,value] of drafts){const el=container.querySelector('#'+id);if(el)el.value=value;}
    const dataSection=container.querySelector('#settings-data');
    const counts=()=>{
      if(!dataSection.open)return;
      const summary=DB.summary();
      dataSection.querySelectorAll('[data-stat]').forEach(el=>el.textContent=summary[el.dataset.stat]);
    };
    dataSection.addEventListener('toggle',counts);counts();
    if(scroll)container.parentElement.scrollTop=scroll;
    decorateControls(container);
    // ── 每日 Web Push 提醒 ──
    const reminderStatusEl = document.getElementById('reminder-status');
    const reminderStatusTextEl = document.getElementById('reminder-status-text');
    const setReminderStatus = (text, state = '') => {
      if (reminderStatusTextEl) reminderStatusTextEl.textContent = text;
      reminderStatusEl?.classList.toggle('is-enabled', state === 'enabled');
      reminderStatusEl?.classList.toggle('is-pending', state === 'pending');
      reminderStatusEl?.classList.toggle('has-error', state === 'error');
    };

    const updateReminder=enabled=>{
      container.querySelector('#test-reminder-btn').disabled=!enabled;
      container.querySelector('#disable-reminder-btn').disabled=!enabled;
      container.querySelector('#reminder-next-time').textContent=DailyReminder.getNextReminderLabel();
    };
    document.getElementById('enable-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const time = document.getElementById('daily-reminder-time')?.value || '';
      button.disabled = true;
      button.textContent = '設定中…';
      setReminderStatus('正在向 iOS 建立通知訂閱…', 'pending');
      try {
        const saved = await DailyReminder.enable(time);
        setReminderStatus(`已啟用，每日 ${saved.time} 提醒`, 'enabled');
        showToast(`✓ 每日 ${saved.time} 提醒已啟用`, 3000);
        updateReminder(true);
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.textContent = '儲存並啟用';
        }
      }
    });

    document.getElementById('test-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '傳送中…';
      setReminderStatus('正在傳送測試通知…', 'pending');
      try {
        await DailyReminder.sendTest();
        setReminderStatus(`已啟用，每日 ${DailyReminder.getSettings().time} 提醒`, 'enabled');
        showToast('✓ 測試通知已送出，通常會在數秒內顯示', 3500);
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
      } finally {
        button.disabled = false;
        button.textContent = '傳送測試通知';
      }
    });

    document.getElementById('disable-reminder-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '關閉中…';
      try {
        await DailyReminder.disable();
        showToast('每日提醒已關閉');setReminderStatus('尚未啟用');updateReminder(false);
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        const message = reminderErrorMessage(error);
        setReminderStatus(message, 'error');
        showToast(message, 4500);
        button.disabled = false;
        button.textContent = '關閉提醒';
      }
    });

    // ── 音效測試 ──
    const soundStatusEl = document.getElementById('sound-test-status');
    const updateSoundTestStatus = (prefix = '') => {
      if (!soundStatusEl) return;
      const status = Sound.getStatus();
      const stateText = status.state === 'running' ? 'running（已啟用）'
        : status.state === 'suspended' ? 'suspended（等待啟用）'
        : status.state === 'interrupted' ? 'interrupted（被系統中斷）'
        : status.state === 'not-created' ? '尚未建立'
        : status.state;
      const recent = status.lastPlayed ? `；最近播放：${status.lastPlayed}` : '';
      const error = status.lastError ? `；錯誤：${status.lastError}` : '';
      soundStatusEl.textContent = `${prefix}${prefix ? '｜' : ''}AudioContext：${stateText}${recent}${error}`;
      soundStatusEl.classList.toggle('is-running', status.state === 'running' && !status.lastError);
      soundStatusEl.classList.toggle('has-error', !!status.lastError || !status.supported);
    };

    const runSoundTest = async (type, button) => {
      const originalText = button?.textContent || '';
      if (button) { button.disabled = true; button.textContent = '播放中…'; }
      try {
        // playCorrect/playWrong/playResult invoke resume() synchronously from this
        // click event, which is required by iOS standalone PWA audio policy.
        const played = type === 'correct' ? await Sound.playCorrect()
          : type === 'wrong' ? await Sound.playWrong()
          : await Sound.playResult(100);
        updateSoundTestStatus(played ? '已送出音效' : '未能播放');
        showToast(played ? '🔊 已播放音效，請確認是否聽見' : '音效啟用失敗，請查看狀態', 2800);
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        Sound.lastError = error?.message || '測試播放失敗';
        updateSoundTestStatus('播放失敗');
        showToast('音效測試失敗');
      } finally {
        setTimeout(() => {
          if (button) { button.disabled = false; button.textContent = originalText; }
          updateSoundTestStatus();
        }, type === 'result' ? 900 : 550);
      }
    };

    document.getElementById('test-correct-sound-btn')?.addEventListener('click', e => runSoundTest('correct', e.currentTarget));
    document.getElementById('test-wrong-sound-btn')?.addEventListener('click', e => runSoundTest('wrong', e.currentTarget));
    document.getElementById('test-result-sound-btn')?.addEventListener('click', e => runSoundTest('result', e.currentTarget));
    updateSoundTestStatus();

    // ── 1. API Key ──
    const input = document.getElementById('api-key-input');
    const displayKey=key=>{
      input.value=input.defaultValue=key;input.type='password';
      const dot=container.querySelector('.key-status-dot');
      dot.className='key-status-dot '+(key?'saved':'unsaved');
      dot.nextElementSibling.textContent=key?'已儲存 Gemini Key':'尚未設定 Gemini Key';
      container.querySelector('#clear-key-btn').hidden=!key;
    };
    document.getElementById('toggle-vis').addEventListener('click', () => { input.type = input.type==='password'?'text':'password'; });
    document.getElementById('save-key-btn').addEventListener('click', () => {
      const key = input.value.trim(); if (!key) { showToast('請輸入 API Key'); return; }
      DB.saveApiKey(key); showToast('✓ API Key 已儲存');displayKey(key);
    });
    document.getElementById('clear-key-btn')?.addEventListener('click', () => { DB.saveApiKey(''); showToast('已清除 API Key');displayKey(''); });

    // ── 模型選擇（下拉選單） ──
    document.getElementById('gemini-model-select')?.addEventListener('change', (e) => {
      DB.saveModel(e.target.value);
      showToast('✓ 模型：' + (Gemini.AVAILABLE_MODELS.find(m=>m.id===e.target.value)?.label || e.target.value));
    });

    // ── helper: confirm-clear modal ──
    const confirmClear = (title, desc, onConfirm) => {
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">${title}</div><p style="color:var(--text-muted);font-size:14px;margin-bottom:16px">${desc}</p><div class="modal-actions"><button class="modal-btn-cancel" id="cc-cancel">取消</button><button class="modal-btn-delete" id="cc-confirm">確認清除</button></div>`);
      document.getElementById('cc-cancel').addEventListener('click', () => Modal.hide());
      document.getElementById('cc-confirm').addEventListener('click', () => { Modal.hide(); onConfirm(); });
    };

    // ── 2. 單字庫 ──
    document.getElementById('export-vocab-btn').addEventListener('click', () => {
      if (!DB.wordCount()) { showToast('資料庫是空的'); return; }
      downloadCSV(DB.exportCSV(), `vocab_${dateTag}.csv`);
      showToast('✓ 單字 CSV 已匯出');
    });
    document.getElementById('clear-vocab-btn')?.addEventListener('click', () => {
      confirmClear('清除單字資料庫',
        `確定要清除全部 ${DB.summary().totalWords} 個單字嗎？此操作無法復原，建議先匯出備份。`,
        () => { DB.saveWords([]); AppStorage.removeItem('boostedWords'); showToast('已清除單字資料庫'); this.render(container); });
    });

    // ── 3. 例句 ──
    document.getElementById('export-sentences-btn').addEventListener('click', () => {
      const csv = DB.exportSentencesCSV();
      if (!csv.includes('\n')) { showToast('尚無例句可匯出'); return; }
      downloadCSV(csv, `sentences_${dateTag}.csv`);
      showToast('✓ 例句 CSV 已匯出');
    });
    document.getElementById('clear-sentences-btn')?.addEventListener('click', () => {
      confirmClear('清除所有例句',
        `確定要清除全部 ${DB.summary().totalSentences} 筆例句嗎（AI 生成 + CSV 匯入）？此操作無法復原。`,
        () => { DB.saveSentenceLog([]); DB.saveImportedSentences([]); showToast('已清除所有例句'); this.render(container); });
    });

    // ── 4. 練習統計 ──
    document.getElementById('export-stats-settings-btn').addEventListener('click', () => {
      if (!DB.getHistory().length) { showToast('尚無統計資料'); return; }
      downloadCSV(DB.exportStatsCSV(), `stats_${dateTag}.csv`);
      showToast('✓ 統計 CSV 已匯出');
    });
    document.getElementById('clear-stats-btn')?.addEventListener('click', () => {
      confirmClear('清除練習統計',
        `確定要清除全部 ${DB.summary().totalStats} 筆練習記錄嗎？此操作無法復原。`,
        () => { DB.saveHistory([]); showToast('已清除練習統計'); this.render(container); });
    });

    // ── 累積練習天數 ──
    document.getElementById('export-study-days-btn')?.addEventListener('click', () => {
      if (!studyDays.length) { showToast('尚無累積練習天數'); return; }
      downloadCSV(DB.exportStudyDaysCSV(), `study_days_${compactDateTag}.csv`);
      showToast('✓ 練習天數 CSV 已匯出');
    });
    // ── 4a. 文章閱讀測驗 ──
    document.getElementById('export-reading-btn')?.addEventListener('click', () => {
      if (!DB.getReadingQuizHistory().length) { showToast('尚無文章閱讀記錄'); return; }
      downloadCSV(DB.exportReadingQuizCSV(), `reading_${dateTag}.csv`);
      showToast('✓ 文章閱讀測驗 CSV 已匯出');
    });
    document.getElementById('clear-reading-btn')?.addEventListener('click', () => {
      confirmClear('清除文章閱讀測驗記錄',
        `確定要清除全部 ${DB.summary().totalReading} 次文章閱讀測驗記錄嗎？此操作無法復原。`,
        () => { DB.saveReadingQuizHistory(DB.getReadingQuizHistory().filter(g=>g.dailyArticle).map(g=>({...g,sessions:[]}))); showToast('已清除文章閱讀測驗記錄'); this.render(container); });
    });

    // ── 4b. 文章撰寫 ──
    document.getElementById('export-essay-btn')?.addEventListener('click', () => {
      if (!DB.summary().totalEssay) { showToast('尚無文章記錄'); return; }
      downloadCSV(DB.exportEssayCSV(), `essay_${dateTag}.csv`);
      showToast('✓ 文章 CSV 已匯出');
    });
    document.getElementById('clear-essay-btn')?.addEventListener('click', () => {
      confirmClear('清除文章撰寫記錄',
        `確定要清除全部 ${DB.summary().totalEssay} 篇文章記錄嗎？此操作無法復原。`,
        () => { DB.saveEssayHistory([]); showToast('已清除文章撰寫記錄'); this.render(container); });
    });

    // ── 4c. AI 詢問 ──
    document.getElementById('export-aiask-btn')?.addEventListener('click', () => {
      if (!DB.summary().totalAiAsk) { showToast('尚無詢問記錄'); return; }
      downloadCSV(DB.exportAiAskCSV(), `aiask_${dateTag}.csv`);
      showToast('✓ AI 詢問 CSV 已匯出');
    });
    document.getElementById('clear-aiask-btn')?.addEventListener('click', () => {
      confirmClear('清除 AI 詢問記錄',
        `確定要清除全部 ${DB.summary().totalAiAsk} 筆詢問記錄嗎？此操作無法復原。`,
        () => { DB.saveAiAskHistory([]); showToast('已清除 AI 詢問記錄'); this.render(container); });
    });

    // Bulk parsing and compression run in a worker; commit imported data once.
    document.getElementById('one-click-export-btn').addEventListener('click', async event => {
      const button=event.currentTarget,original=button.textContent;let finish;
      try {finish=Tasks.start('local-export',{exclusive:true});button.disabled=true;button.textContent='正在背景打包…';
        await AppStorage.flush();
        const result=await BackupWorker.exportZIP(GDrive._rawCollections(),dateTag,compactDateTag);
        const url=URL.createObjectURL(new Blob([result.bytes],{type:'application/zip'}));const link=document.createElement('a');link.href=url;link.download=`vocab-backup_${dateTag}.zip`;link.click();setTimeout(()=>URL.revokeObjectURL(url),10000);
        showToast(`✓ 已匯出 ${result.files.length} 個檔案（ZIP）`);
      }catch(error){showToast(error.message==='EXPORT_EMPTY'?'尚無資料可匯出':readableError(error),5000);}
      finally{finish?.();if(button.isConnected){button.disabled=false;button.textContent=original;}}
    });
    const oneClickImportInput=document.getElementById('one-click-import-input');
    document.getElementById('one-click-import-btn').onclick=()=>oneClickImportInput.click();
    oneClickImportInput.addEventListener('change',async event=>{
      const files=[...event.target.files];event.target.value='';if(!files.length)return;
      const button=document.getElementById('one-click-import-btn'),original=button.textContent;let finish;
      try {
        finish=Tasks.start('local-import',{exclusive:true});button.disabled=true;button.textContent='正在背景驗證檔案…';
        await AppStorage.flush();const expectedRevision=AppStorage.getStatus().revision;
        const entries=await Promise.all(files.map(async file=>({name:file.name,buffer:await file.arrayBuffer()})));
        const result=await BackupWorker.importFiles(GDrive._rawCollections(),entries);
        if(result.results.length){
          button.textContent='正在建立復原點…';
          await AppStorage.createRecoverySnapshot(await GDrive._buildRecoveryPayload(),'before-local-import');
          button.textContent='正在儲存資料…';
          await AppStorage.setItemsBatch(result.writes,{expectedRevision});StudyStreak.markPending();await AppStorage.flush();GDrive.scheduleStudyStreakSync(300);refreshStudyStreakUI();
        }
        const lines=[...result.results.map(text=>`<div class="batch-result-ok">✓ ${escapeHTML(text)}</div>`),...result.unknown.map(text=>`<div class="batch-result-warn">⚠ 無法識別：${escapeHTML(text)}</div>`),...result.errors.map(text=>`<div class="batch-result-err">✗ 匯入失敗：${escapeHTML(text)}</div>`)].join('');
        Modal.show(`<div class="modal-title">一鍵匯入結果</div><div class="batch-result-list">${lines||'沒有資料被匯入'}</div><button class="modal-btn-cancel" id="close-batch-modal">完成</button>`);
        document.getElementById('close-batch-modal').onclick=()=>{Modal.hide();if(container.isConnected)this.render(container);};
      }catch(error){showToast('匯入未完成：'+readableError(error),5000);}
      finally{finish?.();if(button.isConnected){button.disabled=false;button.textContent=original;}}
    });

    // ── Google Drive 設定儲存 ──
    document.getElementById('gd-save-cfg-btn')?.addEventListener('click', () => {
      const cid = document.getElementById('gd-client-id-input').value.trim();
      const fid = document.getElementById('gd-folder-id-input').value.trim();
      DB.setGDriveClientId(cid);
      DB.setGDriveFolderId(fid);
      showToast('✓ Google Drive 設定已儲存');
      // If signed in with old token, sign out since client ID may have changed
      if (GDrive.hasRememberedSession()) { GDrive.signOut(); this.render(container); }
    });

    // ── Google 登入 ──
    document.getElementById('gd-signin-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.textContent = '登入中…';
      try {
        await Tasks.run('google-signin', () => GDrive.signIn(), { exclusive: true });
        showToast('✓ Google 登入完成；雲端同步將在背景執行', 3000);
        this.render(container);

        // Do not make the user wait for profile lookup or the multi-request
        // cross-device streak verification. Both are safe background work.
        void GDrive.refreshUserEmail().finally(() => {
          if (Router.currentView === 'settings') this.render(container);
        });
        GDrive.scheduleStudyStreakSync(500);
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
        let msg = readableError(err);
        if (err.message === 'NO_CLIENT_ID')    msg = '請先填入並儲存 OAuth Client ID';
        if (err.message === 'GIS_LOAD_FAILED') msg = 'GIS 載入失敗，請確認網路連線';
        if (err.message === 'popup_closed_by_user') msg = '登入視窗已關閉';
        if (err.message === 'access_denied')   msg = '授權被拒絕，請確認 Client ID 設定';
        showToast(msg, 3500);
        btn.disabled = false; btn.textContent = '使用 Google 帳號登入';
      }
    });

    document.getElementById('gd-streak-sync-btn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = '同步中…';
      try {
        const result = await Tasks.run('streak-sync', () => GDrive.syncStudyStreak({ interactive: true }), { exclusive: true });
        showToast(`✓ 練習天數已同步，共 ${result.summary.totalDays} 天`, 3000);
        refreshStudyStreakUI();button.disabled=false;button.textContent='立即同步';
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        StudyStreak.markPending();
        showToast('練習天數同步失敗：' + readableError(error), 4000);
        button.disabled = false;
        button.textContent = '立即同步';
      }
    });

    // ── Google 登出 ──
    document.getElementById('gd-signout-btn')?.addEventListener('click', () => {
      GDrive.signOut();
      showToast('已登出 Google');
      this.render(container);
    });

    // ── 上傳備份 ──
    document.getElementById('gd-upload-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('gd-upload-btn');
      const original = btn?.innerHTML || '';
      if (btn) btn.disabled = true;
      try {
        const ts = await Tasks.run('drive-upload', () => GDrive.upload({
          interactive: true,
          onProgress: message => { if (btn?.isConnected) btn.textContent = message; }
        }), { exclusive: true });
        showToast('✓ 備份已上傳至 Google Drive（' + ts + '）');
        this.render(container);
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
        showToast('上傳失敗：' + readableError(err), 5000);
      } finally {
        if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = original; }
      }
    });

    // ── 還原備份（選擇 10 個檔案之一） ──
    document.getElementById('gd-download-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('gd-download-btn');
      if (btn) btn.disabled = true;
      const original = btn?.innerHTML || '';
      try {
        const files = await Tasks.run('drive-list', () => GDrive.listBackups({
          interactive: true,
          onProgress: message => { if (btn?.isConnected) btn.textContent = message; }
        }), { exclusive: true });
        if (!files.length) { showToast('雲端尚無備份，請先上傳', 3000); if (btn) btn.disabled=false; return; }
        const rows = files.map((f, i) => {
          const ts  = f.createdTime ? new Date(f.createdTime).toLocaleString('zh-TW') : '—';
          const tag = i === 0 ? '<span style="font-size:10px;font-weight:800;color:var(--primary);background:color-mix(in srgb,var(--primary) 12%,transparent);padding:1px 6px;border-radius:10px;margin-left:6px">最新</span>' : '';
          let meta = '';
          try {
            const sm = JSON.parse(f.description || '{}');
            const parts = [];
            if (sm.words     != null) parts.push('單字 ' + sm.words + ' 個');
            if (sm.sentences != null) parts.push('例句 ' + sm.sentences + ' 筆');
            if (sm.stats     != null) parts.push('統計 ' + sm.stats + ' 筆');
            if (sm.essay     != null) parts.push('文章 ' + sm.essay + ' 篇');
            if (sm.studyDays != null) parts.push('練習天數 ' + sm.studyDays + ' 天');
            meta = parts.join('・');
          } catch {}
          return `<button class="fb-slot-btn" data-fid="${f.id}" style="width:100%;text-align:left;padding:10px 12px;border-radius:10px;border:1.5px solid var(--border);background:var(--bg);cursor:pointer;margin-bottom:6px">
            <div style="font-weight:700;font-size:13px;color:var(--text-primary)">${escapeHTML(ts)}${tag}</div>
            ${meta ? '<div style="font-size:12px;color:var(--primary);margin-top:2px">' + escapeHTML(meta) + '</div>' : ''}
          </button>`;
        }).join('');
        Modal.show(`<div class="modal-handle"></div>
          <div class="modal-title">選擇備份版本</div>
          <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">由新到舊，最多顯示 10 份。</p>
          <div id="gd-slot-list">${rows}</div>
          <button class="modal-btn-cancel" id="gd-dl-cancel" style="width:100%;margin-top:4px">取消</button>`);
        document.getElementById('gd-dl-cancel').addEventListener('click', () => Modal.hide());
        document.querySelectorAll('.fb-slot-btn').forEach(b => {
          b.addEventListener('click', async () => {
            const fileId = b.dataset.fid;
            const originalLabel = b.innerHTML;
            document.querySelectorAll('.fb-slot-btn').forEach(x => x.disabled = true);
            try {
              const data = await Tasks.run('drive-download', () => GDrive.downloadFile(fileId, {
                interactive: true,
                onProgress: message => { if (b.isConnected) b.textContent = message; }
              }), { exclusive: true });
              const preview=await GDrive.previewMerge(data);
              Modal.show(`<div class="modal-handle"></div>
                <div class="modal-title">套用備份</div>
                <p class="merge-preview">合併將新增 ${preview.totals.added} 筆、略過重複 ${preview.totals.duplicates} 筆；${preview.totals.conflicts} 筆衝突保留本機（同日統計採較大總數）。</p>
                <p style="font-size:13px;color:var(--text-muted);margin-bottom:14px">
                  單字 ${(data.words||[]).length} 個・統計 ${(data.history||[]).length} 筆・練習天數 ${Array.isArray(data.studyDays) ? data.studyDays.length + ' 天' : '舊版自動換算'}<br>
                  備份時間：${data.updatedAt ? new Date(data.updatedAt).toLocaleString('zh-TW') : '—'}
                </p>
                <div style="display:flex;flex-direction:column;gap:8px">
                  <button class="btn-primary" id="gd-dl-overwrite" style="width:100%">覆蓋本機（以此備份為主）</button>
                  <button class="btn-secondary" id="gd-dl-merge" style="width:100%">合併（衝突保留本機）</button>
                  <button class="modal-btn-cancel" id="gd-dl-cancel2" style="width:100%;margin-top:4px">取消</button>
                </div>`);

              const apply = async (mode, actionButton) => {
                const buttons = [...document.querySelectorAll('#gd-dl-overwrite,#gd-dl-merge,#gd-dl-cancel2')];
                buttons.forEach(button => button.disabled = true);
                try {
                  await Tasks.run('backup-restore', () => GDrive.applyDownload(data, mode, {
                    prevalidated: true,
                    onProgress: message => { if (actionButton?.isConnected) actionButton.textContent = message; }
                  }), { exclusive: true });
                  Modal.hide();
                  showToast('✓ 備份已還原至本機');
                  this.render(container);
                } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
                  showToast('還原失敗：' + readableError(error), 5000);
                  buttons.forEach(button => button.disabled = false);
                }
              };
              document.getElementById('gd-dl-overwrite').addEventListener('click', event => void apply('overwrite', event.currentTarget));
              document.getElementById('gd-dl-merge').addEventListener('click', event => void apply('merge', event.currentTarget));
              document.getElementById('gd-dl-cancel2').addEventListener('click', () => Modal.hide());
            } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
              if (b.isConnected) b.innerHTML = originalLabel;
              showToast('下載失敗：' + readableError(err), 5000); Modal.hide();
            }
          });
        });
      } catch(err) {
      if (err?.message === 'REQUEST_CANCELLED') return;
        showToast('讀取失敗：' + readableError(err), 5000);
      }
      if (btn?.isConnected) { btn.disabled = false; btn.innerHTML = original; }
    });

    // ── 自動同步開關 ──
    document.getElementById('gd-auto-sync')?.addEventListener('change', (e) => {
      DB.setGDriveAutoSync(e.target.checked);
      showToast(e.target.checked ? '✓ 已開啟自動同步：雲端資料較多時會自動還原' : '已關閉自動同步');
    });

    // ── 本機復原點（雲端覆寫前自動建立，最多保留 5 份） ──
    document.getElementById('local-recovery-btn')?.addEventListener('click', async () => {
      const snapshots = await AppStorage.listRecoverySnapshots();
      if (!snapshots.length) { showToast('目前尚無本機復原點'); return; }
      const rows = snapshots.map((item, index) => {
        const counts = BackupSchema.counts(item.payload || {});
        const when = item.createdAt ? new Date(item.createdAt).toLocaleString('zh-TW') : '—';
        return `<button class="local-recovery-item" data-snapshot-id="${escapeAttr(item.id)}">
          <strong>${escapeHTML(when)}${index === 0 ? '（最新）' : ''}</strong>
          <span>${escapeHTML(item.reason || 'restore')}・單字 ${counts.words}・例句 ${counts.examples}・練習 ${counts.practice}</span>
        </button>`;
      }).join('');
      Modal.show(`<div class="modal-handle"></div><div class="modal-title">本機復原點</div>
        <p style="font-size:12px;color:var(--text-muted);margin-bottom:10px">雲端覆寫前會自動建立，最多保留 5 份。</p>
        <div class="local-recovery-list">${rows}</div>
        <button class="modal-btn-cancel" id="recovery-close" style="width:100%;margin-top:10px">取消</button>`);
      document.getElementById('recovery-close')?.addEventListener('click', () => Modal.hide());
      document.querySelectorAll('.local-recovery-item').forEach(button => {
        button.addEventListener('click', async () => {
          const item = snapshots.find(snapshot => snapshot.id === button.dataset.snapshotId);
          if (!item) return;
          const originalLabel = button.innerHTML;
          document.querySelectorAll('.local-recovery-item').forEach(itemButton => itemButton.disabled = true);
          try {
            await Tasks.run('recovery-restore', () => GDrive.applyDownload(item.payload, 'overwrite', {
              onProgress: message => { if (button.isConnected) button.textContent = message; }
            }), { exclusive: true });
            Modal.hide();
            showToast('✓ 已還原本機復原點');
            this.render(container);
          } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
            if (button.isConnected) button.innerHTML = originalLabel;
            document.querySelectorAll('.local-recovery-item').forEach(itemButton => itemButton.disabled = false);
            showToast('還原失敗：' + readableError(error), 5000);
          }
        });
      });
    });

    // ── 檢查更新 ──
    document.getElementById('check-update-btn')?.addEventListener('click', async () => {
      const btn = document.getElementById('check-update-btn');
      const status = document.getElementById('update-status');
      const latest = document.getElementById('latest-version-value');
      const lastCheck = document.getElementById('version-last-check');
      if (!btn || !status) return;
      btn.disabled = true;
      status.textContent = '檢查中…';
      try {
        const result = await AppUpdater.check({ autoApply: false });
        if (latest) latest.textContent = result.remoteDisplay;
        if (lastCheck) lastCheck.textContent = '最後檢查：' + new Date(result.checkedAt).toLocaleString('zh-TW');
        if (!result.hasUpdate) {
          status.textContent = '✓ 已是最新版本（' + APP_DISPLAY_VERSION + '）';
        } else {
          status.innerHTML = '發現新版本：<strong>' + escapeHTML(result.remoteDisplay) + '</strong>　<button id="do-update-btn" class="inline-update-btn">立即更新</button>';
          document.getElementById('do-update-btn')?.addEventListener('click', async () => {
            status.textContent = '更新中，完成後將自動重新載入…';
            try {const applied=await AppUpdater.applyUpdate();if(!applied)status.textContent='新版已準備，待練習、資料儲存或背景工作完成後自動更新。';}catch(error){status.textContent='更新未完成：'+readableError(error);}
          });
        }
      } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
        status.textContent = '檢查失敗，請確認網路連線';
      } finally {
        btn.disabled = false;
      }
    });
  }
};
// ===========================
// INIT
// ===========================
document.addEventListener('DOMContentLoaded', async () => {
  await AppStorage.init();
  getOrCreateVocabularyDeviceId();
  initViewport();
  const aiBanner=document.createElement('div');aiBanner.id='ai-task-banner';aiBanner.hidden=true;aiBanner.setAttribute('role','status');
  aiBanner.innerHTML='<span>AI 正在處理…</span><button type="button">取消請求</button>';
  document.getElementById('app-topbar').after(aiBanner);aiBanner.querySelector('button').onclick=()=>{Requests.cancel();document.querySelectorAll('.ai-loading,.reading-loading,.essay-loading').forEach(el=>{el.textContent='已取消，可再次操作。';el.classList.remove('ai-loading','reading-loading','essay-loading');});};
  window.addEventListener('ui-modal-dismiss',()=>Requests.cancel());
  window.addEventListener('ai-request-state',event=>{aiBanner.hidden=!event.detail.busy;});
  // One-time legacy migration happens after first paint, with revision protection.
  if(!AppStorage.getItem('studyStreakMigrationV8'))setTimeout(async()=>{
    try{await Tasks.run('legacy-migration',async()=>{await AppStorage.flush();const expectedRevision=AppStorage.getStatus().revision;
      const writes=await BackupWorker.migrateDays(GDrive._rawCollections());
      await AppStorage.setItemsBatch(writes,{expectedRevision});StudyStreak.markPending();AppStorage.setItem('studyStreakMigrationV8',new Date().toISOString());refreshStudyStreakUI();});
    }catch(error){console.warn('[StudyStreak] Deferred migration will retry next launch.',error);}
  },400);
  void AppUpdater.register();

  const storageBanner = document.getElementById('storage-banner');
  const updateStorageBanner = () => {
    const status=AppStorage.getStatus();
    if (storageBanner) storageBanner.hidden = status.failed === 0;
  };
  window.addEventListener('vocabulary-storage', updateStorageBanner);
  document.getElementById('retry-storage-btn')?.addEventListener('click', async event => {
    const button=event.currentTarget;button.disabled=true;button.textContent='儲存中…';
    try { await AppStorage.retryFailed();showToast('✓ 資料已重新儲存'); }
    catch(error) {
      if (error?.message === 'REQUEST_CANCELLED') return; showToast(readableError(error),5000); }
    finally { button.disabled=false;button.textContent='重新儲存';updateStorageBanner(); }
  });
  updateStorageBanner();

  // Keep the device subscription, time zone and next trigger in sync whenever
  // the PWA is opened. Permission is requested only from the Settings button.
  setTimeout(() => { void DailyReminder.reconcile(); }, 1800);
  try { await navigator.clearAppBadge?.(); } catch {}

  const offlineBanner = document.getElementById('offline-banner');
  const updateNetworkState = () => {
    if (!offlineBanner) return;
    offlineBanner.hidden = navigator.onLine;
    document.documentElement.classList.toggle('is-offline', !navigator.onLine);
  };
  window.addEventListener('online', () => {
    updateNetworkState();
    GDrive.scheduleStudyStreakSync(150);
  });
  window.addEventListener('offline', updateNetworkState);
  updateNetworkState();

  document.querySelectorAll('.nav-btn').forEach(btn => {
    btn.addEventListener('click', () => Router.navigate(btn.dataset.view));
  });

  // ── Google Drive startup ──
  // Restore an existing session token synchronously from sessionStorage, but do
  // not block first paint on GIS/OAuth or Drive network traffic.
  GDrive.tryRestoreFromStorage();
  if(GDrive.isSignedIn()&&!GDrive.getUserEmail())void GDrive.refreshUserEmail();

  // ── Global quick-scroll FABs (all pages except active spelling / essay; bottom button is Settings + Reading quiz) ──
  const _backTopBtn = document.getElementById('global-back-top');
  const _goBottomBtn = document.getElementById('global-go-bottom');
  const _scroller   = document.getElementById('view-container');
  if (_scroller) {
    const updateScrollFabs = () => {
      const inQuiz  = !!document.getElementById('letter-wrap');
      const inEssay = !!document.querySelector('.essay-textarea');
      const inReading = !!document.querySelector('.reading-quiz-shell');
      const blocked = inQuiz || inEssay;
      const maxScroll = Math.max(0, _scroller.scrollHeight - _scroller.clientHeight);
      const nearBottom = (maxScroll - _scroller.scrollTop) < 220;
      if (_backTopBtn) {
        _backTopBtn.style.display = (!blocked && _scroller.scrollTop > 200) ? 'flex' : 'none';
      }
      if (_goBottomBtn) {
        _goBottomBtn.style.display = (!blocked && (Router.currentView === 'settings' || inReading) && maxScroll > 260 && !nearBottom) ? 'flex' : 'none';
      }
    };
    window.updateScrollFabs = updateScrollFabs;
    let _ticking = false;
    _scroller.addEventListener('scroll', () => {
      if (_ticking) return;
      _ticking = true;
      requestAnimationFrame(() => {
        updateScrollFabs();
        _ticking = false;
      });
    }, { passive: true });
    _backTopBtn?.addEventListener('click', () => {
      _scroller.scrollTo({ top: 0, behavior: 'smooth' });
      setTimeout(updateScrollFabs, 320);
    });
    _goBottomBtn?.addEventListener('click', () => {
      _scroller.scrollTo({ top: _scroller.scrollHeight, behavior: 'smooth' });
      setTimeout(updateScrollFabs, 320);
    });
  }

  Router._doNavigate('home');
  const updateGoogleState=()=>{const badge=document.querySelector('.home-cloud-state');if(badge){const active=navigator.onLine&&GDrive.isSignedIn();badge.classList.toggle('is-connected',active);badge.textContent=!navigator.onLine?'離線模式':active?'Google 已連線':GDrive.hasRememberedSession()?'帳號已記住・待授權':'本機模式';}};
  ['google-auth-state','online','offline'].forEach(name=>window.addEventListener(name,updateGoogleState));
  document.addEventListener('visibilitychange',updateGoogleState);
  setInterval(updateGoogleState,30000);

  setTimeout(()=>{void GDrive.preloadGIS();},0);

  const bootstrapGDriveInBackground = async () => {
    if (!navigator.onLine || !DB.getGDriveClientId()) return;
    try {
      // V7.4.7: page startup must never launch Google OAuth UI. Only reuse an
      // access token that is already valid in this PWA session. If the app was
      // fully closed, authorization waits for an explicit cloud action.
      const restored = GDrive.isSignedIn() || GDrive.tryRestoreFromStorage();
      if (!restored) return;

      if (DB.getGDriveAutoSync()) {
        showToast('☁️ 背景檢查雲端備份中…', 1800);
        try {
          const syncResult = await Tasks.run('auto-cloud-sync', () => GDrive.autoRestoreIfCloudHasMore(), { exclusive: true });
          if (syncResult.status === 'restored') {
            showToast('✓ 已自動同步雲端最新備份', 2800);
            if (!Router.quizActive && !Router.essayActive && ['home', 'settings'].includes(Router.currentView)) {
              Router._doNavigate(Router.currentView,{refresh:true});
            }
          } else if (syncResult.status === 'conflict') {
            console.warn('[GDrive] Auto-sync conflict detected.', syncResult);
            showToast('雲端與本機資料各有差異，為保護資料未自動覆寫', 3800);
          } else if (syncResult.status === 'same') {
            console.info('[GDrive] Local and cloud backup are identical.');
          } else if (syncResult.status === 'safety_blocked') {
            showToast('本機復原點無法使用，為保護資料未自動覆寫', 3600);
          } else if (syncResult.status === 'local_changed') {
            console.info('[GDrive] Local data changed during background comparison; auto-sync deferred.');
          } else if (syncResult.status === 'skipped') {
            console.info('[GDrive] Auto-sync skipped. Local:', GDrive._formatCounts(syncResult.localCounts), 'Cloud:', GDrive._formatCounts(syncResult.cloudCounts));
          }
        } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
          console.warn('[GDrive] Background auto-sync check failed:', error.message);
        }
      }

      // Cross-device study streak verification can involve several Drive calls;
      // keep it behind the startup/backup critical path.
      GDrive.scheduleStudyStreakSync(700);
    } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
      console.warn('[GDrive] Background startup init failed:', error.message);
    }
  };
  setTimeout(() => { void bootstrapGDriveInBackground(); }, 180);

  // Check during idle time and never install/reload while an exercise is active.
  const checkForStartupUpdate = async () => {
    if (Router.quizActive || Router.essayActive) return;
    try {
      const result = await AppUpdater.check({ autoApply: false });
      if (result.hasUpdate) {
        if (Router.quizActive || Router.essayActive) {
          showToast('已發現新版本，將於下次開啟時更新', 2800);
          return;
        }
        showToast('發現新版本 ' + result.remoteDisplay + '，正在自動更新…', 3200);
        await AppUpdater.applyUpdate();
      }
    } catch (error) {
      if (error?.message === 'REQUEST_CANCELLED') return;
      console.info('[VersionManager] Startup update check skipped:', error.message);
    }
  };
  if ('requestIdleCallback' in window) requestIdleCallback(checkForStartupUpdate, { timeout: 4000 });
  else setTimeout(checkForStartupUpdate, 1500);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      Views.practice?._persistPendingSession?.();
      Views.practice?._flushWrongCounts?.();
      Drafts.flush();
      void AppStorage.flush().catch(error => console.warn('[Storage] Deferred write failed.', error));
    }
  });
  window.addEventListener('pagehide', () => { Drafts.flush();void AppStorage.flush().catch(()=>{}); });
});
