# V7.4.6｜每日英文新知
2026-12-12；基準 V7.4.5。
- daily-reading.js：來源取得、來源時間檢查、每日教材、詞彙標記、收詞、已讀與歷史介面。
- app.js、gemini-service.js、ui.css：雙入口、B1 文章生成與手機版面。新增按鈕至少 45px。
- data-store.js、data-merge.js、backup-schema.js：同日教材與測驗分開、閱讀 CSV 匯入匯出及 Drive 備份合併。
- index.html、sw.js、manifest.json、version.json 等：新來源、離線模組與版本更新。無需重新部署推播 Worker。
