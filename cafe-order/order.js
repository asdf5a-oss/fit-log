/* 커피사피엔스 가산 한라원앤원점 — 회의실 배달 주문 (cafe-order) 손님 주문 화면 */
(function () {
  'use strict';

  const CO = window.CafeOrder;
  const MIN_ORDER = CO.MIN_ORDER;
  const SHOT_PRICE = CO.SHOT_PRICE;
  const STATUSES = CO.STATUSES;
  const BUILDINGS = CO.BUILDINGS;
  const OTHER_BUILDING = CO.OTHER_BUILDING;
  const BANK = CO.BANK;
  const esc = CO.esc;
  const won = CO.won;

  const $ = function (s) { return document.querySelector(s); };
  const $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  const state = {
    step: 'menu',
    menu: [],
    source: 'local',
    cart: [],
    sheet: null,          // { menu_id, temp, size, bean, shots, less, ice, qty }
    building: BUILDINGS[0],
    trackOrder: null,
    orderSource: 'local',
    watcher: null,
    busy: false,
    menuRefreshing: false,
    lastOrderNo: ''
  };

  let toastTimer = null;

  /* ================= 유틸 ================= */
  function toast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2700);
  }
  function menuById(id) {
    return state.menu.find(function (m) { return m.id === id; }) || null;
  }
  function cartTotal() {
    return state.cart.reduce(function (s, l) { return s + (Number(l.unit_price) || 0) * l.qty; }, 0);
  }
  function cartQty() {
    return state.cart.reduce(function (s, l) { return s + l.qty; }, 0);
  }
  function saveCart() { CO.lsSet(CO.LS_CART, state.cart); }
  function loadCart() {
    const arr = CO.lsGet(CO.LS_CART, []);
    if (!Array.isArray(arr)) return [];
    return arr.filter(function (l) { return l && l.key && l.name && Number(l.qty) > 0; }).map(function (l) {
      l.qty = Math.max(1, Math.min(99, Number(l.qty) || 1));
      l.unit_price = Math.max(0, Number(l.unit_price) || 0);
      l.line_total = l.unit_price * l.qty;
      return l;
    });
  }

  /* ================= 메뉴 목록 ================= */
  function renderMenu() {
    const el = $('#menuList');
    if (!el) return;
    if (!state.menu.length) {
      el.innerHTML = '<div class="cart-empty"><b>메뉴를 준비 중이에요</b>잠시 후 다시 열어 주세요.</div>';
      return;
    }
    el.innerHTML = state.menu.map(function (m) {
      const icon = m.name.indexOf('라떼') >= 0 ? '🥛' : (m.category === '커피' ? '☕' : '🥤');
      const tags = [];
      if (m.ice) tags.push('<span class="tag ice">ICE</span>');
      if (m.hot) tags.push('<span class="tag hot">HOT</span>');
      if (m.bean_choice) tags.push('<span class="tag bean">원두 선택</span>');
      if (m.large_price > 0) tags.push('<span class="tag">1L 대용량</span>');
      if (m.sold_out) tags.push('<span class="tag soldout">품절</span>');
      const priceHtml = '<b>' + won(m.price) + '</b>' + (m.large_price > 0 ? '<span>1L ' + won(m.large_price) + '</span>' : '');
      return '<button type="button" class="menu-card' + (m.sold_out ? ' sold-out' : '') + '" data-menu="' + esc(m.id) + '"' + (m.sold_out ? ' aria-disabled="true"' : '') + '>' +
        '<span class="menu-thumb" aria-hidden="true">' + icon + '</span>' +
        '<span class="menu-info">' +
          '<span class="menu-name">' + esc(m.name) + '</span>' +
          '<span class="menu-desc" style="display:block">' + esc(m.description) + '</span>' +
          '<span class="menu-tags">' + tags.join('') + '</span>' +
        '</span>' +
        '<span class="menu-right">' +
          '<span class="menu-price" style="display:block">' + priceHtml + '</span>' +
          '<span class="menu-add">' + (m.sold_out ? '품절' : '담기') + '</span>' +
        '</span>' +
      '</button>';
    }).join('');
  }

  /* ================= 옵션 선택 시트 ================= */
  function openSheet(menuId) {
    const item = menuById(menuId);
    if (!item) return;
    if (item.sold_out) { toast(item.name + '은(는) 오늘 품절이에요'); return; }
    state.sheet = {
      menu_id: menuId,
      temp: item.ice ? 'ICE' : 'HOT',
      size: 'regular',
      bean: item.bean_choice ? 'A' : '',
      shots: 0,
      less: false,
      ice: 'normal',
      qty: 1
    };
    renderSheet();
    document.body.style.overflow = 'hidden';
  }
  function closeSheet() {
    state.sheet = null;
    const wrap = $('#sheetWrap');
    if (wrap) wrap.innerHTML = '';
    document.body.style.overflow = '';
  }
  function sheetPrice(sel, item) {
    const base = sel.size === 'large' ? item.large_price : item.price;
    return base + sel.shots * SHOT_PRICE;
  }
  function renderSheet() {
    const sel = state.sheet;
    const wrap = $('#sheetWrap');
    if (!wrap) return;
    if (!sel) { wrap.innerHTML = ''; return; }
    const item = menuById(sel.menu_id);
    if (!item) { closeSheet(); return; }
    const unit = sheetPrice(sel, item);
    const lineTotal = unit * sel.qty;

    let html = '' +
      '<div class="sheet-backdrop" data-close="1"></div>' +
      '<div class="sheet" role="dialog" aria-modal="true" aria-label="' + esc(item.name) + ' 옵션 선택">' +
        '<div class="sheet-handle"></div>' +
        '<div class="sheet-head">' +
          '<div><h3>' + esc(item.name) + '</h3><p class="sheet-desc">' + esc(item.description) + '</p></div>' +
          '<button type="button" class="sheet-close" data-close="1" aria-label="닫기">✕</button>' +
        '</div>' +
        '<div class="sheet-body">';

    /* 온도 */
    html += '<div class="opt-group"><div class="opt-label"><span>온도</span>' + (sel.size === 'large' ? '<span class="opt-note">1L 대용량은 ICE만 가능해요</span>' : '') + '</div>' +
      '<div class="seg" data-opt="temp">' +
        '<button type="button" data-val="ICE"' + (sel.temp === 'ICE' ? ' class="active"' : '') + ((!item.ice || sel.size === 'large') ? ' disabled' : '') + '>❄️ ICE</button>' +
        '<button type="button" data-val="HOT"' + (sel.temp === 'HOT' ? ' class="active"' : '') + ((!item.hot || sel.size === 'large') ? ' disabled' : '') + '>♨️ HOT</button>' +
      '</div></div>';

    /* 사이즈 */
    if (item.large_price > 0) {
      html += '<div class="opt-group"><div class="opt-label"><span>사이즈</span></div>' +
        '<div class="seg" data-opt="size">' +
          '<button type="button" data-val="regular"' + (sel.size === 'regular' ? ' class="active"' : '') + '>기본 · ' + won(item.price) + '</button>' +
          '<button type="button" data-val="large"' + (sel.size === 'large' ? ' class="active"' : '') + '>' + esc(item.large_label || '1L 대용량') + ' · ' + won(item.large_price) + '</button>' +
        '</div></div>';
    }

    /* 원두 선택 */
    if (item.bean_choice) {
      html += '<div class="opt-group"><div class="opt-label"><span>원두</span></div>' +
        '<div class="seg" data-opt="bean">' +
          '<button type="button" data-val="A"' + (sel.bean === 'A' ? ' class="active"' : '') + '>A원두 · 부드러운 산미</button>' +
          '<button type="button" data-val="B"' + (sel.bean === 'B' ? ' class="active"' : '') + '>B원두 · 고소한</button>' +
        '</div></div>';
    }

    /* 샷 추가 */
    html += '<div class="opt-group"><div class="opt-label"><span>샷 추가</span><span class="opt-note">1샷 +' + won(SHOT_PRICE) + '</span></div>' +
      '<div class="seg" data-opt="shots">' +
        '<button type="button" data-val="0"' + (sel.shots === 0 ? ' class="active"' : '') + '>기본</button>' +
        '<button type="button" data-val="1"' + (sel.shots === 1 ? ' class="active"' : '') + '>1샷 추가 +' + won(SHOT_PRICE) + '</button>' +
        '<button type="button" data-val="2"' + (sel.shots === 2 ? ' class="active"' : '') + '>2샷 추가 +' + won(SHOT_PRICE * 2) + '</button>' +
      '</div></div>';

    /* 연하게 */
    html += '<div class="opt-group"><div class="opt-label"><span>맛 옵션</span></div>' +
      '<div class="seg"><button type="button" class="toggle-chip' + (sel.less ? ' active' : '') + '" data-toggle="less" style="flex:1">연하게 (LESS) · 무료</button></div></div>';

    /* 얼음량 (ICE) */
    if (sel.temp === 'ICE') {
      html += '<div class="opt-group"><div class="opt-label"><span>얼음량</span></div>' +
        '<div class="seg" data-opt="ice">' +
          '<button type="button" data-val="normal"' + (sel.ice === 'normal' ? ' class="active"' : '') + '>보통</button>' +
          '<button type="button" data-val="less"' + (sel.ice === 'less' ? ' class="active"' : '') + '>적게</button>' +
          '<button type="button" data-val="more"' + (sel.ice === 'more' ? ' class="active"' : '') + '>많이</button>' +
        '</div></div>';
    }

    /* 수량 */
    html += '<div class="qty-row">' +
      '<span class="q-label">수량</span>' +
      '<span class="qty">' +
        '<button type="button" data-qty="-1" aria-label="수량 줄이기">−</button>' +
        '<span>' + sel.qty + '</span>' +
        '<button type="button" data-qty="1" aria-label="수량 늘리기">+</button>' +
      '</span>' +
    '</div>';

    html += '</div>' + /* /.sheet-body */
      '<div class="sheet-foot">' +
        '<div class="sheet-price"><small>선택 금액 · ' + sel.qty + '잔</small><b>' + won(lineTotal) + '</b></div>' +
        '<button type="button" class="btn" id="btnAddCart">장바구니 담기</button>' +
      '</div>' +
    '</div>'; /* /.sheet */

    wrap.innerHTML = html;
  }

  function cartLineFromSheet(sel, item) {
    const size = sel.size === 'large' ? 'large' : 'regular';
    const temp = size === 'large' ? 'ICE' : sel.temp;
    const base = size === 'large' ? item.large_price : item.price;
    const unit = base + sel.shots * SHOT_PRICE;
    const bean = item.bean_choice ? (sel.bean === 'B' ? 'B' : 'A') : '';
    const beanLabel = item.bean_choice ? (bean === 'B' ? 'B원두(고소한)' : 'A원두(부드러운 산미)') : '';
    const sizeLabel = size === 'large' ? (item.large_label || '1L 대용량') : '기본';
    const parts = [temp, sizeLabel];
    if (beanLabel) parts.push(beanLabel);
    if (sel.shots > 0) parts.push('샷 추가 ' + sel.shots);
    if (sel.less) parts.push('연하게');
    if (temp === 'ICE' && sel.ice !== 'normal') parts.push('얼음 ' + (sel.ice === 'less' ? '적게' : '많이'));
    return {
      key: [item.id, temp, size, bean, sel.shots, sel.less ? 1 : 0, temp === 'ICE' ? sel.ice : ''].join('|'),
      menu_id: item.id,
      name: item.name,
      temp: temp,
      size: size,
      size_label: sizeLabel,
      bean: bean,
      bean_label: beanLabel,
      shots: sel.shots,
      less: !!sel.less,
      ice: temp === 'ICE' ? sel.ice : '',
      qty: sel.qty,
      base_price: base,
      unit_price: unit,
      line_total: unit * sel.qty,
      summary: parts.join(' · ')
    };
  }

  function addSheetToCart() {
    const sel = state.sheet;
    if (!sel) return;
    const item = menuById(sel.menu_id);
    if (!item) return;
    const line = cartLineFromSheet(sel, item);
    const existing = state.cart.find(function (l) { return l.key === line.key; });
    if (existing) {
      existing.qty = Math.min(99, existing.qty + line.qty);
      existing.line_total = existing.unit_price * existing.qty;
    } else {
      state.cart.push(line);
    }
    saveCart();
    closeSheet();
    updateCartUI();
    if (state.step === 'checkout') renderCheckout();
    toast(item.name + ' ' + line.qty + '잔을 장바구니에 담았어요');
  }

  /* ================= 장바구니 · 주문서 ================= */
  function renderCart() {
    const el = $('#cartList');
    if (!el) return;
    if (!state.cart.length) {
      el.innerHTML = '<div class="cart-empty"><b>장바구니가 비어 있어요</b>메뉴를 담고 돌아와 주세요.' +
        '<br><button type="button" class="btn small ghost" id="btnEmptyMenu" style="margin-top:10px">메뉴 보러 가기</button></div>';
    } else {
      el.innerHTML = state.cart.map(function (l) {
        return '<div class="cart-item" data-key="' + esc(l.key) + '">' +
          '<div class="ci-info">' +
            '<div class="ci-name">' + esc(l.name) + ' <span class="ci-temp">' + esc(l.temp) + '</span></div>' +
            '<div class="ci-opts">' + esc(l.summary) + '</div>' +
            '<div class="ci-unit">1잔 ' + won(l.unit_price) + '</div>' +
          '</div>' +
          '<div class="ci-right">' +
            '<div class="ci-total">' + won(l.line_total) + '</div>' +
            '<div class="qty">' +
              '<button type="button" data-cart="dec" aria-label="수량 줄이기">−</button>' +
              '<span>' + l.qty + '</span>' +
              '<button type="button" data-cart="inc" aria-label="수량 늘리기">+</button>' +
            '</div>' +
            '<button type="button" class="ci-remove" data-cart="remove" aria-label="삭제">삭제</button>' +
          '</div>' +
        '</div>';
      }).join('');
    }
    const line = $('#cartSummaryLine');
    if (line) line.textContent = state.cart.length ? ('총 ' + cartQty() + '잔 · ' + won(cartTotal())) : '담긴 메뉴가 없어요';
    renderMinBox();
  }

  function renderMinBox() {
    const box = $('#minOrderBox');
    if (!box) return;
    const total = cartTotal();
    if (!state.cart.length) {
      box.className = 'min-box short';
      box.innerHTML = '<div class="min-title">최소 주문 12,000원 <b>(메뉴를 먼저 담아주세요)</b></div>' +
        '<p class="min-sub">12,000원 이상 주문 시 회의실·사무실 안까지 직접 배달해 드려요.</p>';
      return;
    }
    if (total < MIN_ORDER) {
      const remain = MIN_ORDER - total;
      const pct = Math.max(4, Math.round(total / MIN_ORDER * 100));
      box.className = 'min-box short';
      box.innerHTML = '<div class="min-title">최소 주문 12,000원 <b>(' + won(remain) + ' 더 담아주세요)</b></div>' +
        '<div class="min-bar"><i style="width:' + pct + '%"></i></div>' +
        '<p class="min-sub">12,000원 이상 주문 시 회의실·사무실 안까지 직접 배달해 드려요.</p>';
    } else {
      box.className = 'min-box ok';
      box.innerHTML = '<div class="min-title">✅ 12,000원 이상 주문 — <b>회의실 안까지 직접 배달해 드려요!</b></div>' +
        '<div class="min-bar"><i style="width:100%"></i></div>' +
        '<p class="min-sub">총 ' + cartQty() + '잔 · ' + won(total) + ' · 회의실·사무실 안까지 직접 가져다 드려요.</p>';
    }
  }

  function renderCheckout() {
    renderCart();
    updatePaymentUI();
    updateCartUI();
  }

  function updateCartUI() {
    const total = cartTotal();
    const qty = cartQty();
    const cnt = $('#cartCount');
    if (cnt) cnt.textContent = String(qty);

    const order = ['menu', 'checkout', 'track'];
    $$('#flowSteps li').forEach(function (li) {
      const s = li.dataset.step;
      li.classList.toggle('active', s === state.step);
      li.classList.toggle('done', order.indexOf(s) < order.indexOf(state.step));
    });

    /* 메뉴 단계 하단 바 */
    const menuBar = $('#menuBar');
    if (menuBar) menuBar.hidden = !(state.step === 'menu' && qty > 0);
    const mt = $('#menuBarTotal'), mh = $('#menuBarHint');
    if (mt) mt.textContent = won(total);
    if (mh) {
      if (total >= MIN_ORDER) mh.textContent = '회의실 안까지 직접 배달해 드려요';
      else if (total > 0) mh.textContent = '최소 주문 12,000원까지 ' + won(MIN_ORDER - total) + ' 남았어요';
      else mh.textContent = '최소 주문 12,000원';
    }

    /* 주문서 단계 하단 바 */
    const checkoutBar = $('#checkoutBar');
    if (checkoutBar) checkoutBar.hidden = state.step !== 'checkout';
    const bt = $('#checkoutBarTotal'), bh = $('#checkoutBarHint'), btn = $('#btnSubmit');
    if (bt) bt.textContent = won(total);
    if (btn && bh) {
      if (!qty) {
        btn.disabled = true;
        btn.textContent = '메뉴를 먼저 담아주세요';
        bh.textContent = '장바구니가 비어 있어요';
      } else if (total < MIN_ORDER) {
        const remain = MIN_ORDER - total;
        btn.disabled = true;
        btn.textContent = won(remain) + ' 더 담아야 주문돼요';
        bh.textContent = '최소 주문 12,000원 (' + won(remain) + ' 더 담아주세요)';
      } else {
        btn.disabled = !!state.busy;
        btn.textContent = state.busy ? '주문 보내는 중…' : ('주문하기 · ' + won(total));
        bh.textContent = '회의실 안까지 직접 배달해 드려요';
      }
    }
    const acctAmount = $('#acctAmount');
    if (acctAmount) acctAmount.textContent = won(total);
  }

  function updatePaymentUI() {
    const checked = document.querySelector('input[name="pay"]:checked');
    const val = checked ? checked.value : 'card_on_delivery';
    const box = $('#acctBox');
    if (box) box.hidden = val !== 'transfer';
    const acctAmount = $('#acctAmount');
    if (acctAmount) acctAmount.textContent = won(cartTotal());
  }

  function setStep(step) {
    state.step = step;
    const hero = $('#hero');
    if (hero) hero.hidden = step !== 'menu';
    const vm = $('#viewMenu'), vc = $('#viewCheckout'), vt = $('#viewTrack');
    if (vm) vm.hidden = step !== 'menu';
    if (vc) vc.hidden = step !== 'checkout';
    if (vt) vt.hidden = step !== 'track';
    updateCartUI();
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  /* ================= 배달 정보 입력 ================= */
  function selectBuilding(val) {
    state.building = val;
    $$('#buildingSeg button').forEach(function (b) {
      b.classList.toggle('active', b.dataset.building === val);
    });
    const other = val === OTHER_BUILDING;
    const inp = $('#fBuildingOther');
    if (inp) {
      inp.hidden = !other;
      if (other) setTimeout(function () { try { inp.focus(); } catch (e) {} }, 40);
    }
    setFieldErr('fieldBuilding', 'errBuilding', '');
  }
  function setFieldErr(fieldId, errId, msg) {
    const f = document.getElementById(fieldId);
    const e = document.getElementById(errId);
    if (f) f.classList.toggle('err', !!msg);
    if (e) { e.hidden = !msg; e.textContent = msg || ''; }
  }
  function clearAllErrors() {
    [['fieldBuilding', 'errBuilding'], ['fieldFloor', 'errFloor'], ['fieldRoom', 'errRoom'], ['fieldName', 'errName'], ['fieldPhone', 'errPhone']]
      .forEach(function (p) { setFieldErr(p[0], p[1], ''); });
  }
  function readForm() {
    const otherVal = ($('#fBuildingOther') ? $('#fBuildingOther').value : '').trim();
    const building = state.building === OTHER_BUILDING ? otherVal : state.building;
    const checked = document.querySelector('input[name="pay"]:checked');
    return {
      building: building,
      floor: ($('#fFloor') ? $('#fFloor').value : '').trim(),
      room: ($('#fRoom') ? $('#fRoom').value : '').trim(),
      name: ($('#fName') ? $('#fName').value : '').trim(),
      phone: ($('#fPhone') ? $('#fPhone').value : '').trim(),
      request: ($('#fRequest') ? $('#fRequest').value : '').trim(),
      payment: checked ? checked.value : 'card_on_delivery'
    };
  }
  function validateForm(d) {
    clearAllErrors();
    let ok = true;
    let first = null;
    function fail(fieldId, errId, msg) {
      setFieldErr(fieldId, errId, msg);
      if (ok && !first) first = fieldId;
      ok = false;
    }
    if (!d.building) fail('fieldBuilding', 'errBuilding', state.building === OTHER_BUILDING ? '건물명을 입력해 주세요' : '건물을 선택해 주세요');
    if (!d.floor) fail('fieldFloor', 'errFloor', '층을 입력해 주세요 (예: 12층)');
    if (!d.room) fail('fieldRoom', 'errRoom', '호실 또는 회의실명을 입력해 주세요');
    if (!d.name) fail('fieldName', 'errName', '주문자 이름(또는 회사·팀명)을 입력해 주세요');
    const digits = d.phone.replace(/[^0-9]/g, '');
    if (!d.phone) fail('fieldPhone', 'errPhone', '연락처를 입력해 주세요');
    else if (digits.length < 8 || digits.length > 12) fail('fieldPhone', 'errPhone', '연락처를 정확히 입력해 주세요 (예: 010-1234-5678)');
    if (first) {
      const el = document.getElementById(first);
      if (el && el.scrollIntoView) { try { el.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }
    }
    return ok;
  }
  function resetForm() {
    ['fFloor', 'fRoom', 'fName', 'fPhone', 'fRequest'].forEach(function (id) {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    const inp = $('#fBuildingOther');
    if (inp) inp.value = '';
    selectBuilding(BUILDINGS[0]);
    const card = document.querySelector('input[name="pay"][value="card_on_delivery"]');
    if (card) card.checked = true;
    updatePaymentUI();
    clearAllErrors();
  }

  function toOrderItem(line) {
    return {
      menu_id: line.menu_id,
      name: line.name,
      temp: line.temp,
      size: line.size,
      size_label: line.size_label,
      bean: line.bean,
      bean_label: line.bean_label,
      shots: line.shots,
      less: !!line.less,
      ice: line.ice,
      qty: line.qty,
      unit_price: line.unit_price,
      line_total: line.line_total,
      summary: line.summary
    };
  }

  async function submitOrder() {
    if (state.busy) return;
    const total = cartTotal();
    if (!state.cart.length) { toast('메뉴를 먼저 담아주세요'); return; }
    if (total < MIN_ORDER) {
      toast('최소 주문 12,000원 · ' + won(MIN_ORDER - total) + ' 더 담아주세요');
      return;
    }
    const d = readForm();
    if (!validateForm(d)) { toast('배달 정보를 확인해 주세요'); return; }

    state.busy = true;
    updateCartUI();
    try {
      const res = await CO.createOrder({
        items: state.cart.map(toOrderItem),
        total: total,
        building: d.building,
        floor: d.floor,
        room: d.room,
        customer_name: d.name,
        phone: d.phone,
        request: d.request,
        payment_method: d.payment
      });
      state.trackOrder = res.order;
      state.orderSource = res.source;
      state.lastOrderNo = res.order.order_no;
      state.cart = [];
      saveCart();
      CO.lsSet(CO.LS_MY_ORDER, res.order.id);
      state.busy = false;
      setStep('track');
      renderTrack();
      startTracking();
      toast('주문이 접수됐어요! 주문번호 ' + res.order.order_no);
      resetForm();
    } catch (e) {
      console.warn('[cafe-order] 주문 전송 실패', e);
      state.busy = false;
      updateCartUI();
      toast('주문 전송에 실패했어요. 잠시 후 다시 시도해 주세요.');
    }
  }

  /* ================= 주문 완료 · 실시간 상태 ================= */
  async function copyAccount() {
    const ok = await CO.copyText(BANK.number);
    toast(ok ? ('계좌번호를 복사했어요 · ' + BANK.bank + ' ' + BANK.number) : '복사에 실패했어요. 계좌번호를 길게 눌러 직접 복사해 주세요.');
  }

  function renderTrack() {
    const el = $('#viewTrack');
    if (!el) return;
    const o = state.trackOrder;
    if (!o) {
      el.innerHTML = '<div class="card cart-empty"><b>주문 정보를 찾을 수 없어요</b>새 주문을 시작해 주세요.' +
        '<button type="button" class="btn block" id="btnNewOrder" style="margin-top:12px">메뉴 보러 가기</button></div>';
      return;
    }
    const cur = CO.statusIndex(o.status);
    const st = CO.statusInfo(o.status);
    const timeAt = {};
    (o.status_log || []).forEach(function (l) { if (l && !timeAt[l.status]) timeAt[l.status] = l.at; });

    const stepsHtml = STATUSES.map(function (s, i) {
      const cls = i < cur ? 'done' : (i === cur ? 'active' : '');
      const dot = i < cur ? '✓' : String(i + 1);
      const t = timeAt[s.id] ? CO.hm(timeAt[s.id]) : '';
      return '<li class="st-step ' + cls + '">' +
        '<span class="st-dot">' + dot + '</span>' +
        '<span class="st-body"><span class="st-label">' + esc(s.label) + '</span><span class="st-time">' + esc(t) + '</span></span>' +
      '</li>';
    }).join('');

    let payHtml;
    if (o.payment_method === 'transfer') {
      payHtml = '<div class="card">' +
        '<div class="card-title">🏦 계좌이체 안내</div>' +
        '<div class="acct-box" style="margin-top:10px">' +
          '<div class="acct-top"><span>' + esc(BANK.bank) + '</span><span>예금주 ' + esc(BANK.holder) + '</span></div>' +
          '<div class="acct-num">' + esc(BANK.number) + '</div>' +
          '<button type="button" class="btn cyan" id="btnCopyAcctTrack">📋 계좌번호 복사</button>' +
          '<p class="acct-note">주문 금액 <b>' + won(o.total) + '</b>을 위 계좌로 이체해 주세요.<br>입금 확인 후 제조를 시작합니다.</p>' +
        '</div>' +
      '</div>';
    } else {
      payHtml = '<div class="card">' +
        '<div class="card-title">💳 현장 카드결제</div>' +
        '<p class="sec-sub" style="margin-top:4px">배달 시 휴대용 카드 단말기로 결제해 주세요. (' + won(o.total) + ')</p>' +
      '</div>';
    }

    const itemsHtml = (o.items || []).map(function (it) {
      const sizeNote = it.size === 'large' ? ' · 1L' : '';
      return '<li class="oi">' +
        '<span class="oi-main"><span class="oi-name">' + esc(it.name) + ' <em style="font-style:normal;color:var(--sapi-ink);font-weight:800">' + esc(it.temp) + esc(sizeNote) + '</em></span>' +
        '<span class="oi-opt">' + esc(it.summary) + '</span></span>' +
        '<span class="oi-qty">× ' + Number(it.qty || 0) + '</span>' +
        '<span class="oi-total">' + won(it.line_total) + '</span>' +
      '</li>';
    }).join('');

    const placeBits = [o.building, o.floor, o.room].filter(Boolean).map(esc).join(' ');
    const demoNote = state.orderSource === 'local'
      ? '<p class="demo-note">※ 지금은 로컬 데모 모드예요. 이 주문은 이 기기에만 저장돼요.</p>' : '';

    el.innerHTML = '' +
      '<div class="card track-hero">' +
        '<div class="track-store">' + esc(CO.STORE.name) + '</div>' +
        '<div class="track-no">주문번호 <b>' + esc(o.order_no) + '</b></div>' +
        '<div class="track-status"><span class="ico">' + st.icon + '</span><span>' + esc(st.label) + '</span></div>' +
        '<p class="track-desc">' + esc(st.desc) + '</p>' +
        '<ol class="stepper" aria-label="주문 진행 상태">' + stepsHtml + '</ol>' +
      '</div>' +
      payHtml +
      '<div class="card">' +
        '<div class="card-title">🧾 주문 내역</div>' +
        '<ul class="oi-list">' + itemsHtml + '</ul>' +
        '<div class="total-row"><span>총 ' + (o.items || []).reduce(function (s, it) { return s + Number(it.qty || 0); }, 0) + '잔</span><b>' + won(o.total) + '</b></div>' +
      '</div>' +
      '<div class="card">' +
        '<div class="card-title">📍 배달 정보</div>' +
        '<dl class="info-list">' +
          '<dt>배달 장소</dt><dd>' + (placeBits || '-') + '</dd>' +
          '<dt>주문자</dt><dd>' + esc(o.customer_name || '-') + '</dd>' +
          '<dt>연락처</dt><dd>' + esc(o.phone || '-') + '</dd>' +
          (o.request ? '<dt>요청사항</dt><dd>' + esc(o.request) + '</dd>' : '') +
          '<dt>결제 방법</dt><dd>' + esc(CO.paymentLabel(o.payment_method)) + '</dd>' +
        '</dl>' +
      '</div>' +
      '<button type="button" class="btn ghost block" id="btnNewOrder">+ 새 주문하기</button>' +
      demoNote;

    if (state.step !== 'track') setStep('track');
  }

  function stopTracking() {
    if (state.watcher) { try { state.watcher.stop(); } catch (e) {} state.watcher = null; }
  }
  function startTracking() {
    stopTracking();
    state.watcher = CO.watchOrders(function (res) {
      if (!state.trackOrder || res.error || !res.orders) return;
      const found = res.orders.find(function (o) { return o.id === state.trackOrder.id; });
      if (!found) return;
      const prev = state.trackOrder;
      if (prev.status === found.status && prev.updated_at === found.updated_at) return;
      state.trackOrder = found;
      if (state.step === 'track') renderTrack();
      if (CO.statusIndex(found.status) > CO.statusIndex(prev.status)) {
        toast('주문 상태: ' + CO.statusInfo(found.status).label);
      }
    }, { interval: CO.hasSupabase() ? 4000 : 1500 });
  }

  function startNewOrder() {
    stopTracking();
    CO.lsSet(CO.LS_MY_ORDER, '');
    state.trackOrder = null;
    setStep('menu');
    renderMenu();
    try { window.scrollTo(0, 0); } catch (e) {}
  }

  /* ================= 메뉴 자동 새로고침 (사장님이 가격/품절을 바꾸면 반영) ================= */
  async function refreshMenuSilently() {
    if (state.sheet || state.step === 'track' || state.menuRefreshing) return;
    state.menuRefreshing = true;
    try {
      const m = await CO.loadMenu();
      if (JSON.stringify(m.menu) !== JSON.stringify(state.menu)) {
        state.menu = m.menu;
        state.source = m.source;
        if (state.step === 'menu') renderMenu();
      }
    } catch (e) { /* 무시 */ } finally { state.menuRefreshing = false; }
  }

  /* ================= 이벤트 ================= */
  function bindEvents() {
    const btnCart = $('#btnCart');
    if (btnCart) btnCart.addEventListener('click', function () {
      if (state.step === 'track') return;
      if (!state.cart.length) { toast('장바구니가 비어 있어요'); return; }
      if (state.step !== 'checkout') { setStep('checkout'); renderCheckout(); }
      const box = $('#minOrderBox');
      if (box && box.scrollIntoView) { try { box.scrollIntoView({ behavior: 'smooth', block: 'center' }); } catch (e) {} }
    });

    const btnBackMenu = $('#btnBackMenu');
    if (btnBackMenu) btnBackMenu.addEventListener('click', function () { setStep('menu'); });

    const btnGo = $('#btnGoCheckout');
    if (btnGo) btnGo.addEventListener('click', function () {
      if (!state.cart.length) { toast('메뉴를 먼저 담아주세요'); return; }
      setStep('checkout');
      renderCheckout();
    });

    const btnSubmit = $('#btnSubmit');
    if (btnSubmit) btnSubmit.addEventListener('click', submitOrder);

    const menuList = $('#menuList');
    if (menuList) menuList.addEventListener('click', function (ev) {
      const card = ev.target.closest('[data-menu]');
      if (!card) return;
      openSheet(card.dataset.menu);
    });

    /* 옵션 시트 */
    const sheetWrap = $('#sheetWrap');
    if (sheetWrap) sheetWrap.addEventListener('click', function (ev) {
      if (!state.sheet) return;
      if (ev.target.closest('[data-close]')) { closeSheet(); return; }
      if (ev.target.closest('#btnAddCart')) { addSheetToCart(); return; }
      const qbtn = ev.target.closest('[data-qty]');
      if (qbtn) {
        const delta = Number(qbtn.dataset.qty) || 0;
        state.sheet.qty = Math.max(1, Math.min(99, state.sheet.qty + delta));
        renderSheet();
        return;
      }
      const toggle = ev.target.closest('[data-toggle="less"]');
      if (toggle) { state.sheet.less = !state.sheet.less; renderSheet(); return; }
      const optBtn = ev.target.closest('[data-opt] button');
      if (optBtn) {
        if (optBtn.disabled) return;
        const group = optBtn.parentElement;
        const opt = group && group.dataset ? group.dataset.opt : '';
        const val = optBtn.dataset.val;
        if (!opt) return;
        if (opt === 'shots') state.sheet.shots = Number(val) || 0;
        else if (opt === 'temp' || opt === 'size' || opt === 'bean' || opt === 'ice') state.sheet[opt] = val;
        if (opt === 'size' && val === 'large') state.sheet.temp = 'ICE';
        renderSheet();
      }
    });

    /* 장바구니 수량/삭제 */
    const cartList = $('#cartList');
    if (cartList) cartList.addEventListener('click', function (ev) {
      if (ev.target.closest('#btnEmptyMenu')) { setStep('menu'); return; }
      const act = ev.target.closest('[data-cart]');
      if (!act) return;
      const row = act.closest('.cart-item');
      if (!row) return;
      const key = row.dataset.key;
      const line = state.cart.find(function (l) { return l.key === key; });
      if (!line) return;
      const kind = act.dataset.cart;
      if (kind === 'inc') line.qty = Math.min(99, line.qty + 1);
      else if (kind === 'dec') line.qty = Math.max(1, line.qty - 1);
      else if (kind === 'remove') state.cart = state.cart.filter(function (l) { return l.key !== key; });
      line.line_total = line.unit_price * line.qty;
      saveCart();
      renderCheckout();
    });

    /* 건물 선택 */
    const bseg = $('#buildingSeg');
    if (bseg) bseg.addEventListener('click', function (ev) {
      const b = ev.target.closest('button[data-building]');
      if (!b) return;
      selectBuilding(b.dataset.building);
    });

    /* 결제 방법 */
    document.addEventListener('change', function (ev) {
      if (ev.target && ev.target.matches && ev.target.matches('input[name="pay"]')) updatePaymentUI();
    });

    /* 계좌번호 복사 */
    document.addEventListener('click', function (ev) {
      if (ev.target.closest('#btnCopyAcct') || ev.target.closest('#btnCopyAcctTrack')) copyAccount();
      if (ev.target.closest('#btnNewOrder')) startNewOrder();
    });

    /* 오류 문구 지우기 */
    const errMap = {
      fBuildingOther: ['fieldBuilding', 'errBuilding'],
      fFloor: ['fieldFloor', 'errFloor'],
      fRoom: ['fieldRoom', 'errRoom'],
      fName: ['fieldName', 'errName'],
      fPhone: ['fieldPhone', 'errPhone']
    };
    ['fBuildingOther', 'fFloor', 'fRoom', 'fName', 'fPhone'].forEach(function (id) {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', function () {
        const m = errMap[id];
        if (m) setFieldErr(m[0], m[1], '');
      });
    });

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape' && state.sheet) closeSheet();
    });
  }

  /* ================= 초기화 ================= */
  async function init() {
    bindEvents();
    const m = await CO.loadMenu();
    state.menu = m.menu;
    state.source = m.source;
    state.cart = loadCart();
    state.building = BUILDINGS[0];
    renderMenu();
    selectBuilding(BUILDINGS[0]);
    renderCheckout();
    updatePaymentUI();

    /* 진행 중인 주문이 있으면 이어서 상태 화면을 보여 준다 */
    const myId = CO.lsGet(CO.LS_MY_ORDER, '');
    if (myId) {
      try {
        const o = await CO.getOrder(myId);
        if (o && o.status !== 'done') {
          state.trackOrder = o;
          state.orderSource = CO.hasSupabase() ? 'supabase' : 'local';
          setStep('track');
          renderTrack();
          startTracking();
          registerSW();
          return;
        }
        if (o && o.status === 'done') CO.lsSet(CO.LS_MY_ORDER, '');
      } catch (e) { console.warn('[cafe-order] 이전 주문 확인 실패', e); }
    }

    setStep('menu');
    registerSW();

    window.addEventListener('focus', refreshMenuSilently);
    document.addEventListener('visibilitychange', function () { if (!document.hidden) refreshMenuSilently(); });
  }

  function registerSW() {
    if ('serviceWorker' in navigator) {
      try { navigator.serviceWorker.register('./sw.js').catch(function () {}); } catch (e) {}
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
