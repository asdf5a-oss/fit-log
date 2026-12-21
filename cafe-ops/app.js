/* 커피사피엔스 가산 한라원앤원 관리수첩 (cafe-ops) */
(function () {
  'use strict';

  /* ================= 상수 ================= */
  const LS_STATE = 'cafeops_state_v1';
  const LS_PENDING = 'cafeops_pending_v1';
  const LS_SB_URL = 'cafeops_sb_url';
  const LS_SB_KEY = 'cafeops_sb_key';
  const LS_SB_OFF = 'cafeops_sb_off';
  const SS_UNLOCKED = 'cafeops_unlocked';
  const DEFAULT_PIN = '0328';
  /* 2026-12-21 PIN 기본값 1219 → 0328 일회성 마이그레이션용 */
  const LEGACY_PIN = '1219';
  const PIN_VER = '2';
  /* 사장님 전용 2차 잠금 비밀번호 해시 (sha256('cafeops:v1:' + 비밀번호)) — 소스에 원문을 두지 않는다 */
  const OWNER_HASH = '9cf38b8269fc0edf9bb04fbcf773a1f4a9d7252cc0b811411b0df27e4e54730b';

  const T = {
    shopping: 'cafe_ops_shopping',
    tasks: 'cafe_ops_tasks',
    info: 'cafe_ops_info',
    creds: 'cafe_ops_creds',
    meta: 'cafe_ops_meta'
  };
  const ALL_TABLES = [T.shopping, T.tasks, T.info, T.creds, T.meta];
  const SHOP_CATS = ['원두·부재료', '컵·포장·배달용품', '청소·소모품', '집기·기타'];
  const CRED_CATS = ['발주·식자재', '배달앱', '세무·행정', '매장 기기·기타'];
  const DAILY_GRPS = ['오픈', '마감', '주간'];

  /* ================= 런타임 상태 ================= */
  let state = null;
  let activeTab = 'shopping';
  let shopFilter = '전체';
  let credFilter = '전체';
  const revealed = new Set();
  let pinBuf = '';
  let pinBusy = false;
  /* 사장님 2차 잠금 해제 상태 — 메모리에만 유지(localStorage/sessionStorage 저장 안 함).
     새로고침하거나 1차 잠금(lock)되면 다시 잠긴다. */
  let ownerUnlocked = false;
  /* 매장 업무 구분 탭: 'staff'(직원 업무, 기본) | 'owner'(사장님 업무) */
  let taskScope = 'staff';
  let sheetKeyHandler = null;
  let toastTimer = null;
  let pullTimer = null;
  let flushTimer = null;

  const sb = {
    cfg: null, joined: false, online: false, pulling: false,
    ws: null, hb: null, poll: null, retry: null, ref: 1, gen: 0,
    lastSync: 0, lastPullTry: 0, lastError: ''
  };

  /* ================= 작은 도구들 ================= */
  const $ = function (s) { return document.querySelector(s); };
  const $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid() {
    try { if (window.crypto && crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  function nowISO() { return new Date().toISOString(); }
  function todayStr() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function maxSort(arr) {
    return (arr || []).reduce(function (m, x) { return Math.max(m, Number(x.sort) || 0); }, 0);
  }
  function prettyDate(ymd) {
    if (ymd === todayStr()) return '오늘';
    const p = String(ymd || '').split('-');
    if (p.length === 3) return Number(p[1]) + '/' + Number(p[2]);
    return ymd || '';
  }

  async function hashPin(pin) {
    const s = 'cafeops:v1:' + pin;
    if (window.crypto && crypto.subtle && crypto.subtle.digest) {
      try {
        const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
        return Array.from(new Uint8Array(buf)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
      } catch (e) { /* 아래 간이 해시로 */ }
    }
    let h1 = 0x811c9dc5, h2 = 0x9e3779b9;
    for (let i = 0; i < s.length; i++) {
      h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ s.charCodeAt(i), 0x85ebca6b) >>> 0;
    }
    return 'fb' + h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0');
  }

  let pinHashCache = null;
  function pinHashes() {
    if (!pinHashCache) {
      pinHashCache = Promise.all([hashPin(LEGACY_PIN), hashPin(DEFAULT_PIN)]).then(function (v) {
        return { legacy: v[0], current: v[1] };
      });
    }
    return pinHashCache;
  }

  /* ================= 초기 데이터 ================= */
  /* 매장 업무 scope: 기존 개업 후속 할 일(setup)은 사장님 업무(owner), 일상 업무(daily)는 직원 업무(staff) */
  function normalizeTaskScope(x) {
    if (x.scope === 'owner' || x.scope === 'staff') return x.scope;
    return x.section === 'setup' ? 'owner' : 'staff';
  }

  function seedSetupTasks() {
    return [
      ['12/21(월) 09:00 금천세무서 확정일자 받기', '계약서 원본 · 권도진 신분증 · 수수료 0원\n금천세무서 민원봉사실 (시흥대로 315 3층)'],
      ['개인사업자통장 개설 및 홈택스 사업용 계좌 등록', '개인사업자통장으로 개설한 뒤 홈택스에 사업용 계좌 등록'],
      ['포스 (주)푸드디스커버리 계약서 빈칸·월 관리비 확인', '표가 빈칸인 채 서명됨 → 02-413-3700 으로 월 관리비·약정 확인'],
      ['원희 님 보건증 결과 확인', '관악구보건소 검사분 (결과 12/18 예정)'],
      ['미수령 서류 수령', '기존 임대차·가맹계약서, 7~11월 포스 매출, 119호 건축물대장'],
      ['12/31 첫 월세 정산 (약 119만 9,400원)', '월세 260만 원 + 관리비 15만 원 중 12/19~12/31 일할 정산']
    ];
  }
  function seedDailyTasks() {
    return [
      ['오픈', '조명·간판·포스기 전원 켜기', ''],
      ['오픈', '에스프레소 머신 예열하고 첫 샷 버리기', ''],
      ['오픈', '쇼케이스·음료 진열과 유통기한 확인', ''],
      ['오픈', '현금 시재 확인', ''],
      ['마감', '마감 정산 및 시재 확인', ''],
      ['마감', '머신 청소 · 스팀완드 물때 닦기', ''],
      ['마감', '쓰레기 분리배출 · 냉장고 온도 확인', ''],
      ['마감', '조명·가스·전원 끄고 문단속', ''],
      ['주간', '주간 발주 및 재고 확인', ''],
      ['주간', '배수구·정수 필터 청소', '']
    ];
  }
  const INFO_VER = '2';

  function seedInfo() {
    return [
      ['상호', '커피사피엔스 가산 한라원앤원점', ''],
      ['대표자', '권도진', '생년월일 1983-04-21 · 010-4628-0328'],
      ['사업자등록번호', '245-32-02029', '일반과세자 · 개업일 2026-12-19 · 발급일 2026-12-17'],
      ['사업장 소재지', '서울특별시 금천구 가산디지털2로 101, 한라원앤원타워 1층 119호 (가산동)', '전용 47.3㎡'],
      ['사업자 계좌', '카카오뱅크 3333-39-3155284', '예금주 권도진(커피사피엔스 가산 한라원앤원점) · 개설일 2026-12-21'],
      ['영업신고증', '제 2024-0118161 호', '휴게음식점 · 전용 47.30㎡ · 수리일 2026-12-16'],
      ['식품위생교육 수료증', '제 2026-00200-113432 호', '수료일 2026-12-08 · 한국외식업중앙회 경기교육원'],
      ['임대인', '조미옥', '010-8872-1608'],
      ['임대인 계좌 (보증금·월세)', '국민은행 821301-00-104762', '예금주 조미옥'],
      ['임대 조건', '보증금 3,000만 원(기존 임차인 승계) / 월세 260만 원(VAT 별도) / 관리비 15만 원', '2026-12-19 ~ 2028-12-18 · 월세 매월 말일 후불'],
      ['중개사', 'STX공인중개사사무소 (강계숙)', '02-6124-4000'],
      ['본사 (커피사피엔스)', '1660-4813', 'cffsapiens@gmail.com · 전화 대신 문의/메일 권장'],
      ['포스 (주)푸드디스커버리', '02-413-3700', ''],
      ['금천세무서 민원봉사실', '02-850-4221', '시흥대로 315 3층']
    ];
  }
  function seedCreds() {
    return [
      ['세무·행정', '홈택스', '권도진 님 명의 · 간편인증'],
      ['발주·식자재', 'CJ프레시웨이 온리원푸드넷', '거래 계정'],
      ['발주·식자재', '식봄 판매자', 'foodspring.co.kr/seller/1517'],
      ['배달앱', '배달의민족', '사장님 계정'],
      ['배달앱', '쿠팡이츠', '사장님 계정'],
      ['배달앱', '요기요', '사장님 계정']
    ];
  }

  async function buildSeedState() {
    const ts = nowISO();
    const tasks = [];
    let i = 0;
    seedSetupTasks().forEach(function (r) {
      i += 10;
      tasks.push({ id: uid(), section: 'setup', scope: 'owner', grp: '개업', title: r[0], detail: r[1], done: false, sort: i, created_at: ts, updated_at: ts });
    });
    i = 0;
    seedDailyTasks().forEach(function (r) {
      i += 10;
      tasks.push({ id: uid(), section: 'daily', scope: 'staff', grp: r[0], title: r[1], detail: r[2], done: false, sort: i, created_at: ts, updated_at: ts });
    });
    const info = seedInfo().map(function (r, idx) {
      return { id: uid(), label: r[0], value: r[1], memo: r[2], sort: (idx + 1) * 10, created_at: ts, updated_at: ts };
    });
    const creds = seedCreds().map(function (r, idx) {
      return { id: uid(), category: r[0], site: r[1], username: '', password: '', memo: r[2], sort: (idx + 1) * 10, created_at: ts, updated_at: ts };
    });
    return {
      shopping: [], tasks: tasks, info: info, creds: creds,
      meta: { pin_hash: await hashPin(DEFAULT_PIN), created_at: ts }
    };
  }

  /* 저장돼 있던 이전 매장 정보를 공식 서류 기준 최종값으로 한 번 맞춘다 (v1 → v2) */
  const INFO_LABEL_OLD = { '매장 주소': '사업장 소재지' };
  function migrateInfo() {
    if (state.meta.info_ver === INFO_VER) return;
    const ts = nowISO();
    const seed = seedInfo();
    const findRow = function (label) {
      const direct = state.info.find(function (x) { return x.label === label; });
      if (direct) return direct;
      const oldLabel = Object.keys(INFO_LABEL_OLD).find(function (k) { return INFO_LABEL_OLD[k] === label; });
      return oldLabel ? state.info.find(function (x) { return x.label === oldLabel; }) : null;
    };
    const seedIds = {};
    seed.forEach(function (r, idx) {
      const sort = (idx + 1) * 10;
      let row = findRow(r[0]);
      if (!row) {
        row = { id: uid(), label: r[0], value: r[1], memo: r[2], sort: sort, created_at: ts, updated_at: ts };
        state.info.push(row);
        seedIds[row.id] = true;
        persist(T.info, 'upsert', row);
        return;
      }
      seedIds[row.id] = true;
      if (row.label !== r[0] || row.value !== r[1] || row.memo !== r[2] || Number(row.sort) !== sort) {
        Object.assign(row, { label: r[0], value: r[1], memo: r[2], sort: sort, updated_at: ts });
        persist(T.info, 'upsert', row);
      }
    });
    let extraSort = seed.length * 10;
    state.info.filter(function (x) { return !seedIds[x.id]; })
      .sort(function (a, b) { return (Number(a.sort) || 0) - (Number(b.sort) || 0); })
      .forEach(function (x) {
        extraSort += 10;
        if (Number(x.sort) !== extraSort) { x.sort = extraSort; x.updated_at = ts; persist(T.info, 'upsert', x); }
      });
    setMeta('info_ver', INFO_VER);
  }

  /* 기본 PIN 1219 → 0328 일회성 마이그레이션 (로컬용)
     - 구버전 meta(pin_ver 없음)이면서 pin_hash가 비어 있거나 1219 해시일 때만 0328로 바꾼다.
     - 사용자가 직접 다른 번호로 바꾼 해시는 그대로 둔다. */
  async function migratePin() {
    if (state.meta.pin_ver === PIN_VER) return false;
    const h = await pinHashes();
    let changed = false;
    const cur = state.meta.pin_hash;
    if (!cur || cur === h.legacy) {
      if (cur !== h.current) {
        state.meta.pin_hash = h.current;
        changed = true;
      }
    }
    state.meta.pin_ver = PIN_VER;
    saveLocal();
    if (changed) {
      persist(T.meta, 'upsert', { key: 'pin_hash', value: h.current, updated_at: nowISO() });
    }
    persist(T.meta, 'upsert', { key: 'pin_ver', value: PIN_VER, updated_at: nowISO() });
    return changed;
  }

  function normalizeState(s) {
    s = s || {};
    ['shopping', 'tasks', 'info', 'creds'].forEach(function (k) { if (!Array.isArray(s[k])) s[k] = []; });
    if (!s.meta || typeof s.meta !== 'object') s.meta = {};
    s.shopping.forEach(function (x) {
      x.done = !!x.done;
      x.category = x.category || SHOP_CATS[0];
      x.qty = x.qty || ''; x.memo = x.memo || '';
    });
    s.tasks.forEach(function (x) {
      x.done = !!x.done;
      x.section = x.section === 'daily' ? 'daily' : 'setup';
      x.scope = normalizeTaskScope(x);
      x.grp = x.grp || (x.section === 'setup' ? (x.scope === 'owner' ? '개업' : '직원') : '오픈');
      x.detail = x.detail || '';
      x.sort = Number(x.sort) || 0;
    });
    s.info.forEach(function (x) {
      x.value = x.value == null ? '' : String(x.value);
      x.memo = x.memo || '';
      x.sort = Number(x.sort) || 0;
    });
    s.creds.forEach(function (x) {
      x.username = x.username || ''; x.password = x.password || ''; x.memo = x.memo || '';
      x.sort = Number(x.sort) || 0;
    });
    return s;
  }

  function loadLocalState() {
    try {
      const raw = localStorage.getItem(LS_STATE);
      if (raw) { state = normalizeState(JSON.parse(raw)); return true; }
    } catch (e) {}
    return false;
  }
  function saveLocal() {
    try { localStorage.setItem(LS_STATE, JSON.stringify(state)); } catch (e) {}
  }

  /* ================= Supabase 동기화 ================= */
  function getSbConfig() {
    if (localStorage.getItem(LS_SB_OFF) === '1') return { url: '', key: '' };
    const c = window.CAFE_OPS_CONFIG || {};
    return {
      url: String(localStorage.getItem(LS_SB_URL) || c.supabaseUrl || '').trim(),
      key: String(localStorage.getItem(LS_SB_KEY) || c.supabaseAnonKey || '').trim()
    };
  }

  async function doRest(baseUrl, key, path, opts) {
    opts = opts || {};
    const res = await fetch(String(baseUrl).replace(/\/+$/, '') + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: Object.assign({
        apikey: key, Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json', Accept: 'application/json'
      }, opts.headers || {}),
      body: opts.body,
      cache: 'no-store'
    });
    const txt = await res.text();
    if (!res.ok) {
      throw new Error('HTTP ' + res.status + (txt ? ' · ' + txt.replace(/\s+/g, ' ').slice(0, 160) : ''));
    }
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { return null; }
  }
  function rest(path, opts) { return doRest(sb.cfg.url, sb.cfg.key, path, opts); }

  function loadPending() {
    try { const v = JSON.parse(localStorage.getItem(LS_PENDING) || '[]'); return Array.isArray(v) ? v : []; }
    catch (e) { return []; }
  }
  function savePending(q) {
    try { localStorage.setItem(LS_PENDING, JSON.stringify(q)); } catch (e) {}
  }
  function opKey(op) {
    return op.type === 'delete' ? op.id : (op.pk === 'key' ? op.row.key : op.row.id);
  }
  function enqueue(op) {
    const q = loadPending();
    const k = opKey(op);
    const out = q.filter(function (x) { return !(x.table === op.table && opKey(x) === k); });
    out.push(op);
    savePending(out);
  }

  function persist(table, type, payload) {
    saveLocal();
    if (!sb.cfg) return;
    const pk = table === T.meta ? 'key' : 'id';
    const op = type === 'delete'
      ? { table: table, type: 'delete', pk: pk, id: payload }
      : { table: table, type: 'upsert', pk: pk, row: payload };
    enqueue(op);
    scheduleFlush();
  }
  function setMeta(key, value) {
    state.meta[key] = value;
    persist(T.meta, 'upsert', { key: key, value: String(value == null ? '' : value), updated_at: nowISO() });
  }

  function scheduleFlush() {
    if (!sb.cfg) return;
    if (flushTimer) clearTimeout(flushTimer);
    flushTimer = setTimeout(async function () {
      flushTimer = null;
      if (!sb.cfg) return;
      const ok = await flushPending();
      if (ok) { sb.online = true; sb.lastSync = Date.now(); sb.lastError = ''; }
      else { sb.online = false; }
      setSyncUI(); updateSettingsSyncState();
    }, 200);
  }

  async function flushPending() {
    let q = loadPending();
    if (!q.length) return true;
    let i = 0;
    for (; i < q.length; i++) {
      const op = q[i];
      try {
        if (op.type === 'delete') {
          await rest(op.table + '?' + (op.pk === 'key' ? 'key' : 'id') + '=eq.' + encodeURIComponent(op.id), { method: 'DELETE' });
        } else {
          await rest(op.table, {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(op.row)
          });
        }
      } catch (e) { break; }
    }
    if (i > 0) { q = q.slice(i); savePending(q); }
    return q.length === 0;
  }

  async function pushAllLocal() {
    try {
      const bulk = {};
      ALL_TABLES.forEach(function (t) { bulk[t] = []; });
      state.shopping.forEach(function (r) { bulk[T.shopping].push(r); });
      state.tasks.forEach(function (r) { bulk[T.tasks].push(r); });
      state.info.forEach(function (r) { bulk[T.info].push(r); });
      state.creds.forEach(function (r) { bulk[T.creds].push(r); });
      Object.keys(state.meta).forEach(function (k) {
        bulk[T.meta].push({ key: k, value: String(state.meta[k] == null ? '' : state.meta[k]), updated_at: nowISO() });
      });
      for (const t of ALL_TABLES) {
        if (!bulk[t].length) continue;
        await rest(t, {
          method: 'POST',
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
          body: JSON.stringify(bulk[t])
        });
      }
      sb.online = true; sb.lastError = ''; sb.lastSync = Date.now();
      setSyncUI(); updateSettingsSyncState();
    } catch (e) {
      sb.online = false; sb.lastError = String((e && e.message) || e);
      setSyncUI(); updateSettingsSyncState();
    }
  }

  function arrKeyForTable(t) {
    if (t === T.shopping) return 'shopping';
    if (t === T.tasks) return 'tasks';
    if (t === T.info) return 'info';
    if (t === T.creds) return 'creds';
    return null;
  }

  async function applyServer(s) {
    const serverEmpty = !s.shopping.length && !s.tasks.length && !s.info.length && !s.creds.length && !s.metaRows.length;
    if (serverEmpty) {
      /* 첫 연결: 이 기기에 있던 데이터를 서버로 올린다 */
      await pushAllLocal();
      return;
    }
    const localPin = state.meta.pin_hash;
    /* 예전 DB 행(scope 컬럼 없음)은 normalize 후 scope를 서버에 다시 올린다 */
    const scopeMissing = {};
    s.tasks.forEach(function (r) { if (r.scope !== 'owner' && r.scope !== 'staff') scopeMissing[r.id] = true; });
    const next = {
      shopping: s.shopping.map(function (r) { return Object.assign({}, r); }),
      tasks: s.tasks.map(function (r) { return Object.assign({}, r); }),
      info: s.info.map(function (r) { return Object.assign({}, r); }),
      creds: s.creds.map(function (r) { return Object.assign({}, r); }),
      meta: {}
    };
    s.metaRows.forEach(function (r) { next.meta[r.key] = r.value; });
    /* 아직 서버에 반영되지 않은 로컬 변경을 위에 덮어쓴다 */
    loadPending().forEach(function (op) {
      if (op.pk === 'key') {
        if (op.type === 'delete') delete next.meta[op.id];
        else next.meta[op.row.key] = op.row.value;
        return;
      }
      const arrKey = arrKeyForTable(op.table);
      const arr = next[arrKey];
      if (!arr) return;
      const rowId = op.type === 'delete' ? op.id : op.row.id;
      const idx = arr.findIndex(function (x) { return x.id === rowId; });
      if (op.type === 'delete') { if (idx >= 0) arr.splice(idx, 1); }
      else if (idx >= 0) arr[idx] = Object.assign({}, op.row);
      else arr.push(Object.assign({}, op.row));
    });
    if (!next.meta.pin_hash && localPin) next.meta.pin_hash = localPin;
    /* 서버 meta가 구버전(pin_ver 없음)이고 PIN이 1219이거나 비어 있으면 0328로 자동 전환 */
    let pinMigrated = false;
    if (next.meta.pin_ver !== PIN_VER) {
      const ph = await pinHashes();
      if (!next.meta.pin_hash || next.meta.pin_hash === ph.legacy) {
        /* 이 기기에서 사용자가 직접 바꾼 PIN이 있으면 그 값을 살린다 */
        const keepLocal = localPin && localPin !== ph.legacy;
        const want = keepLocal ? localPin : ph.current;
        if (next.meta.pin_hash !== want) pinMigrated = true;
        next.meta.pin_hash = want;
      }
      next.meta.pin_ver = PIN_VER;
      pinMigrated = true;
    }
    state = normalizeState(next);
    migrateInfo();
    /* scope가 없던 기존 업무 행 마이그레이션 결과를 서버에 반영 */
    let scopePushed = false;
    state.tasks.forEach(function (x) {
      if (scopeMissing[x.id]) {
        x.updated_at = nowISO();
        enqueue({ table: T.tasks, type: 'upsert', pk: 'id', row: x });
        scopePushed = true;
      }
    });
    if (scopePushed) scheduleFlush();
    saveLocal();
    /* 서버에 PIN 해시가 없거나 구버전 PIN을 0328로 바꿨으면 올린다 */
    if ((pinMigrated || !s.metaRows.some(function (r) { return r.key === 'pin_hash'; })) && state.meta.pin_hash) {
      enqueue({ table: T.meta, type: 'upsert', pk: 'key', row: { key: 'pin_hash', value: state.meta.pin_hash, updated_at: nowISO() } });
    }
    if (pinMigrated) {
      enqueue({ table: T.meta, type: 'upsert', pk: 'key', row: { key: 'pin_ver', value: PIN_VER, updated_at: nowISO() } });
    }
    if (pinMigrated) scheduleFlush();
    renderAll();
  }

  async function pullAll() {
    if (!sb.cfg || sb.pulling) return;
    const gen = sb.gen;
    sb.pulling = true; sb.lastPullTry = Date.now();
    try {
      await flushPending();
      if (sb.gen !== gen) return;
      const res = await Promise.all([
        rest(T.shopping + '?select=*'),
        rest(T.tasks + '?select=*'),
        rest(T.info + '?select=*'),
        rest(T.creds + '?select=*'),
        rest(T.meta + '?select=*')
      ]);
      if (sb.gen !== gen) return;
      sb.online = true; sb.lastError = ''; sb.lastSync = Date.now();
      await applyServer({
        shopping: res[0] || [], tasks: res[1] || [], info: res[2] || [],
        creds: res[3] || [], metaRows: res[4] || []
      });
      setSyncUI(); updateSettingsSyncState();
    } catch (e) {
      if (sb.gen !== gen) return;
      sb.online = false; sb.lastError = String((e && e.message) || e);
      setSyncUI(); updateSettingsSyncState();
    } finally {
      if (sb.gen === gen) sb.pulling = false;
    }
  }

  function schedulePull() {
    if (pullTimer) clearTimeout(pullTimer);
    pullTimer = setTimeout(function () { pullTimer = null; pullAll(); }, 350);
  }

  function sendJoin(ws) {
    const ref = String(sb.ref++);
    ws.send(JSON.stringify({
      topic: 'realtime:cafe_ops',
      event: 'phx_join',
      payload: {
        config: {
          broadcast: { ack: false, self: false },
          presence: { key: '' },
          postgres_changes: ALL_TABLES.map(function (t) { return { event: '*', schema: 'public', table: t }; })
        },
        access_token: sb.cfg.key
      },
      ref: ref,
      join_ref: ref
    }));
  }

  function scheduleReconnect(gen) {
    if (sb.retry) clearTimeout(sb.retry);
    sb.retry = setTimeout(function () { if (gen === sb.gen && sb.cfg) connectWs(); }, 8000);
  }

  function connectWs() {
    if (!sb.cfg) return;
    if (sb.ws && (sb.ws.readyState === 0 || sb.ws.readyState === 1)) return;
    const gen = sb.gen;
    let ws;
    try {
      const base = sb.cfg.url.replace(/^http/i, 'ws').replace(/\/+$/, '');
      ws = new WebSocket(base + '/realtime/v1/websocket?apikey=' + encodeURIComponent(sb.cfg.key) + '&vsn=1.0.0');
    } catch (e) { scheduleReconnect(gen); return; }
    sb.ws = ws;
    ws.onopen = function () {
      if (gen !== sb.gen) { try { ws.close(); } catch (e) {} return; }
      sendJoin(ws);
      if (sb.hb) clearInterval(sb.hb);
      sb.hb = setInterval(function () {
        if (ws.readyState === 1) {
          ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(sb.ref++) }));
        }
      }, 25000);
    };
    ws.onmessage = function (ev) {
      if (gen !== sb.gen) return;
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.event === 'phx_reply') {
        const st = m.payload && m.payload.status;
        if (st === 'ok') {
          sb.joined = true; sb.online = true; sb.lastError = ''; sb.lastSync = Date.now();
        } else {
          sb.joined = false; sb.lastError = '실시간 구독 오류';
        }
        setSyncUI(); updateSettingsSyncState();
      } else if (m.event === 'postgres_changes') {
        schedulePull();
      } else if (m.event === 'system') {
        /* 구독이 서버에서 거절되면(예: Realtime 미설정) 5초 자동 새로고침으로 떨어진다 */
        if (m.payload && m.payload.status && m.payload.status !== 'ok') {
          sb.joined = false; setSyncUI(); updateSettingsSyncState();
        }
      } else if (m.event === 'phx_error') {
        sb.joined = false; setSyncUI(); updateSettingsSyncState();
        pullAll();
      }
    };
    ws.onclose = function () {
      if (sb.hb) { clearInterval(sb.hb); sb.hb = null; }
      if (sb.ws === ws) sb.ws = null;
      sb.joined = false; setSyncUI(); updateSettingsSyncState();
      if (gen === sb.gen && sb.cfg) scheduleReconnect(gen);
    };
    ws.onerror = function () { /* onclose 로 이어짐 */ };
  }

  function startPolling() {
    if (sb.poll) clearInterval(sb.poll);
    sb.poll = setInterval(function () {
      if (document.hidden || !sb.cfg || sb.pulling) return;
      const now = Date.now();
      if (sb.joined) { if (now - sb.lastSync > 60000) pullAll(); }
      else if (now - sb.lastPullTry > 5000) pullAll();
    }, 5000);
  }

  function stopSync() {
    sb.gen++;
    if (sb.ws) { try { sb.ws.onclose = null; sb.ws.close(); } catch (e) {} sb.ws = null; }
    if (sb.hb) { clearInterval(sb.hb); sb.hb = null; }
    if (sb.poll) { clearInterval(sb.poll); sb.poll = null; }
    if (sb.retry) { clearTimeout(sb.retry); sb.retry = null; }
    sb.joined = false; sb.pulling = false;
  }

  function startSync() {
    stopSync();
    const c = getSbConfig();
    if (!c.url || !c.key) {
      sb.cfg = null; setSyncUI(); updateSettingsSyncState();
      return;
    }
    sb.cfg = { url: c.url.replace(/\/+$/, ''), key: c.key };
    sb.gen++;
    setSyncUI(); updateSettingsSyncState();
    pullAll().then(function () {
      if (!sb.cfg) return;
      connectWs();
      startPolling();
    });
  }

  function syncStateText() {
    if (!sb.cfg) return '⚪ 로컬 모드 — 이 기기에만 저장돼요.';
    if (sb.joined) return '🟢 연결됨 · 실시간 수신 중';
    if (sb.online) return '🟢 연결됨 · 자동 새로고침 중';
    if (sb.lastError) return '🔴 연결 오류 — ' + sb.lastError.slice(0, 140);
    return '🟡 연결 확인 중…';
  }
  function updateSettingsSyncState() {
    const el = document.getElementById('setSyncState');
    if (el) el.textContent = syncStateText();
  }
  function setSyncUI() {
    const pill = document.getElementById('syncPill');
    if (!pill) return;
    const txt = pill.querySelector('span');
    pill.classList.remove('ok', 'warn');
    if (!sb.cfg) { txt.textContent = '로컬'; return; }
    if (sb.joined) { pill.classList.add('ok'); txt.textContent = '실시간'; }
    else if (sb.online) { pill.classList.add('ok'); txt.textContent = '동기화'; }
    else { pill.classList.add('warn'); txt.textContent = sb.lastError ? '오류' : '연결 중'; }
  }

  /* ================= 토스트 · 복사 ================= */
  function toast(msg) {
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2200);
  }

  async function copyText(text, label) {
    text = text == null ? '' : String(text);
    if (!text.trim()) { toast('복사할 내용이 없어요'); return; }
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text); ok = true;
      }
    } catch (e) { ok = false; }
    if (!ok) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text; ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
        document.body.appendChild(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) { ok = false; }
    }
    if (ok) {
      const short = text.length > 24 ? text.slice(0, 24) + '…' : text;
      toast('복사했어요 · ' + (label || short));
    } else {
      toast('복사에 실패했어요. 길게 눌러 직접 복사해 주세요.');
    }
  }

  /* ================= 렌더: 쇼핑 ================= */
  function shoppingItemHTML(it) {
    return '<div class="row-card' + (it.done ? ' is-done' : '') + '">' +
      '<button type="button" class="check' + (it.done ? ' on' : '') + '" data-act="shop-toggle" data-id="' + esc(it.id) + '" aria-label="' + (it.done ? '구매 완료 취소' : '구매 완료') + ': ' + esc(it.name) + '"></button>' +
      '<div class="row-main" data-act="shop-edit" data-id="' + esc(it.id) + '" role="button" tabindex="0">' +
        '<div class="row-title">' + esc(it.name) + (it.qty ? ' <span class="qty">' + esc(it.qty) + '</span>' : '') + '</div>' +
        '<div class="row-sub">' + esc(it.category) + (it.memo ? ' · ' + esc(it.memo) : '') + '</div>' +
      '</div>' +
      '<button type="button" class="icon-btn sm" data-act="shop-edit" data-id="' + esc(it.id) + '" aria-label="수정">✏️</button>' +
      '<button type="button" class="icon-btn sm" data-act="shop-del" data-id="' + esc(it.id) + '" aria-label="삭제">🗑️</button>' +
    '</div>';
  }

  function renderShopping() {
    const body = document.getElementById('shopBody');
    if (!body) return;
    const totalTodo = state.shopping.filter(function (x) { return !x.done; }).length;
    const cats = ['전체'].concat(SHOP_CATS);
    const chips = cats.map(function (c) {
      const n = c === '전체' ? totalTodo : state.shopping.filter(function (x) { return !x.done && x.category === c; }).length;
      return '<button type="button" class="chip' + (shopFilter === c ? ' on' : '') + '" data-act="shop-filter" data-cat="' + esc(c) + '">' + esc(c) + (n ? '<span class="chip-n">' + n + '</span>' : '') + '</button>';
    }).join('');
    const all = state.shopping.slice().sort(function (a, b) {
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    const visible = all.filter(function (x) { return shopFilter === '전체' || x.category === shopFilter; });
    const todo = visible.filter(function (x) { return !x.done; });
    const done = visible.filter(function (x) { return x.done; });
    let html = '<div class="chips" aria-label="카테고리">' + chips + '</div>';
    if (!visible.length) {
      html += '<div class="empty"><div class="empty-ico">🛒</div>' +
        '<div class="empty-t">' + (shopFilter === '전체' ? '아직 적어 둔 물품이 없어요' : '이 카테고리는 비어 있어요') + '</div>' +
        '<div class="empty-s">오른쪽 위 <b>＋ 품목</b>을 눌러 사야 할 걸 적어 두세요.</div></div>';
    } else {
      if (todo.length) html += '<div class="list">' + todo.map(shoppingItemHTML).join('') + '</div>';
      else html += '<div class="all-done">👍 이 카테고리 살 건 다 샀어요!</div>';
      if (done.length) {
        html += '<div class="done-head"><span>구매 완료 <b>' + done.length + '</b></span>' +
          '<button type="button" class="btn sm ghost" data-act="shop-clear">완료 항목 정리</button></div>';
        html += '<div class="list done-list">' + done.map(shoppingItemHTML).join('') + '</div>';
      }
    }
    body.innerHTML = html;
    const badge = document.getElementById('shopTabBadge');
    if (badge) { badge.textContent = totalTodo > 99 ? '99+' : String(totalTodo); badge.hidden = totalTodo === 0; }
  }

  function openShoppingSheet(item) {
    const isEdit = !!item;
    const it = item || {
      name: '', category: (shopFilter !== '전체' ? shopFilter : SHOP_CATS[0]), qty: '', memo: ''
    };
    const catOpts = SHOP_CATS.map(function (c) {
      return '<option' + (c === it.category ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');
    openSheet({
      title: isEdit ? '품목 수정' : '품목 추가',
      submitLabel: isEdit ? '수정 저장' : '추가',
      danger: isEdit ? {
        label: '삭제',
        onClick: function () {
          if (confirm('"' + it.name + '" 품목을 삭제할까요?')) {
            state.shopping = state.shopping.filter(function (x) { return x.id !== it.id; });
            persist(T.shopping, 'delete', it.id);
            renderShopping(); closeSheet(); toast('삭제했어요');
          }
        }
      } : null,
      body: '<div class="form-err"></div>' +
        field('품목명 *', '<input class="input" name="f_name" value="' + esc(it.name) + '" placeholder="예: 우유 1L" autocomplete="off">') +
        field('카테고리', '<select class="input" name="f_cat">' + catOpts + '</select>') +
        field('수량', '<input class="input" name="f_qty" value="' + esc(it.qty) + '" placeholder="예: 2개 / 1박스" autocomplete="off">') +
        field('메모', '<textarea class="input" name="f_memo" rows="2" placeholder="예: 이마트, 도매상">' + esc(it.memo) + '</textarea>'),
      onSubmit: function (form) {
        const name = form.elements['f_name'].value.trim();
        if (!name) { formError(form, '품목명을 적어 주세요.'); return false; }
        const data = {
          category: form.elements['f_cat'].value,
          name: name,
          qty: form.elements['f_qty'].value.trim(),
          memo: form.elements['f_memo'].value.trim(),
          updated_at: nowISO()
        };
        if (isEdit) {
          Object.assign(it, data);
          persist(T.shopping, 'upsert', it);
        } else {
          const row = Object.assign({ id: uid(), done: false, created_at: nowISO() }, data);
          state.shopping.push(row);
          persist(T.shopping, 'upsert', row);
        }
        renderShopping(); toast(isEdit ? '수정했어요' : '품목을 추가했어요');
        return true;
      }
    });
  }

  function clearDoneShopping() {
    const done = state.shopping.filter(function (x) { return x.done; });
    if (!done.length) return;
    if (!confirm('구매 완료한 품목 ' + done.length + '개를 정리할까요?')) return;
    done.forEach(function (x) {
      state.shopping = state.shopping.filter(function (y) { return y.id !== x.id; });
      persist(T.shopping, 'delete', x.id);
    });
    renderShopping();
    toast(done.length + '개를 정리했어요');
  }

  /* ================= 렌더: 매장 업무 ================= */
  function taskItemHTML(t) {
    return '<div class="row-card task' + (t.done ? ' is-done' : '') + '">' +
      '<button type="button" class="check' + (t.done ? ' on' : '') + '" data-act="task-toggle" data-id="' + esc(t.id) + '" aria-label="' + (t.done ? '체크 해제' : '완료') + ': ' + esc(t.title) + '"></button>' +
      '<div class="row-main" data-act="task-edit" data-id="' + esc(t.id) + '" role="button" tabindex="0">' +
        '<div class="row-title">' + esc(t.title) + '</div>' +
        (t.detail ? '<div class="row-sub pre">' + esc(t.detail) + '</div>' : '') +
      '</div>' +
      '<button type="button" class="icon-btn sm" data-act="task-edit" data-id="' + esc(t.id) + '" aria-label="수정">✏️</button>' +
      '<button type="button" class="icon-btn sm" data-act="task-del" data-id="' + esc(t.id) + '" aria-label="삭제">🗑️</button>' +
    '</div>';
  }

  function taskSort(a, b) {
    return ((Number(a.sort) || 0) - (Number(b.sort) || 0)) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
  }

  /* 사장님 2차 잠금 입력 화면 (🔑 아이디·비번 탭, 📋 사장님 업무 공통) */
  function ownerLockHTML(ctx) {
    return '<div class="owner-lock">' +
      '<div class="owner-lock-ico" aria-hidden="true">🔐</div>' +
      '<div class="owner-lock-t">사장님 전용</div>' +
      '<div class="owner-lock-s">사장님 비밀번호를 입력하면 열려요.</div>' +
      '<form class="owner-form" data-owner-form="' + esc(ctx) + '" novalidate>' +
        '<input class="input owner-input" type="password" name="ownerPw" placeholder="사장님 비밀번호" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="사장님 비밀번호">' +
        '<div class="form-err" data-owner-err></div>' +
        '<button type="submit" class="btn primary grow">🔓 잠금 해제</button>' +
      '</form>' +
    '</div>';
  }

  function taskScopeTabsHTML() {
    return '<div class="seg" role="tablist" aria-label="업무 구분">' +
      '<button type="button" class="seg-btn' + (taskScope === 'staff' ? ' on' : '') + '" role="tab" aria-selected="' + (taskScope === 'staff' ? 'true' : 'false') + '" data-act="task-scope" data-scope="staff">👥 직원 업무</button>' +
      '<button type="button" class="seg-btn' + (taskScope === 'owner' ? ' on' : '') + '" role="tab" aria-selected="' + (taskScope === 'owner' ? 'true' : 'false') + '" data-act="task-scope" data-scope="owner">' + (ownerUnlocked ? '🔓' : '🔒') + ' 사장님 업무</button>' +
    '</div>';
  }

  function renderSetupBlockHTML(title, sub, setup, section, scope) {
    const doneCount = setup.filter(function (t) { return t.done; }).length;
    const pct = setup.length ? Math.round(doneCount / setup.length * 100) : 0;
    return '<section class="block">' +
      '<div class="sec-head"><div class="sec-title"><h3>' + esc(title) + '</h3><span class="sec-meta">' + doneCount + ' / ' + setup.length + ' 완료' + (sub ? ' · ' + esc(sub) : '') + '</span></div>' +
      '<button type="button" class="btn sm soft" data-act="task-add" data-section="' + esc(section) + '" data-scope="' + esc(scope) + '">＋ 추가</button></div>' +
      '<div class="progress" aria-hidden="true"><i style="width:' + pct + '%"></i></div>' +
      '<div class="list">' + (setup.map(taskItemHTML).join('') || '<div class="empty small">아직 할 일이 없어요. ＋ 추가로 만들어 보세요.</div>') + '</div>' +
      '</section>';
  }

  function renderTaskGroupsHTML(daily) {
    let html = '';
    let any = false;
    DAILY_GRPS.forEach(function (grp) {
      const items = daily.filter(function (t) { return t.grp === grp; }).sort(taskSort);
      if (!items.length) return;
      any = true;
      html += '<div class="grp-label"><span>' + esc(grp) + '</span><i></i></div><div class="list">' + items.map(taskItemHTML).join('') + '</div>';
    });
    const etc = daily.filter(function (t) { return DAILY_GRPS.indexOf(t.grp) < 0; });
    if (etc.length) {
      any = true;
      html += '<div class="grp-label"><span>기타</span><i></i></div><div class="list">' + etc.sort(taskSort).map(taskItemHTML).join('') + '</div>';
    }
    if (!any) html += '<div class="empty small">일상 업무가 없어요. ＋ 추가로 만들어 보세요.</div>';
    return html;
  }

  function renderTasks() {
    const body = document.getElementById('taskBody');
    if (!body) return;
    let html = taskScopeTabsHTML();
    updateOwnerButtons();

    if (taskScope === 'owner' && !ownerUnlocked) {
      html += ownerLockHTML('tasks');
      body.innerHTML = html;
      return;
    }

    if (taskScope === 'owner') {
      /* 사장님 업무: 개업 후속 할 일 등 사장님만 보는 업무 */
      const ownerSetup = state.tasks.filter(function (t) { return t.scope === 'owner' && t.section === 'setup'; }).sort(taskSort);
      const ownerDaily = state.tasks.filter(function (t) { return t.scope === 'owner' && t.section === 'daily'; });
      html += renderSetupBlockHTML('📌 사장님 할 일', '개업 후속 · 사업·행정', ownerSetup, 'setup', 'owner');
      if (ownerDaily.length) {
        html += '<section class="block"><div class="sec-head"><div class="sec-title"><h3>🔁 사장님 반복 업무</h3></div>' +
          '<button type="button" class="btn sm soft" data-act="task-add" data-section="daily" data-scope="owner">＋ 추가</button></div>' +
          renderTaskGroupsHTML(ownerDaily) + '</section>';
      }
      body.innerHTML = html;
      return;
    }

    /* 직원 업무(기본): 1차 PIN만 풀면 누구나 보고 체크·추가 가능 */
    const staffSetup = state.tasks.filter(function (t) { return t.scope === 'staff' && t.section === 'setup'; }).sort(taskSort);
    const staffDaily = state.tasks.filter(function (t) { return t.scope === 'staff' && t.section === 'daily'; });
    if (staffSetup.length) {
      html += renderSetupBlockHTML('📝 한 번만 할 일', '직원 공유', staffSetup, 'setup', 'staff');
    }
    html += '<section class="block">' +
      '<div class="sec-head"><div class="sec-title"><h3>일상 매장 업무</h3><span class="sec-meta">오픈 · 마감 · 주간</span></div>' +
      '<button type="button" class="btn sm soft" data-act="task-add" data-section="daily" data-scope="staff">＋ 추가</button></div>' +
      '<div class="daily-tools">' +
        '<span class="sec-meta">' + (state.meta.daily_reset ? '마지막 초기화 ' + esc(prettyDate(state.meta.daily_reset)) : '아직 초기화한 적 없어요') + '</span>' +
        '<button type="button" class="btn sm ghost" data-act="task-reset">↺ 오늘 체크 초기화</button>' +
      '</div>' +
      renderTaskGroupsHTML(staffDaily) +
      '</section>';
    body.innerHTML = html;
  }

  function openTaskSheet(task, presetSection, presetScope) {
    const isEdit = !!task;
    const scope = task ? (task.scope || 'staff') : (presetScope || taskScope || 'staff');
    /* 사장님 업무는 2차 잠금 해제 상태에서만 열린다 */
    if (scope === 'owner' && !ownerUnlocked) { toast('사장님 잠금을 먼저 풀어 주세요'); return; }
    const defaultSection = scope === 'owner' ? 'setup' : (presetSection || 'daily');
    const t = task || {
      section: defaultSection, scope: scope,
      grp: scope === 'owner' ? '개업' : (defaultSection === 'daily' ? '오픈' : '직원'),
      title: '', detail: ''
    };
    const grpOpts = DAILY_GRPS.map(function (g) {
      return '<option' + (g === t.grp ? ' selected' : '') + '>' + esc(g) + '</option>';
    }).join('');
    let scopeField = '';
    let sectionField = '';
    if (scope === 'owner') {
      scopeField = '<div class="sheet-badge owner">🔐 사장님 업무 · 사장님만 볼 수 있어요</div>';
      sectionField = field('구분', '<select class="input" name="f_section" id="taskSection">' +
        '<option value="setup"' + (t.section === 'setup' ? ' selected' : '') + '>사장님 할 일 (개업 후속)</option>' +
        '<option value="daily"' + (t.section === 'daily' ? ' selected' : '') + '>사장님 반복 업무</option></select>');
    } else {
      scopeField = '<div class="sheet-badge">👥 직원 업무 · 매장에서 모두가 볼 수 있어요</div>';
      sectionField = field('구분', '<select class="input" name="f_section" id="taskSection">' +
        '<option value="daily"' + (t.section === 'daily' ? ' selected' : '') + '>일상 매장 업무 (반복)</option>' +
        '<option value="setup"' + (t.section === 'setup' ? ' selected' : '') + '>한 번만 할 일</option></select>');
    }
    openSheet({
      title: isEdit ? (scope === 'owner' ? '사장님 업무 수정' : '직원 업무 수정') : (scope === 'owner' ? '사장님 업무 추가' : '직원 업무 추가'),
      submitLabel: isEdit ? '수정 저장' : '추가',
      danger: isEdit ? {
        label: '삭제',
        onClick: function () {
          if (confirm('"' + t.title + '" 업무를 삭제할까요?')) {
            state.tasks = state.tasks.filter(function (x) { return x.id !== t.id; });
            persist(T.tasks, 'delete', t.id);
            renderTasks(); closeSheet(); toast('삭제했어요');
          }
        }
      } : null,
      body: scopeField + '<div class="form-err"></div>' +
        sectionField +
        '<label class="field" id="taskGrpField"' + (t.section === 'daily' ? '' : ' hidden') + '><span class="field-label">반복 분류</span>' +
          '<select class="input" name="f_grp">' + grpOpts + '</select></label>' +
        field('할 일 *', '<input class="input" name="f_title" value="' + esc(t.title) + '" placeholder="' + (scope === 'owner' ? '예: 포스 월 관리비 확인' : '예: 에스프레소 머신 예열하고 첫 샷 버리기') + '" autocomplete="off">') +
        field('메모', '<textarea class="input" name="f_detail" rows="2" placeholder="전화번호·장소·순서 등">' + esc(t.detail) + '</textarea>'),
      onSubmit: function (form) {
        const title = form.elements['f_title'].value.trim();
        if (!title) { formError(form, '할 일을 적어 주세요.'); return false; }
        const section = form.elements['f_section'].value;
        const grp = section === 'daily' ? form.elements['f_grp'].value : (scope === 'owner' ? '개업' : '직원');
        const detail = form.elements['f_detail'].value.trim();
        if (isEdit) {
          if (section !== t.section) t.sort = maxSort(state.tasks.filter(function (x) { return x.section === section && x.scope === scope; })) + 10;
          Object.assign(t, { section: section, scope: scope, grp: grp, title: title, detail: detail, updated_at: nowISO() });
          persist(T.tasks, 'upsert', t);
        } else {
          const row = {
            id: uid(), section: section, scope: scope, grp: grp, title: title, detail: detail, done: false,
            sort: maxSort(state.tasks.filter(function (x) { return x.section === section && x.scope === scope; })) + 10,
            created_at: nowISO(), updated_at: nowISO()
          };
          state.tasks.push(row);
          persist(T.tasks, 'upsert', row);
        }
        renderTasks(); toast(isEdit ? '수정했어요' : '업무를 추가했어요');
        return true;
      },
      afterOpen: function (form) {
        const sel = form.elements['f_section'];
        const gf = form.querySelector('#taskGrpField');
        if (sel && gf) sel.addEventListener('change', function () { gf.hidden = sel.value !== 'daily'; });
      }
    });
  }

  function resetDaily() {
    const daily = state.tasks.filter(function (t) { return t.scope === 'staff' && t.section === 'daily'; });
    if (!daily.length) { toast('일상 업무가 없어요'); return; }
    if (!confirm('일상 매장 업무 체크를 모두 해제할까요?\n사장님 업무는 그대로 둡니다.')) return;
    const ts = nowISO();
    daily.forEach(function (t) {
      if (t.done) {
        t.done = false; t.updated_at = ts;
        persist(T.tasks, 'upsert', t);
      }
    });
    setMeta('daily_reset', todayStr());
    renderTasks();
    toast('오늘 체크를 초기화했어요');
  }

  /* ================= 렌더: 매장 정보 ================= */
  function renderInfo() {
    const body = document.getElementById('infoBody');
    if (!body) return;
    const items = state.info.slice().sort(function (a, b) {
      return (a.sort - b.sort) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    if (!items.length) {
      body.innerHTML = '<div class="empty"><div class="empty-ico">🏪</div><div class="empty-t">저장한 매장 정보가 없어요</div>' +
        '<div class="empty-s">오른쪽 위 <b>＋ 항목</b>을 눌러 추가해 보세요.</div></div>';
      return;
    }
    body.innerHTML = '<div class="info-list">' + items.map(function (it) {
      return '<div class="info-card">' +
        '<div class="info-head"><span class="info-label">' + esc(it.label) + '</span>' +
        '<div class="row-actions">' +
          '<button type="button" class="icon-btn sm" data-act="info-edit" data-id="' + esc(it.id) + '" aria-label="수정">✏️</button>' +
          '<button type="button" class="icon-btn sm" data-act="info-del" data-id="' + esc(it.id) + '" aria-label="삭제">🗑️</button>' +
        '</div></div>' +
        '<button type="button" class="info-value" data-act="info-copy" data-id="' + esc(it.id) + '" title="눌러서 복사">' + esc(it.value) + '</button>' +
        (it.memo ? '<div class="info-memo">' + esc(it.memo) + '</div>' : '') +
        '<div class="info-foot"><button type="button" class="copy-btn" data-act="info-copy" data-id="' + esc(it.id) + '">📋 복사</button></div>' +
      '</div>';
    }).join('') + '</div>';
  }

  function openInfoSheet(item) {
    const isEdit = !!item;
    const it = item || { label: '', value: '', memo: '' };
    openSheet({
      title: isEdit ? '항목 수정' : '항목 추가',
      submitLabel: isEdit ? '수정 저장' : '추가',
      danger: isEdit ? {
        label: '삭제',
        onClick: function () {
          if (confirm('"' + it.label + '" 항목을 삭제할까요?')) {
            state.info = state.info.filter(function (x) { return x.id !== it.id; });
            persist(T.info, 'delete', it.id);
            renderInfo(); closeSheet(); toast('삭제했어요');
          }
        }
      } : null,
      body: '<div class="form-err"></div>' +
        field('항목 이름 *', '<input class="input" name="f_label" value="' + esc(it.label) + '" placeholder="예: 매장 주소" autocomplete="off">') +
        field('내용 *', '<textarea class="input" name="f_value" rows="2" placeholder="원터치 복사할 내용">' + esc(it.value) + '</textarea>') +
        field('메모', '<textarea class="input" name="f_memo" rows="2" placeholder="참고할 내용 (복사되지 않아요)">' + esc(it.memo) + '</textarea>'),
      onSubmit: function (form) {
        const label = form.elements['f_label'].value.trim();
        const value = form.elements['f_value'].value.trim();
        if (!label) { formError(form, '항목 이름을 적어 주세요.'); return false; }
        if (!value) { formError(form, '내용을 적어 주세요.'); return false; }
        const memo = form.elements['f_memo'].value.trim();
        if (isEdit) {
          Object.assign(it, { label: label, value: value, memo: memo, updated_at: nowISO() });
          persist(T.info, 'upsert', it);
        } else {
          const row = {
            id: uid(), label: label, value: value, memo: memo,
            sort: maxSort(state.info) + 10, created_at: nowISO(), updated_at: nowISO()
          };
          state.info.push(row);
          persist(T.info, 'upsert', row);
        }
        renderInfo(); toast(isEdit ? '수정했어요' : '항목을 추가했어요');
        return true;
      }
    });
  }

  /* ================= 렌더: 아이디·비번 ================= */
  function credCardHTML(c) {
    const hasU = !!c.username, hasP = !!c.password;
    const show = revealed.has(c.id);
    return '<div class="cred-card">' +
      '<div class="cred-head">' +
        '<div class="cred-name"><span class="cred-site">' + esc(c.site) + '</span><span class="tag">' + esc(c.category) + '</span></div>' +
        '<div class="row-actions">' +
          '<button type="button" class="icon-btn sm" data-act="cred-edit" data-id="' + esc(c.id) + '" aria-label="수정">✏️</button>' +
          '<button type="button" class="icon-btn sm" data-act="cred-del" data-id="' + esc(c.id) + '" aria-label="삭제">🗑️</button>' +
        '</div>' +
      '</div>' +
      '<div class="secret-row">' +
        '<span class="secret-k">아이디</span>' +
        '<span class="secret-v' + (hasU ? '' : ' muted') + '">' + (hasU ? esc(c.username) : '미등록') + '</span>' +
        (hasU ? '<button type="button" class="mini-btn" data-act="cred-copy-id" data-id="' + esc(c.id) + '">복사</button>' : '') +
      '</div>' +
      '<div class="secret-row">' +
        '<span class="secret-k">비밀번호</span>' +
        '<span class="secret-v pw' + (hasP ? '' : ' muted') + '">' + (hasP ? (show ? esc(c.password) : '••••••••') : '미등록') + '</span>' +
        (hasP ? '<button type="button" class="mini-btn" data-act="cred-eye" data-id="' + esc(c.id) + '" aria-label="' + (show ? '비밀번호 숨기기' : '비밀번호 보기') + '">' + (show ? '숨기기' : '보기') + '</button>' +
          '<button type="button" class="mini-btn" data-act="cred-copy-pw" data-id="' + esc(c.id) + '">복사</button>' : '') +
      '</div>' +
      (c.memo ? '<div class="cred-memo">' + esc(c.memo) + '</div>' : '') +
    '</div>';
  }

  function renderCreds() {
    const body = document.getElementById('credBody');
    if (!body) return;
    const addBtn = document.getElementById('credAddBtn');
    const note = document.getElementById('credNote');
    updateOwnerButtons();
    /* 사장님 2차 잠금 전에는 계정 목록·추가/수정/삭제를 전혀 그리지 않고 잠금 화면만 보여준다 */
    if (!ownerUnlocked) {
      revealed.clear();
      if (addBtn) addBtn.hidden = true;
      if (note) note.hidden = true;
      body.innerHTML = ownerLockHTML('creds');
      return;
    }
    if (addBtn) addBtn.hidden = false;
    if (note) note.hidden = false;
    const cats = ['전체'].concat(CRED_CATS);
    const chips = cats.map(function (c) {
      return '<button type="button" class="chip' + (credFilter === c ? ' on' : '') + '" data-act="cred-filter" data-cat="' + esc(c) + '">' + esc(c) + '</button>';
    }).join('');
    const items = state.creds.slice().sort(function (a, b) {
      return (a.sort - b.sort) || String(a.created_at || '').localeCompare(String(b.created_at || ''));
    }).filter(function (x) { return credFilter === '전체' || x.category === credFilter; });
    let html = '<div class="chips" aria-label="카테고리">' + chips + '</div>';
    if (!items.length) {
      html += '<div class="empty"><div class="empty-ico">🔑</div><div class="empty-t">' + (credFilter === '전체' ? '등록된 계정이 없어요' : '이 카테고리는 비어 있어요') + '</div>' +
        '<div class="empty-s">오른쪽 위 <b>＋ 계정</b>을 눌러 추가해 보세요.</div></div>';
    } else {
      html += '<div class="cred-list">' + items.map(credCardHTML).join('') + '</div>';
    }
    body.innerHTML = html;
  }

  function openCredSheet(cred) {
    const isEdit = !!cred;
    const c = cred || { category: (credFilter !== '전체' ? credFilter : CRED_CATS[0]), site: '', username: '', password: '', memo: '' };
    const catOpts = CRED_CATS.map(function (x) {
      return '<option' + (x === c.category ? ' selected' : '') + '>' + esc(x) + '</option>';
    }).join('');
    openSheet({
      title: isEdit ? '계정 수정' : '계정 추가',
      submitLabel: isEdit ? '수정 저장' : '추가',
      danger: isEdit ? {
        label: '삭제',
        onClick: function () {
          if (confirm('"' + c.site + '" 계정을 삭제할까요?')) {
            state.creds = state.creds.filter(function (x) { return x.id !== c.id; });
            persist(T.creds, 'delete', c.id);
            revealed.delete(c.id);
            renderCreds(); closeSheet(); toast('삭제했어요');
          }
        }
      } : null,
      body: '<div class="form-err"></div>' +
        field('사이트·서비스명 *', '<input class="input" name="f_site" value="' + esc(c.site) + '" placeholder="예: 홈택스" autocomplete="off">') +
        field('카테고리', '<select class="input" name="f_cat">' + catOpts + '</select>') +
        field('아이디', '<input class="input" name="f_user" value="' + esc(c.username) + '" placeholder="로그인 아이디" autocomplete="off" autocapitalize="off" spellcheck="false">') +
        '<label class="field"><span class="field-label">비밀번호</span>' +
          '<div class="pw-wrap"><input class="input" name="f_pass" type="password" value="' + esc(c.password) + '" placeholder="비밀번호" autocomplete="new-password" autocapitalize="off" spellcheck="false">' +
          '<button type="button" class="mini-btn" data-eye="1" aria-label="비밀번호 보기">보기</button></div>' +
        '</label>' +
        field('메모', '<textarea class="input" name="f_memo" rows="2" placeholder="예: 권도진 님 명의 · 간편인증">' + esc(c.memo) + '</textarea>') +
        '<p class="hint small">비밀번호는 공용 DB에 그대로 저장돼요. PIN은 화면 잠금용이니 꼭 필요한 계정만 적어 두세요.</p>',
      onSubmit: function (form) {
        const site = form.elements['f_site'].value.trim();
        if (!site) { formError(form, '사이트·서비스명을 적어 주세요.'); return false; }
        const data = {
          category: form.elements['f_cat'].value,
          site: site,
          username: form.elements['f_user'].value.trim(),
          password: form.elements['f_pass'].value,
          memo: form.elements['f_memo'].value.trim(),
          updated_at: nowISO()
        };
        if (isEdit) {
          Object.assign(c, data);
          persist(T.creds, 'upsert', c);
        } else {
          const row = Object.assign({ id: uid(), sort: maxSort(state.creds) + 10, created_at: nowISO() }, data);
          state.creds.push(row);
          persist(T.creds, 'upsert', row);
        }
        renderCreds(); toast(isEdit ? '수정했어요' : '계정을 추가했어요');
        return true;
      },
      afterOpen: function (form) {
        const eye = form.querySelector('[data-eye]');
        if (!eye) return;
        eye.addEventListener('click', function () {
          const inp = form.elements['f_pass'];
          const show = inp.type === 'password';
          inp.type = show ? 'text' : 'password';
          eye.textContent = show ? '숨기기' : '보기';
          eye.setAttribute('aria-label', show ? '비밀번호 숨기기' : '비밀번호 보기');
        });
      }
    });
  }

  /* ================= 사장님 2차 잠금 ================= */
  function updateOwnerButtons() {
    const label = ownerUnlocked ? '🔓 사장님 잠금 해제' : '🔒 사장님 잠금';
    const title = ownerUnlocked ? '눌러서 사장님 업무·아이디·비번을 다시 잠그기' : '사장님 업무·아이디·비번은 사장님 비밀번호가 필요해요';
    $$('.owner-chip').forEach(function (b) {
      b.textContent = label;
      b.title = title;
      b.classList.toggle('on', ownerUnlocked);
      b.setAttribute('aria-pressed', ownerUnlocked ? 'true' : 'false');
    });
  }

  function focusOwnerInput() {
    const panel = document.querySelector('.panel.active');
    const inp = panel ? panel.querySelector('input[name="ownerPw"]') : null;
    if (inp) { try { inp.focus(); } catch (e) {} }
  }

  async function submitOwnerForm(form, ctx) {
    const inp = form.querySelector('input[name="ownerPw"]');
    const err = form.querySelector('[data-owner-err]');
    const val = inp ? inp.value : '';
    if (!val) { if (err) err.textContent = '사장님 비밀번호를 입력해 주세요.'; return; }
    let ok = false;
    try { ok = (await hashPin(val)) === OWNER_HASH; } catch (e) { ok = false; }
    if (ok) {
      ownerUnlocked = true;
      if (inp) inp.value = '';
      toast('사장님 잠금 해제');
      if (ctx === 'tasks') taskScope = 'owner';
      renderAll();
      updateOwnerButtons();
      return;
    }
    if (err) err.textContent = '사장님 비밀번호가 달라요. 다시 입력해 주세요.';
    if (inp) {
      inp.value = '';
      inp.classList.add('shake');
      setTimeout(function () { inp.classList.remove('shake'); }, 480);
      try { inp.focus(); } catch (e) {}
    }
  }

  function toggleOwnerLock(fromId) {
    if (ownerUnlocked) {
      /* 다시 잠그기: 메모리 상태만 되돌린다 */
      ownerUnlocked = false;
      revealed.clear();
      if (activeTab === 'tasks') taskScope = 'staff';
      renderAll();
      updateOwnerButtons();
      toast('사장님 잠금');
      return;
    }
    /* 잠금 상태에서 누르면 사장님 비밀번호 입력란으로 안내 */
    if (activeTab === 'tasks' && taskScope !== 'owner') {
      taskScope = 'owner';
      renderTasks();
    } else if (activeTab === 'creds') {
      renderCreds();
    } else {
      taskScope = 'owner';
      switchTab('tasks');
    }
    focusOwnerInput();
  }

  /* ================= 공통 렌더 ================= */
  function renderAll() {
    renderShopping();
    renderTasks();
    renderInfo();
    renderCreds();
  }

  /* ================= 바텀시트 ================= */
  function field(label, inputHTML) {
    return '<label class="field"><span class="field-label">' + label + '</span>' + inputHTML + '</label>';
  }
  function formError(form, msg) {
    const e = form.querySelector('.form-err');
    if (e) e.textContent = msg;
  }
  function bindSheetCommon() {
    sheetWrap().querySelectorAll('[data-sheet-close]').forEach(function (b) {
      b.addEventListener('click', closeSheet);
    });
    if (sheetKeyHandler) document.removeEventListener('keydown', sheetKeyHandler);
    sheetKeyHandler = function (e) { if (e.key === 'Escape') closeSheet(); };
    document.addEventListener('keydown', sheetKeyHandler);
  }
  function sheetWrap() { return document.getElementById('sheetWrap'); }

  function openSheet(opts) {
    const w = sheetWrap();
    const danger = opts.danger || null;
    w.innerHTML =
      '<div class="sheet-backdrop" data-sheet-close></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(opts.title) + '">' +
        '<div class="sheet-grip" aria-hidden="true"></div>' +
        '<div class="sheet-head"><h3>' + esc(opts.title) + '</h3>' +
          '<button type="button" class="icon-btn sm" data-sheet-close aria-label="닫기">✕</button></div>' +
        '<form id="sheetForm" class="sheet-body" novalidate>' +
          opts.body +
          '<div class="sheet-actions">' +
            (danger ? '<button type="button" class="btn danger-ghost" id="sheetDanger">' + esc(danger.label) + '</button>' : '') +
            '<button type="submit" class="btn primary grow">' + esc(opts.submitLabel || '저장') + '</button>' +
          '</div>' +
        '</form>' +
      '</div>';
    w.classList.add('open');
    document.body.classList.add('sheet-open');
    const form = w.querySelector('#sheetForm');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      let ok = false;
      try { ok = opts.onSubmit(form); }
      catch (err) { console.error(err); formError(form, '저장 중 문제가 생겼어요.'); }
      if (ok) closeSheet();
    });
    if (danger) w.querySelector('#sheetDanger').addEventListener('click', danger.onClick);
    bindSheetCommon();
    if (opts.afterOpen) opts.afterOpen(form);
    const first = form.querySelector('input:not([type=hidden]), textarea, select');
    if (first) setTimeout(function () { try { first.focus(); } catch (e) {} }, 80);
  }

  function closeSheet() {
    const w = sheetWrap();
    if (!w.classList.contains('open')) return;
    w.classList.remove('open');
    w.innerHTML = '';
    document.body.classList.remove('sheet-open');
    if (sheetKeyHandler) { document.removeEventListener('keydown', sheetKeyHandler); sheetKeyHandler = null; }
  }

  /* ================= 설정 시트 ================= */
  function openSettings() {
    const c = getSbConfig();
    const w = sheetWrap();
    w.innerHTML =
      '<div class="sheet-backdrop" data-sheet-close></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="설정">' +
        '<div class="sheet-grip" aria-hidden="true"></div>' +
        '<div class="sheet-head"><h3>설정</h3>' +
          '<button type="button" class="icon-btn sm" data-sheet-close aria-label="닫기">✕</button></div>' +
        '<div class="sheet-body">' +
          '<div class="set-block">' +
            '<h4>PIN 잠금</h4>' +
            '<form id="pinForm" novalidate>' +
              field('현재 PIN', '<input class="input" id="pinCur" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="4자리">') +
              '<div class="form-row">' +
                field('새 PIN', '<input class="input" id="pinNew" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="4자리">') +
                field('새 PIN 확인', '<input class="input" id="pinNew2" type="password" inputmode="numeric" maxlength="4" autocomplete="off" placeholder="한 번 더">') +
              '</div>' +
              '<div class="form-err" id="pinErr"></div>' +
              '<div class="btn-row">' +
                '<button type="submit" class="btn primary">PIN 변경</button>' +
                '<button type="button" class="btn ghost" id="btnLockNow">🔒 지금 잠그기</button>' +
              '</div>' +
            '</form>' +
          '</div>' +
          '<div class="set-block">' +
            '<h4>실시간 동기화 (Supabase)</h4>' +
            '<p class="set-state" id="setSyncState"></p>' +
            '<form id="sbForm" novalidate>' +
              field('Supabase URL', '<input class="input" id="sbUrl" value="' + esc(c.url) + '" placeholder="https://xxxx.supabase.co" autocomplete="off" autocapitalize="off" spellcheck="false">') +
              field('anon key', '<textarea class="input" id="sbKey" rows="2" placeholder="eyJhbGciOi..." autocomplete="off" autocapitalize="off" spellcheck="false">' + esc(c.key) + '</textarea>') +
              '<div class="form-err" id="sbErr"></div>' +
              '<div class="btn-row">' +
                '<button type="submit" class="btn primary" id="sbConnectBtn">연결</button>' +
                '<button type="button" class="btn ghost" id="sbPullBtn">지금 동기화</button>' +
                '<button type="button" class="btn ghost" id="sbOffBtn">연결 해제</button>' +
              '</div>' +
            '</form>' +
            '<p class="hint">Supabase SQL Editor에서 <b>supabase-setup.sql</b>을 한 번 실행한 뒤 URL과 anon key를 넣으면, 두 사람 폰이 같은 DB를 실시간으로 씁니다. <b>config.js</b>에 넣어 두면 링크를 여는 모든 기기가 입력 없이 바로 연결돼요.</p>' +
          '</div>' +
          '<div class="set-block">' +
            '<h4>안내</h4>' +
            '<p class="hint">· PIN은 화면 잠금용이에요. 데이터는 Supabase에 그대로 저장되니 아주 민감한 정보는 적지 않는 편이 안전해요.<br>· Supabase를 연결하지 않아도 이 기기의 브라우저에 자동 저장돼요.</p>' +
          '</div>' +
          '<div class="sheet-actions"><button type="button" class="btn primary grow" data-sheet-close>닫기</button></div>' +
        '</div>' +
      '</div>';
    w.classList.add('open');
    document.body.classList.add('sheet-open');
    bindSheetCommon();
    updateSettingsSyncState();

    document.getElementById('btnLockNow').addEventListener('click', function () { closeSheet(); lock(); });

    document.getElementById('pinForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      const err = document.getElementById('pinErr'); err.textContent = '';
      const cur = document.getElementById('pinCur').value.trim();
      const n1 = document.getElementById('pinNew').value.trim();
      const n2 = document.getElementById('pinNew2').value.trim();
      if (!/^\d{4}$/.test(n1)) { err.textContent = '새 PIN은 숫자 4자리로 정해 주세요.'; return; }
      if (n1 !== n2) { err.textContent = '새 PIN 두 번이 서로 달라요.'; return; }
      const hCur = await hashPin(cur);
      if (hCur !== state.meta.pin_hash) { err.textContent = '현재 PIN이 달라요.'; return; }
      const hNew = await hashPin(n1);
      setMeta('pin_hash', hNew);
      toast('PIN을 바꿨어요');
      closeSheet();
    });

    document.getElementById('sbForm').addEventListener('submit', async function (e) {
      e.preventDefault();
      const err = document.getElementById('sbErr'); err.textContent = '';
      const url = document.getElementById('sbUrl').value.trim().replace(/\/+$/, '');
      const key = document.getElementById('sbKey').value.trim();
      if (!/^https?:\/\/[^\s]+$/i.test(url)) { err.textContent = 'URL을 https://xxxx.supabase.co 형식으로 넣어 주세요.'; return; }
      if (!key) { err.textContent = 'anon key를 넣어 주세요.'; return; }
      const btn = document.getElementById('sbConnectBtn');
      btn.disabled = true; btn.textContent = '확인 중…';
      try {
        await doRest(url, key, T.meta + '?select=key&limit=1');
        localStorage.setItem(LS_SB_URL, url);
        localStorage.setItem(LS_SB_KEY, key);
        localStorage.removeItem(LS_SB_OFF);
        closeSheet();
        startSync();
        toast('Supabase에 연결했어요');
      } catch (ex) {
        btn.disabled = false; btn.textContent = '연결';
        err.textContent = '연결하지 못했어요: ' + String((ex && ex.message) || ex).slice(0, 120) + ' — supabase-setup.sql을 먼저 실행했는지 확인해 주세요.';
      }
    });

    document.getElementById('sbPullBtn').addEventListener('click', async function () {
      const err = document.getElementById('sbErr'); err.textContent = '';
      if (!sb.cfg) { err.textContent = '먼저 Supabase에 연결해 주세요.'; return; }
      toast('동기화하는 중…');
      await pullAll();
      updateSettingsSyncState();
      toast(sb.online ? '동기화했어요' : ('동기화 실패: ' + (sb.lastError || '연결을 확인해 주세요')));
    });

    document.getElementById('sbOffBtn').addEventListener('click', function () {
      localStorage.setItem(LS_SB_OFF, '1');
      localStorage.removeItem(LS_SB_URL);
      localStorage.removeItem(LS_SB_KEY);
      stopSync();
      sb.cfg = null; sb.online = false; sb.lastError = '';
      setSyncUI(); updateSettingsSyncState();
      toast('로컬 모드로 바꿨어요 (이 기기 데이터는 그대로)');
    });
  }

  /* ================= PIN 잠금 ================= */
  function setPinMsg(msg) {
    const el = document.getElementById('pinMsg');
    if (el) el.textContent = msg || '';
  }
  function updateDots() {
    $$('#pinDots i').forEach(function (d, i) { d.classList.toggle('on', i < pinBuf.length); });
  }
  function pinPress(k) {
    if (pinBusy) return;
    if (k === 'del') { pinBuf = pinBuf.slice(0, -1); updateDots(); return; }
    if (k === 'clr') { pinBuf = ''; updateDots(); setPinMsg(''); return; }
    if (!/^[0-9]$/.test(k) || pinBuf.length >= 4) return;
    pinBuf += k; updateDots(); setPinMsg('');
    if (pinBuf.length === 4) { pinBusy = true; setTimeout(submitPin, 140); }
  }
  async function submitPin() {
    const h = await hashPin(pinBuf);
    if (h === state.meta.pin_hash) {
      pinBusy = false;
      unlock();
    } else {
      setPinMsg('PIN이 달라요. 다시 입력해 주세요.');
      const box = document.getElementById('pinDots');
      box.classList.add('shake');
      setTimeout(function () {
        box.classList.remove('shake');
        pinBuf = ''; updateDots(); pinBusy = false;
      }, 480);
    }
  }
  function lock() {
    sessionStorage.removeItem(SS_UNLOCKED);
    revealed.clear();
    /* 1차 잠금(앱 잠그기/새로고침)되면 사장님 2차 잠금도 다시 걸린다 */
    ownerUnlocked = false;
    taskScope = 'staff';
    closeSheet();
    pinBuf = ''; pinBusy = false; updateDots(); setPinMsg('');
    document.getElementById('lockScreen').hidden = false;
    document.documentElement.classList.add('is-locked');
    renderAll();
    updateOwnerButtons();
  }
  function unlock() {
    sessionStorage.setItem(SS_UNLOCKED, '1');
    pinBuf = ''; pinBusy = false; updateDots(); setPinMsg('');
    document.getElementById('lockScreen').hidden = true;
    document.documentElement.classList.remove('is-locked');
    /* 1차 잠금만 풀린다 — 사장님 2차 잠금은 별도 비밀번호로 다시 해제 */
    ownerUnlocked = false;
    renderAll();
    updateOwnerButtons();
    toast('잠금 해제');
  }

  /* ================= 탭 ================= */
  function switchTab(tab) {
    activeTab = tab;
    $$('.tab').forEach(function (b) {
      const on = b.dataset.tab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    $$('.panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'panel-' + tab);
    });
    /* 탭에 들어올 때마다 잠금 상태를 다시 확인해 그린다 */
    if (tab === 'tasks') renderTasks();
    if (tab === 'creds') renderCreds();
    window.scrollTo(0, 0);
  }

  /* ================= 이벤트 연결 ================= */
  function bindEvents() {
    document.getElementById('tabbar').addEventListener('click', function (e) {
      const b = e.target.closest('.tab');
      if (b && b.dataset.tab) switchTab(b.dataset.tab);
    });

    document.getElementById('btnSettings').addEventListener('click', openSettings);
    document.getElementById('syncPill').addEventListener('click', openSettings);

    /* 쇼핑 */
    document.getElementById('panel-shopping').addEventListener('click', function (e) {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'shop-add') { openShoppingSheet(null); return; }
      if (act === 'shop-filter') { shopFilter = el.dataset.cat; renderShopping(); return; }
      if (act === 'shop-clear') { clearDoneShopping(); return; }
      const id = el.dataset.id;
      const it = id ? state.shopping.find(function (x) { return x.id === id; }) : null;
      if (!it) return;
      if (act === 'shop-toggle') {
        it.done = !it.done; it.updated_at = nowISO();
        persist(T.shopping, 'upsert', it);
        renderShopping();
      } else if (act === 'shop-edit') {
        openShoppingSheet(it);
      } else if (act === 'shop-del') {
        if (confirm('"' + it.name + '" 품목을 삭제할까요?')) {
          state.shopping = state.shopping.filter(function (x) { return x.id !== id; });
          persist(T.shopping, 'delete', id);
          renderShopping(); toast('삭제했어요');
        }
      }
    });

    /* 업무 */
    document.getElementById('panel-tasks').addEventListener('click', function (e) {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'task-scope') {
        const sc = el.dataset.scope === 'owner' ? 'owner' : 'staff';
        taskScope = sc;
        renderTasks();
        if (sc === 'owner' && !ownerUnlocked) setTimeout(focusOwnerInput, 60);
        return;
      }
      if (act === 'task-add') { openTaskSheet(null, el.dataset.section, el.dataset.scope); return; }
      if (act === 'task-reset') { resetDaily(); return; }
      const id = el.dataset.id;
      const t = id ? state.tasks.find(function (x) { return x.id === id; }) : null;
      if (!t) return;
      if (act === 'task-toggle') {
        t.done = !t.done; t.updated_at = nowISO();
        persist(T.tasks, 'upsert', t);
        renderTasks();
      } else if (act === 'task-edit') {
        openTaskSheet(t);
      } else if (act === 'task-del') {
        if (confirm('"' + t.title + '" 업무를 삭제할까요?')) {
          state.tasks = state.tasks.filter(function (x) { return x.id !== id; });
          persist(T.tasks, 'delete', id);
          renderTasks(); toast('삭제했어요');
        }
      }
    });

    /* 매장 정보 */
    document.getElementById('panel-info').addEventListener('click', function (e) {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'info-add') { openInfoSheet(null); return; }
      const id = el.dataset.id;
      const it = id ? state.info.find(function (x) { return x.id === id; }) : null;
      if (!it) return;
      if (act === 'info-copy') {
        copyText(it.value, it.label + ' · ' + it.value);
      } else if (act === 'info-edit') {
        openInfoSheet(it);
      } else if (act === 'info-del') {
        if (confirm('"' + it.label + '" 항목을 삭제할까요?')) {
          state.info = state.info.filter(function (x) { return x.id !== id; });
          persist(T.info, 'delete', id);
          renderInfo(); toast('삭제했어요');
        }
      }
    });

    /* 아이디·비번 */
    document.getElementById('panel-creds').addEventListener('click', function (e) {
      const el = e.target.closest('[data-act]');
      if (!el) return;
      const act = el.dataset.act;
      if (act === 'cred-add') { openCredSheet(null); return; }
      if (act === 'cred-filter') { credFilter = el.dataset.cat; renderCreds(); return; }
      const id = el.dataset.id;
      const c = id ? state.creds.find(function (x) { return x.id === id; }) : null;
      if (!c) return;
      if (act === 'cred-copy-id') {
        copyText(c.username, c.site + ' 아이디 · ' + c.username);
      } else if (act === 'cred-copy-pw') {
        copyText(c.password, c.site + ' 비밀번호');
      } else if (act === 'cred-eye') {
        if (revealed.has(id)) revealed.delete(id);
        else {
          revealed.add(id);
          setTimeout(function () {
            if (revealed.has(id)) { revealed.delete(id); if (activeTab === 'creds') renderCreds(); }
          }, 30000);
        }
        renderCreds();
      } else if (act === 'cred-edit') {
        openCredSheet(c);
      } else if (act === 'cred-del') {
        if (confirm('"' + c.site + '" 계정을 삭제할까요?')) {
          state.creds = state.creds.filter(function (x) { return x.id !== id; });
          persist(T.creds, 'delete', id);
          revealed.delete(id);
          renderCreds(); toast('삭제했어요');
        }
      }
    });

    /* 사장님 2차 잠금: 업무·아이디 비번 영역의 비밀번호 폼과 '사장님 잠금' 버튼 */
    ['taskBody', 'credBody'].forEach(function (id) {
      const wrap = document.getElementById(id);
      if (!wrap) return;
      wrap.addEventListener('submit', function (e) {
        const f = e.target.closest('form[data-owner-form]');
        if (!f) return;
        e.preventDefault();
        submitOwnerForm(f, f.dataset.ownerForm);
      });
    });
    $$('.owner-chip').forEach(function (b) {
      b.addEventListener('click', function () { toggleOwnerLock(b.id); });
    });

    /* 잠금 화면 키패드 */
    document.getElementById('keypad').addEventListener('click', function (e) {
      const b = e.target.closest('[data-key]');
      if (b) pinPress(b.dataset.key);
    });
    document.addEventListener('keydown', function (e) {
      if (document.getElementById('lockScreen').hidden) return;
      if (/^[0-9]$/.test(e.key)) pinPress(e.key);
      else if (e.key === 'Backspace') pinPress('del');
      else if (e.key === 'Escape') pinPress('clr');
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && sb.cfg && !sb.pulling) pullAll();
    });
    window.addEventListener('online', function () {
      if (sb.cfg) { pullAll(); connectWs(); }
    });
  }

  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    if (!/^https?:$/.test(location.protocol)) return;
    try { navigator.serviceWorker.register('./sw.js').catch(function () {}); } catch (e) {}
  }

  /* ================= 시작 ================= */
  async function init() {
    let loaded = loadLocalState();
    if (!loaded) {
      state = await buildSeedState();
      saveLocal();
    } else if (!state.meta.pin_hash) {
      state.meta.pin_hash = await hashPin(DEFAULT_PIN);
      saveLocal();
    }
    await migratePin();
    migrateInfo();

    ownerUnlocked = false;
    taskScope = 'staff';
    if (sessionStorage.getItem(SS_UNLOCKED) === '1') {
      document.getElementById('lockScreen').hidden = true;
    } else {
      document.getElementById('lockScreen').hidden = false;
    }
    updateDots();
    renderAll();
    updateOwnerButtons();
    bindEvents();

    if (getSbConfig().url) startSync();
    else { setSyncUI(); updateSettingsSyncState(); }
    registerSW();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
