/* 커피사피엔스 가산 한라원앤원점 — 회의실 배달 주문 (cafe-order) 공용 모듈
 *  - 메뉴/주문 데이터 모델, 로컬(localStorage) 데모 모드, Supabase REST + Realtime 클라이언트
 *  - index.html(손님 주문) · admin.html(매장 접수) 에서 함께 사용
 */
(function () {
  'use strict';

  /* ================= 상수 ================= */
  const LS_ORDERS = 'cafeorder_orders_v1';
  const LS_MENU = 'cafeorder_menu_v1';
  const LS_MY_ORDER = 'cafeorder_my_order_v1';
  const LS_CART = 'cafeorder_cart_v1';
  const LS_SB_URL = 'cafeorder_sb_url';
  const LS_SB_KEY = 'cafeorder_sb_key';

  const MIN_ORDER = 12000;
  const SHOT_PRICE = 500;
  const ADMIN_PIN = '0328';

  const STORE = {
    name: '커피사피엔스 가산 한라원앤원점',
    shortName: '커피사피엔스 가산 한라원앤원점',
    address: '서울특별시 금천구 가산디지털2로 101 한라원앤원타워 1층 119호',
    deliveryRule: '한라원앤원타워 · KM타워 · 에이스 가산타워 등 바로 옆 건물까지 · 12,000원 이상 주문 시 회의실·사무실 안까지 직접 배달'
  };

  const BUILDINGS = ['한라원앤원타워', 'KM타워', '에이스 가산타워'];
  const OTHER_BUILDING = '__other';

  const BANK = {
    bank: '카카오뱅크',
    number: '3333-39-3155284',
    holder: '권도진(커피사피엔스 가산 한라원앤원점)'
  };

  /* 손님 화면 진행 단계: 접수 대기 → 접수 확인 → 제조 중 → 배달 출발 → 배달 완료 */
  const STATUSES = [
    { id: 'pending', label: '접수 대기', icon: '🧾', desc: '주문이 매장으로 전달됐어요. 곧 확인할게요.' },
    { id: 'accepted', label: '접수 확인', icon: '✅', desc: '주문을 확인했어요. 곧 제조를 시작합니다.' },
    { id: 'making', label: '제조 중', icon: '☕', desc: '음료를 정성껏 만들고 있어요.' },
    { id: 'delivering', label: '배달 출발', icon: '🛵', desc: '회의실·사무실로 출발했어요. 곧 도착합니다.' },
    { id: 'done', label: '배달 완료', icon: '🎉', desc: '회의실·사무실 안까지 배달을 마쳤어요. 맛있게 드세요!' }
  ];

  /* 매장 접수 화면의 상태 변경 버튼: 접수 확인 → 제조 중 → 배달 출발 → 완료 */
  const ADMIN_STEPS = [
    { id: 'accepted', label: '접수 확인', short: '접수 확인' },
    { id: 'making', label: '제조 중', short: '제조 중' },
    { id: 'delivering', label: '배달 출발', short: '배달 출발' },
    { id: 'done', label: '배달 완료', short: '완료' }
  ];

  const PAYMENT_LABELS = {
    card_on_delivery: '현장 카드결제',
    transfer: '계좌이체'
  };

  /* 실제 메뉴 조사 기준(2026-12-21, 다이닝코드·패스오더 공개 메뉴):
   *  - 아메리카노 2,000원 (A원두: 부드러운 산미 / B원두: 고소한)
   *  - 카페라떼 3,300원
   *  - 가산 지점 공개 메뉴의 1L 대용량: 킹아메리카노 3,800원(4샷, Only Iced) / 1L 카페라떼 5,300원
   * 매장 접수 화면(admin.html)의 [메뉴·가격 관리]에서 언제든 수정·추가할 수 있습니다.
   */
  const DEFAULT_MENU = [
    {
      id: 'americano', category: '커피', name: '아메리카노', description: 'A원두 : 부드러운 산미 / B원두 : 고소한 — 원두를 골라 담으세요',
      price: 2000, hot: true, ice: true, large_price: 3800, large_label: '1L 대용량 (4샷)',
      bean_choice: true, sold_out: false, sort: 1
    },
    {
      id: 'cafe-latte', category: '커피', name: '카페라떼', description: '부드러운 우유와 에스프레소의 클래식 라떼',
      price: 3300, hot: true, ice: true, large_price: 5300, large_label: '1L 대용량',
      bean_choice: false, sold_out: false, sort: 2
    }
  ];

  /* ================= 작은 도구들 ================= */
  function lsGet(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw === null || raw === undefined) return fallback;
      return JSON.parse(raw);
    } catch (e) { return fallback; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }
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
  function pad2(n) { return String(n).padStart(2, '0'); }
  function won(n) { return Number(n || 0).toLocaleString('ko-KR') + '원'; }
  function ymdLocal(d) {
    d = d ? new Date(d) : new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function mmddLocal(d) {
    d = d ? new Date(d) : new Date();
    return pad2(d.getMonth() + 1) + pad2(d.getDate());
  }
  function hm(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function timeAgo(iso) {
    if (!iso) return '';
    const t = new Date(iso).getTime();
    if (isNaN(t)) return '';
    const diff = Math.max(0, Date.now() - t);
    const min = Math.floor(diff / 60000);
    if (min < 1) return '방금 전';
    if (min < 60) return min + '분 전';
    const hr = Math.floor(min / 60);
    if (hr < 24) return hr + '시간 전';
    return hm(iso) + ' (' + pad2(new Date(t).getMonth() + 1) + '/' + pad2(new Date(t).getDate()) + ')';
  }
  function statusInfo(id) {
    return STATUSES.find(function (s) { return s.id === id; }) || STATUSES[0];
  }
  function statusIndex(id) {
    const i = STATUSES.findIndex(function (s) { return s.id === id; });
    return i < 0 ? 0 : i;
  }
  function paymentLabel(m) { return PAYMENT_LABELS[m] || '현장 카드결제'; }

  async function copyText(text) {
    text = String(text == null ? '' : text);
    if (!text.trim()) return false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* fallback */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed'; ta.style.left = '-9999px'; ta.style.top = '0';
      document.body.appendChild(ta);
      ta.focus(); ta.select(); ta.setSelectionRange(0, text.length);
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }

  /* ================= Supabase 설정 · REST ================= */
  function getSbConfig() {
    const c = window.CAFE_ORDER_CONFIG || {};
    return {
      url: String(localStorage.getItem(LS_SB_URL) || c.supabaseUrl || '').trim().replace(/\/+$/, ''),
      key: String(localStorage.getItem(LS_SB_KEY) || c.supabaseAnonKey || '').trim()
    };
  }
  function hasSupabase() {
    const c = getSbConfig();
    return !!(c.url && c.key);
  }
  function saveSbConfig(url, key) {
    try {
      if (url) localStorage.setItem(LS_SB_URL, String(url).trim()); else localStorage.removeItem(LS_SB_URL);
      if (key) localStorage.setItem(LS_SB_KEY, String(key).trim()); else localStorage.removeItem(LS_SB_KEY);
    } catch (e) {}
  }
  async function sbRest(baseUrl, key, path, opts) {
    opts = opts || {};
    const res = await fetch(String(baseUrl).replace(/\/+$/, '') + '/rest/v1/' + path, {
      method: opts.method || 'GET',
      headers: Object.assign({
        apikey: key,
        Authorization: 'Bearer ' + key,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      }, opts.headers || {}),
      body: opts.body,
      cache: 'no-store'
    });
    const txt = await res.text();
    if (!res.ok) {
      throw new Error('HTTP ' + res.status + (txt ? ' · ' + txt.replace(/\s+/g, ' ').slice(0, 180) : ''));
    }
    if (!txt) return null;
    try { return JSON.parse(txt); } catch (e) { return null; }
  }
  function rest(path, opts) {
    const c = getSbConfig();
    return sbRest(c.url, c.key, path, opts);
  }

  /* ================= 메뉴 ================= */
  function normalizeMenuRow(row) {
    row = row || {};
    return {
      id: String(row.id || uid()),
      category: String(row.category == null ? '커피' : row.category),
      name: String(row.name || ''),
      description: String(row.description || ''),
      price: Math.max(0, Number(row.price) || 0),
      hot: row.hot !== false && row.hot !== 'false',
      ice: row.ice !== false && row.ice !== 'false',
      large_price: Math.max(0, Number(row.large_price) || 0),
      large_label: String(row.large_label == null || row.large_label === '' ? '1L 대용량' : row.large_label),
      bean_choice: !!(row.bean_choice === true || row.bean_choice === 'true'),
      sold_out: !!(row.sold_out === true || row.sold_out === 'true'),
      sort: Number(row.sort) || 0,
      created_at: row.created_at || undefined,
      updated_at: row.updated_at || undefined
    };
  }
  function defaultMenu() {
    return DEFAULT_MENU.map(function (x) { return normalizeMenuRow(Object.assign({}, x)); });
  }
  function menuRowForDb(item) {
    const m = normalizeMenuRow(item);
    return {
      id: m.id, category: m.category, name: m.name, description: m.description,
      price: m.price, hot: m.hot, ice: m.ice, large_price: m.large_price, large_label: m.large_label,
      bean_choice: m.bean_choice, sold_out: m.sold_out, sort: m.sort
    };
  }
  function localMenu() {
    const saved = lsGet(LS_MENU, null);
    if (Array.isArray(saved) && saved.length) return saved.map(normalizeMenuRow).sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    return defaultMenu();
  }

  async function loadMenu() {
    const c = getSbConfig();
    if (c.url && c.key) {
      try {
        let rows = await sbRest(c.url, c.key, 'cafe_order_menu?select=*&order=sort.asc,id.asc');
        if (!Array.isArray(rows) || !rows.length) {
          const seed = defaultMenu().map(function (m, i) { m.sort = i + 1; return m; });
          await sbRest(c.url, c.key, 'cafe_order_menu', {
            method: 'POST',
            headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
            body: JSON.stringify(seed.map(menuRowForDb))
          });
          rows = seed;
        }
        const menu = rows.map(normalizeMenuRow).sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
        lsSet(LS_MENU, menu);
        return { menu: menu, source: 'supabase' };
      } catch (e) {
        console.warn('[cafe-order] Supabase 메뉴 불러오기 실패 — 로컬 메뉴로 대체합니다.', e);
      }
    }
    return { menu: localMenu(), source: 'local' };
  }

  async function saveMenuItem(item) {
    const row = menuRowForDb(item);
    const c = getSbConfig();
    if (c.url && c.key) {
      const res = await sbRest(c.url, c.key, 'cafe_order_menu', {
        method: 'POST',
        headers: { Prefer: 'resolution=merge-duplicates,return=representation' },
        body: JSON.stringify(row)
      });
      const saved = normalizeMenuRow(Array.isArray(res) && res[0] ? res[0] : row);
      const cur = localMenu().filter(function (x) { return x.id !== saved.id; });
      cur.push(saved);
      lsSet(LS_MENU, cur);
      return { item: saved, source: 'supabase' };
    }
    const cur = localMenu();
    const idx = cur.findIndex(function (x) { return x.id === row.id; });
    const saved = normalizeMenuRow(row);
    if (idx >= 0) cur[idx] = saved; else cur.push(saved);
    cur.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    lsSet(LS_MENU, cur);
    return { item: saved, source: 'local' };
  }

  async function deleteMenuItem(id) {
    const c = getSbConfig();
    if (c.url && c.key) {
      await sbRest(c.url, c.key, 'cafe_order_menu?id=eq.' + encodeURIComponent(id), { method: 'DELETE' });
    }
    const cur = localMenu().filter(function (x) { return x.id !== id; });
    lsSet(LS_MENU, cur);
    return true;
  }

  /* ================= 주문 ================= */
  function normalizeOrder(o) {
    o = o || {};
    let items = o.items;
    if (typeof items === 'string') { try { items = JSON.parse(items); } catch (e) { items = []; } }
    let log = o.status_log;
    if (typeof log === 'string') { try { log = JSON.parse(log); } catch (e) { log = []; } }
    return {
      id: String(o.id || ''),
      order_no: String(o.order_no || ''),
      status: statusInfo(o.status).id,
      items: Array.isArray(items) ? items : [],
      total: Number(o.total) || 0,
      building: String(o.building || ''),
      floor: String(o.floor || ''),
      room: String(o.room || ''),
      customer_name: String(o.customer_name || ''),
      phone: String(o.phone || ''),
      request: String(o.request || ''),
      payment_method: o.payment_method === 'transfer' ? 'transfer' : 'card_on_delivery',
      status_log: Array.isArray(log) ? log : [],
      created_at: o.created_at || nowISO(),
      updated_at: o.updated_at || o.created_at || nowISO()
    };
  }
  function localOrders() {
    const list = lsGet(LS_ORDERS, []);
    if (!Array.isArray(list)) return [];
    return list.map(normalizeOrder).sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
  }
  function saveLocalOrders(list) {
    lsSet(LS_ORDERS, list.map(normalizeOrder));
  }
  function nextOrderNo(mmdd, existingNos) {
    let max = 0;
    const re = new RegExp('^' + mmdd + '-(\\d+)$');
    (existingNos || []).forEach(function (no) {
      const m = String(no || '').match(re);
      if (m) max = Math.max(max, Number(m[1]) || 0);
    });
    const n = String(max + 1);
    return mmdd + '-' + (n.length < 2 ? '0' + n : n);
  }

  async function fetchOrders() {
    const c = getSbConfig();
    if (c.url && c.key) {
      const rows = await sbRest(c.url, c.key, 'cafe_orders?select=*&order=created_at.desc&limit=300');
      return { orders: (rows || []).map(normalizeOrder), source: 'supabase' };
    }
    return { orders: localOrders(), source: 'local' };
  }

  async function getOrder(id) {
    if (!id) return null;
    const c = getSbConfig();
    if (c.url && c.key) {
      let rows;
      try {
        rows = await sbRest(c.url, c.key, 'cafe_orders?id=eq.' + encodeURIComponent(id) + '&select=*&limit=1');
      } catch (e) {
        // 네트워크 오류 시 이 기기에 캐시된 주문이 있으면 보여 준다
        const cached = localOrders().find(function (o) { return o.id === id; });
        if (cached) return cached;
        throw e;
      }
      return Array.isArray(rows) && rows[0] ? normalizeOrder(rows[0]) : null;
    }
    return localOrders().find(function (o) { return o.id === id; }) || null;
  }

  function cacheOrder(order) {
    try {
      const list = lsGet(LS_ORDERS, []);
      const arr = Array.isArray(list) ? list.map(normalizeOrder) : [];
      const idx = arr.findIndex(function (o) { return o.id === order.id; });
      const row = normalizeOrder(order);
      if (idx >= 0) arr[idx] = row; else arr.unshift(row);
      arr.sort(function (a, b) { return new Date(b.created_at) - new Date(a.created_at); });
      lsSet(LS_ORDERS, arr.slice(0, 300));
    } catch (e) {}
  }

  async function createOrder(draft) {
    const created = nowISO();
    const id = uid();
    const mmdd = mmddLocal();
    const c = getSbConfig();
    if (c.url && c.key) {
      let nos = [];
      try {
        const rows = await sbRest(c.url, c.key, 'cafe_orders?select=order_no&order_no=like.' + mmdd + '-*&limit=1000');
        nos = (rows || []).map(function (r) { return r.order_no; });
      } catch (e) { /* 번호 조회만 실패하면 01부터 시작 */ }
      const row = Object.assign({}, draft, {
        id: id,
        order_no: nextOrderNo(mmdd, nos),
        status: 'pending',
        status_log: [{ status: 'pending', at: created }],
        created_at: created,
        updated_at: created
      });
      const res = await sbRest(c.url, c.key, 'cafe_orders', {
        method: 'POST',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(row)
      });
      const saved = normalizeOrder(Array.isArray(res) && res[0] ? res[0] : row);
      cacheOrder(saved);
      return { order: saved, source: 'supabase' };
    }
    const list = localOrders();
    const row = normalizeOrder(Object.assign({}, draft, {
      id: id,
      order_no: nextOrderNo(mmdd, list.map(function (o) { return o.order_no; })),
      status: 'pending',
      status_log: [{ status: 'pending', at: created }],
      created_at: created,
      updated_at: created
    }));
    list.unshift(row);
    saveLocalOrders(list);
    return { order: row, source: 'local' };
  }

  async function updateOrderStatus(order, nextStatus) {
    const cur = normalizeOrder(order);
    const normNext = statusInfo(nextStatus).id;
    const curIdx = statusIndex(cur.status);
    const nextIdx = statusIndex(normNext);
    if (nextIdx <= curIdx) return { order: cur, changed: false };
    const at = nowISO();
    const log = cur.status_log.slice();
    log.push({ status: normNext, at: at });
    const patch = { status: normNext, status_log: log, updated_at: at };
    const c = getSbConfig();
    if (c.url && c.key) {
      const res = await sbRest(c.url, c.key, 'cafe_orders?id=eq.' + encodeURIComponent(cur.id), {
        method: 'PATCH',
        headers: { Prefer: 'return=representation' },
        body: JSON.stringify(patch)
      });
      const saved = normalizeOrder(Array.isArray(res) && res[0] ? res[0] : Object.assign({}, cur, patch));
      cacheOrder(saved);
      return { order: saved, changed: true };
    }
    const list = localOrders();
    const idx = list.findIndex(function (o) { return o.id === cur.id; });
    const merged = normalizeOrder(Object.assign({}, cur, patch));
    if (idx >= 0) list[idx] = merged; else list.unshift(merged);
    saveLocalOrders(list);
    return { order: merged, changed: true };
  }

  /* ================= Realtime (Supabase) ================= */
  function connectOrdersRealtime(onEvent, onState) {
    const c = getSbConfig();
    if (!c.url || !c.key || typeof WebSocket === 'undefined') return { stop: function () {} };
    let stopped = false, ws = null, hb = null, retry = null, ref = 1;

    function notify(state) { try { if (onState) onState(state); } catch (e) {} }
    function schedule() {
      if (retry) clearTimeout(retry);
      retry = setTimeout(function () { retry = null; open(); }, 8000);
    }
    function sendJoin(w) {
      const r = String(ref++);
      w.send(JSON.stringify({
        topic: 'realtime:cafe_order',
        event: 'phx_join',
        payload: {
          config: {
            broadcast: { ack: false, self: false },
            presence: { key: '' },
            postgres_changes: [{ event: '*', schema: 'public', table: 'cafe_orders' }]
          },
          access_token: c.key
        },
        ref: r, join_ref: r
      }));
    }
    function open() {
      if (stopped) return;
      try {
        const base = c.url.replace(/^http/i, 'ws').replace(/\/+$/, '');
        ws = new WebSocket(base + '/realtime/v1/websocket?apikey=' + encodeURIComponent(c.key) + '&vsn=1.0.0');
      } catch (e) { schedule(); return; }
      ws.onopen = function () {
        if (stopped) { try { ws.close(); } catch (e) {} return; }
        sendJoin(ws);
        if (hb) clearInterval(hb);
        hb = setInterval(function () {
          if (ws && ws.readyState === 1) {
            ws.send(JSON.stringify({ topic: 'phoenix', event: 'heartbeat', payload: {}, ref: String(ref++) }));
          }
        }, 25000);
      };
      ws.onmessage = function (ev) {
        if (stopped) return;
        let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
        if (m.event === 'phx_reply') {
          const st = m.payload && m.payload.status;
          if (st === 'ok') { notify('joined'); try { onEvent(m); } catch (e) {} }
          else notify('error');
        } else if (m.event === 'postgres_changes') {
          try { onEvent(m); } catch (e) {}
        } else if (m.event === 'system') {
          if (m.payload && m.payload.status && m.payload.status !== 'ok') notify('error');
        } else if (m.event === 'phx_error') {
          notify('closed');
          try { onEvent(m); } catch (e) {}
        }
      };
      ws.onclose = function () {
        if (hb) { clearInterval(hb); hb = null; }
        ws = null;
        notify('closed');
        if (!stopped) schedule();
      };
      ws.onerror = function () { /* onclose 로 이어짐 */ };
    }
    open();
    return {
      stop: function () {
        stopped = true;
        if (hb) { clearInterval(hb); hb = null; }
        if (retry) { clearTimeout(retry); retry = null; }
        if (ws) { try { ws.onclose = null; ws.close(); } catch (e) {} ws = null; }
      }
    };
  }

  /* 주문 목록 감시(실시간 + 자동 새로고침 + 로컬 storage 이벤트)
   * onData({orders, source, via, error}) 형태로 호출됩니다. */
  function watchOrders(onData, options) {
    options = options || {};
    const interval = options.interval || (hasSupabase() ? 4000 : 1500);
    let stopped = false, timer = null, rt = null, busy = false;

    async function tick(via) {
      if (stopped || busy) return;
      busy = true;
      try {
        const res = await fetchOrders();
        if (stopped) return;
        onData({ orders: res.orders, source: res.source, via: via });
      } catch (e) {
        if (stopped) return;
        onData({ orders: null, source: hasSupabase() ? 'supabase' : 'local', via: via, error: String((e && e.message) || e) });
      } finally { busy = false; }
    }
    function startTimer() {
      if (timer) clearInterval(timer);
      timer = setInterval(function () { if (!document.hidden) tick('poll'); }, interval);
    }
    function onStorage(ev) {
      if (!ev || ev.key === LS_ORDERS || ev.key === LS_MENU || ev.key === null) tick('storage');
    }
    function onVisible() { if (!document.hidden) tick('visible'); }
    window.addEventListener('storage', onStorage);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    if (hasSupabase()) {
      rt = connectOrdersRealtime(function () { tick('realtime'); }, options.onRealtimeState);
    }
    tick('init');
    startTimer();
    return {
      stop: function () {
        stopped = true;
        if (timer) { clearInterval(timer); timer = null; }
        if (rt) { rt.stop(); rt = null; }
        window.removeEventListener('storage', onStorage);
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('focus', onVisible);
      },
      refresh: function () { tick('manual'); }
    };
  }

  window.CafeOrder = {
    LS_ORDERS: LS_ORDERS, LS_MENU: LS_MENU, LS_MY_ORDER: LS_MY_ORDER, LS_CART: LS_CART,
    MIN_ORDER: MIN_ORDER, SHOT_PRICE: SHOT_PRICE, ADMIN_PIN: ADMIN_PIN,
    STORE: STORE, BUILDINGS: BUILDINGS, OTHER_BUILDING: OTHER_BUILDING, BANK: BANK,
    STATUSES: STATUSES, ADMIN_STEPS: ADMIN_STEPS, PAYMENT_LABELS: PAYMENT_LABELS,
    DEFAULT_MENU: DEFAULT_MENU,
    lsGet: lsGet, lsSet: lsSet, esc: esc, uid: uid, nowISO: nowISO, won: won,
    ymdLocal: ymdLocal, mmddLocal: mmddLocal, hm: hm, timeAgo: timeAgo,
    statusInfo: statusInfo, statusIndex: statusIndex, paymentLabel: paymentLabel,
    copyText: copyText,
    getSbConfig: getSbConfig, hasSupabase: hasSupabase, saveSbConfig: saveSbConfig,
    loadMenu: loadMenu, saveMenuItem: saveMenuItem, deleteMenuItem: deleteMenuItem, defaultMenu: defaultMenu,
    normalizeOrder: normalizeOrder, fetchOrders: fetchOrders, getOrder: getOrder,
    createOrder: createOrder, updateOrderStatus: updateOrderStatus, nextOrderNo: nextOrderNo,
    connectOrdersRealtime: connectOrdersRealtime, watchOrders: watchOrders
  };
})();
