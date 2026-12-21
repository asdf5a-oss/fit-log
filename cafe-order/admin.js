/* 커피사피엔스 가산 한라원앤원점 — 회의실 배달 주문 (cafe-order) 매장 주문 접수 화면 */
(function () {
  'use strict';

  const CO = window.CafeOrder;
  const $ = function (s) { return document.querySelector(s); };
  const $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  const esc = CO.esc;
  const won = CO.won;
  const STATUSES = CO.STATUSES;
  const STEPS = CO.ADMIN_STEPS;

  const SS_UNLOCK = 'cafeorder_admin_unlocked';
  const LS_SOUND = 'cafeorder_sound_v1';

  const A = {
    unlocked: false,
    booted: false,
    tab: 'orders',
    filter: 'all',
    orders: [],
    menu: [],
    source: 'local',
    online: false,
    lastError: '',
    realtimeState: '',
    knownIds: new Set(),
    freshIds: new Set(),
    firstLoad: true,
    lastSig: '',
    watcher: null,
    soundOn: true,
    audioCtx: null,
    lastChimeAt: 0,
    titleTimer: null,
    editingId: null,
    adding: false,
    busyStatus: {},
    pinBuf: '',
    pinBusy: false,
    toastTimer: null
  };

  /* ================= 토스트 ================= */
  function toast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (A.toastTimer) clearTimeout(A.toastTimer);
    A.toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }

  /* ================= 알림음 (Web Audio API 띵동) ================= */
  function getAudio() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!A.audioCtx) {
      try { A.audioCtx = new AC(); } catch (e) { return null; }
    }
    if (A.audioCtx.state === 'suspended') {
      try { A.audioCtx.resume(); } catch (e) {}
    }
    return A.audioCtx;
  }
  function unlockAudioOnGesture() {
    const ctx = getAudio();
    if (ctx && ctx.state === 'suspended') { try { ctx.resume(); } catch (e) {} }
  }
  function playChime() {
    if (!A.soundOn) return;
    const ctx = getAudio();
    if (!ctx) return;
    try {
      const t0 = ctx.currentTime + 0.03;
      /* 띵(시) → 동(낮은음) 두 음 종소리 */
      const notes = [[987.77, 0.0, 0.36], [783.99, 0.24, 0.56]];
      notes.forEach(function (n) {
        const freq = n[0], start = n[1], dur = n[2];
        const o1 = ctx.createOscillator();
        const g1 = ctx.createGain();
        o1.type = 'sine';
        o1.frequency.setValueAtTime(freq, t0 + start);
        g1.gain.setValueAtTime(0.0001, t0 + start);
        g1.gain.exponentialRampToValueAtTime(0.30, t0 + start + 0.02);
        g1.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur);
        o1.connect(g1); g1.connect(ctx.destination);
        o1.start(t0 + start); o1.stop(t0 + start + dur + 0.05);

        const o2 = ctx.createOscillator();
        const g2 = ctx.createGain();
        o2.type = 'triangle';
        o2.frequency.setValueAtTime(freq * 2, t0 + start);
        g2.gain.setValueAtTime(0.0001, t0 + start);
        g2.gain.exponentialRampToValueAtTime(0.06, t0 + start + 0.02);
        g2.gain.exponentialRampToValueAtTime(0.0001, t0 + start + dur * 0.55);
        o2.connect(g2); g2.connect(ctx.destination);
        o2.start(t0 + start); o2.stop(t0 + start + dur + 0.05);
      });
      A.lastChimeAt = Date.now();
      try { document.dispatchEvent(new CustomEvent('cafeorder:chime', { detail: { at: A.lastChimeAt } })); } catch (e) {}
    } catch (e) { console.warn('[cafe-order] 알림음 재생 실패', e); }
  }
  function updateSoundUI() {
    const el = $('#soundLabel');
    const btn = $('#btnSound');
    if (el) el.textContent = A.soundOn ? '🔔' : '🔕';
    if (btn) {
      btn.style.opacity = A.soundOn ? '1' : '.5';
      btn.setAttribute('aria-pressed', A.soundOn ? 'true' : 'false');
      btn.title = A.soundOn ? '알림음 켜짐 (누르면 끄기)' : '알림음 꺼짐 (누르면 켜기)';
    }
  }

  /* ================= PIN 잠금 ================= */
  function updatePinDots() {
    $$('#pinDots i').forEach(function (el, i) { el.classList.toggle('on', i < A.pinBuf.length); });
  }
  function setPinMsg(msg) { const el = $('#pinMsg'); if (el) el.textContent = msg || ''; }
  function pinKey(k) {
    if (A.pinBusy) return;
    unlockAudioOnGesture();
    if (k === 'del') {
      A.pinBuf = A.pinBuf.slice(0, -1);
      updatePinDots(); setPinMsg('');
      return;
    }
    if (!/^[0-9]$/.test(k) || A.pinBuf.length >= 4) return;
    A.pinBuf += k;
    updatePinDots(); setPinMsg('');
    if (A.pinBuf.length === 4) checkPin();
  }
  function checkPin() {
    if (A.pinBuf === CO.ADMIN_PIN) {
      A.unlocked = true;
      try { sessionStorage.setItem(SS_UNLOCK, '1'); } catch (e) {}
      unlockApp();
    } else {
      A.pinBusy = true;
      const lock = $('#adminLock');
      if (lock) {
        lock.classList.remove('shake');
        void lock.offsetWidth;
        lock.classList.add('shake');
      }
      setPinMsg('PIN이 맞지 않아요. 다시 입력해 주세요.');
      setTimeout(function () {
        A.pinBuf = '';
        A.pinBusy = false;
        updatePinDots();
      }, 480);
    }
  }
  function unlockApp() {
    const lock = $('#adminLock');
    const app = $('#adminApp');
    if (lock) lock.hidden = true;
    if (app) app.hidden = false;
    setPinMsg('');
    if (!A.booted) { A.booted = true; boot(); }
  }
  function lockApp() {
    try { sessionStorage.removeItem(SS_UNLOCK); } catch (e) {}
    location.reload();
  }

  /* ================= 동기화 상태 ================= */
  function updateSyncUI() {
    const pill = $('#btnSettings');
    const txt = $('#syncText');
    if (!pill || !txt) return;
    pill.classList.remove('ok', 'warn');
    if (!CO.hasSupabase()) { txt.textContent = '로컬'; return; }
    if (A.realtimeState === 'joined') { pill.classList.add('ok'); txt.textContent = '실시간'; return; }
    if (A.online) { pill.classList.add('ok'); txt.textContent = '동기화'; return; }
    pill.classList.add('warn');
    txt.textContent = A.lastError ? '오류' : '연결 중';
  }

  /* ================= 주문 목록 ================= */
  function sigOf(list) {
    return (list || []).map(function (o) { return o.id + ':' + o.status + ':' + (o.updated_at || '') + ':' + (o.total || 0); }).join('|');
  }
  function baseTitle() {
    const pending = A.orders.filter(function (o) { return o.status === 'pending'; }).length;
    return (pending ? '(' + pending + ') ' : '') + '매장 주문 접수 · 커피사피엔스 가산 한라원앤원점';
  }
  function updateTitle() {
    if (A.titleTimer) return;
    document.title = baseTitle();
  }
  function startTitleFlash() {
    stopTitleFlash();
    let on = false;
    A.titleTimer = setInterval(function () {
      on = !on;
      document.title = on ? '🔔 새 주문이 들어왔어요!' : baseTitle();
    }, 900);
  }
  function stopTitleFlash() {
    if (A.titleTimer) { clearInterval(A.titleTimer); A.titleTimer = null; }
    document.title = baseTitle();
  }

  function applyOrders(res) {
    if (res.error) {
      A.online = false;
      A.lastError = res.error;
      updateSyncUI();
      return;
    }
    A.online = true;
    A.lastError = '';
    A.source = res.source;
    A.orders = res.orders || [];

    const pending = A.orders.filter(function (o) { return o.status === 'pending'; });
    const fresh = pending.filter(function (o) { return !A.knownIds.has(o.id); });
    A.orders.forEach(function (o) { A.knownIds.add(o.id); });

    if (A.firstLoad) {
      A.firstLoad = false;
      A.lastSig = sigOf(A.orders);
      updateSyncUI();
      renderAllOrders();
      return;
    }
    if (fresh.length) {
      fresh.forEach(function (o) { A.freshIds.add(o.id); });
      playChime();
      toast('🔔 새 주문 ' + fresh.length + '건이 들어왔어요! (' + fresh.map(function (o) { return '#' + o.order_no; }).join(', ') + ')');
      if (document.hidden) startTitleFlash();
    }
    const sig = sigOf(A.orders);
    updateSyncUI();
    if (sig !== A.lastSig || fresh.length) {
      A.lastSig = sig;
      renderAllOrders();
    }
  }

  function updatePendingCount() {
    const n = A.orders.filter(function (o) { return o.status === 'pending'; }).length;
    const el = $('#pendingCount');
    if (el) el.textContent = n ? String(n) : '';
    updateTitle();
  }

  function renderSummary() {
    const el = $('#adminSummary');
    if (!el) return;
    const today = CO.ymdLocal();
    const todays = A.orders.filter(function (o) { return CO.ymdLocal(o.created_at) === today; });
    const sum = todays.reduce(function (s, o) { return s + (Number(o.total) || 0); }, 0);
    const pending = A.orders.filter(function (o) { return o.status === 'pending'; }).length;
    const active = A.orders.filter(function (o) { return o.status !== 'done'; }).length;
    el.innerHTML =
      '<div class="stat"><small>오늘 주문</small><b>' + todays.length + '건</b></div>' +
      '<div class="stat"><small>오늘 주문 금액</small><b>' + won(sum) + '</b></div>' +
      '<div class="stat"><small>접수 대기</small><b>' + pending + '건</b></div>' +
      '<div class="stat"><small>처리 중</small><b>' + active + '건</b></div>';
  }

  function renderFilters() {
    const el = $('#orderFilters');
    if (!el) return;
    const defs = [{ id: 'all', label: '전체' }].concat(STATUSES.map(function (s) { return { id: s.id, label: s.label }; }));
    el.innerHTML = defs.map(function (d) {
      const n = d.id === 'all' ? A.orders.length : A.orders.filter(function (o) { return o.status === d.id; }).length;
      return '<button type="button" class="chip' + (A.filter === d.id ? ' active' : '') + '" data-filter="' + d.id + '" role="tab" aria-selected="' + (A.filter === d.id ? 'true' : 'false') + '">' +
        d.label + '<span class="n">' + n + '</span></button>';
    }).join('');
  }

  function orderCardHtml(o) {
    const st = CO.statusInfo(o.status);
    const curIdx = CO.statusIndex(o.status);
    const isNew = A.freshIds.has(o.id);
    const cls = 'order-card' + (isNew ? ' is-new' : '') + (o.status === 'pending' ? ' is-pending' : '');
    const stepsHtml = STEPS.map(function (step) {
      const idx = CO.statusIndex(step.id);
      let c = 'step-btn';
      let dis = '';
      if (idx < curIdx) { c += ' done'; dis = ' disabled'; }
      else if (idx === curIdx) { c += (o.status === 'done' ? ' done' : ' current'); dis = ' disabled'; }
      else {
        c += ' next';
        if (idx === Math.max(curIdx + 1, 1)) c += ' primary';
      }
      return '<button type="button" class="' + c + '" data-status="' + step.id + '"' + dis + '>' + esc(step.short) + '</button>';
    }).join('');

    const itemsHtml = (o.items || []).map(function (it) {
      const sizeNote = it.size === 'large' ? ' · 1L' : '';
      return '<li class="oi">' +
        '<span class="oi-main"><span class="oi-name">' + esc(it.name) + ' <em style="font-style:normal;color:var(--sapi-ink);font-weight:800">' + esc(it.temp) + esc(sizeNote) + '</em></span>' +
        '<span class="oi-opt">' + esc(it.summary) + '</span></span>' +
        '<span class="oi-qty">× ' + Number(it.qty || 0) + '</span>' +
        '<span class="oi-total">' + won(it.line_total) + '</span>' +
      '</li>';
    }).join('');

    const digits = String(o.phone || '').replace(/[^0-9+]/g, '');
    const payLabel = o.payment_method === 'transfer' ? '🏦 계좌이체 · 입금 확인' : '💳 현장 카드결제';
    const placeBits = [o.floor, o.room].filter(Boolean).map(esc).join(' · ');
    return '<article class="' + cls + '" data-id="' + esc(o.id) + '">' +
      '<div class="oc-head">' +
        '<div><span class="oc-no">#' + esc(o.order_no) + '</span><span class="oc-time">' + esc(CO.timeAgo(o.created_at)) + ' · ' + esc(CO.hm(o.created_at)) + '</span></div>' +
        '<span class="status-badge st-' + esc(o.status) + '">' + st.icon + ' ' + esc(st.label) + (isNew ? ' · NEW' : '') + '</span>' +
      '</div>' +
      '<div class="oc-dest"><span class="bld">🏢 ' + esc(o.building || '건물 미입력') + '</span><span>' + (placeBits || '-') + '</span></div>' +
      '<div class="oc-cust"><span>👤 ' + esc(o.customer_name || '-') + '</span>' +
        (digits ? '<a href="tel:' + esc(digits) + '">📞 ' + esc(o.phone || '') + '</a>' : '<span>📞 ' + esc(o.phone || '-') + '</span>') + '</div>' +
      (o.request ? '<div class="oc-req">📝 ' + esc(o.request) + '</div>' : '') +
      '<ul class="oi-list">' + itemsHtml + '</ul>' +
      '<div class="oc-foot"><span class="oc-pay">' + payLabel + '</span><span class="oc-total">' + won(o.total) + '</span></div>' +
      '<div class="step-actions" role="group" aria-label="주문 상태 변경">' + stepsHtml + '</div>' +
    '</article>';
  }

  function renderOrders() {
    renderFilters();
    const el = $('#orderList');
    if (!el) return;
    const filtered = A.orders.filter(function (o) { return A.filter === 'all' ? true : o.status === A.filter; });
    const sorted = filtered.slice().sort(function (a, b) {
      const ad = a.status === 'done' ? 1 : 0, bd = b.status === 'done' ? 1 : 0;
      if (ad !== bd) return ad - bd;
      return new Date(b.created_at) - new Date(a.created_at);
    });
    if (!sorted.length) {
      el.innerHTML = '<div class="order-empty"><b>' + (A.filter === 'all' ? '아직 들어온 주문이 없어요' : '해당 상태의 주문이 없어요') + '</b>' +
        (A.filter === 'all' ? '새 주문이 들어오면 알림음과 함께 여기에 표시돼요.' : '다른 상태 필터를 눌러 보세요.') + '</div>';
      return;
    }
    el.innerHTML = sorted.map(orderCardHtml).join('');
  }

  function renderAllOrders() {
    renderSummary();
    renderOrders();
    updatePendingCount();
  }

  async function changeStatus(orderId, nextStatus) {
    const order = A.orders.find(function (o) { return o.id === orderId; });
    if (!order) return;
    const curIdx = CO.statusIndex(order.status);
    const nextIdx = CO.statusIndex(nextStatus);
    if (nextIdx <= curIdx) return;
    if (A.busyStatus[orderId]) return;
    A.busyStatus[orderId] = true;
    try {
      const res = await CO.updateOrderStatus(order, nextStatus);
      if (res.changed) {
        const idx = A.orders.findIndex(function (o) { return o.id === orderId; });
        if (idx >= 0) A.orders[idx] = res.order;
        A.freshIds.delete(orderId);
        A.lastSig = sigOf(A.orders);
        renderAllOrders();
        toast('#' + res.order.order_no + ' → ' + CO.statusInfo(nextStatus).label);
      }
    } catch (e) {
      console.warn('[cafe-order] 상태 변경 실패', e);
      toast('상태 변경에 실패했어요. 잠시 후 다시 시도해 주세요.');
    } finally {
      A.busyStatus[orderId] = false;
    }
  }

  /* ================= 메뉴·가격 관리 ================= */
  function menuFormHtml(item, isNew) {
    const m = item || { name: '', description: '', price: '', large_price: '', large_label: '1L 대용량', hot: true, ice: true, bean_choice: false, sold_out: false };
    const priceVal = isNew ? '' : String(Number(m.price) || 0);
    const largeVal = isNew ? '' : String(Number(m.large_price) || 0);
    return '<div class="m-form" data-menu-form="' + (isNew ? '__new' : esc(m.id)) + '">' +
      '<h3>' + (isNew ? '새 메뉴 추가' : '메뉴 수정 · ' + esc(m.name)) + '</h3>' +
      '<div class="field"><label for="mfName">메뉴 이름 <span class="req">*</span></label><input type="text" id="mfName" value="' + esc(m.name) + '" placeholder="예: 바닐라라떼" autocomplete="off"></div>' +
      '<div class="field"><label for="mfDesc">설명</label><input type="text" id="mfDesc" value="' + esc(m.description) + '" placeholder="메뉴 설명 (선택)" autocomplete="off"></div>' +
      '<div class="field-row-2">' +
        '<div class="field"><label for="mfPrice">기본 가격 (원) <span class="req">*</span></label><input type="number" id="mfPrice" inputmode="numeric" min="0" step="100" value="' + priceVal + '" placeholder="예: 2000"></div>' +
        '<div class="field"><label for="mfLarge">1L 가격 (원, 0=없음)</label><input type="number" id="mfLarge" inputmode="numeric" min="0" step="100" value="' + largeVal + '" placeholder="없으면 비우기"></div>' +
      '</div>' +
      '<div class="field"><label for="mfLargeLabel">1L 표시 이름</label><input type="text" id="mfLargeLabel" value="' + esc(m.large_label || '1L 대용량') + '" autocomplete="off"></div>' +
      '<div class="checks">' +
        '<label class="check"><input type="checkbox" id="mfHot"' + (m.hot ? ' checked' : '') + '> HOT 판매</label>' +
        '<label class="check"><input type="checkbox" id="mfIce"' + (m.ice ? ' checked' : '') + '> ICE 판매</label>' +
        '<label class="check"><input type="checkbox" id="mfBean"' + (m.bean_choice ? ' checked' : '') + '> 원두 선택 (A/B)</label>' +
        '<label class="check"><input type="checkbox" id="mfSold"' + (m.sold_out ? ' checked' : '') + '> 품절</label>' +
      '</div>' +
      '<div class="m-form-foot">' +
        '<button type="button" class="btn" data-mact="save">저장</button>' +
        '<button type="button" class="btn ghost" data-mact="cancel">취소</button>' +
      '</div>' +
    '</div>';
  }

  function renderMenuAdmin() {
    const el = $('#menuAdminList');
    if (!el) return;
    let html = '';
    if (A.adding) html += menuFormHtml(null, true);
    const list = A.menu.slice().sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
    list.forEach(function (m) {
      if (A.editingId === m.id) { html += menuFormHtml(m, false); return; }
      const tags = [];
      if (m.ice) tags.push('<span class="tag ice">ICE</span>');
      if (m.hot) tags.push('<span class="tag hot">HOT</span>');
      if (m.bean_choice) tags.push('<span class="tag bean">원두 선택</span>');
      if (m.large_price > 0) tags.push('<span class="tag">1L ' + won(m.large_price) + '</span>');
      if (m.sold_out) tags.push('<span class="tag soldout">품절</span>');
      html += '<div class="m-card" data-menu-id="' + esc(m.id) + '">' +
        '<div class="m-top"><div>' +
          '<div class="m-name">' + esc(m.name) + '</div>' +
          '<div class="m-desc">' + esc(m.description || '-') + '</div>' +
          '<div class="m-price">기본 ' + won(m.price) + (m.large_price > 0 ? ' · ' + esc(m.large_label || '1L 대용량') + ' ' + won(m.large_price) : '') + '</div>' +
        '</div></div>' +
        '<div class="menu-tags">' + tags.join('') + '</div>' +
        '<div class="m-actions">' +
          '<button type="button" class="m-btn navy" data-mact="edit">수정</button>' +
          '<button type="button" class="m-btn' + (m.sold_out ? '' : ' sold') + '" data-mact="sold">' + (m.sold_out ? '품절 해제' : '품절 처리') + '</button>' +
          '<button type="button" class="m-btn danger" data-mact="delete">삭제</button>' +
        '</div>' +
      '</div>';
    });
    if (!A.menu.length && !A.adding) {
      html = '<div class="order-empty"><b>등록된 메뉴가 없어요</b>아래 [+ 새 메뉴 추가]로 메뉴를 등록해 주세요.</div>';
    }
    el.innerHTML = html;
  }

  function upsertLocalMenu(saved) {
    const idx = A.menu.findIndex(function (m) { return m.id === saved.id; });
    if (idx >= 0) A.menu[idx] = saved; else A.menu.push(saved);
    A.menu.sort(function (a, b) { return (a.sort || 0) - (b.sort || 0); });
  }

  async function saveMenuFromForm() {
    const form = document.querySelector('#menuAdminList .m-form');
    if (!form) return;
    const id = form.dataset.menuForm;
    const isNew = id === '__new';
    const name = $('#mfName').value.trim();
    const description = $('#mfDesc').value.trim();
    const price = Math.max(0, Math.round(Number($('#mfPrice').value) || 0));
    const largePrice = Math.max(0, Math.round(Number($('#mfLarge').value) || 0));
    const largeLabel = $('#mfLargeLabel').value.trim() || '1L 대용량';
    const hot = $('#mfHot').checked, ice = $('#mfIce').checked;
    const beanChoice = $('#mfBean').checked, soldOut = $('#mfSold').checked;
    if (!name) { toast('메뉴 이름을 입력해 주세요'); return; }
    if (!hot && !ice) { toast('HOT·ICE 중 하나는 판매해야 해요'); return; }
    if (!price) { toast('기본 가격을 입력해 주세요'); return; }

    let base;
    if (isNew) {
      base = {
        id: 'menu-' + Date.now().toString(36),
        category: '커피',
        sort: A.menu.reduce(function (mx, m) { return Math.max(mx, Number(m.sort) || 0); }, 0) + 1
      };
    } else {
      base = Object.assign({}, A.menu.find(function (m) { return m.id === id; }) || { id: id, category: '커피' });
    }
    const item = Object.assign({}, base, {
      name: name, description: description, price: price,
      large_price: largePrice, large_label: largeLabel,
      hot: hot, ice: ice, bean_choice: beanChoice, sold_out: soldOut
    });
    try {
      const res = await CO.saveMenuItem(item);
      upsertLocalMenu(res.item);
      A.editingId = null;
      A.adding = false;
      renderMenuAdmin();
      toast((isNew ? '새 메뉴를 추가했어요 · ' : '메뉴를 저장했어요 · ') + res.item.name);
    } catch (e) {
      console.warn('[cafe-order] 메뉴 저장 실패', e);
      toast('메뉴 저장에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  async function toggleSoldOut(id) {
    const item = A.menu.find(function (m) { return m.id === id; });
    if (!item) return;
    try {
      const res = await CO.saveMenuItem(Object.assign({}, item, { sold_out: !item.sold_out }));
      upsertLocalMenu(res.item);
      renderMenuAdmin();
      toast(res.item.name + (res.item.sold_out ? ' → 품절 처리했어요' : ' → 판매 재개했어요'));
    } catch (e) {
      console.warn(e);
      toast('변경에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  async function deleteMenu(id) {
    const item = A.menu.find(function (m) { return m.id === id; });
    if (!item) return;
    if (!window.confirm('"' + item.name + '" 메뉴를 삭제할까요? 손님 화면에서도 사라집니다.')) return;
    try {
      await CO.deleteMenuItem(id);
      A.menu = A.menu.filter(function (m) { return m.id !== id; });
      renderMenuAdmin();
      toast(item.name + ' 메뉴를 삭제했어요');
    } catch (e) {
      console.warn(e);
      toast('삭제에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  /* ================= 설정(동기화) 시트 ================= */
  function openSettings() {
    const cfg = CO.getSbConfig();
    const wrap = $('#sheetWrap');
    if (!wrap) return;
    wrap.innerHTML = '' +
      '<div class="sheet-backdrop" data-close="1"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="동기화 설정">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head"><div><h3>동기화 설정</h3><p class="sheet-desc">가산점 공용 DB (Supabase)</p></div>' +
        '<button type="button" class="sheet-close" data-close="1" aria-label="닫기">✕</button></div>' +
        '<div class="sheet-body">' +
          '<p class="sheet-note" style="margin-bottom:12px">지금 상태: <b>' + (CO.hasSupabase() ? (A.realtimeState === 'joined' ? '🟢 실시간 연결됨' : (A.online ? '🟢 연결됨' : '🟡 연결 확인 중')) : '⚪ 로컬 모드 (이 기기에만 저장)') + '</b><br>' +
          'Supabase SQL Editor에서 <b>cafe-order/supabase-setup.sql</b>을 먼저 실행한 뒤, Project URL과 anon public key를 넣어 주세요. cafe-ops(관리수첩)와 같은 프로젝트를 써도 됩니다.</p>' +
          '<div class="field"><label for="setUrl">Supabase Project URL</label><input type="url" id="setUrl" placeholder="https://xxxx.supabase.co" value="' + esc(cfg.url) + '" autocomplete="off"></div>' +
          '<div class="field"><label for="setKey">anon public key</label><input type="password" id="setKey" placeholder="eyJhbGciOi..." value="' + esc(cfg.key) + '" autocomplete="off"></div>' +
          '<p class="sheet-note">연결하면 주문과 메뉴가 모든 기기에서 실시간으로 공유돼요. 비워 두면 이 기기에만 저장되는 로컬 모드로 돌아갑니다.</p>' +
        '</div>' +
        '<div class="sheet-foot stack">' +
          '<button type="button" class="btn" id="btnSaveSb">연결하고 새로고침</button>' +
          '<button type="button" class="btn ghost" id="btnClearSb">로컬 모드로 사용 (비우기)</button>' +
        '</div>' +
      '</div>';
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    const wrap = $('#sheetWrap');
    if (wrap) wrap.innerHTML = '';
    document.body.style.overflow = '';
  }
  function saveSettings() {
    const url = ($('#setUrl') ? $('#setUrl').value : '').trim();
    const key = ($('#setKey') ? $('#setKey').value : '').trim();
    if ((url && !key) || (!url && key)) { toast('URL과 anon key를 함께 입력해 주세요'); return; }
    if (url && !/^https?:\/\//i.test(url)) { toast('https:// 로 시작하는 Project URL을 입력해 주세요'); return; }
    CO.saveSbConfig(url, key);
    location.reload();
  }

  /* ================= 탭 ================= */
  function setTab(tab) {
    A.tab = tab;
    $$('.seg-tabs button[data-tab]').forEach(function (b) { b.classList.toggle('active', b.dataset.tab === tab); });
    const to = $('#tabOrders'), tm = $('#tabMenu');
    if (to) to.hidden = tab !== 'orders';
    if (tm) tm.hidden = tab !== 'menu';
    if (tab === 'menu') renderMenuAdmin();
    else renderOrders();
  }

  /* ================= 이벤트 ================= */
  function bindEvents() {
    const keypad = $('#keypad');
    if (keypad) keypad.addEventListener('click', function (ev) {
      const b = ev.target.closest('button[data-key]');
      if (!b) return;
      pinKey(b.dataset.key);
    });
    document.addEventListener('keydown', function (ev) {
      if (!A.unlocked) {
        if (/^[0-9]$/.test(ev.key)) pinKey(ev.key);
        else if (ev.key === 'Backspace') pinKey('del');
        return;
      }
      if (ev.key === 'Escape') {
        if ($('#sheetWrap') && $('#sheetWrap').innerHTML) closeSheet();
      }
    });

    $('#btnLock').addEventListener('click', lockApp);

    $('#btnSound').addEventListener('click', function () {
      A.soundOn = !A.soundOn;
      CO.lsSet(LS_SOUND, A.soundOn ? '1' : '0');
      if (A.soundOn) { unlockAudioOnGesture(); playChime(); toast('🔔 알림음을 켰어요'); }
      else toast('🔕 알림음을 껐어요');
      updateSoundUI();
    });

    $('#btnSettings').addEventListener('click', openSettings);

    $$('.seg-tabs button[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.dataset.tab); });
    });

    const filters = $('#orderFilters');
    if (filters) filters.addEventListener('click', function (ev) {
      const chip = ev.target.closest('.chip[data-filter]');
      if (!chip) return;
      A.filter = chip.dataset.filter;
      renderOrders();
    });

    const orderList = $('#orderList');
    if (orderList) orderList.addEventListener('click', function (ev) {
      const btn = ev.target.closest('.step-btn[data-status]');
      if (!btn || btn.disabled) return;
      const card = btn.closest('.order-card');
      if (!card) return;
      changeStatus(card.dataset.id, btn.dataset.status);
    });

    const menuList = $('#menuAdminList');
    if (menuList) menuList.addEventListener('click', function (ev) {
      const act = ev.target.closest('[data-mact]');
      if (!act) return;
      const kind = act.dataset.mact;
      if (kind === 'save') { saveMenuFromForm(); return; }
      if (kind === 'cancel') { A.editingId = null; A.adding = false; renderMenuAdmin(); return; }
      const card = act.closest('[data-menu-id]');
      const id = card ? card.dataset.menuId : '';
      if (kind === 'edit') { A.editingId = id; A.adding = false; renderMenuAdmin(); const f = $('#mfName'); if (f) setTimeout(function () { try { f.focus(); } catch (e) {} }, 40); }
      else if (kind === 'sold') toggleSoldOut(id);
      else if (kind === 'delete') deleteMenu(id);
    });

    const btnAdd = $('#btnAddMenu');
    if (btnAdd) btnAdd.addEventListener('click', function () {
      A.adding = true; A.editingId = null; renderMenuAdmin();
      const f = $('#mfName'); if (f) setTimeout(function () { try { f.focus(); } catch (e) {} }, 40);
    });

    const sheetWrap = $('#sheetWrap');
    if (sheetWrap) sheetWrap.addEventListener('click', function (ev) {
      if (ev.target.closest('[data-close]')) { closeSheet(); return; }
      if (ev.target.closest('#btnSaveSb')) { saveSettings(); return; }
      if (ev.target.closest('#btnClearSb')) { CO.saveSbConfig('', ''); location.reload(); }
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) stopTitleFlash();
    });
  }

  /* ================= 시작 ================= */
  async function boot() {
    A.soundOn = CO.lsGet(LS_SOUND, '1') !== '0';
    updateSoundUI();
    updateSyncUI();
    renderSummary();
    renderOrders();
    updatePendingCount();

    try {
      const m = await CO.loadMenu();
      A.menu = m.menu;
      A.source = m.source;
      renderMenuAdmin();
    } catch (e) { console.warn('[cafe-order] 메뉴 불러오기 실패', e); }

    A.firstLoad = true;
    A.watcher = CO.watchOrders(applyOrders, {
      interval: CO.hasSupabase() ? 4000 : 1500,
      onRealtimeState: function (st) { A.realtimeState = st; updateSyncUI(); }
    });
  }

  function init() {
    bindEvents();
    let unlocked = false;
    try { unlocked = sessionStorage.getItem(SS_UNLOCK) === '1'; } catch (e) {}
    if (unlocked) {
      A.unlocked = true;
      unlockApp();
    } else {
      const lock = $('#adminLock');
      const app = $('#adminApp');
      if (lock) lock.hidden = false;
      if (app) app.hidden = true;
      updatePinDots();
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
