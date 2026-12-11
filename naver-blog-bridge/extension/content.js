/* =====================================================================
 * 네이버 블로그 자동 발행 브리지 — content.js (v2.0.0)
 * 네이버 블로그 글쓰기 화면(SmartEditor ONE)을 “사람이 직접 쓰는 것과 똑같이” 조작합니다.
 *
 *  - 제목/본문 : 진짜 마우스 클릭(chrome.debugger)으로 칸을 잡고,
 *               진짜 키보드 입력(Input.insertText)으로 타이핑
 *  - 본문 서식 : 클립보드에 HTML(text/html)을 담고 진짜 Ctrl+V → 굵게·초록 강조·링크·줄바꿈 유지
 *               (클립보드를 못 쓰면 숨긴 영역 복사 → Ctrl+V, 그다음은 한 줄씩 타이핑)
 *  - 이미지   : 클립보드에 PNG 로 담아 Ctrl+V (백그라운드에서 미리 내려받음)
 *  - 버튼     : 임시저장·발행·공개설정·카테고리·태그도 진짜 클릭·타이핑
 *  - draft    : 임시저장 버튼 클릭
 *  - publish  : 발행 → 공개설정·카테고리·태그 → 최종 발행
 *
 * v1.x 의 합성 이벤트(dispatchEvent, execCommand, ClipboardEvent)는 에디터가 무시했기 때문에
 * v2.0.0 부터는 모든 입력을 DevTools Protocol 로 “진짜 입력”으로 보냅니다.
 * ===================================================================== */
(() => {
  'use strict';

  if (window.__nbbContentLoaded) return;
  window.__nbbContentLoaded = true;

  let state = 'idle'; // idle | running | done | failed
  let running = false;
  let currentPost = null;

  /* ------------------------------------------------------------- 공통 유틸 */

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function send(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (res) => {
          void chrome.runtime.lastError;
          resolve(res || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  const log = (m) => { send({ type: 'bridge:log', message: m }); };
  const status = (s, m) => { send({ type: 'bridge:status', state: s, message: m }); };

  /* ------------------------------------------ 실제 마우스·키보드 입력 (CDP) */
  /*
   * 스마트에디터 ONE 은 dispatchEvent 로 만든 합성 이벤트(isTrusted:false)를 무시합니다.
   * 그래서 background.js 가 chrome.debugger 로 “진짜” 클릭·타이핑·붙여넣기를 대신 해 줍니다.
   * 아래 함수가 그 통로이고, 안 되면 예전(합성 이벤트) 방식으로 넘어갑니다.
   */

  const normLen = (s) => String(s || '').replace(/[\s\u200b]/g, '').length;
  const normText = (s) => String(s || '').replace(/[\s\u200b]/g, '');

  async function cdpClickPoint(pt) {
    const res = await send({ type: 'bridge:cdpClick', x: pt.x, y: pt.y });
    return !!(res && res.ok);
  }

  async function cdpTypeText(text) {
    const res = await send({ type: 'bridge:cdpType', text: String(text == null ? '' : text) });
    return !!(res && res.ok);
  }

  async function cdpPasteNow() {
    const res = await send({ type: 'bridge:cdpPaste' });
    return !!(res && res.ok);
  }

  async function cdpKeyPress(key) {
    const res = await send({ type: 'bridge:cdpKey', key });
    return !!(res && res.ok);
  }

  // iframe 안에서 돌 때도 top 화면 기준 좌표를 구한다.
  function frameOffset() {
    let x = 0;
    let y = 0;
    let win = window;
    for (let i = 0; i < 8; i += 1) {
      let fe = null;
      try { fe = win.frameElement; } catch (e) { fe = null; }
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      x += r.left;
      y += r.top;
      try {
        if (!win.parent || win.parent === win) break;
        win = win.parent;
      } catch (e) { break; }
      if (win === win.top) break;
    }
    return { x, y };
  }

  function viewportPoint(el) {
    const r = el.getBoundingClientRect();
    let x = r.left + Math.min(Math.max(r.width / 2, 6), 60);
    if (x > r.right - 4) x = r.left + 4;
    let y = r.top + r.height / 2;
    if (!Number.isFinite(y) || y < r.top + 3) y = r.top + 3;
    if (y > r.bottom - 3) y = r.bottom - 3;
    const off = frameOffset();
    return { x: Math.round(off.x + x), y: Math.round(off.y + y) };
  }

  async function ensureInView(el) {
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) { /* 무시 */ }
    await sleep(150);
  }

  // 진짜 마우스 클릭. 디버거를 못 쓰면 예전 방식으로 대신한다.
  async function press(el) {
    if (!el) return false;
    await ensureInView(el);
    const ok = await cdpClickPoint(viewportPoint(el));
    if (ok) return true;
    clickEl(el);
    return false;
  }

  // 시스템 클립보드에 HTML 을 담는다 (실패하면 false)
  async function writeClipboardHtml(html, plain) {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function') return false;
      if (typeof window.ClipboardItem !== 'function') return false;
      const item = new window.ClipboardItem({
        'text/html': new Blob([String(html || '')], { type: 'text/html' }),
        'text/plain': new Blob([String(plain || '')], { type: 'text/plain' }),
      });
      await navigator.clipboard.write([item]);
      return true;
    } catch (e) {
      return false;
    }
  }

  // 클립보드 API 가 막혔을 때: 숨긴 편집 영역을 전체선택해 execCommand('copy')
  function copyHtmlBySelection(html) {
    let holder = null;
    try {
      holder = document.createElement('div');
      holder.setAttribute('contenteditable', 'true');
      holder.style.cssText = 'position:fixed;left:-10000px;top:0;width:640px;opacity:0.01;pointer-events:none;';
      holder.innerHTML = String(html || '');
      document.body.appendChild(holder);
      const range = document.createRange();
      range.selectNodeContents(holder);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      const ok = document.execCommand('copy');
      sel.removeAllRanges();
      return !!ok;
    } catch (e) {
      return false;
    } finally {
      if (holder && holder.parentNode) holder.parentNode.removeChild(holder);
      try { window.getSelection().removeAllRanges(); } catch (e) { /* 무시 */ }
    }
  }

  function htmlToPlain(html) {
    const s = String(html || '');
    if (!s) return '';
    const div = document.createElement('div');
    div.innerHTML = s
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|blockquote)>/gi, '\n');
    return String(div.innerText || div.textContent || '')
      .replace(/\u00a0/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  }

  async function waitBodyGrow(beforeLen, timeout) {
    return !!(await waitFor(() => normLen(bodyText()) > beforeLen, timeout || 1500, 300));
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) return false;
    return true;
  }

  async function waitFor(fn, timeout = 15000, interval = 400) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      let v = null;
      try { v = fn(); } catch (e) { v = null; }
      if (v) return v;
      await sleep(interval);
    }
    return null;
  }

  function textOf(el) {
    if (!el) return '';
    try {
      const clone = el.cloneNode(true);
      clone.querySelectorAll('.se-placeholder, [class*="placeholder"]').forEach((p) => p.remove());
      return (clone.innerText || clone.textContent || '').replace(/\u200b/g, '').trim();
    } catch (e) {
      return (el.innerText || '').replace(/\u200b/g, '').trim();
    }
  }

  function clickEl(el) {
    if (!el) return false;
    try { el.scrollIntoView({ block: 'center', inline: 'center' }); } catch (e) {}
    const r = el.getBoundingClientRect();
    const x = r.left + Math.min(Math.max(r.width / 2, 4), 60);
    const y = r.top + Math.max(r.height / 2, 4);
    const opts = { bubbles: true, cancelable: true, view: window, clientX: x, clientY: y, button: 0 };
    try {
      el.dispatchEvent(new PointerEvent('pointerdown', opts));
      el.dispatchEvent(new MouseEvent('mousedown', opts));
      el.dispatchEvent(new PointerEvent('pointerup', opts));
      el.dispatchEvent(new MouseEvent('mouseup', opts));
      el.dispatchEvent(new MouseEvent('click', opts));
    } catch (e) {
      try { el.click(); } catch (e2) {}
    }
    return true;
  }

  function editableOf(root) {
    if (!root) return null;
    if (root.isContentEditable) return root;
    const inside = root.querySelector && root.querySelector('[contenteditable="true"]');
    if (inside) return inside;
    const up = root.closest && root.closest('[contenteditable="true"]');
    return up || root;
  }

  function selectAllInside(el) {
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function placeCaretEnd(el) {
    el.focus();
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function placeCaretStart(el) {
    if (!el) return;
    try { el.focus(); } catch (e) { /* 무시 */ }
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(el);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  // 자리표시자(회색 안내문) 요소만 걷어낸다 — 입력 직전에만 사용.
  // 자리표시자가 남아 있으면 입력한 글자의 색이 회색을 물려받거나,
  // 안내 문구가 실제 글처럼 본문에 섮이는 일이 생긴다.
  function stripPlaceholder(el) {
    try { el.querySelectorAll('.se-placeholder').forEach((ph) => ph.remove()); } catch (e) { /* 무시 */ }
  }

  // 자리표시자 요소는 남겨 두고 안내 문구(“제목”, “본문을 입력하세요”)만 지운다.
  // 내용이 들어간 뒤에 에디터가 안내 문구를 그대로 남겨 두면 글로 같이 올라갈 수 있기 때문.
  // - 에디터 내부 참조를 깨지 않도록 요소는 remove() 하지 않는다.
  // - 안내 문구로 보이는 글자만 지우고, 그 안에 든 진짜 내용은 건드리지 않는다.
  function clearHintText(el) {
    try {
      if (!el || !el.querySelectorAll) return;
      el.querySelectorAll('.se-placeholder').forEach((ph) => {
        const hint = String(ph.textContent || '').trim();
        if (!hint) return;
        if (!/^(제목|본문(을|을\s*)?.*)$/.test(hint)) return;
        const whole = String(el.textContent || '').trim();
        if (normText(whole) === normText(hint)) return; // 아직 내용이 없으면 그대로 둠
        ph.textContent = '';
        try { ph.style.color = ''; } catch (e) { /* 무시 */ }
      });
    } catch (e) { /* 무시 */ }
  }

  function firePaste(el, html, text) {
    const dt = new DataTransfer();
    if (html != null) dt.setData('text/html', html);
    if (text != null) dt.setData('text/plain', text);
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }

  function firePasteFiles(el, files) {
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    el.dispatchEvent(ev);
  }

  function dataUrlToBlob(dataUrl) {
    const [head, b64] = String(dataUrl).split(',');
    const mime = (head.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    const bin = atob(b64 || '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }

  function findByText(re, opts) {
    const o = opts || {};
    const root = o.root || document;
    const tags = o.tags || 'button, a, [role="button"], label, input[type="button"], input[type="submit"], span, strong, em, li';
    const found = [];
    root.querySelectorAll(tags).forEach((el) => {
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!t || t.length > 24) return;
      if (!re.test(t)) return;
      if (!isVisible(el)) return;
      found.push(el);
    });
    found.sort((a, b) => (a.children.length - b.children.length));
    return found;
  }

  function clickableOf(el) {
    if (!el) return null;
    return el.closest('button, a, [role="button"], label') || el;
  }

  /* --------------------------------------------------------- 편집기 요소 찾기 */

  function findTitleEl() {
    const sels = [
      '.se-title-text .se-text-paragraph',
      '.se-documentTitle .se-text-paragraph',
      '.se-title-text [contenteditable="true"]',
      '.se-documentTitle [contenteditable="true"]',
      '.se-title-text',
      '[data-a11y-title="제목"]',
      '.se-documentTitle',
    ];
    for (const s of sels) {
      const el = document.querySelector(s);
      if (el && isVisible(el)) return el;
    }
    return null;
  }

  function isInsideTitle(el) {
    if (!el || !el.closest) return false;
    if (el.closest('.se-documentTitle, .se-title-text, [data-a11y-title="제목"]')) return true;
    const t = findTitleEl();
    if (t && (t === el || t.contains(el))) return true;
    return false;
  }

  function textComponents() {
    return Array.from(document.querySelectorAll('.se-component.se-text')).filter((c) => !isInsideTitle(c));
  }

  function findBodyEl() {
    const comps = textComponents();
    if (comps.length) {
      const last = comps[comps.length - 1];
      const ps = last.querySelectorAll('.se-text-paragraph');
      return ps.length ? ps[ps.length - 1] : last;
    }
    const selectors = [
      '.se-main-container .se-text-paragraph',
      '.se-main-container [contenteditable="true"]',
      '.se-content [contenteditable="true"]',
      '.se-module-text .se-text-paragraph',
      '.se-component [contenteditable="true"]',
    ];
    for (const s of selectors) {
      const list = Array.from(document.querySelectorAll(s)).filter((el) => {
        if (isInsideTitle(el) || !isVisible(el)) return false;
        const r = el.getBoundingClientRect();
        return r.width > 120;
      });
      if (list.length) return list[list.length - 1];
    }
    const phs = Array.from(document.querySelectorAll('.se-placeholder')).filter((el) => !isInsideTitle(el) && isVisible(el));
    if (phs.length) return phs[phs.length - 1];
    return null;
  }

  // 본문 첫 문단 (새 글에서는 비어 있는 첫 번째 입력 칸)
  function firstBodyEl() {
    const comps = textComponents();
    if (comps.length) {
      const ps = comps[0].querySelectorAll('.se-text-paragraph');
      return ps.length ? ps[0] : comps[0];
    }
    const selectors = [
      '.se-main-container .se-text-paragraph',
      '.se-main-container [contenteditable="true"]',
      '.se-content [contenteditable="true"]',
      '.se-module-text .se-text-paragraph',
      '.se-component [contenteditable="true"]',
    ];
    for (const s of selectors) {
      const el = Array.from(document.querySelectorAll(s)).find((n) => {
        if (isInsideTitle(n) || !isVisible(n)) return false;
        const r = n.getBoundingClientRect();
        return r.width > 120;
      });
      if (el) return el;
    }
    const ph = Array.from(document.querySelectorAll('.se-placeholder')).find((n) => !isInsideTitle(n) && isVisible(n));
    if (ph) return ph;
    return null;
  }

  function bodyText() {
    const comps = textComponents();
    if (comps.length) {
      return comps.map((c) => textOf(c)).join('\n').trim();
    }
    const fallback = Array.from(document.querySelectorAll('.se-main-container .se-text-paragraph, .se-main-container [contenteditable="true"]'))
      .filter((el) => !isInsideTitle(el));
    if (fallback.length) {
      return fallback.map((c) => textOf(c)).join('\n').trim();
    }
    const mc = document.querySelector('.se-main-container');
    if (mc) {
      const t = textOf(mc);
      const tEl = findTitleEl();
      const tt = tEl ? textOf(tEl) : '';
      const rest = (tt && t.includes(tt) ? t.replace(tt, '') : t).replace(/본문을\s*입력하세요/g, '').trim();
      if (normLen(rest) >= 20) return rest;
    }
    return '';
  }

  function imageCount() {
    return document.querySelectorAll('.se-component.se-image, .se-image, .se-module-image img, img.se-image').length;
  }

  function hasEditor() {
    return !!(findTitleEl() || document.querySelector('.se-component') || document.querySelector('.se-text-paragraph'));
  }

  /* ------------------------------------------------------------- 팝업 처리 */

  function findPopupByText(re) {
    const roots = Array.from(document.querySelectorAll(
      '.se-popup, .se-popup-dim, .layer_popup, [role="dialog"], .se-modal, .se-layer, div[class*="popup"]'
    ));
    for (const el of roots) {
      if (!isVisible(el)) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ');
      if (re.test(t)) return el;
    }
    // 팝업 클래스가 바뀌었을 때: 화면 중앙에 뜬 안내 문구로 찾기
    const loose = Array.from(document.querySelectorAll('div, section'));
    for (const el of loose) {
      if (!isVisible(el)) continue;
      const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t.length > 160) continue;
      if (re.test(t)) return el;
    }
    return null;
  }

  async function confirmDialogs() {
    for (let i = 0; i < 3; i += 1) {
      const p = findPopupByText(/(확인|정말|하시겠습니까|삭제|취소)/);
      if (!p) return;
      const btn = findByText(/^(확인|예|저장|계속)$/, { root: p })[0];
      if (!btn) return;
      await press(clickableOf(btn));
      await sleep(900);
    }
  }

  async function dismissResumePopup() {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const p = findPopupByText(/작성\s*중인\s*글|이어서\s*작성|불러오시겠|임시\s*저장된\s*글/);
      if (!p) return;
      const btn = findByText(/새\s*글|새로\s*작성|취소|닫기/, { root: p })[0];
      if (!btn) return;
      await log('작성 중인 글 팝업을 닫았습니다.');
      await press(clickableOf(btn));
      await sleep(1400);
      const p2 = findPopupByText(/삭제|취소\s*하시겠|정말/);
      if (p2) {
        const ok = findByText(/^(확인|예)$/, { root: p2 })[0];
        if (ok) { await press(clickableOf(ok)); await sleep(1000); }
      }
      // 팝업이 사라졌는지 확인
      if (!findPopupByText(/작성\s*중인\s*글/)) return;
    }
  }

  /* --------------------------------------------------------------- 제목 넣기 */

  async function fillTitle(title) {
    if (!title) return true;
    const root = await waitFor(findTitleEl, 25000, 500);
    if (!root) throw new Error('제목 입력 칸을 찾지 못했습니다.');
    const want = normText(title);

    let el = editableOf(findTitleEl() || root);
    if (normText(textOf(el)) === want) {
      await log('제목이 이미 입력되어 있어 건너뜁니다.');
      return true;
    }

    for (let attempt = 1; attempt <= 2; attempt += 1) {
      // 1) 제목 컴포넌트를 진짜 마우스로 클릭 (스마트에디터가 제목을 “활성 컴포넌트”로 인식)
      const wrap = (findTitleEl() || root).closest('.se-title-text, .se-documentTitle') || root;
      const ph = wrap.querySelector && wrap.querySelector('.se-placeholder');
      if (ph && isVisible(ph)) await press(ph);
      await press(editableOf(findTitleEl() || root));
      await sleep(300);

      // 2) 제목 칸 안을 정리한다.
      //    - 기존 글이 있으면 전체 선택 → 새 입력으로 대체
      //    - 빈 칸이면 회색 자리표시자(“제목”)를 걷어내고 커서를 둔다
      const target = editableOf(findTitleEl() || root);
      if (!target) continue;
      try {
        if (normText(textOf(target))) {
          selectAllInside(target);
        } else {
          stripPlaceholder(target);
          placeCaretEnd(target);
        }
      } catch (e) {
        try { placeCaretEnd(target); } catch (e2) { /* 무시 */ }
      }
      await sleep(120);

      // 3) 진짜 키보드로 입력
      await cdpTypeText(title);
      await sleep(500);
      // 안내 문구(“제목”)가 남아 있으면 지운다 (글로 같이 올라가지 않게)
      try { clearHintText((findTitleEl() || target).closest('.se-title-text, .se-documentTitle') || findTitleEl() || target); } catch (e) { /* 무시 */ }

      const after = textOf(editableOf(findTitleEl() || target));
      if (normText(after) === want) {
        await log(`제목 입력 완료: ${String(after).slice(0, 40)}`);
        return true;
      }
      if (attempt === 1) {
        await log(`제목 확인 중 — 다시 시도합니다. (현재: “${String(after).slice(0, 30)}”)`);
      }
    }

    // 4) 마지막 수단: 예전 합성 이벤트(안 되는 환경 대비)
    const el2 = editableOf(findTitleEl() || root);
    clickEl(el2);
    selectAllInside(el2);
    firePaste(el2, null, title);
    await sleep(800);
    try { clearHintText((findTitleEl() || el2).closest('.se-title-text, .se-documentTitle') || findTitleEl() || el2); } catch (e) { /* 무시 */ }

    const finalText = textOf(editableOf(findTitleEl() || el2));
    if (!normText(finalText)) throw new Error('제목이 입력되지 않았습니다.');
    if (normText(finalText) !== want) {
      throw new Error(`제목이 일부만 입력되었습니다. (입력됨: “${String(finalText).slice(0, 40)}”)`);
    }
    await log(`제목 입력 완료: ${String(finalText).slice(0, 40)}`);
    return true;
  }

  /* --------------------------------------------------------------- 본문 넣기 */

  // 편집기에 남아 있는 본문을 진짜 키(Backspace)로 지운다
  async function clearBodyText() {
    const paras = Array.from(document.querySelectorAll('.se-component.se-text .se-text-paragraph'));
    for (const p of paras) {
      const el = editableOf(p) || p;
      if (!el) continue;
      if (!normText(el.textContent || '')) continue;
      await press(el);
      await sleep(150);
      try { selectAllInside(el); } catch (e) { /* 무시 */ }
      await sleep(80);
      const ok = await cdpKeyPress('Backspace');
      if (!ok) {
        // 디버거를 못 쓰면 어쩔 수 없이 DOM 으로 지운다
        try { el.textContent = ''; } catch (e) { /* 무시 */ }
      }
      await sleep(220);
    }
  }

  // 제목 칸에 커서가 있는지 (본문에 글이 제목으로 새는 사고를 막는 안전장치)
  function titleActive() {
    let ae = null;
    try { ae = document.activeElement; } catch (e) { ae = null; }
    if (!ae) return false;
    return isInsideTitle(ae);
  }

  function focusedEditable() {
    let ae = null;
    try { ae = document.activeElement; } catch (e) { ae = null; }
    if (!ae) return null;
    if (ae.isContentEditable || ae.tagName === 'TEXTAREA') return ae;
    const up = ae.closest && ae.closest('[contenteditable="true"], textarea');
    if (up) return up;
    const down = ae.querySelector && ae.querySelector('[contenteditable="true"], textarea');
    if (down) return down;
    return null;
  }

  /* 편집 칸을 클래스 이름에 기대지 않고 찾는다 (네이버 에디터가 개편돼도 동작) */
  function editorCandidates() {
    const out = [];
    const push = (el) => {
      if (!el || out.indexOf(el) >= 0) return;
      try { if (!isVisible(el)) return; } catch (e) { return; }
      const r = el.getBoundingClientRect();
      if (r.width < 120 || r.height < 12) return;
      out.push(el);
    };
    const list = Array.from(document.querySelectorAll('textarea, [contenteditable="true"]'));
    // 문서에 나온 순서대로 (제목이 먼저, 본문이 다음)
    list.forEach((el) => {
      // contenteditable 안에 또 다른 contenteditable 이 있으면 바깥 것만
      let p = el.parentElement;
      let nested = false;
      while (p) {
        if (p.getAttribute && p.getAttribute('contenteditable') === 'true') { nested = true; break; }
        p = p.parentElement;
      }
      if (!nested) push(el);
    });
    return out;
  }

  function editorText(el) {
    if (!el) return '';
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return String(el.value || '');
    return String(el.innerText || el.textContent || '');
  }

  function setNativeValue(el, value) {
    try {
      const proto = el.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      desc.set.call(el, value);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function bodyParagraphs() {
    const out = [];
    textComponents().forEach((c) => {
      const ps = c.querySelectorAll('.se-text-paragraph');
      if (ps.length) ps.forEach((p) => out.push(p));
      else out.push(c);
    });
    return out;
  }

  // 클래스에 기대지 않는 화면 글자 수(진단용)
  function pageLen() {
    const b = document.body;
    if (!b) return 0;
    return normLen(b.innerText || b.textContent || '');
  }

  function titleLen() {
    const t = findTitleEl();
    return t ? normText(textOf(t)).length : 0;
  }

  // 본문으로 쓸 편집 칸을 고른다 (제목 칸은 제외)
  function pickBodyEditors() {
    const titleEl = findTitleEl();
    const titleEditable = titleEl ? editableOf(titleEl) : null;
    return editorCandidates().filter((el) => {
      if (titleEditable && (el === titleEditable || el.contains(titleEditable) || titleEditable.contains(el))) return false;
      if (isInsideTitle(el)) return false;
      return true;
    });
  }

  async function focusEditorArea() {
    // 1) 제목이 아닌 편집 칸을 클릭
    const cands = pickBodyEditors();
    if (cands.length) {
      const el = cands[0];
      await press(el);
      await sleep(350);
      if (focusedEditable()) {
        try { placeCaretStart(el); } catch (e) { /* 무시 */ }
        return true;
      }
    }
    // 2) 제목 끝에서 Enter
    const tEl = editableOf(findTitleEl());
    if (tEl) {
      await press(tEl);
      await sleep(250);
      try { placeCaretEnd(tEl); } catch (e) { /* 무시 */ }
      await sleep(120);
      await cdpKeyPress('Enter');
      await sleep(800);
      if (focusedEditable()) return true;
    }
    // 3) 폭이 큰 편집 칸
    const big = editorCandidates()[0];
    if (big) {
      await press(big);
      await sleep(400);
      if (focusedEditable()) return true;
    }
    return false;
  }

  async function fillBody(html, plain) {
    const htmlText = String(html || '');
    const plainText = String(plain || '') || htmlToPlain(htmlText);
    if (!htmlText && !plainText) return true;

    // 편집기가 실제로 그려질 때까지 기다린다 (껍데기만 보고 시작하지 않게)
    await waitFor(() => editorCandidates().length > 0, 25000, 500);
    await sleep(1500);

    const wantLen = normLen(plainText);
    const pasteHtml = htmlText || `<p>${escapeHtml(plainText).replace(/\n/g, '<br>')}</p>`;
    const title0 = titleLen();

    let how = '';
    let target = null;

    for (let attempt = 1; attempt <= 3 && !how; attempt += 1) {
      const cands = pickBodyEditors();
      target = cands.length ? cands[0] : null;

      // 편집 칸이 제목 하나뿐이면 → 제목 끝에서 Enter 로 본문 칸을 만든다
      if (!target) {
        const ok = await focusEditorArea();
        if (!ok) { await sleep(600); continue; }
        const after = pickBodyEditors();
        target = after.length ? after[0] : null;
        if (!target) {
          // 한 칸짜리 편집기: 커서가 제목 칸 안이면 그 칸에 이어서 쓴다
          const fe = focusedEditable();
          if (fe) target = fe;
        }
      } else {
        await press(target);
        await sleep(350);
      }

      if (!target) {
        await log(`본문 칸을 찾지 못했습니다. (시도 ${attempt}, 편집칸 ${editorCandidates().length}개)`);
        continue;
      }

      const isField = target.tagName === 'TEXTAREA' || target.tagName === 'INPUT';
      const before = normLen(editorText(target));

      if (isField) {
        // textarea/input: 값을 직접 넣는다
        const merged = (target.value ? String(target.value) + '\n' : '') + plainText;
        if (setNativeValue(target, merged) && normLen(editorText(target)) > before + 20) {
          how = '입력칸';
          break;
        }
        target.focus();
        await cdpTypeText(plainText);
        await sleep(800);
        if (normLen(editorText(target)) > before + 20) { how = '키보드 입력'; break; }
      } else {
        try { target.focus(); } catch (e) { /* 무시 */ }
        try { placeCaretStart(target); } catch (e) { /* 무시 */ }
        await sleep(200);

        try { document.execCommand('insertHTML', false, pasteHtml); } catch (e) { /* 무시 */ }
        if (await waitFor(() => normLen(editorText(target)) > before + 20, 2500, 200)) { how = 'HTML 입력'; break; }

        try { document.execCommand('insertText', false, plainText); } catch (e) { /* 무시 */ }
        if (await waitFor(() => normLen(editorText(target)) > before + 20, 2500, 200)) { how = '글자 입력'; break; }

        await cdpTypeText(plainText);
        await sleep(1000);
        if (await waitFor(() => normLen(editorText(target)) > before + 20, 5000, 300)) { how = '키보드 입력'; break; }

        if (await writeClipboardHtml(pasteHtml, plainText)) {
          if (await cdpPasteNow()) {
            if (await waitFor(() => normLen(editorText(target)) > before + 20, 3000, 300)) { how = '붙여넣기'; break; }
          }
        }
      }
      await sleep(500);
    }

    if (!how) {
      const info = editorCandidates()
        .map((el) => `${el.tagName}.${String(el.className || '').slice(0, 14)}(${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)})`)
        .slice(0, 4).join(' ');
      throw new Error(`본문이 입력되지 않았습니다. (url=${String(location.href).slice(0, 60)}, 칸=${editorCandidates().length}, ${info}, 길이=${pageLen()})`);
    }

    // 제목 칸이 크게 늘었으면(본문이 제목으로 샌 경우) 저장하지 않는다.
    // 단, 제목과 본문이 한 칸인 에디터면 늘어나는 게 정상이라 건너뛴다.
    const titleNow = titleLen();
    const sameAsTitle = !!(target && editableOf(findTitleEl()) === target);
    if (!sameAsTitle && title0 > 0 && titleNow > title0 + 40) {
      throw new Error(`본문이 제목 칸으로 들어가 저장하지 않았습니다. (제목 ${title0}→${titleNow}자)`);
    }

    const gotLen = normLen(editorText(target));
    if (wantLen > 200 && gotLen < wantLen * 0.5) {
      throw new Error(`본문이 일부만 들어갔습니다 (${gotLen.toLocaleString()}자). 저장하지 않았습니다.`);
    }

    clearHintText(firstBodyEl());
    textComponents().forEach((comp) => {
      const all = (comp.innerText || '').replace(/\s/g, '').length;
      comp.querySelectorAll('.se-placeholder').forEach((ph) => {
        const phLen = (ph.textContent || '').replace(/\s/g, '').length;
        if (all > phLen + 3) ph.remove();
      });
    });

    await log(`본문 입력 완료 (${how} · ${gotLen.toLocaleString()}자)`);
    return true;
  }

  /* --------------------------------------------------------------- 이미지 넣기 */

  async function insertImages(urls) {
    if (!Array.isArray(urls) || !urls.length) return 0;
    await status('working', `이미지 ${urls.length}장을 내려받는 중…`);
    const res = await send({ type: 'bridge:images', urls });
    const imgs = ((res && res.images) || []).filter((i) => i && i.ok);
    const failedUrls = ((res && res.images) || []).filter((i) => i && !i.ok);
    failedUrls.forEach((f) => log(`이미지 건너뜀: ${f.url} (${f.error})`));
    if (!imgs.length) { await log('이미지를 하나도 내려받지 못해 본문만 올립니다.'); return 0; }

    await status('working', `이미지 ${imgs.length}장을 본문에 넣는 중…`);

    // 커서를 본문 맨 끝으로
    const anchor = findBodyEl() || document.querySelector('.se-component');
    if (anchor) {
      await press(editableOf(anchor));
      await sleep(250);
      try { placeCaretEnd(editableOf(findBodyEl() || anchor)); } catch (e) { /* 무시 */ }
    }
    await sleep(300);

    // 1) 진짜 붙여넣기: 클립보드에 PNG 로 담고 Ctrl+V (스마트에디터가 사진으로 인식)
    let before = imageCount();
    let inserted = 0;
    for (const img of imgs) {
      const b = imageCount();
      const ok = await pasteImageByClipboard(img.dataUrl);
      if (!ok) { await log(`이미지 1장 건너뜀 (클립보드) — ${img.url}`); continue; }
      const grew = await waitFor(() => imageCount() > b, 25000, 500);
      if (grew) {
        inserted += imageCount() - b;
        await sleep(400);
      } else {
        await log(`이미지가 들어오지 않았습니다 — ${img.url}`);
      }
    }
    if (inserted) {
      await log(`이미지 ${inserted}장 삽입 완료`);
      return inserted;
    }

    // 2) 예전 방식: 파일을 paste 이벤트로 한 번에 (되는 환경도 있음)
    const files = imgs.map((img) => {
      const blob = dataUrlToBlob(img.dataUrl);
      const ext = (String(img.mime).split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const base = String(img.name || 'image').replace(/\.[a-z0-9]{2,5}$/i, '');
      return new File([blob], `${base}.${ext}`, { type: img.mime || 'image/jpeg' });
    });
    before = imageCount();
    const hit = editableOf(findBodyEl() || document.body);
    await press(hit);
    await sleep(300);
    firePasteFiles(hit, files);
    const grew = await waitFor(() => imageCount() > before, 60000, 1000);
    if (grew) {
      await log(`이미지 ${imageCount() - before}장 삽입 완료`);
      return imageCount() - before;
    }

    await log('이미지 자동 삽입이 되지 않았습니다. 네이버에서 직접 넣어 주세요.');
    return Math.max(0, imageCount() - before);
  }

  async function pasteImageByClipboard(dataUrl) {
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.write !== 'function') return false;
      if (typeof window.ClipboardItem !== 'function') return false;
      const blob = await imageToPngBlob(dataUrl);
      if (!blob) return false;
      await navigator.clipboard.write([new window.ClipboardItem({ 'image/png': blob })]);
      await sleep(150);
      return await cdpPasteNow();
    } catch (e) {
      return false;
    }
  }

  async function imageToPngBlob(dataUrl) {
    const img = new Image();
    const loaded = await new Promise((ok) => {
      img.onload = () => ok(true);
      img.onerror = () => ok(false);
      img.src = dataUrl;
    });
    if (!loaded) return null;
    const w0 = img.naturalWidth || img.width || 1;
    const h0 = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, 1400 / Math.max(w0, h0));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w0 * scale));
    canvas.height = Math.max(1, Math.round(h0 * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok) => canvas.toBlob((b) => ok(b), 'image/png'));
  }

  /* -------------------------------------------------------------- 임시저장 */

  async function findButtonByTexts(list) {
    for (const re of list) {
      const el = findByText(re)[0];
      if (el) return clickableOf(el);
    }
    return null;
  }

  async function openMoreMenu() {
    const more = await findButtonByTexts([/^더보기$/, /^메뉴$/, /^⋯$/, /^\.\.\.$/, /^설정$/]);
    if (more) { await press(more); await sleep(1000); return true; }
    return false;
  }

  async function saveDraft() {
    await status('working', '임시저장을 누르는 중…');
    let btn = await findButtonByTexts([/^저장$/, /^임시\s*저장$/, /^임시저장$/, /^저장하기$/]);
    if (!btn) {
      await openMoreMenu();
      btn = await findButtonByTexts([/^저장$/, /^임시\s*저장$/, /^임시저장$/, /^저장하기$/]);
    }
    if (!btn) throw new Error('임시저장(저장) 버튼을 찾지 못했습니다. (화면이 바뀌었을 수 있습니다)');
    await press(btn);
    await sleep(2500);
    await confirmDialogs();
    await sleep(1500);
    let saved = await waitFor(
      () => /임시\s*저장.*(되었|완료|함)|저장되었습니다|저장\s*완료/.test(document.body.innerText || ''),
      5000, 500
    );
    if (!saved) {
      await log('임시저장 반응이 없어 한 번 더 시도합니다.');
      try { btn.click(); } catch (e) {}
      clickEl(btn);
      await sleep(3000);
      await confirmDialogs();
      saved = await waitFor(
        () => /임시\s*저장.*(되었|완료|함)|저장되었습니다/.test(document.body.innerText || ''),
        8000, 600
      );
    }
    await log(saved ? '임시저장되었습니다.' : '임시저장을 눌렀습니다. (확인 메시지는 보이지 않음)');
    return !!saved;
  }

  /* ---------------------------------------------------------------- 발행 */

  function publishPanel() {
    const nodes = Array.from(document.querySelectorAll('div, section, aside, article'));
    const cands = nodes.filter((el) => {
      if (!isVisible(el)) return false;
      const t = el.textContent || '';
      if (t.length > 4000) return false;
      return /전체\s*공개|비공개|이웃\s*공개/.test(t) && /발행/.test(t);
    });
    cands.sort((a, b) => (a.textContent.length - b.textContent.length));
    return cands[0] || null;
  }

  async function chooseVisibility(visibility) {
    const map = { public: /^전체\s*공개$/, private: /^비공개$/, neighbor: /^이웃\s*공개$/ };
    const re = map[visibility] || map.public;
    const panel = publishPanel() || document;
    const el = findByText(re, { root: panel })[0];
    if (!el) { await log('공개 범위 항목을 찾지 못해 기본값으로 둡니다.'); return; }
    await press(clickableOf(el));
    await sleep(600);
    await log(`공개 범위: ${el.textContent.replace(/\s+/g, ' ').trim()}`);
  }

  async function chooseCategory(category) {
    if (!category) return;
    const panel = publishPanel() || document;
    const want = String(category).trim();
    const exactRe = new RegExp(`^${escapeRe(want)}$`);

    // 네이티브 select 인 경우
    const select = panel.querySelector('select');
    if (select) {
      const opt = Array.from(select.options).find((o) => o.text.trim() === want);
      if (opt) {
        select.value = opt.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(500);
        await log(`카테고리 설정: ${want}`);
        return;
      }
    }

    // 카테고리 줄의 버튼(현재 카테고리를 보여 주는 버튼)을 찾아 연다
    const openers = [];
    const label = Array.from(panel.querySelectorAll('span, strong, div, dt, label, p')
    ).find((el) => isVisible(el) && /^카테고리$/.test((el.textContent || '').trim()));

    if (label) {
      let row = label.parentElement;
      for (let i = 0; i < 3 && row; i += 1) {
        const b = row.querySelector('button, [role="button"], a');
        if (b && isVisible(b)) { openers.push(b); break; }
        row = row.parentElement;
      }
    }
    panel.querySelectorAll('button, [role="button"], a').forEach((el) => {
      if (!isVisible(el)) return;
      if (/categor/i.test(String(el.className || ''))) openers.push(el);
    });

    for (const op of openers.slice(0, 4)) {
      await press(op);
      await sleep(900);
      const item = findByText(exactRe)[0];
      if (item) {
        await press(clickableOf(item));
        await sleep(700);
        await log(`카테고리 설정: ${want}`);
        return;
      }
    }

    const item = findByText(exactRe)[0];
    if (item) {
      await press(clickableOf(item));
      await sleep(700);
      await log(`카테고리 설정: ${want}`);
      return;
    }
    await log(`카테고리 "${want}" 를 목록에서 찾지 못했습니다. (기본 카테고리로 발행)`);
  }

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  async function enterTags(tags) {
    if (!Array.isArray(tags) || !tags.length) return;
    const panel = publishPanel() || document;
    const input = Array.from(panel.querySelectorAll('input')).find((el) => {
      const hint = `${el.placeholder || ''} ${el.id || ''} ${el.className || ''}`;
      return isVisible(el) && /태그|tag/i.test(hint);
    });
    if (!input) { await log('태그 입력 칸을 찾지 못해 태그는 넣지 않았습니다.'); return; }

    await press(input);
    await sleep(400);
    let typed = 0;
    for (const tag of tags.slice(0, 30)) {
      const clean = String(tag).replace(/#/g, '').trim();
      if (!clean) continue;
      // 진짜 키보드로 입력하고 Enter (줄바꿈은 background 가 Enter 로 처리)
      const ok = await cdpTypeText(`${clean}\n`);
      typed += ok ? 1 : 0;
      await sleep(280);
    }
    if (!typed) {
      // 디버거를 못 쓰는 환경에서는 예전 방식
      for (const tag of tags.slice(0, 30)) {
        const clean = String(tag).replace(/#/g, '').trim();
        if (!clean) continue;
        setNativeValue(input, clean);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await sleep(120);
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
        await sleep(250);
      }
    }
    await log(`태그 ${tags.length}개 입력`);
  }

  function setNativeValue(input, value) {
    const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    setter.call(input, value);
  }

  function currentUrl() {
    try { return (window.top && window.top.location.href) || location.href; } catch (e) { return location.href; }
  }

  async function waitForPostUrl(timeout) {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const u = currentUrl();
      if (/PostView|Redirect=PostView/.test(u)) return u;
      const m = u.match(/blog\.naver\.com\/[^/]+\/(\d{6,})/);
      if (m) return u;
      await sleep(700);
    }
    return '';
  }

  async function publishPost(post) {
    await status('working', '발행 설정을 여는 중…');
    let openBtn = await findButtonByTexts([/^발행$/, /^발행하기$/]);
    if (!openBtn) throw new Error('발행 버튼을 찾지 못했습니다. (화면이 바뀌었을 수 있습니다)');
    await press(openBtn);
    await sleep(2000);

    let panelReady = await waitFor(() => publishPanel(), 6000, 500);
    if (!panelReady) {
      await log('발행 버튼 클릭이 먹지 않아 한 번 더 시도합니다.');
      try { openBtn.click(); } catch (e) {}
      clickEl(openBtn);
      await sleep(2000);
      panelReady = await waitFor(() => publishPanel(), 8000, 500);
    }
    if (!panelReady) await log('발행 설정 화면이 열리지 않았습니다. 그래도 진행해 봅니다.');

    await chooseVisibility(post.visibility);
    await chooseCategory(post.category);
    await enterTags(post.tags);
    await sleep(800);

    const panel = publishPanel() || document;
    let finalBtn = findByText(/^발행$/, { root: panel }).pop();
    if (!finalBtn) finalBtn = await findButtonByTexts([/^발행$/, /^발행하기$/]);
    if (!finalBtn) throw new Error('최종 발행 버튼을 찾지 못했습니다.');

    await status('working', '최종 발행을 누르는 중…');
    await press(clickableOf(finalBtn));
    await sleep(2500);
    await confirmDialogs();

    const url = await waitForPostUrl(30000);
    if (url) {
      await log(`발행된 글 주소: ${url}`);
      return url;
    }

    // 주소가 안 바뀈면: 발행이 거부된 이유(제목·본문 입력 요구 등)를 찾아본다
    const errPopup = findPopupByText(/(입력\s*(해|하)\s*(주세요|세요)|입력하지|오류가?\s*발생|실패했|발행할 수 없|잠시 후)/);
    if (errPopup) {
      const t = (errPopup.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      throw new Error(`발행이 거부되었습니다: ${t}`);
    }
    return '';
  }

  /* ---------------------------------------------------------- 메인 흐름 */

  async function run(post) {
    if (running) return;
    running = true;
    state = 'running';
    currentPost = post;
    try {
      await status('working', '편집기를 준비하는 중…');
      await log(`글쓰기 화면: ${String(location.href).slice(0, 90)}`);
      await dismissResumePopup();
      await sleep(500);

      await fillTitle(post.title || '');
      await fillBody(post.html || '', post.text || '');
      if (Array.isArray(post.images) && post.images.length) await insertImages(post.images);

      if (post.mode === 'draft') {
        const verified = await saveDraft();
        state = 'done';
        await send({
          type: 'bridge:done', ok: true, id: post.id, mode: 'draft',
          message: verified ? '임시저장 완료 (네이버 임시저장함 확인)' : '임시저장을 눌렀습니다. 네이버 임시저장함을 확인해 주세요.',
        });
      } else {
        const url = await publishPost(post);
        state = 'done';
        await send({
          type: 'bridge:done', ok: true, id: post.id, mode: post.mode || 'publish',
          url,
          message: url ? `발행 완료 — ${url}` : '발행 버튼을 눌렀습니다. 블로그에서 확인해 주세요.',
        });
      }
    } catch (e) {
      state = 'failed';
      const message = (e && e.message) ? e.message : String(e);
      await log(`실패: ${message}`);
      await send({ type: 'bridge:done', ok: false, id: post.id, mode: post.mode, message });
    }
  }

  let bootInFlight = false;
  let bootDone = false;
  let bootTries = 0;

  async function boot() {
    if (bootDone || bootInFlight || running) return;
    // 로그인 화면에서는 아무것도 하지 않음 (background 가 상태만 표시)
    if (/^nid\./.test(location.hostname)) return;

    // 이 프레임이 iframe 을 품은 껍데기라면 실제 편집기는 안쪽 프레임이 처리
    if (document.querySelector('iframe#mainFrame') && !hasEditor()) return;

    bootInFlight = true;
    bootTries += 1;
    try {
      const res = await send({ type: 'bridge:hello' });
      if (!res || !res.post) { bootDone = true; return; }

      const ready = await waitFor(hasEditor, 45000, 600);
      if (!ready) {
        // 이 프레임에는 편집기가 없음 (다른 프레임이 처리하거나 아직 로딩 중)
        if (bootTries < 3) setTimeout(() => { boot(); }, 10000);
        return;
      }

      // 편집기를 찾은 프레임이 작업을 선점한다 (다른 프레임과 중복 방지)
      const claim = await send({ type: 'bridge:claim' });
      if (!claim || !claim.ok || !claim.post) { bootDone = true; return; }

      bootDone = true;
      await run(claim.post);
    } finally {
      bootInFlight = false;
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { boot(); }, { once: true });
  } else {
    boot();
  }

  // 페이지가 늦게 그려지는 경우를 한 번 더 확인
  setTimeout(() => { boot(); }, 6000);
})();
