/* 커피사피엔스 가산 한라원앤원 관리수첩 (cafe-ops) */
(function () {
  'use strict';

  /* ================= 상수 ================= */
  const LS_STATE = 'cafeops_state_v1';
  const LS_PENDING = 'cafeops_pending_v1';
  const LS_SB_URL = 'cafeops_sb_url';
  const LS_SB_KEY = 'cafeops_sb_key';
  const LS_SB_OFF = 'cafeops_sb_off';
  const LS_PUSH_ON = 'cafeops_push_on';
  /* 대표자 전용 2차 잠금 비밀번호 해시 (sha256('cafeops:v1:' + 비밀번호)) — 소스에 원문을 두지 않는다 */
  const OWNER_HASH = '59fa21d57b82ef7bdade1c3fe4401ad49f500f9e5683539bfa2ce91c07ee7acd';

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
  /* 대표자 2차 잠금 해제 상태 — 메모리에만 유지(localStorage/sessionStorage 저장 안 함).
     새로고침하거나 🔒 대표자 잠금을 누르면 다시 잠긴다. */
  let ownerUnlocked = false;
  /* 매장 업무 구분 탭: 'staff'(직원 업무, 기본) | 'owner'(대표자 업무) */
  let taskScope = 'staff';
  /* 계약서 작업 모델(메모리) · 불러온 초안 id */
  let contractModel = null;
  let contractLoadedId = null;
  let sheetKeyHandler = null;
  let toastTimer = null;
  let pullTimer = null;
  let flushTimer = null;

  const sb = {
    cfg: null, joined: false, online: false, pulling: false,
    ws: null, hb: null, poll: null, retry: null, ref: 1, gen: 0,
    lastSync: 0, lastPullTry: 0, lastError: ''
  };

  /* 폰 알림(Web Push) 상태 */
  const push = { supported: false, on: false, sub: null, busy: false, reg: null };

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
  /* 계정·품목 주소 정리: 붙여넣은 공유 문구 안에 http(s):// 주소가 있으면 그 주소만 뽑고, 빈 값이면 '', 스킴이 없으면 https:// 를 붙인다 */
  function cleanCredUrl(v) {
    let u = String(v == null ? '' : v).trim();
    if (!u) return '';
    const m = u.match(/https?:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[^\s"'<>]*)?/i);
    if (m) return m[0];
    if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
    if (!/^https?:\/\//i.test(u)) return '';
    return u;
  }
  function credUrlLabel(u) {
    return String(u || '').replace(/^https?:\/\//i, '').replace(/\/$/, '');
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

  /* ================= 초기 데이터 ================= */
  /* 매장 업무 scope: 기존 개업 후속 할 일(setup)은 대표자 업무(owner), 일상 업무(daily)는 직원 업무(staff) */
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
      ['임대인 계좌 (월세)', '국민은행 821301-00-104762', '예금주 조미옥 · 월세 입금처'],
      ['월세 납부일', '매월 말일 (후불)', '월세 260만 원 + 부가세 26만 원 = 286만 원 · 관리비 15만 원 별도'],
      ['중개사', 'STX공인중개사사무소 (강계숙)', '02-6124-4000'],
      ['본사 (커피사피엔스)', '1660-4813', 'cffsapiens@gmail.com · 전화 대신 문의/메일 권장'],
      ['포스 (주)푸드디스커버리', '02-413-3700', ''],
      ['금천세무서 민원봉사실', '02-850-4221', '시흥대로 315 3층']
    ];
  }
  function seedCreds() {
    return [
      ['세무·행정', '홈택스', '권도진 님 명의 · 간편인증', ''],
      ['발주·식자재', 'CJ프레시웨이 온리원푸드넷', '거래 계정', 'https://onlyonefoodnetfo.ifresh.co.kr/'],
      ['발주·식자재', '사피엔스정산', '커피사피엔스 가맹점 포털 · 정산', 'https://sapiens-st.cvve.kr/000_login/login.php'],
      ['발주·식자재', '식봄 판매자', 'foodspring.co.kr/seller/1517', ''],
      ['배달앱', '배달의민족', '대표자 계정', ''],
      ['배달앱', '쿠팡이츠', '대표자 계정', ''],
      ['배달앱', '요기요', '대표자 계정', '']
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
      return { id: uid(), category: r[0], site: r[1], username: '', password: '', memo: r[2], url: r[3] || '', sort: (idx + 1) * 10, created_at: ts, updated_at: ts };
    });
    return {
      shopping: [], tasks: tasks, info: info, creds: creds,
      meta: { created_at: ts }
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

  function normalizeState(s) {
    s = s || {};
    ['shopping', 'tasks', 'info', 'creds'].forEach(function (k) { if (!Array.isArray(s[k])) s[k] = []; });
    if (!s.meta || typeof s.meta !== 'object') s.meta = {};
    s.shopping.forEach(function (x) {
      x.done = !!x.done;
      x.category = x.category || SHOP_CATS[0];
      x.qty = x.qty || ''; x.memo = x.memo || ''; x.url = x.url || '';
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
      x.username = x.username || ''; x.password = x.password || ''; x.memo = x.memo || ''; x.url = x.url || '';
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
    const link = cleanCredUrl(it.url);
    return '<div class="row-card' + (it.done ? ' is-done' : '') + '">' +
      '<button type="button" class="check' + (it.done ? ' on' : '') + '" data-act="shop-toggle" data-id="' + esc(it.id) + '" aria-label="' + (it.done ? '구매 완료 취소' : '구매 완료') + ': ' + esc(it.name) + '"></button>' +
      '<div class="row-main" data-act="shop-edit" data-id="' + esc(it.id) + '" role="button" tabindex="0">' +
        '<div class="row-title">' + esc(it.name) + (it.qty ? ' <span class="qty">' + esc(it.qty) + '</span>' : '') + '</div>' +
        (link ? '<a class="shop-link" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer" aria-label="' + esc(it.name + ' 링크 열기') + '">' +
          '<span class="shop-link-url">' + esc(credUrlLabel(link)) + '</span><span class="shop-link-go">열기 ↗</span></a>' : '') +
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
      name: '', category: (shopFilter !== '전체' ? shopFilter : SHOP_CATS[0]), qty: '', memo: '', url: ''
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
        field('메모', '<textarea class="input" name="f_memo" rows="2" placeholder="예: 이마트, 도매상">' + esc(it.memo) + '</textarea>') +
        field('링크 (선택)', '<input class="input" name="f_url" value="' + esc(it.url || '') + '" placeholder="예: 쿠팡 상품 링크 https://…" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false">'),
      onSubmit: function (form) {
        const name = form.elements['f_name'].value.trim();
        if (!name) { formError(form, '품목명을 적어 주세요.'); return false; }
        const rawUrl = form.elements['f_url'].value.trim();
        const url = cleanCredUrl(rawUrl);
        if (rawUrl && !url) { formError(form, '링크는 http:// 또는 https:// 주소로 적어 주세요.'); return false; }
        const data = {
          category: form.elements['f_cat'].value,
          name: name,
          qty: form.elements['f_qty'].value.trim(),
          memo: form.elements['f_memo'].value.trim(),
          url: url,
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

  /* 대표자 2차 잠금 입력 화면 (🏪 매장 정보 탭, 🔑 아이디·비번 탭, 📋 대표자 업무, 📄 계약서 공통) */
  function ownerLockHTML(ctx) {
    return '<div class="owner-lock">' +
      '<div class="owner-lock-ico" aria-hidden="true">🔐</div>' +
      '<div class="owner-lock-t">대표자 전용</div>' +
      '<div class="owner-lock-s">대표자 비밀번호를 입력하면 열려요.</div>' +
      '<form class="owner-form" data-owner-form="' + esc(ctx) + '" novalidate>' +
        '<input class="input owner-input" type="password" inputmode="numeric" maxlength="4" pattern="[0-9]*" name="ownerPw" placeholder="대표자 비밀번호 4자리" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="대표자 비밀번호 4자리">' +
        '<div class="form-err" data-owner-err></div>' +
        '<button type="submit" class="btn primary grow">🔓 잠금 해제</button>' +
      '</form>' +
    '</div>';
  }

  function taskScopeTabsHTML() {
    return '<div class="seg" role="tablist" aria-label="업무 구분">' +
      '<button type="button" class="seg-btn' + (taskScope === 'staff' ? ' on' : '') + '" role="tab" aria-selected="' + (taskScope === 'staff' ? 'true' : 'false') + '" data-act="task-scope" data-scope="staff">👥 직원 업무</button>' +
      '<button type="button" class="seg-btn' + (taskScope === 'owner' ? ' on' : '') + '" role="tab" aria-selected="' + (taskScope === 'owner' ? 'true' : 'false') + '" data-act="task-scope" data-scope="owner">' + (ownerUnlocked ? '🔓' : '🔒') + ' 대표자 업무</button>' +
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
      /* 대표자 업무: 개업 후속 할 일 등 대표자만 보는 업무 */
      const ownerSetup = state.tasks.filter(function (t) { return t.scope === 'owner' && t.section === 'setup'; }).sort(taskSort);
      const ownerDaily = state.tasks.filter(function (t) { return t.scope === 'owner' && t.section === 'daily'; });
      html += renderSetupBlockHTML('📌 대표자 할 일', '개업 후속 · 사업·행정', ownerSetup, 'setup', 'owner');
      if (ownerDaily.length) {
        html += '<section class="block"><div class="sec-head"><div class="sec-title"><h3>🔁 대표자 반복 업무</h3></div>' +
          '<button type="button" class="btn sm soft" data-act="task-add" data-section="daily" data-scope="owner">＋ 추가</button></div>' +
          renderTaskGroupsHTML(ownerDaily) + '</section>';
      }
      body.innerHTML = html;
      return;
    }

    /* 직원 업무(기본): 누구나 보고 체크·추가 가능 */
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
    /* 대표자 업무는 2차 잠금 해제 상태에서만 열린다 */
    if (scope === 'owner' && !ownerUnlocked) { toast('대표자 잠금을 먼저 풀어 주세요'); return; }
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
      scopeField = '<div class="sheet-badge owner">🔐 대표자 업무 · 대표자만 볼 수 있어요</div>';
      sectionField = field('구분', '<select class="input" name="f_section" id="taskSection">' +
        '<option value="setup"' + (t.section === 'setup' ? ' selected' : '') + '>대표자 할 일 (개업 후속)</option>' +
        '<option value="daily"' + (t.section === 'daily' ? ' selected' : '') + '>대표자 반복 업무</option></select>');
    } else {
      scopeField = '<div class="sheet-badge">👥 직원 업무 · 매장에서 모두가 볼 수 있어요</div>';
      sectionField = field('구분', '<select class="input" name="f_section" id="taskSection">' +
        '<option value="daily"' + (t.section === 'daily' ? ' selected' : '') + '>일상 매장 업무 (반복)</option>' +
        '<option value="setup"' + (t.section === 'setup' ? ' selected' : '') + '>한 번만 할 일</option></select>');
    }
    openSheet({
      title: isEdit ? (scope === 'owner' ? '대표자 업무 수정' : '직원 업무 수정') : (scope === 'owner' ? '대표자 업무 추가' : '직원 업무 추가'),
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
    if (!confirm('일상 매장 업무 체크를 모두 해제할까요?\n대표자 업무는 그대로 둡니다.')) return;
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
    const addBtn = document.getElementById('infoAddBtn');
    updateOwnerButtons();
    /* 대표자 2차 잠금 전에는 매장 정보 목록·추가/수정/삭제를 전혀 그리지 않고 잠금 화면만 보여준다 */
    if (!ownerUnlocked) {
      if (addBtn) addBtn.hidden = true;
      body.innerHTML = ownerLockHTML('info');
      return;
    }
    if (addBtn) addBtn.hidden = false;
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
    const link = cleanCredUrl(c.url);
    return '<div class="cred-card">' +
      '<div class="cred-head">' +
        '<div class="cred-name"><span class="cred-site">' + esc(c.site) + '</span><span class="tag">' + esc(c.category) + '</span></div>' +
        '<div class="row-actions">' +
          '<button type="button" class="icon-btn sm" data-act="cred-edit" data-id="' + esc(c.id) + '" aria-label="수정">✏️</button>' +
          '<button type="button" class="icon-btn sm" data-act="cred-del" data-id="' + esc(c.id) + '" aria-label="삭제">🗑️</button>' +
        '</div>' +
      '</div>' +
      (link ? '<a class="cred-link" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer" aria-label="' + esc(c.site + ' 사이트 열기') + '">' +
        '<span class="cred-link-url">' + esc(credUrlLabel(link)) + '</span><span class="cred-link-go">사이트 열기 ↗</span></a>' : '') +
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
    /* 대표자 2차 잠금 전에는 계정 목록·추가/수정/삭제를 전혀 그리지 않고 잠금 화면만 보여준다 */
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
    const c = cred || { category: (credFilter !== '전체' ? credFilter : CRED_CATS[0]), site: '', username: '', password: '', memo: '', url: '' };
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
        field('사이트 주소 (링크)', '<input class="input" name="f_url" value="' + esc(c.url || '') + '" placeholder="예: https://onlyonefoodnetfo.ifresh.co.kr/" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false">') +
        field('카테고리', '<select class="input" name="f_cat">' + catOpts + '</select>') +
        field('아이디', '<input class="input" name="f_user" value="' + esc(c.username) + '" placeholder="로그인 아이디" autocomplete="off" autocapitalize="off" spellcheck="false">') +
        '<label class="field"><span class="field-label">비밀번호</span>' +
          '<div class="pw-wrap"><input class="input" name="f_pass" type="password" value="' + esc(c.password) + '" placeholder="비밀번호" autocomplete="new-password" autocapitalize="off" spellcheck="false">' +
          '<button type="button" class="mini-btn" data-eye="1" aria-label="비밀번호 보기">보기</button></div>' +
        '</label>' +
        field('메모', '<textarea class="input" name="f_memo" rows="2" placeholder="예: 권도진 님 명의 · 간편인증">' + esc(c.memo) + '</textarea>') +
        '<p class="hint small">비밀번호는 공용 DB에 그대로 저장돼요. 대표자 전용 화면이니 꼭 필요한 계정만 적어 두세요.</p>',
      onSubmit: function (form) {
        const site = form.elements['f_site'].value.trim();
        if (!site) { formError(form, '사이트·서비스명을 적어 주세요.'); return false; }
        const rawUrl = form.elements['f_url'].value.trim();
        const url = cleanCredUrl(rawUrl);
        if (rawUrl && !url) { formError(form, '사이트 주소는 http:// 또는 https:// 주소로 적어 주세요.'); return false; }
        const data = {
          category: form.elements['f_cat'].value,
          site: site,
          username: form.elements['f_user'].value.trim(),
          password: form.elements['f_pass'].value,
          memo: form.elements['f_memo'].value.trim(),
          url: url,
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

  /* ================= 계약서 (대표자 전용) ================= */
  const OWNER_BIZ = {
    shop: '커피사피엔스 가산 한라원앤원점',
    owner: '권도진',
    regNo: '245-32-02029',
    addr: '서울특별시 금천구 가산디지털2로 101, 1층 119호'
  };
  const CONTRACT_DRAFT_PREFIX = 'contract_draft_';
  const CONTRACT_TYPES = {
    hourly:    { title: '단기 근로계약서', sub: '커피사피엔스 가산 한라원앤원점 | 기간제 단기 근로계약', doc: '단기 근로계약서', file: '단기_근로계약서', short: '단기 근로(시급)' },
    monthly:   { title: '근로계약서', sub: '커피사피엔스 가산 한라원앤원점 | 월급제 근로계약', doc: '근로계약서', file: '근로계약서', short: '월급 근로' },
    freelance: { title: '업무위탁 계약서', sub: '커피사피엔스 가산 한라원앤원점 | 프리랜서(사업소득 3.3% 원천징수) 계약', doc: '업무위탁 계약서', file: '업무위탁_계약서', short: '프리랜서 3.3%' }
  };
  const MIN_WAGE_BY_YEAR = { 2025: 10030, 2026: 10320 };
  /* 법정공휴일 (대체공휴일 포함 · 실 근무일수 자동 계산용) */
  const KR_HOLIDAYS = {
    '2026-01-01': '신정', '2026-02-16': '설 연휴', '2026-02-17': '설날', '2026-02-18': '설 연휴',
    '2026-03-01': '삼일절', '2026-03-02': '대체공휴일', '2026-05-05': '어린이날',
    '2026-05-24': '부처님오신날', '2026-05-25': '대체공휴일', '2026-06-03': '지방선거일', '2026-06-06': '현충일',
    '2026-08-15': '광복절', '2026-08-17': '대체공휴일', '2026-09-24': '추석 연휴', '2026-09-25': '추석', '2026-09-26': '추석 연휴',
    '2026-10-03': '개천절', '2026-10-05': '대체공휴일', '2026-10-09': '한글날', '2026-12-25': '성탄절',
    '2027-01-01': '신정', '2027-02-06': '설 연휴', '2027-02-07': '설날', '2027-02-08': '설 연휴', '2027-03-01': '삼일절',
    '2027-05-05': '어린이날', '2027-05-13': '부처님오신날', '2027-06-06': '현충일', '2027-08-15': '광복절', '2027-08-16': '대체공휴일',
    '2027-09-14': '추석 연휴', '2027-09-15': '추석', '2027-09-16': '추석 연휴', '2027-10-03': '개천절', '2027-10-04': '대체공휴일',
    '2027-10-09': '한글날', '2027-10-11': '대체공휴일', '2027-12-25': '성탄절'
  };
  const C_FIELD_MAP = {
    name: 'name', rrn: 'rrn', phone: 'phone', address: 'address', bank: 'bank', account: 'account', holder: 'holder',
    start: 'startDate', end: 'endDate', daysmode: 'workDaysMode', dayscustom: 'workDaysCustom', holidayoff: 'holidayOff',
    starttime: 'startTime', endtime: 'endTime', break: 'breakMin', days: 'days',
    hourly: 'hourly', hourlyinclude: 'hourlyInclude', monthly: 'monthly', allowance: 'allowanceMode',
    paymonth: 'payMonthDay', paydate: 'payDate', signdate: 'signDate', freetotal: 'freeTotal'
  };
  const NUMBER_FIELDS = ['breakMin', 'days', 'hourly', 'monthly', 'freeTotal'];

  function blankContractModel() {
    const t = todayStr();
    return {
      type: 'hourly', name: '', rrn: '', phone: '', address: '', bank: '', account: '', holder: '',
      startDate: t, endDate: t, workDaysMode: 'weekday', workDaysCustom: '', holidayOff: true,
      startTime: '09:00', endTime: '18:00', breakMin: 60, breakManual: false,
      days: '', daysManual: false,
      hourly: 10320, hourlyInclude: true, monthly: 2300000, allowanceMode: 'included',
      freeMode: 'hourly', freeTotal: 0,
      payDate: '', payMonthDay: '매월 10일', signDate: t, savedAt: ''
    };
  }
  /* 기본 예시: 최예진 님 단기 근로계약 조건 (2026-12-21~12-31, 07:00~16:00, 시급 13,000원) */
  const YEJIN_PRESET = {
    type: 'hourly', name: '최예진', rrn: '010301 - _______', phone: '010-7379-1749',
    address: '경기도 광명시 목감로 202 레베랑스 201호', bank: '', account: '', holder: '',
    startDate: '2026-12-21', endDate: '2026-12-31', workDaysMode: 'weekday', workDaysCustom: '', holidayOff: true,
    startTime: '07:00', endTime: '16:00', breakMin: 60, breakManual: false,
    days: '', daysManual: false,
    hourly: 13000, hourlyInclude: true, monthly: 2300000, allowanceMode: 'included',
    freeMode: 'hourly', freeTotal: 816129,
    payDate: '2026-12-31', payMonthDay: '매월 10일', signDate: '2026-12-21', savedAt: ''
  };

  function cloneModel(m) { return JSON.parse(JSON.stringify(m)); }
  function normalizeContractModel(d) {
    const base = blankContractModel();
    const out = Object.assign(base, d || {});
    if (!CONTRACT_TYPES[out.type]) out.type = 'hourly';
    if (out.workDaysMode !== 'weekday' && out.workDaysMode !== 'daily' && out.workDaysMode !== 'custom') out.workDaysMode = 'weekday';
    if (out.allowanceMode !== 'included' && out.allowanceMode !== 'separate') out.allowanceMode = 'included';
    if (out.freeMode !== 'hourly' && out.freeMode !== 'total') out.freeMode = 'hourly';
    out.holidayOff = out.holidayOff !== false;
    out.hourlyInclude = out.hourlyInclude !== false;
    out.breakManual = !!out.breakManual;
    out.daysManual = !!out.daysManual;
    return out;
  }
  function resetContractModel() {
    contractModel = normalizeContractModel(cloneModel(YEJIN_PRESET));
    contractLoadedId = null;
  }

  /* --- 날짜·숫자 도구 --- */
  function parseYMD(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  function ymdOf(d) {
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  function fmtKDate(ymd) {
    const p = String(ymd || '').split('-');
    if (p.length !== 3 || !/^\d{4}$/.test(p[0])) return ymd || '';
    return p[0] + '년 ' + Number(p[1]) + '월 ' + Number(p[2]) + '일';
  }
  function fmtMD(ymd) {
    const p = String(ymd || '').split('-');
    if (p.length !== 3) return ymd || '';
    return Number(p[1]) + '월 ' + Number(p[2]) + '일';
  }
  function yearOf(ymd) {
    const m = /^(\d{4})/.exec(String(ymd || ''));
    return m ? Number(m[1]) : new Date().getFullYear();
  }
  function money(n) {
    n = Number(n);
    if (!isFinite(n)) n = 0;
    return Math.round(n).toLocaleString('ko-KR');
  }
  function won(n) { return money(n) + '원'; }
  function toNum(v) { const n = Number(v); return isFinite(n) ? n : 0; }
  function round2(n) { return Math.round(n * 100) / 100; }
  function fmtHours(h) {
    h = round2(h || 0);
    return (Math.round(h * 100) % 100 === 0) ? String(Math.round(h)) : String(h);
  }
  function timeToMin(t) {
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || ''));
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }
  function breakText(min) {
    min = Math.max(0, Math.round(toNum(min)));
    if (!min) return '0분';
    const h = Math.floor(min / 60), m = min % 60;
    return (h ? h + '시간' : '') + (h && m ? ' ' : '') + (m ? m + '분' : '');
  }
  function legalBreakMin(spanMin) {
    if (spanMin >= 480) return 60;
    if (spanMin >= 240) return 30;
    return 0;
  }
  function dayTokens(str) {
    const idx = { '일': 0, '월': 1, '화': 2, '수': 3, '목': 4, '금': 5, '토': 6 };
    const set = new Set();
    String(str || '').split(/[,\s·\/]+/).filter(Boolean).forEach(function (p) {
      const r = p.split(/[~\-–]/);
      if (r.length === 2 && idx[r[0]] != null && idx[r[1]] != null) {
        let i = idx[r[0]];
        for (let k = 0; k < 8; k++) { set.add(i); if (i === idx[r[1]]) break; i = (i + 1) % 7; }
      } else if (idx[p] != null) set.add(idx[p]);
    });
    return set.size ? set : null;
  }
  function allowedDays(m) {
    if (m.workDaysMode === 'daily') return new Set([0, 1, 2, 3, 4, 5, 6]);
    if (m.workDaysMode === 'custom') return dayTokens(m.workDaysCustom);
    return new Set([1, 2, 3, 4, 5]);
  }
  function datesInRange(start, end) {
    const s = parseYMD(start); if (!s) return [];
    let e = parseYMD(end) || s;
    if (e < s) return [];
    const out = [];
    let cur = new Date(s);
    while (cur <= e && out.length < 3700) { out.push(ymdOf(cur)); cur.setUTCDate(cur.getUTCDate() + 1); }
    return out;
  }
  function computeWorkDates(m) {
    const allowed = allowedDays(m);
    if (!allowed) return [];
    return datesInRange(m.startDate, m.endDate || m.startDate).filter(function (d) {
      const dow = parseYMD(d).getUTCDay();
      return allowed.has(dow) && !(m.holidayOff && KR_HOLIDAYS[d]);
    });
  }
  function compressDates(dates) {
    const out = [];
    let i = 0;
    while (i < dates.length) {
      let j = i;
      while (j + 1 < dates.length) {
        const a = parseYMD(dates[j]), b = parseYMD(dates[j + 1]);
        if (!a || !b || (b - a) !== 86400000) break;
        j++;
      }
      out.push([dates[i], dates[j]]);
      i = j + 1;
    }
    return out;
  }
  function rangeText(dates) {
    if (!dates.length) return '';
    return compressDates(dates).map(function (r) {
      if (r[0] === r[1]) return fmtKDate(r[0]);
      if (r[0].slice(0, 4) === r[1].slice(0, 4)) return fmtKDate(r[0]) + ' ~ ' + fmtMD(r[1]);
      return fmtKDate(r[0]) + ' ~ ' + fmtKDate(r[1]);
    }).join(', ');
  }
  function shortRangeText(dates) {
    if (!dates.length) return '';
    const sm = dates[0].slice(0, 7), em = dates[dates.length - 1].slice(0, 7);
    if (dates.length > 10) return '';
    return compressDates(dates).map(function (r) {
      if (r[0] === r[1]) return fmtMD(r[0]);
      if (r[0].slice(0, 4) !== r[1].slice(0, 4)) return fmtKDate(r[0]) + ' ~ ' + fmtKDate(r[1]);
      if (sm === em) return fmtMD(r[0]) + '~' + Number(r[1].slice(8, 10)) + '일';
      return fmtMD(r[0]) + ' ~ ' + fmtMD(r[1]);
    }).join(', ');
  }

  /* --- 계약 계산 --- */
  function computeContract(m) {
    const c = {};
    const sm = timeToMin(m.startTime), em = timeToMin(m.endTime);
    let spanMin = 0;
    if (sm != null && em != null) { spanMin = em - sm; if (spanMin < 0) spanMin += 24 * 60; }
    c.spanMin = spanMin;
    c.breakMin = Math.max(0, Math.min(600, Math.round(toNum(m.breakMin))));
    c.dailyMin = Math.max(0, spanMin - c.breakMin);
    c.dailyHours = c.dailyMin / 60;
    c.dailyHoursText = fmtHours(c.dailyHours);
    c.weeklyDays = (function () { const a = allowedDays(m); return a ? a.size : 0; })();
    c.weeklyHours = c.weeklyDays * c.dailyHours;
    c.workDates = computeWorkDates(m);
    c.autoDays = c.workDates.length;
    c.daysManual = !!m.daysManual && m.days !== '' && m.days != null;
    c.days = c.daysManual ? Math.max(0, Math.round(toNum(m.days))) : c.autoDays;
    c.totalHours = round2(c.dailyHours * c.days);
    c.totalHoursText = fmtHours(c.totalHours);
    c.hourly = Math.max(0, toNum(m.hourly));
    c.hourlyInclude = !!m.hourlyInclude;
    c.minWageYear = yearOf(m.startDate);
    c.minWage = MIN_WAGE_BY_YEAR[c.minWageYear] || 10320;
    c.baseHourly = c.hourly;
    c.holidayPay = 0;
    if (c.hourlyInclude && c.hourly > 0) {
      const ratio = c.weeklyHours >= 15 ? 1.2 : 1;
      c.baseHourly = Math.round(c.hourly / ratio);
      c.holidayPay = c.hourly - c.baseHourly;
    }
    c.weeklyHolidayEligible = c.weeklyHours >= 15;
    c.freeMode = m.freeMode === 'total' ? 'total' : 'hourly';
    c.monthly = Math.max(0, toNum(m.monthly));
    c.allowanceMode = m.allowanceMode === 'separate' ? 'separate' : 'included';
    if (m.type === 'monthly') {
      c.gross = 0; c.freeHourly = 0;
    } else if (m.type === 'freelance' && c.freeMode === 'total') {
      c.gross = Math.max(0, Math.round(toNum(m.freeTotal)));
      c.freeHourly = c.totalHours > 0 ? Math.round(c.gross / c.totalHours) : 0;
    } else {
      c.gross = Math.round(c.hourly * c.totalHours);
      c.freeHourly = c.hourly;
    }
    c.tax3 = Math.round(c.gross * 0.03);
    c.tax03 = Math.round(c.gross * 0.003);
    c.taxTotal = c.tax3 + c.tax03;
    c.net = c.gross - c.taxTotal;
    return c;
  }

  /* --- 계약서 본문 HTML (미리보기 = 인쇄 내용) --- */
  function rrnText(m) {
    const v = String(m.rrn || '').trim();
    if (!v) return '<span class="dd" style="min-width:8em"></span>';
    if (/^\d{6}$/.test(v)) return esc(v) + ' - <span class="dd" style="min-width:4.5em"></span>';
    if (/^\d{6}\s*-$/.test(v)) return esc(v.replace(/\s*-$/, '')) + ' - <span class="dd" style="min-width:4.5em"></span>';
    return esc(v);
  }
  function rrnPlain(m) {
    const v = String(m.rrn || '').trim();
    if (!v) return '_________________'; 
    if (/^\d{6}$/.test(v)) return v + ' - _______';
    if (/^\d{6}\s*-$/.test(v)) return v.replace(/\s*-$/, '') + ' - _______';
    return v;
  }
  function accountLine(m) {
    const bank = String(m.bank || '').trim(), acc = String(m.account || '').trim(), holder = String(m.holder || '').trim();
    if (!bank && !acc && !holder) return '은행 ______________________ 계좌번호 ______________________________ 예금주 ______________';
    return '은행 ' + (bank || '__________') + ' · 계좌번호 ' + (acc || '____________________') + ' · 예금주 ' + (holder || '__________');
  }
  function holidaySentence(m) {
    const end = m.endDate || m.startDate;
    const inRange = datesInRange(m.startDate, end);
    const hols = inRange.filter(function (d) { return KR_HOLIDAYS[d]; });
    const holText = hols.length && hols.length <= 5 ? hols.map(function (d) { return fmtKDate(d) + ' ' + KR_HOLIDAYS[d]; }).join(', ') : '';
    const weekend = inRange.filter(function (d) { const w = parseYMD(d).getUTCDay(); return w === 0 || w === 6; });
    const wkText = shortRangeText(weekend);
    if (m.workDaysMode === 'weekday') {
      let s = '토·일요일' + (wkText ? '(' + wkText + ')' : '');
      if (m.holidayOff) s += ' 및 법정공휴일' + (holText ? '(' + holText + ')' : '') + '은 휴무로 한다.';
      else s += '은 휴무로 하며, 법정공휴일에는 근무한다.';
      return s;
    }
    if (m.workDaysMode === 'daily') {
      return m.holidayOff ? ('매일 근무를 원칙으로 하며, 법정공휴일' + (holText ? '(' + holText + ')' : '') + '은 휴무로 한다.')
        : '매일 근무를 원칙으로 하며, 법정공휴일에도 근무한다.';
    }
    const ct = String(m.workDaysCustom || '').trim() || '별도 지정';
    return '근무요일은 ' + esc(ct) + '로 하며, ' + (m.holidayOff ? ('법정공휴일' + (holText ? '(' + holText + ')' : '') + '은 휴무로 한다.') : '법정공휴일에도 근무한다.');
  }
  function actualDaysText(m, c) {
    if (!m.startDate) return '별도 협의';
    const md = m.workDaysMode === 'weekday' ? '평일(월~금)' : (m.workDaysMode === 'daily' ? '매일' : (String(m.workDaysCustom || '').trim() || '직접 입력'));
    if (c.daysManual) return '근무요일 ' + md + ', 총 ' + c.days + '일';
    if (!c.workDates.length) return '총 ' + c.days + '일';
    const rt = rangeText(c.workDates);
    /* 기간이 길어 구간이 많으면 한 줄로 줄여서 A4 1장을 지킨다 */
    if (compressDates(c.workDates).length > 3 || rt.length > 70) {
      const p = fmtKDate(m.startDate) + (m.endDate ? ' ~ ' + fmtKDate(m.endDate) : '');
      return p + ' 중 ' + md + ' 총 ' + c.days + '일';
    }
    return rt + ' (총 ' + c.days + '일)';
  }
  function weeklyDesc(m) {
    if (m.workDaysMode === 'weekday') return '평일(월~금)';
    if (m.workDaysMode === 'daily') return '매일';
    return String(m.workDaysCustom || '').trim() || '직접 입력';
  }
  function payDateText(m) { return m.payDate ? fmtKDate(m.payDate) : '계약 종료일'; }
  function wageRowsHTML(rows) {
    return '<table class="doc-wage">' + rows.map(function (r) {
      const cls = r[2] ? ' class="hl num"' : '';
      return '<tr' + cls + '><td>' + r[0] + '</td><td>' + r[1] + '</td></tr>';
    }).join('') + '</table>';
  }
  function clauseHTML(no, title, items) {
    return '<div class="clause"><h3>제' + no + '조 (' + title + ')</h3>' + items.map(function (t) { return '<p>' + t + '</p>'; }).join('') + '</div>';
  }
  function signBlockHTML(m) {
    const isFree = m.type === 'freelance';
    const left = isFree ? '위탁자 (갑)' : '사용자 (갑)';
    const right = isFree ? '수탁자 (을)' : '근로자 (을)';
    return '<p class="doc-date">' + esc(fmtKDate(m.signDate)) + '</p>' +
      '<table class="doc-sign"><tr><th>' + left + '</th><th>' + right + '</th></tr>' +
      '<tr><td><b>' + esc(OWNER_BIZ.shop) + '</b><br>대표자 ' + esc(OWNER_BIZ.owner) + '<span class="sig-space">(서명 또는 인)</span></td>' +
      '<td>성명 ' + esc(m.name || '') + '<br>주민등록번호 ' + esc(rrnPlain(m)) + '<br>연락처 ' + esc(m.phone || '') + '<span class="sig-space">(서명 또는 인)</span></td></tr></table>';
  }
  function buildContractHTML(m, c) {
    const t = CONTRACT_TYPES[m.type] || CONTRACT_TYPES.hourly;
    const isFree = m.type === 'freelance';
    const partyL = isFree ? '위탁자 (갑)' : '사용자 (갑)';
    const partyR = isFree ? '수탁자 (을)' : '근로자 (을)';
    const acctLabel = isFree ? '입금계좌' : '지급계좌';
    let html = '<div class="doc">';
    html += '<div class="doc-top"><span>' + esc(OWNER_BIZ.shop) + ' · ' + esc(t.doc) + '</span><span>A4 1 / 1</span></div>';
    html += '<h1 class="doc-title">' + esc(t.title) + '</h1>';
    html += '<p class="doc-sub">' + esc(t.sub) + '</p>';
    const intro = isFree ? '위탁자(갑)와 수탁자(을)는 아래와 같이 단기 업무위탁 계약을 체결하고, 이를 성실히 이행할 것을 약정한다.'
      : (m.type === 'monthly' ? '사용자(갑)와 근로자(을)는 아래와 같이 근로계약을 체결하고, 이를 성실히 이행할 것을 약정한다.'
        : '사용자(갑)와 근로자(을)는 아래와 같이 단기 근로계약을 체결하고, 이를 성실히 이행할 것을 약정한다.');
    html += '<p class="doc-intro">' + intro + '</p>';
    html += '<table class="doc-party">' +
      '<tr><th class="sec" colspan="4">' + partyL + '</th></tr>' +
      '<tr><td class="k">상호</td><td colspan="3">' + esc(OWNER_BIZ.shop) + '</td></tr>' +
      '<tr><td class="k">대표자</td><td>' + esc(OWNER_BIZ.owner) + '</td><td class="k">사업자등록번호</td><td>' + esc(OWNER_BIZ.regNo) + '</td></tr>' +
      '<tr><td class="k">사업장 소재지</td><td colspan="3">' + esc(OWNER_BIZ.addr) + '</td></tr>' +
      '<tr><th class="sec" colspan="4">' + partyR + '</th></tr>' +
      '<tr><td class="k">성명</td><td>' + esc(m.name || '') + '</td><td class="k">주민등록번호</td><td class="nw">' + rrnText(m) + '</td></tr>' +
      '<tr><td class="k">연락처</td><td class="nw">' + esc(m.phone || '') + '</td><td class="k">주소</td><td>' + esc(m.address || '') + '</td></tr>' +
      '<tr><td class="k">' + acctLabel + '</td><td colspan="3">' + esc(accountLine(m)) + '</td></tr>' +
      '</table>';

    const addrFull = OWNER_BIZ.addr + ' (' + OWNER_BIZ.shop + ')';
    const period = m.startDate ? (fmtKDate(m.startDate) + (m.endDate ? ' ~ ' + fmtKDate(m.endDate) : (m.type === 'monthly' ? '부터 (기간의 정함 없음)' : ''))) : '별도 협의';
    const breakTxt = breakText(c.breakMin);

    if (m.type === 'hourly') {
      const breakdown = c.hourlyInclude
        ? (c.weeklyHolidayEligible ? ('기본시급 ' + won(c.baseHourly) + ' + 주휴수당 ' + won(c.holidayPay) + ', 식대 포함') : '주휴수당·식대 포함(주 15시간 미만으로 주휴수당 미해당)')
        : '주휴수당·식대 별도';
      let mwLine;
      if (c.hourly < c.minWage) mwLine = '위 시급은 ' + c.minWageYear + '년 최저임금(시간급 ' + money(c.minWage) + '원) 미만이므로 최저임금 이상으로 조정하여야 한다.';
      else if (c.hourlyInclude && c.baseHourly < c.minWage) mwLine = '다만 주휴수당을 제외한 기본시급(' + money(c.baseHourly) + '원)이 ' + c.minWageYear + '년 최저임금(시간급 ' + money(c.minWage) + '원) 미만이므로 확인하여야 한다.';
      else mwLine = '위 시급은 ' + c.minWageYear + '년 최저임금(시간급 ' + money(c.minWage) + '원) 이상이다.';
      html += clauseHTML(1, '근로계약기간 및 근무장소·업무내용', [
        '① 근로계약기간: ' + esc(period),
        '② 근무장소: ' + esc(addrFull),
        '③ 업무내용: 카페 음료 제조, 고객 응대, 매장 청결 관리 및 기타 매장 운영 보조'
      ]);
      html += clauseHTML(2, '근무일, 근로시간 및 휴게·휴일', [
        '① 실제 근무일: ' + esc(actualDaysText(m, c)),
        '② 휴일·휴무: ' + holidaySentence(m),
        '③ 소정근로시간: ' + esc((m.startTime || '--:--') + ' ~ ' + (m.endTime || '--:--')) + ' (1일 실 근로시간 ' + esc(c.dailyHoursText) + '시간)',
        '④ 휴게시간: 「근로기준법」 제54조에 따라 근무시간 중 ' + esc(breakTxt) + '의 법정 휴게시간을 부여한다(무급).',
        '⑤ 총 실근로시간: ' + esc(c.totalHoursText) + '시간 (1일 ' + esc(c.dailyHoursText) + '시간 × ' + c.days + '일)'
      ]);
      html += clauseHTML(3, '임금 및 지급방법', [
        '① 시급: ' + esc(won(c.hourly)) + ' (' + esc(breakdown) + '). ' + esc(mwLine),
      ]);
      html += wageRowsHTML([
        ['시급' + (c.hourlyInclude ? ' (기본시급 + 주휴수당 + 식대)' : ' (주휴수당·식대 별도)'), esc(won(c.hourly))],
        ['총 실근로시간 (1일 ' + esc(c.dailyHoursText) + '시간 × ' + c.days + '일)', esc(c.totalHoursText) + '시간'],
        ['세전 총 임금 (시급 ' + money(c.hourly) + '원 × ' + esc(c.totalHoursText) + '시간)', esc(won(c.gross)), 1],
        ['공제', '소득세·지방소득세 및 4대보험료 등 법정 원천공제 (해당 시)'],
        ['지급일', esc(payDateText(m)) + ' (또는 갑과 을의 상호 합의일)']
      ]);
      html += '<div class="clause">' +
        '<p>② 세전 총 임금: ' + esc(won(c.gross)) + ' (시급 ' + money(c.hourly) + '원 × ' + esc(c.totalHoursText) + '시간)</p>' +
        '<p>③ 공제 및 지급: 「소득세법」 및 「4대보험 관계법령」에 따라 원천공제 대상이 되는 세금 및 보험료(해당 시)를 공제한 후 지급한다.</p>' +
        '<p>④ 지급일 및 방법: ' + esc(payDateText(m)) + '(또는 갑과 을의 상호 합의일)에 을이 지정한 위 지급계좌로 이체한다.</p></div>';
      html += clauseHTML(4, '보건증, 위생·안전 및 비밀유지', [
        '① 을은 근로 개시 전까지 「공중위생관리법」에 따른 건강진단결과서(보건증)를 발급받아 갑에게 제출하고, 그 사본을 매장에 비치하여야 한다.',
        '② 을은 「식품위생법」 및 갑의 위생·안전 관리 기준을 준수하며, 청결한 복장과 개인 위생 수칙을 지킨다.',
        '③ 을은 업무 중 알게 된 갑의 영업 정보(매출, 거래처, 레시피, 고객 정보 등)를 계약 기간 중은 물론 계약 종료 후에도 외부에 누설하거나 부당하게 이용하지 않는다.',
        '④ 을은 매장의 시설과 집기를 선량한 관리자의 주의로 사용하며, 고의 또는 중대한 과실로 훼손한 경우 갑과 협의하여 변상한다.'
      ]);
      html += clauseHTML(5, '계약 해지 및 퇴직 정산', [
        '① 갑 또는 을은 상대방에게 서면 또는 문자메시지로 통지하여 계약을 해지할 수 있다.',
        '② 계약이 중도 해지되거나 기간이 만료된 경우, 임금은 실제 근로한 시간을 기준으로 제3조에 따라 계산·정산하여 지급한다.',
        '③ 을이 정당한 사유 없이 근로를 이행하지 않거나 제4조의 위생·비밀유지 의무를 중대하게 위반한 경우, 갑은 계약을 해지할 수 있다.'
      ]);
      html += clauseHTML(6, '기타 및 근로계약서 교부', [
        '① 본 계약서에 정하지 아니한 사항은 「근로기준법」 등 관계 법령에 따른다.',
        '② 「근로기준법」 제17조에 따라 본 계약서를 2부 작성하여 갑과 을이 서명·날인한 후 각 1부씩 보관한다.'
      ]);
    } else if (m.type === 'monthly') {
      const allowTxt = c.allowanceMode === 'included' ? '제수당·식대 포함' : '제수당 별도 지급';
      html += clauseHTML(1, '근로계약기간 및 근무장소·업무내용', [
        '① 근로계약기간: ' + esc(period),
        '② 근무장소: ' + esc(addrFull),
        '③ 업무내용: 카페 음료 제조, 고객 응대, 매장 청결 관리 및 기타 매장 운영 보조'
      ]);
      html += clauseHTML(2, '근무일, 근로시간 및 휴게·휴일', [
        '① 근무일: ' + esc(weeklyDesc(m)) + ' (주 ' + c.weeklyDays + '일)',
        '② 휴일·휴무: ' + holidaySentence(m) + ' 주 1회 이상 유급 주휴일을 부여한다.',
        '③ 소정근로시간: ' + esc((m.startTime || '--:--') + ' ~ ' + (m.endTime || '--:--')) + ' (1일 실 근로시간 ' + esc(c.dailyHoursText) + '시간)',
        '④ 휴게시간: 「근로기준법」 제54조에 따라 근무시간 중 ' + esc(breakTxt) + '의 법정 휴게시간을 부여한다(무급).',
        '⑤ 총 실근로시간: ' + esc(c.totalHoursText) + '시간 (1일 ' + esc(c.dailyHoursText) + '시간 × ' + c.days + '일)'
      ]);
      html += clauseHTML(3, '임금 및 지급방법', [
        '① 월 급여: 금 ' + esc(won(c.monthly)) + ' (' + esc(allowTxt) + ')'
      ]);
      html += wageRowsHTML([
        ['월 급여 (' + esc(allowTxt) + ')', esc(won(c.monthly)), 1],
        ['제수당', c.allowanceMode === 'included' ? '월 급여에 포함' : '월 급여와 별도 지급'],
        ['지급일', esc(m.payMonthDay || '매월 10일') + ' (공휴일·주말이면 그 전 영업일)'],
        ['지급방법', '을이 지정한 위 지급계좌로 이체'],
        ['공제', '근로소득세·지방소득세 및 4대보험료 등 법정 원천공제']
      ]);
      html += '<div class="clause">' +
        '<p>② 지급일: ' + esc(m.payMonthDay || '매월 10일') + ' (지급일이 공휴일 또는 토·일요일인 경우 그 전 영업일에 지급한다).</p>' +
        '<p>③ 지급방법: 을이 지정한 위 지급계좌로 이체한다.</p>' +
        '<p>④ 공제: 「소득세법」 및 「4대보험 관계법령」에 따라 원천공제 대상이 되는 세금 및 보험료를 공제한 후 지급한다.</p></div>';
      html += clauseHTML(4, '보건증, 위생·안전 및 비밀유지', [
        '① 을은 근로 개시 전까지 「공중위생관리법」에 따른 건강진단결과서(보건증)를 발급받아 갑에게 제출하고, 그 사본을 매장에 비치하여야 한다.',
        '② 을은 「식품위생법」 및 갑의 위생·안전 관리 기준을 준수하며, 청결한 복장과 개인 위생 수칙을 지킨다.',
        '③ 을은 업무 중 알게 된 갑의 영업 정보(매출, 거래처, 레시피, 고객 정보 등)를 계약 기간 중은 물론 계약 종료 후에도 외부에 누설하거나 부당하게 이용하지 않는다.',
        '④ 을은 매장의 시설과 집기를 선량한 관리자의 주의로 사용하며, 고의 또는 중대한 과실로 훼손한 경우 갑과 협의하여 변상한다.'
      ]);
      html += clauseHTML(5, '계약 해지 및 퇴직 정산', [
        '① 갑 또는 을은 상대방에게 서면 또는 문자메시지로 통지하여 계약을 해지할 수 있다.',
        '② 계약이 중도 해지되거나 기간이 만료된 경우, 임금은 실제 근로한 시간을 기준으로 제3조에 따라 계산·정산하여 지급한다.',
        '③ 을이 정당한 사유 없이 근로를 이행하지 않거나 제4조의 위생·비밀유지 의무를 중대하게 위반한 경우, 갑은 계약을 해지할 수 있다.'
      ]);
      html += clauseHTML(6, '기타 및 근로계약서 교부', [
        '① 본 계약서에 정하지 아니한 사항은 「근로기준법」 등 관계 법령에 따른다.',
        '② 「근로기준법」 제17조에 따라 본 계약서를 2부 작성하여 갑과 을이 서명·날인한 후 각 1부씩 보관한다.'
      ]);
    } else {
      const isTotal = c.freeMode === 'total';
      const baseSent = isTotal
        ? ('① 위탁 보수 총액은 ' + won(c.gross) + '(시급 환산 ' + won(c.freeHourly) + ', 주휴수당 및 식대 포함)으로 정하고, 갑은 지급 시 사업소득세 3% 및 지방소득세 0.3%(합계 3.3%) ' + won(c.taxTotal) + '을 원천징수한 후 실지급액 ' + won(c.net) + '을 지급한다.')
        : ('① 위탁 보수는 시급 ' + won(c.hourly) + '(주휴수당 및 식대 포함)을 기준으로 하여 총 근무시간 ' + c.totalHoursText + '시간(1일 ' + c.dailyHoursText + '시간 × ' + c.days + '일)에 대한 세전 위탁 보수 ' + won(c.gross) + '을 산정하고, 갑은 지급 시 사업소득세 3% 및 지방소득세 0.3%(합계 3.3%) ' + won(c.taxTotal) + '을 원천징수한 후 실지급액 ' + won(c.net) + '을 지급한다.');
      html += clauseHTML(1, '목적 및 업무 내용', [
        '① 갑은 을에게 다음 각 호의 업무를 위탁하고, 을은 이를 성실하게 수행한다. 1. 카페 음료 제조 2. 고객 응대 3. 매장 청결 관리 4. 그 밖에 매장 운영을 위한 부대 업무 지원',
        '② 업무 장소: ' + esc(addrFull)
      ]);
      html += clauseHTML(2, '계약 기간 및 업무 시간', [
        '① 계약 기간: ' + esc(period),
        '② 실제 근무일: ' + esc(actualDaysText(m, c)) + '. ' + holidaySentence(m),
        '③ 업무 시간: ' + esc((m.startTime || '--:--') + ' ~ ' + (m.endTime || '--:--')) + ' (휴게시간 ' + esc(breakTxt) + ' 포함, 휴게 제외 1일 실 업무시간 ' + esc(c.dailyHoursText) + '시간). 총 근무시간은 ' + esc(c.totalHoursText) + '시간(1일 ' + esc(c.dailyHoursText) + '시간 × ' + c.days + '일)으로 한다.',
        '④ 을은 독립된 사업자(프리랜서)로서 업무 수행의 방법과 일정을 스스로 정하되, 매장 운영에 차질이 없도록 갑과 협의한다.'
      ]);
      html += clauseHTML(3, '위탁 보수 및 지급', [ baseSent ]);
      html += wageRowsHTML([
        [isTotal ? '시급 (총액 기준 환산 · 주휴수당 및 식대 포함)' : '시급 (주휴수당 및 식대 포함)', esc(won(c.freeHourly))],
        ['총 근무시간 (1일 ' + esc(c.dailyHoursText) + '시간 × ' + c.days + '일)', esc(c.totalHoursText) + '시간'],
        ['세전 위탁 보수' + (isTotal ? '' : ' (시급 ' + money(c.hourly) + '원 × ' + esc(c.totalHoursText) + '시간)'), esc(won(c.gross)), 1],
        ['원천징수 (사업소득세 3% + 지방소득세 0.3%)', '- ' + esc(won(c.taxTotal))],
        ['실지급액', esc(won(c.net)), 1],
        ['지급일', esc(payDateText(m)) + ' (또는 갑과 을의 상호 합의일)']
      ]);
      html += '<div class="clause">' +
        '<p>② 지급 방법: 을이 지정한 위 입금계좌로 이체한다.</p>' +
        '<p>③ 갑은 보수 지급 시 사업소득세 3%(' + esc(won(c.tax3)) + ') 및 지방소득세 0.3%(' + esc(won(c.tax03)) + '), 합계 ' + esc(won(c.taxTotal)) + '을 원천징수하고, 을에게 원천징수 영수증을 발급한다.</p></div>';
      html += clauseHTML(4, '보건증 및 위생·비밀유지', [
        '① 을은 업무를 시작하기 전까지 「공중위생관리법」에 따른 건강진단결과서(보건증)를 발급받아 갑에게 제출하고, 그 사본을 매장에 비치하여야 한다.',
        '② 을은 「식품위생법」 및 갑의 위생 관리 기준을 준수하며, 청결한 복장과 개인 위생 수칙을 지킨다.',
        '③ 을은 업무 중 알게 된 갑의 영업 정보(매출, 거래처, 레시피, 고객 정보 등)를 계약 기간 중은 물론 계약 종료 후에도 외부에 누설하거나 부당하게 이용하지 않는다.',
        '④ 을은 매장의 시설과 집기를 선량한 관리자의 주의로 사용하며, 고의 또는 중대한 과실로 훼손한 경우 갑과 협의하여 변상한다.'
      ]);
      html += clauseHTML(5, '중도 해지 및 정산', [
        '① 갑 또는 을은 상대방에게 서면 또는 문자메시지로 통지하여 계약을 중도 해지할 수 있다.',
        '② 계약이 중도 해지되거나 기간이 만료된 경우, 위탁 보수는 실제로 업무를 수행한 시간을 기준으로 제3조에 따라 계산하고, 원천징수 후 정산·지급한다.',
        '③ 을이 정당한 사유 없이 업무를 수행하지 않거나 제4조의 위생·비밀유지 의무를 중대하게 위반한 경우, 갑은 즉시 계약을 해지할 수 있다.'
      ]);
      html += clauseHTML(6, '기타', [
        '① 이 계약은 「근로기준법」상 근로계약이 아니며, 을은 독립된 사업자로서 사업소득에 관한 세무 의무를 부담한다.',
        '② 이 계약서에 정하지 않은 사항은 관련 법령 및 갑과 을의 상호 협의에 따른다.',
        '③ 이 계약서는 2부를 작성하여 갑과 을이 각각 1부씩 보관한다.'
      ]);
    }
    html += signBlockHTML(m);
    html += '<p class="doc-foot">' + esc(OWNER_BIZ.shop) + ' · ' + esc(t.doc) + '</p>';
    html += '</div>';
    return html;
  }

  /* --- 계산 요약/힌트 --- */
  function calcBoxHTML(m, c) {
    let main = '';
    const sub = [], warn = [];
    if (m.type === 'monthly') {
      main = '월 급여 ' + won(c.monthly) + (c.allowanceMode === 'included' ? ' (제수당·식대 포함)' : ' (제수당 별도)');
      sub.push('1일 실근무 ' + c.dailyHoursText + '시간 (' + (m.startTime || '--:--') + '~' + (m.endTime || '--:--') + ' 중 휴게 ' + breakText(c.breakMin) + ') · 주 ' + c.weeklyDays + '일 근무');
      sub.push('지급일: ' + esc(m.payMonthDay || '매월 10일'));
    } else {
      main = '세전 ' + won(c.gross) + (m.type === 'freelance' ? ' · 실지급 ' + won(c.net) : '');
      sub.push('1일 실근무 ' + c.dailyHoursText + '시간 (' + (m.startTime || '--:--') + '~' + (m.endTime || '--:--') + ' 중 휴게 ' + breakText(c.breakMin) + ')');
      sub.push('실 근무일 ' + c.days + '일 (' + (c.daysManual ? '직접 입력' : '자동 계산') + ') · 총 ' + c.totalHoursText + '시간');
      if (m.type === 'hourly') {
        if (c.hourlyInclude) {
          if (c.weeklyHolidayEligible) sub.push('기본시급 ' + won(c.baseHourly) + ' + 주휴수당 ' + won(c.holidayPay) + ' (주휴수당·식대 포함 · 시급 1/1.2 분해)');
          else sub.push('기본시급 ' + won(c.hourly) + ' · 주 15시간 미만이라 주휴수당은 없어요 (식대 포함)');
        }
        sub.push(money(c.hourly) + '원 × ' + c.totalHoursText + '시간 = ' + won(c.gross));
        const mw = c.minWage;
        if (c.hourly < mw) warn.push('⚠ ' + c.minWageYear + '년 최저임금(' + money(mw) + '원) 미만이에요. 시급을 다시 확인하세요.');
        else if (c.hourlyInclude && c.baseHourly < mw) warn.push('⚠ 주휴수당 제외 기본시급(' + money(c.baseHourly) + '원)이 ' + c.minWageYear + '년 최저임금(' + money(mw) + '원) 미만이에요.');
        else sub.push(c.minWageYear + '년 최저임금(' + money(mw) + '원) 이상 ✓');
      } else {
        const fh = c.freeMode === 'total' ? c.freeHourly : c.hourly;
        sub.push('시급 ' + won(fh) + (c.freeMode === 'total' ? ' (총액 기준 환산)' : '') + ' · 총액 ' + won(c.gross));
        sub.push('사업소득세 3% ' + won(c.tax3) + ' · 지방소득세 0.3% ' + won(c.tax03) + ' · 합계 ' + won(c.taxTotal) + ' 공제 → 실지급 ' + won(c.net));
        if (fh && fh < c.minWage) sub.push('참고: 환산 시급이 ' + c.minWageYear + '년 최저임금(' + money(c.minWage) + '원)보다 낮아요');
      }
    }
    const lb = legalBreakMin(c.spanMin);
    if (c.breakMin < lb) warn.push('⚠ 근무 ' + fmtHours(c.spanMin / 60) + '시간 기준 법정 휴게시간은 ' + lb + '분 이상이에요.');
    if (m.type !== 'monthly' && !m.startDate) warn.push('⚠ 계약 시작일을 정해 주세요.');
    return '<div class="cb-main">' + main + '</div>' +
      sub.map(function (s) { return '<div class="cb-sub">' + s + '</div>'; }).join('') +
      warn.map(function (w) { return '<div class="cb-warn">' + w + '</div>'; }).join('');
  }

  /* --- 초안 저장/불러오기/삭제 (cafe_ops_meta key: contract_draft_<id>) --- */
  function draftTitle(d) {
    return (d.name || '이름 없음') + ' · ' + (CONTRACT_TYPES[d.type] || CONTRACT_TYPES.hourly).short;
  }
  function listContractDrafts() {
    return Object.keys(state.meta || {}).filter(function (k) { return k.indexOf(CONTRACT_DRAFT_PREFIX) === 0; }).map(function (k) {
      let d = null;
      try { d = JSON.parse(state.meta[k]); } catch (e) { d = null; }
      return d ? { id: k.slice(CONTRACT_DRAFT_PREFIX.length), data: normalizeContractModel(d) } : null;
    }).filter(Boolean).sort(function (a, b) { return String(b.data.savedAt || '').localeCompare(String(a.data.savedAt || '')); });
  }

  function draftsBarHTML() {
    const drafts = listContractDrafts();
    let h = '<div class="draft-bar no-print"><div class="draft-list">';
    h += '<button type="button" class="draft-chip" data-cact="preset" title="최예진 님 단기 근로계약 예시 불러오기">📌 최예진 예시</button>';
    drafts.forEach(function (d) {
      h += '<span class="draft-chip' + (d.id === contractLoadedId ? ' on' : '') + '">' +
        '<button type="button" class="dc-main" data-cact="load" data-id="' + esc(d.id) + '">💾 ' + esc(draftTitle(d.data)) + '</button>' +
        '<button type="button" class="dc-x" data-cact="del-draft" data-id="' + esc(d.id) + '" aria-label="초안 삭제">✕</button></span>';
    });
    h += '</div><div class="btn-row">' +
      '<button type="button" class="btn soft sm" data-cact="new">＋ 새로 작성</button>' +
      '<button type="button" class="btn primary sm" data-cact="save">💾 초안 저장</button></div></div>';
    return h;
  }

  /* --- 입력 폼 --- */
  function inp(name, value, attrs) {
    return '<input class="input" id="c_' + name + '" name="c_' + name + '" value="' + esc(value == null ? '' : value) + '" ' + (attrs || '') + ' autocomplete="off">';
  }
  function contractFormHTML(m) {
    const t = m.type;
    let h = '';
    h += '<div class="seg seg3 no-print" role="tablist" aria-label="계약서 유형">' +
      [['hourly', '단기 근로 (시급제)'], ['monthly', '근로 (월급제)'], ['freelance', '프리랜서 (3.3%)']].map(function (x) {
        return '<button type="button" class="seg-btn' + (t === x[0] ? ' on' : '') + '" role="tab" aria-selected="' + (t === x[0] ? 'true' : 'false') + '" data-cact="type" data-type="' + x[0] + '">' + x[1] + '</button>';
      }).join('') + '</div>';
    h += draftsBarHTML();
    h += '<form id="contractForm" class="no-print" novalidate autocomplete="off">';

    h += '<div class="c-card"><div class="c-sec">👤 ' + (t === 'freelance' ? '수탁자(을)' : '근로자(을)') + ' 정보</div>';
    h += '<div class="form-row">' +
      field('성명 *', inp('name', m.name, 'placeholder="이름"')) +
      field('주민등록번호', inp('rrn', m.rrn, 'placeholder="앞 6자리 또는 010101 - 0000000"')) +
      '</div>';
    h += field('연락처', inp('phone', m.phone, 'type="tel" inputmode="tel" placeholder="010-0000-0000"'));
    h += field('주소', inp('address', m.address, 'placeholder="예: 경기도 광명시 목감로 202 201호"'));
    h += '<div class="form-row">' +
      field('은행', inp('bank', m.bank, 'placeholder="예: 카카오뱅크"')) +
      field('계좌번호', inp('account', m.account, 'inputmode="numeric" placeholder="계좌번호"')) +
      '</div>';
    h += field('예금주', inp('holder', m.holder, 'placeholder="예금주 성명"'));
    h += '</div>';

    h += '<div class="c-card"><div class="c-sec">🕒 근무 조건</div>';
    h += '<div class="form-row">' +
      field('계약 시작일 *', inp('start', m.startDate, 'type="date"')) +
      field('계약 종료일' + (t === 'monthly' ? '' : ' *'), inp('end', m.endDate, 'type="date"')) +
      '</div>';
    if (t === 'monthly') h += '<p class="c-hint">종료일을 비우면 ‘기간의 정함이 없는’ 근로계약으로 적혀요.</p>';
    h += field('근무요일', '<select class="input" name="c_daysmode">' +
      '<option value="weekday"' + (m.workDaysMode === 'weekday' ? ' selected' : '') + '>평일 (월~금)</option>' +
      '<option value="daily"' + (m.workDaysMode === 'daily' ? ' selected' : '') + '>매일</option>' +
      '<option value="custom"' + (m.workDaysMode === 'custom' ? ' selected' : '') + '>직접 입력</option></select>');
    h += '<div id="cCustomWrap"' + (m.workDaysMode === 'custom' ? '' : ' hidden') + '>' +
      field('직접입력 근무요일', inp('dayscustom', m.workDaysCustom, 'placeholder="예: 월,화,수,목,금 또는 월~금"')) + '</div>';
    h += '<label class="c-check"><input type="checkbox" name="c_holidayoff"' + (m.holidayOff ? ' checked' : '') + '>' +
      '<span>공휴일 휴무<small>법정공휴일(대체공휴일 포함)은 근무일에서 빼고 계산해요.</small></span></label>';
    h += '<div class="form-row">' +
      field('출근 시간', inp('starttime', m.startTime, 'type="time"')) +
      field('퇴근 시간', inp('endtime', m.endTime, 'type="time"')) +
      '</div>';
    h += '<div class="form-row">' +
      field('휴게시간 (분)', inp('break', m.breakMin, 'type="number" inputmode="numeric" min="0" max="600" step="10"')) +
      field('실 근무일수 (일)', inp('days', m.daysManual ? m.days : '', 'type="number" inputmode="numeric" min="0" max="366" step="1" placeholder="자동 계산"')) +
      '</div>';
    h += '<div id="cBreakHint" class="c-hint"></div>';
    h += '<div id="cDaysHint" class="c-hint"></div>';
    h += '</div>';

    h += '<div class="c-card"><div class="c-sec">💰 급여</div>';
    if (t === 'hourly') {
      h += field('시급 (원) *', inp('hourly', m.hourly, 'type="number" inputmode="numeric" min="0" step="10"'));
      h += '<label class="c-check"><input type="checkbox" name="c_hourlyinclude"' + (m.hourlyInclude ? ' checked' : '') + '>' +
        '<span>주휴수당·식대 포함<small>체크하면 기본시급 + 주휴수당으로 자동 분해하고 최저임금과 비교해요.</small></span></label>';
      h += field('지급일', inp('paydate', m.payDate, 'type="date"'));
    } else if (t === 'monthly') {
      h += field('월 급여 (원) *', inp('monthly', m.monthly, 'type="number" inputmode="numeric" min="0" step="10000"'));
      h += field('제수당 포함 여부', '<select class="input" name="c_allowance">' +
        '<option value="included"' + (m.allowanceMode === 'included' ? ' selected' : '') + '>포함 (제수당·식대 포함)</option>' +
        '<option value="separate"' + (m.allowanceMode === 'separate' ? ' selected' : '') + '>별도 (제수당 별도 지급)</option></select>');
      h += field('지급일', inp('paymonth', m.payMonthDay, 'placeholder="예: 매월 10일"'));
    } else {
      h += '<div class="seg" role="tablist" aria-label="보수 입력 방식" style="margin-top:0">' +
        '<button type="button" class="seg-btn' + (m.freeMode !== 'total' ? ' on' : '') + '" data-cact="freemode" data-mode="hourly">시급으로 계산</button>' +
        '<button type="button" class="seg-btn' + (m.freeMode === 'total' ? ' on' : '') + '" data-cact="freemode" data-mode="total">총액 직접 입력</button></div>';
      h += '<div id="cFreeHourlyWrap"' + (m.freeMode === 'total' ? ' hidden' : '') + '>' +
        field('시급 (원) *', inp('hourly', m.hourly, 'type="number" inputmode="numeric" min="0" step="10"')) +
        '<label class="c-check"><input type="checkbox" name="c_hourlyinclude"' + (m.hourlyInclude ? ' checked' : '') + '>' +
        '<span>주휴수당·식대 포함<small>계약서에 ‘주휴수당 및 식대 포함’으로 적혀요.</small></span></label></div>';
      h += '<div id="cFreeTotalWrap"' + (m.freeMode === 'total' ? '' : ' hidden') + '>' +
        field('총액 (원) *', inp('freetotal', m.freeTotal, 'type="number" inputmode="numeric" min="0" step="1000"')) + '</div>';
      h += field('지급일', inp('paydate', m.payDate, 'type="date"'));
    }
    h += '<div id="calcBox" class="calc-box"></div>';
    h += '</div>';

    h += '<div class="c-card"><div class="c-sec">✍️ 작성일</div>' +
      field('작성일 (서명일)', inp('signdate', m.signDate, 'type="date"')) + '</div>';

    h += '<div class="contract-actions">' +
      '<button type="button" class="btn primary grow" data-cact="print">🖨️ PDF 저장 / 인쇄 (A4 1장)</button>' +
      '<button type="button" class="btn soft" data-cact="save">💾 초안 저장</button></div>';
    h += '</form>';

    h += '<div class="doc-toolbar no-print"><span class="dt-title">📄 미리보기 · A4 1장</span>' +
      '<button type="button" class="btn primary sm" data-cact="print">🖨️ PDF 저장 / 인쇄</button></div>';
    h += '<div id="contractPreview" class="doc-frame"></div>';
    return h;
  }

  /* --- 동적 부분(자동값·힌트·요약·미리보기) 갱신 --- */
  function syncContract() {
    const m = contractModel;
    if (!m) return;
    let c = computeContract(m);
    if (!m.breakManual) {
      const autoBr = legalBreakMin(c.spanMin);
      if (m.breakMin !== autoBr) { m.breakMin = autoBr; c = computeContract(m); }
    }
    const brInp = document.getElementById('c_break');
    if (brInp && document.activeElement !== brInp) brInp.value = m.breakMin;
    const dayInp = document.getElementById('c_days');
    if (dayInp && !m.daysManual && document.activeElement !== dayInp) dayInp.value = c.days;
    const cw = document.getElementById('cCustomWrap');
    if (cw) cw.hidden = m.workDaysMode !== 'custom';
    const fh = document.getElementById('cFreeHourlyWrap');
    if (fh) fh.hidden = m.freeMode === 'total';
    const ft = document.getElementById('cFreeTotalWrap');
    if (ft) ft.hidden = m.freeMode !== 'total';
    const bh = document.getElementById('cBreakHint');
    if (bh) {
      const lb = legalBreakMin(c.spanMin);
      if (m.breakManual) bh.innerHTML = '직접 입력한 휴게시간이에요 (근무 ' + fmtHours(c.spanMin / 60) + '시간 기준 법정 휴게시간 ' + lb + '분). <button type="button" class="linkbtn" data-cact="break-auto">↺ 법정 기준으로</button>';
      else bh.innerHTML = '법정 휴게시간 자동 제안: 근무 4시간 이상 30분 · 8시간 이상 1시간 → <b>' + breakText(c.breakMin) + '</b>으로 넣었어요.';
    }
    const dh = document.getElementById('cDaysHint');
    if (dh) {
      if (m.workDaysMode === 'custom' && !dayTokens(m.workDaysCustom)) dh.innerHTML = '직접입력 근무요일을 <b>월,화,수</b> 또는 <b>월~금</b> 형식으로 적으면 실 근무일수를 자동 계산해요. (지금은 실 근무일수 칸에 직접 적어 주세요) <button type="button" class="linkbtn" data-cact="days-auto">↺ 자동</button>';
      else if (m.daysManual) dh.innerHTML = '직접 입력한 근무일수예요 (자동 계산값: <b>' + c.autoDays + '일</b>). <button type="button" class="linkbtn" data-cact="days-auto">↺ 자동값으로</button>';
      else dh.innerHTML = '근무기간·근무요일·공휴일 휴무 기준 자동 계산 → <b>' + c.autoDays + '일</b>. 직접 고치면 수동 값으로 바뀌어요.';
    }
    const cb = document.getElementById('calcBox');
    if (cb) cb.innerHTML = calcBoxHTML(m, c);
    const pv = document.getElementById('contractPreview');
    if (pv) pv.innerHTML = buildContractHTML(m, c);
  }

  function renderContracts() {
    const body = document.getElementById('contractBody');
    if (!body) return;
    updateOwnerButtons();
    if (!ownerUnlocked) {
      body.innerHTML = ownerLockHTML('contract');
      return;
    }
    if (!contractModel) resetContractModel();
    body.innerHTML = contractFormHTML(contractModel);
    syncContract();
  }

  function onContractField(t) {
    const f = C_FIELD_MAP[String(t.name || '').slice(2)];
    if (!f || !contractModel) return;
    const m = contractModel;
    if (t.type === 'checkbox') m[f] = !!t.checked;
    else if (NUMBER_FIELDS.indexOf(f) >= 0) m[f] = t.value === '' ? '' : Number(t.value);
    else m[f] = t.value;
    if (f === 'days') m.daysManual = t.value !== '';
    if (f === 'breakMin') m.breakManual = true;
    if (f === 'endDate' && t.value && !m.payDate) {
      m.payDate = t.value;
      const pd = document.getElementById('c_paydate');
      if (pd) pd.value = t.value;
    }
    syncContract();
  }

  function saveContractDraft() {
    if (!contractModel) return;
    if (!String(contractModel.name || '').trim()) { toast('성명을 먼저 적어 주세요'); return; }
    const id = contractLoadedId || uid();
    const data = cloneModel(contractModel);
    data.savedAt = nowISO();
    contractLoadedId = id;
    setMeta(CONTRACT_DRAFT_PREFIX + id, JSON.stringify(data));
    renderContracts();
    toast('초안을 저장했어요 · ' + draftTitle(data));
  }
  function loadContractDraft(id) {
    const key = CONTRACT_DRAFT_PREFIX + id;
    if (!Object.prototype.hasOwnProperty.call(state.meta, key)) { toast('초안을 찾을 수 없어요'); return; }
    try {
      contractModel = normalizeContractModel(JSON.parse(state.meta[key]));
      contractLoadedId = id;
      renderContracts();
      toast('초안을 불러왔어요 · ' + draftTitle(contractModel));
    } catch (e) { toast('초안을 불러오지 못했어요'); }
  }
  function deleteContractDraft(id) {
    const key = CONTRACT_DRAFT_PREFIX + id;
    if (!Object.prototype.hasOwnProperty.call(state.meta, key)) return;
    if (!confirm('저장한 계약서 초안을 삭제할까요?')) return;
    delete state.meta[key];
    persist(T.meta, 'delete', key);
    if (contractLoadedId === id) contractLoadedId = null;
    renderContracts();
    toast('초안을 삭제했어요');
  }
  function contractPrintError(m) {
    if (!String(m.name || '').trim()) return '성명(을)을 먼저 적어 주세요.';
    if (!m.startDate) return '계약 시작일을 정해 주세요.';
    if (m.type !== 'monthly' && !m.endDate) return '계약 종료일을 정해 주세요.';
    const c = computeContract(m);
    if (m.type === 'hourly' && !(c.hourly > 0)) return '시급을 적어 주세요.';
    if (m.type === 'monthly' && !(c.monthly > 0)) return '월 급여를 적어 주세요.';
    if (m.type === 'freelance' && c.freeMode !== 'total' && !(c.hourly > 0)) return '시급을 적어 주세요.';
    if (m.type === 'freelance' && c.freeMode === 'total' && !(c.gross > 0)) return '총액을 적어 주세요.';
    if (!(c.days > 0) && !(c.totalHours > 0)) return '근무시간·근무일수를 확인해 주세요.';
    return '';
  }
  function printContract() {
    const m = contractModel;
    if (!m) return;
    const err = contractPrintError(m);
    if (err) { toast(err); return; }
    syncContract();
    const t = CONTRACT_TYPES[m.type] || CONTRACT_TYPES.hourly;
    const ym = String(m.startDate || m.signDate || todayStr()).slice(0, 7);
    const prevTitle = document.title;
    document.title = '커피사피엔스_가산점_' + t.file + '_' + String(m.name || '').trim() + '_' + ym;
    let done = false;
    const restore = function () {
      if (done) return;
      done = true;
      document.title = prevTitle;
      window.removeEventListener('afterprint', restore);
    };
    window.addEventListener('afterprint', restore);
    try { window.print(); } finally { setTimeout(restore, 800); }
  }

  /* ================= 대표자 2차 잠금 ================= */
  function updateOwnerButtons() {
    const label = ownerUnlocked ? '🔓 대표자 잠금 해제' : '🔒 대표자 잠금';
    const title = ownerUnlocked ? '눌러서 대표자 업무·매장 정보·아이디·비번·계약서를 다시 잠그기' : '대표자 업무·매장 정보·아이디·비번·계약서는 대표자 비밀번호가 필요해요';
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
    const val = inp ? inp.value.trim() : '';
    if (!val) { if (err) err.textContent = '대표자 비밀번호를 입력해 주세요.'; return; }
    let ok = false;
    try { ok = (await hashPin(val)) === OWNER_HASH; } catch (e) { ok = false; }
    if (ok) {
      ownerUnlocked = true;
      if (inp) inp.value = '';
      toast('대표자 잠금 해제');
      if (ctx === 'tasks') taskScope = 'owner';
      if (ctx === 'contract' && !contractModel) resetContractModel();
      renderAll();
      updateOwnerButtons();
      return;
    }
    if (err) err.textContent = '대표자 비밀번호가 달라요. 다시 입력해 주세요.';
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
      toast('대표자 잠금');
      return;
    }
    /* 잠금 상태에서 누르면 대표자 비밀번호 입력란으로 안내 */
    if (activeTab === 'tasks' && taskScope !== 'owner') {
      taskScope = 'owner';
      renderTasks();
    } else if (activeTab === 'info') {
      renderInfo();
    } else if (activeTab === 'creds') {
      renderCreds();
    } else if (activeTab === 'contract') {
      renderContracts();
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
    renderContracts();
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
            '<h4>폰 알림 (새 항목 푸시)</h4>' +
            '<p class="set-state" id="setPushState"></p>' +
            '<div class="btn-row">' +
              '<button type="button" class="btn primary" id="pushToggleBtn">알림 켜기</button>' +
              '<button type="button" class="btn ghost" id="pushGuideBtn">켜는 방법</button>' +
            '</div>' +
            '<p class="hint">사야 할 물품·매장 업무·매장 정보·아이디·비번에 <b>새 항목이 추가될 때</b> 이 폰으로 알림이 와요. 아이디·비밀번호 값은 알림에 나오지 않아요(사이트 이름만). 아이폰은 홈 화면에 추가한 앱에서만 켤 수 있어요.</p>' +
          '</div>' +
          '<div class="set-block">' +
            '<h4>안내</h4>' +
            '<p class="hint">· 앱을 열면 바로 들어가요. 대표자 전용 탭(🏪 매장 정보, 🔑 아이디·비번, 🔒 대표자 업무, 📄 계약서)은 대표자 비밀번호로 잠겨 있고, 새로고침하거나 🔒 대표자 잠금을 누르면 다시 잠겨요.<br>· 데이터는 Supabase에 그대로 저장되니 아주 민감한 정보는 적지 않는 편이 안전해요.<br>· Supabase를 연결하지 않아도 이 기기의 브라우저에 자동 저장돼요.</p>' +
          '</div>' +
          '<div class="sheet-actions"><button type="button" class="btn primary grow" data-sheet-close>닫기</button></div>' +
        '</div>' +
      '</div>';
    w.classList.add('open');
    document.body.classList.add('sheet-open');
    bindSheetCommon();
    updateSettingsSyncState();
    updatePushUI();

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

    document.getElementById('pushToggleBtn').addEventListener('click', togglePush);
    document.getElementById('pushGuideBtn').addEventListener('click', openPushGuide);
  }

  /* ================= 폰 알림 (Web Push) ================= */
  function pushVapidKey() {
    const c = window.CAFE_OPS_CONFIG || {};
    return String(c.vapidPublicKey || '').trim();
  }
  function isIOSDevice() {
    const ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  }
  function isStandaloneApp() {
    try {
      if (window.navigator.standalone === true) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia && window.matchMedia('(display-mode: fullscreen)').matches) return true;
    } catch (e) {}
    return false;
  }
  function pushSupported() {
    return ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
  }
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushStateText() {
    if (!pushSupported()) return '이 브라우저는 폰 알림(Web Push)을 지원하지 않아요.';
    if (isIOSDevice() && !isStandaloneApp()) return '아이폰은 홈 화면에 추가한 관리수첩 앱에서만 알림을 켤 수 있어요.';
    if (push.on) return '🟢 알림 켜짐 — 새 항목이 추가되면 이 폰으로 푸시가 와요.';
    if (Notification.permission === 'denied') return '🔴 알림이 차단돼 있어요. 폰 설정(또는 브라우저 설정)에서 알림을 허용해 주세요.';
    return '⚪ 알림 꺼짐 — 켜면 새 항목이 추가될 때 바로 알려 드려요.';
  }
  function updatePushUI() {
    push.supported = pushSupported();
    const btn = document.getElementById('btnPush');
    if (btn) {
      btn.textContent = push.on ? '🔔' : '🔕';
      btn.classList.toggle('push-on', !!push.on);
      btn.setAttribute('aria-pressed', push.on ? 'true' : 'false');
      btn.setAttribute('aria-label', push.on ? '폰 알림 켜짐 — 눌러서 끄기' : '폰 알림 켜기');
      btn.title = push.on ? '폰 알림 켜짐' : '폰 알림 꺼짐';
    }
    const st = document.getElementById('setPushState');
    if (st) st.textContent = pushStateText();
    const b = document.getElementById('pushToggleBtn');
    if (b) {
      b.textContent = push.on ? '알림 끄기' : '알림 켜기';
      b.classList.toggle('ghost', !!push.on);
      b.classList.toggle('primary', !push.on);
      b.disabled = !!push.busy;
    }
  }
  async function getSwReg() {
    if (!('serviceWorker' in navigator)) return null;
    try {
      let reg = await navigator.serviceWorker.getRegistration('./');
      if (!reg) reg = await navigator.serviceWorker.register('./sw.js');
      if (!reg.active) { try { await navigator.serviceWorker.ready; } catch (e) {} }
      return reg;
    } catch (e) { return null; }
  }
  async function upsertPushSub(sub) {
    if (!sb.cfg) return;
    const j = sub.toJSON();
    await rest('cafe_ops_push_subs', {
      method: 'POST',
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({
        endpoint: j.endpoint,
        p256dh: (j.keys && j.keys.p256dh) || '',
        auth: (j.keys && j.keys.auth) || '',
        user_agent: String(navigator.userAgent || '').slice(0, 400),
        updated_at: nowISO()
      })
    });
  }
  async function deletePushSub(endpoint) {
    if (!sb.cfg) return;
    await rest('cafe_ops_push_subs?endpoint=eq.' + encodeURIComponent(endpoint), { method: 'DELETE' });
  }
  async function syncExistingPushSub() {
    push.supported = pushSupported();
    push.on = false;
    if (!push.supported || !pushVapidKey()) { updatePushUI(); return; }
    try {
      const reg = push.reg || await getSwReg();
      push.reg = reg;
      if (reg && reg.pushManager) {
        const sub = await reg.pushManager.getSubscription();
        if (sub) {
          push.sub = sub; push.on = true;
          try { localStorage.setItem(LS_PUSH_ON, '1'); } catch (e) {}
          /* 기기 구독 정보 최신화 — 서버 행이 지워졌으면 되살린다 */
          if (sb.cfg) { try { await upsertPushSub(sub); } catch (e) {} }
        }
      }
    } catch (e) {}
    updatePushUI();
  }
  async function enablePush() {
    if (push.busy) return;
    if (!pushVapidKey()) { toast('알림 설정이 아직 준비되지 않았어요'); return; }
    if (!pushSupported() || (isIOSDevice() && !isStandaloneApp())) {
      if (isIOSDevice() && !isStandaloneApp()) openPushGuide();
      else toast('이 브라우저는 폰 알림(Web Push)을 지원하지 않아요');
      return;
    }
    if (!sb.cfg) { toast('Supabase 연결을 확인해 주세요'); return; }
    push.busy = true; updatePushUI();
    try {
      let perm = Notification.permission;
      if (perm !== 'granted') perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        toast(perm === 'denied' ? '알림 권한이 차단돼 있어요. 폰 설정에서 알림을 허용해 주세요.' : '알림을 허용해야 푸시를 받을 수 있어요');
        return;
      }
      const reg = push.reg || await getSwReg();
      if (!reg || !reg.pushManager) { toast('알림 준비를 하지 못했어요. 잠시 뒤 다시 시도해 주세요'); return; }
      push.reg = reg;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(pushVapidKey()) });
      }
      push.sub = sub; push.on = true;
      try { localStorage.setItem(LS_PUSH_ON, '1'); } catch (e) {}
      try {
        await upsertPushSub(sub);
        toast('알림을 켰어요! 새 항목이 추가되면 이 폰으로 알려 드려요');
      } catch (e) {
        toast('알림은 켰지만 서버 저장에 실패했어요. 잠시 뒤 다시 시도해 주세요');
      }
    } catch (e) {
      push.on = false;
      toast('알림을 켜지 못했어요: ' + String((e && e.message) || e).slice(0, 80));
    } finally {
      push.busy = false; updatePushUI();
    }
  }
  async function disablePush() {
    if (push.busy) return;
    push.busy = true; updatePushUI();
    try {
      const reg = push.reg || await getSwReg();
      let sub = push.sub || (reg && reg.pushManager ? await reg.pushManager.getSubscription() : null);
      if (sub) {
        try { await deletePushSub(sub.endpoint); } catch (e) {}
        try { await sub.unsubscribe(); } catch (e) {}
      }
      push.sub = null; push.on = false;
      try { localStorage.removeItem(LS_PUSH_ON); } catch (e) {}
      toast('알림을 껐어요');
    } catch (e) {
      toast('알림을 끄지 못했어요');
    } finally {
      push.busy = false; updatePushUI();
    }
  }
  function togglePush() {
    if (push.on) disablePush(); else enablePush();
  }
  function openPushGuide() {
    const w = sheetWrap();
    w.innerHTML =
      '<div class="sheet-backdrop" data-sheet-close></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="폰 알림 켜는 방법">' +
        '<div class="sheet-grip" aria-hidden="true"></div>' +
        '<div class="sheet-head"><h3>폰 알림 켜는 방법</h3>' +
          '<button type="button" class="icon-btn sm" data-sheet-close aria-label="닫기">✕</button></div>' +
        '<div class="sheet-body">' +
          '<p class="push-guide-lead">아이폰은 <b>홈 화면에 추가한 관리수첩 앱</b>에서만 알림을 켤 수 있어요.</p>' +
          '<ol class="push-steps">' +
            '<li>Safari 아래 <b>공유(□↑)</b> 버튼을 누릅니다.</li>' +
            '<li><b>홈 화면에 추가</b>를 고르고 <b>추가</b>를 누릅니다.</li>' +
            '<li>홈 화면의 <b>관리수첩</b> 앱을 열고 <b>🔔</b> 버튼 → <b>허용</b>을 누릅니다.</li>' +
          '</ol>' +
          '<p class="hint">안드로이드 크롬은 이 브라우저에서 바로 🔔를 눌러도 되고, <b>⋮ → 설치 및 바로가기 만들기 → 설치</b>로 앱처럼 깔아도 됩니다.</p>' +
          '<div class="sheet-actions"><button type="button" class="btn primary grow" data-sheet-close>알겠어요</button></div>' +
        '</div>' +
      '</div>';
    w.classList.add('open');
    document.body.classList.add('sheet-open');
    bindSheetCommon();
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
    if (tab === 'info') renderInfo();
    if (tab === 'creds') renderCreds();
    if (tab === 'contract') renderContracts();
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
    const btnPush = document.getElementById('btnPush');
    if (btnPush) btnPush.addEventListener('click', togglePush);

    /* 쇼핑 */
    document.getElementById('panel-shopping').addEventListener('click', function (e) {
      if (e.target.closest('a[href]')) return;  /* 품목 링크 탭은 링크만 열고 수정 시트는 열지 않는다 */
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

    /* 매장 정보 (대표자 잠금 해제 상태에서만 동작) */
    document.getElementById('panel-info').addEventListener('click', function (e) {
      const el = e.target.closest('[data-act]');
      if (!el || !ownerUnlocked) return;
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

    /* 계약서 탭 (대표자 잠금 해제 상태에서만 동작) */
    document.getElementById('panel-contract').addEventListener('click', function (e) {
      const el = e.target.closest('[data-cact]');
      if (!el || !ownerUnlocked) return;
      const act = el.dataset.cact;
      if (act === 'type') { contractModel.type = el.dataset.type; renderContracts(); return; }
      if (act === 'preset') { contractModel = normalizeContractModel(cloneModel(YEJIN_PRESET)); contractLoadedId = null; renderContracts(); toast('최예진 님 예시를 불러왔어요'); return; }
      if (act === 'new') { contractModel = blankContractModel(); contractLoadedId = null; renderContracts(); toast('새 계약서를 시작해요'); return; }
      if (act === 'load') { loadContractDraft(el.dataset.id); return; }
      if (act === 'del-draft') { deleteContractDraft(el.dataset.id); return; }
      if (act === 'save') { saveContractDraft(); return; }
      if (act === 'print') { printContract(); return; }
      if (act === 'days-auto') { contractModel.daysManual = false; contractModel.days = ''; syncContract(); return; }
      if (act === 'break-auto') { contractModel.breakManual = false; syncContract(); return; }
      if (act === 'freemode') { contractModel.freeMode = el.dataset.mode === 'total' ? 'total' : 'hourly'; renderContracts(); return; }
    });
    ['input', 'change'].forEach(function (evName) {
      document.getElementById('panel-contract').addEventListener(evName, function (e) {
        const t = e.target;
        if (!t || !t.name || String(t.name).indexOf('c_') !== 0) return;
        if (!ownerUnlocked) return;
        onContractField(t);
      });
    });
    document.getElementById('panel-contract').addEventListener('focusout', function (e) {
      const t = e.target;
      if (t && t.name && String(t.name).indexOf('c_') === 0) setTimeout(syncContract, 0);
    });

    /* 대표자 2차 잠금: 업무·매장 정보·아이디 비번·계약서 영역의 비밀번호 폼과 '대표자 잠금' 버튼 */
    ['taskBody', 'infoBody', 'credBody', 'contractBody'].forEach(function (id) {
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
    try {
      navigator.serviceWorker.register('./sw.js').then(function (reg) {
        push.reg = reg;
        try { reg.update(); } catch (e) {}
      }).catch(function () {});
    } catch (e) {}
  }

  /* 푸시 알림을 누르면 열 탭(?tab=shopping|tasks|info|creds|contract) */
  function applyTabFromQuery() {
    try {
      const t = new URLSearchParams(location.search).get('tab');
      if (t && ['shopping', 'tasks', 'info', 'creds', 'contract'].indexOf(t) >= 0) switchTab(t);
    } catch (e) {}
  }

  /* ================= 시작 ================= */
  async function init() {
    const loaded = loadLocalState();
    if (!loaded) {
      state = await buildSeedState();
      saveLocal();
    }
    migrateInfo();

    ownerUnlocked = false;
    taskScope = 'staff';
    resetContractModel();
    renderAll();
    updateOwnerButtons();
    bindEvents();

    if (getSbConfig().url) startSync();
    else { setSyncUI(); updateSettingsSyncState(); }
    registerSW();
    applyTabFromQuery();
    updatePushUI();
    syncExistingPushSub();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
