/* =====================================================================
 * 네이버 블로그 자동 발행 브리지 — content.js
 * 네이버 블로그 글쓰기 화면(SmartEditor ONE)을 사람이 입력하는 것처럼 조작합니다.
 *
 *  - 제목/본문: contenteditable 에 실제 paste / insertText 이벤트를 보냅니다.
 *  - 본문 서식: HTML(text/html) 그대로 붙여넣어 굵게·초록 강조·링크·줄바꿈 유지
 *  - 이미지: 백그라운드에서 내려받은 파일을 paste 이벤트로 한 번에 삽입
 *  - draft  : 임시저장 버튼 클릭
 *  - publish: 발행 → 공개설정·카테고리·태그 → 최종 발행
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
    return (el && el.innerText ? el.innerText : '').replace(/\u200b/g, '').trim();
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

  function textComponents() {
    return Array.from(document.querySelectorAll('.se-component.se-text'));
  }

  function findBodyEl() {
    const comps = textComponents();
    if (comps.length) {
      const last = comps[comps.length - 1];
      const ps = last.querySelectorAll('.se-text-paragraph');
      return ps.length ? ps[ps.length - 1] : last;
    }
    const ps = document.querySelectorAll('.se-text-paragraph');
    if (ps.length) return ps[ps.length - 1];
    return document.querySelector('.se-component [contenteditable="true"]');
  }

  function bodyText() {
    return textComponents()
      .map((c) => textOf(c))
      .join('\n')
      .trim();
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
      clickEl(clickableOf(btn));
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
      clickEl(clickableOf(btn));
      await sleep(1400);
      const p2 = findPopupByText(/삭제|취소\s*하시겠|정말/);
      if (p2) {
        const ok = findByText(/^(확인|예)$/, { root: p2 })[0];
        if (ok) { clickEl(clickableOf(ok)); await sleep(1000); }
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

    const el = editableOf(root);
    const already = textOf(el);
    if (already && already.replace(/\s/g, '') === title.replace(/\s/g, '')) {
      await log('제목이 이미 입력되어 있어 건너뜁니다.');
      return true;
    }

    clickEl(el);
    await sleep(300);
    selectAllInside(el);
    await sleep(150);
    // 기존 내용(자리표시자 포함)을 지워 글자색이 회색으로 물드는 것을 막는다
    try { document.execCommand('delete'); } catch (e) { /* 무시 */ }
    await sleep(200);
    placeCaretEnd(el);
    await sleep(100);

    let ok = false;
    try { ok = document.execCommand('insertText', false, title); } catch (e) { ok = false; }
    await sleep(500);

    const now = textOf(editableOf(findTitleEl() || el));
    if (now.replace(/\s/g, '').length < Math.min(3, title.replace(/\s/g, '').length)) {
      // 붙여넣기 방식으로 한 번 더
      const el2 = editableOf(findTitleEl() || el);
      clickEl(el2);
      selectAllInside(el2);
      firePaste(el2, null, title);
      await sleep(700);
    }

    const finalText = textOf(editableOf(findTitleEl() || el));
    if (!finalText.replace(/\s/g, '')) throw new Error('제목이 입력되지 않았습니다.');
    await log(`제목 입력 완료: ${title}`);
    return true;
  }

  /* --------------------------------------------------------------- 본문 넣기 */

  async function fillBody(html, plain) {
    if (!html && !plain) return true;
    const el = await waitFor(findBodyEl, 25000, 500);
    if (!el) throw new Error('본문 입력 칸을 찾지 못했습니다.');

    const existing = bodyText();
    if (existing.replace(/\s/g, '').length > 200) {
      await log('본문이 이미 입력되어 있어 건너뜁니다.');
      return true;
    }

    const target = editableOf(el);
    clickEl(target);
    await sleep(250);
    placeCaretEnd(target);
    await sleep(150);

    const beforeLen = bodyText().replace(/\s/g, '').length;
    firePaste(target, html || plain, plain || html);
    const filled = await waitFor(
      () => bodyText().replace(/\s/g, '').length > beforeLen,
      20000, 500
    );

    if (!filled) {
      await log('붙여넣기가 먹지 않아 다른 방식으로 다시 시도합니다.');
      const t2 = editableOf(findBodyEl() || target);
      clickEl(t2);
      placeCaretEnd(t2);
      await sleep(200);
      try {
        const dt = new DataTransfer();
        dt.setData('text/html', html || plain);
        dt.setData('text/plain', plain || html);
        t2.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true, cancelable: true, inputType: 'insertFromPaste', dataTransfer: dt,
        }));
      } catch (e) { /* 무시 */ }
      await sleep(1500);
      if (bodyText().replace(/\s/g, '').length <= beforeLen) {
        try { document.execCommand('insertHTML', false, html || plain); } catch (e) {}
        await sleep(1500);
      }
    }

    const afterLen = bodyText().replace(/\s/g, '').length;
    if (afterLen <= beforeLen) throw new Error('본문이 입력되지 않았습니다.');

    // 붙여넣은 내용이 들어간 칸에 남아 있는 자리표시자("본문을 입력하세요")를 정리
    textComponents().forEach((comp) => {
      const all = (comp.innerText || '').replace(/\s/g, '').length;
      comp.querySelectorAll('.se-placeholder').forEach((ph) => {
        const phLen = (ph.textContent || '').replace(/\s/g, '').length;
        if (all > phLen + 3) ph.remove();
      });
    });

    await log(`본문 입력 완료 (${bodyText().length.toLocaleString()}자)`);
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

    const files = imgs.map((img) => {
      const blob = dataUrlToBlob(img.dataUrl);
      const ext = (String(img.mime).split('/')[1] || 'jpg').replace('jpeg', 'jpg').replace('svg+xml', 'svg');
      const base = String(img.name || 'image').replace(/\.[a-z0-9]{2,5}$/i, '');
      return new File([blob], `${base}.${ext}`, { type: img.mime || 'image/jpeg' });
    });

    await status('working', `이미지 ${files.length}장을 본문에 넣는 중…`);
    const anchor = findBodyEl() || document.querySelector('.se-component');
    if (anchor) { clickEl(editableOf(anchor)); await sleep(250); placeCaretEnd(editableOf(anchor)); }
    await sleep(300);

    const before = imageCount();
    firePasteFiles(editableOf(anchor) || document.body, files);

    const grew = await waitFor(() => imageCount() > before, 60000, 1000);
    const after = imageCount();
    if (grew) {
      await log(`이미지 ${after - before}장 삽입 완료`);
      return after - before;
    }

    await log('이미지 자동 삽입이 되지 않아 대체 방법으로 넣습니다.');
    for (const img of imgs) {
      try {
        const t = editableOf(findBodyEl() || document.body);
        placeCaretEnd(t);
        document.execCommand('insertImage', false, img.dataUrl);
        await sleep(2500);
      } catch (e) { /* 무시 */ }
    }
    await sleep(1500);
    return Math.max(0, imageCount() - before);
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
    const more = await findButtonByTexts([/^더보기$/, /^메뉴$/, /^⋯$/, /^\.\.\.$/, /^설정$/, /^저장$/]);
    if (more) { clickEl(more); await sleep(1000); return true; }
    return false;
  }

  async function saveDraft() {
    await status('working', '임시저장을 누르는 중…');
    let btn = await findButtonByTexts([/^임시\s*저장$/, /^임시저장$/]);
    if (!btn) {
      await openMoreMenu();
      btn = await findButtonByTexts([/^임시\s*저장$/, /^임시저장$/]);
    }
    if (!btn) throw new Error('임시저장 버튼을 찾지 못했습니다. (화면이 바뀌었을 수 있습니다)');
    clickEl(btn);
    await sleep(2500);
    await confirmDialogs();
    await sleep(1500);
    let saved = await waitFor(
      () => /임시\s*저장.*(되었|완료|함)|저장되었습니다/.test(document.body.innerText || ''),
      6000, 600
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
    clickEl(clickableOf(el));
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
      clickEl(op);
      await sleep(900);
      const item = findByText(exactRe)[0];
      if (item) {
        clickEl(clickableOf(item));
        await sleep(700);
        await log(`카테고리 설정: ${want}`);
        return;
      }
    }

    const item = findByText(exactRe)[0];
    if (item) {
      clickEl(clickableOf(item));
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

    clickEl(input);
    await sleep(400);
    for (const tag of tags.slice(0, 30)) {
      const clean = String(tag).replace(/#/g, '').trim();
      if (!clean) continue;
      setNativeValue(input, clean);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await sleep(120);
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
      await sleep(250);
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
    clickEl(openBtn);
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
    clickEl(clickableOf(finalBtn));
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
