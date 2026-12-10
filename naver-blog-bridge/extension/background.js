/* =====================================================================
 * 네이버 블로그 자동 발행 브리지 — background.js (MV3 서비스 워커)
 *
 * 하는 일
 *  1) 1분마다 GitHub 공개 저장소의 queue/pending.json 을 확인
 *  2) 아직 처리하지 않은 글이 있으면 네이버 글쓰기 탭을 열고 content.js 에게 넘김
 *  3) 로그인 화면이 뜨면 탭을 앞으로 띄우고 "네이버 로그인 필요" 상태 표시
 *  4) 발행이 끝나면 처리 기록에 남기고 다시 같은 글을 올리지 않음
 *  5) v2.0.0 — chrome.debugger(DevTools Protocol)로 "진짜 마우스 클릭·키보드 입력"을
 *     대신 해 줌. (스마트에디터 ONE 이 합성 이벤트를 무시하기 때문)
 * ===================================================================== */
'use strict';

const REPO = 'asdf5a-oss/fit-log';
const BRANCH = 'main';
const QUEUE_PATH = 'naver-blog-bridge/queue/pending.json'; // 저장소 안에서 대기열이 있는 위치
const ALARM_NAME = 'nbb-poll';
const MAX_PROCESSED = 500;
const STUCK_MS = 15 * 60 * 1000; // 15분 넘게 멈춰 있으면 풀어 줌

const DEFAULT_SETTINGS = { blogId: 'asdf5a', autoRun: true, repo: REPO };
// 예전 기본값(따로 만든 저장소)을 저장해 둔 브라우저는 새 저장소로 옮겨 준다.
const LEGACY_REPOS = ['asdf5a-oss/naver-blog-bridge'];

function queueUrl(repo) {
  const r = String(repo || REPO).replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
  return `https://raw.githubusercontent.com/${r}/${BRANCH}/${QUEUE_PATH}`;
}

/* ---------------------------------------------------------------- 상태 */

let polling = false;

async function readState() {
  const s = await chrome.storage.local.get([
    'settings', 'processedIds', 'failed', 'inProgressId', 'inProgressSince',
    'currentPost', 'writeTabId', 'status', 'lastCheckAt', 'lastPublished',
    'queueCount', 'queueIds', 'queueItems', 'logs', 'claim',
  ]);
  const stored = Object.assign({}, s.settings || {});
  if (!stored.repo || LEGACY_REPOS.includes(stored.repo)) stored.repo = REPO;
  return {
    settings: Object.assign({}, DEFAULT_SETTINGS, stored),
    processedIds: Array.isArray(s.processedIds) ? s.processedIds : [],
    failed: s.failed && typeof s.failed === 'object' ? s.failed : {},
    inProgressId: s.inProgressId || null,
    inProgressSince: s.inProgressSince || 0,
    currentPost: s.currentPost || null,
    writeTabId: typeof s.writeTabId === 'number' ? s.writeTabId : null,
    status: s.status || { state: 'idle', message: '아직 확인한 적이 없습니다.', at: 0 },
    lastCheckAt: s.lastCheckAt || 0,
    lastPublished: s.lastPublished || null,
    queueCount: s.queueCount || 0,
    queueIds: Array.isArray(s.queueIds) ? s.queueIds : [],
    queueItems: Array.isArray(s.queueItems) ? s.queueItems : [],
    logs: Array.isArray(s.logs) ? s.logs : [],
    claim: s.claim || null,
  };
}

async function addLog(message) {
  const { logs } = await chrome.storage.local.get(['logs']);
  const list = Array.isArray(logs) ? logs : [];
  list.push({ at: Date.now(), message: String(message).slice(0, 300) });
  await chrome.storage.local.set({ logs: list.slice(-60) });
}

const BADGE = {
  idle: { text: '', color: '#5f6368' },
  checking: { text: '확인', color: '#5f6368' },
  working: { text: '작업', color: '#1a73e8' },
  login: { text: '로그인', color: '#e8710a' },
  done: { text: '완료', color: '#00a84b' },
  error: { text: '!', color: '#d93025' },
};

async function setStatus(state, message, extra) {
  const status = Object.assign({ state, message: String(message || ''), at: Date.now() }, extra || {});
  await chrome.storage.local.set({ status });
  try {
    const b = BADGE[state] || BADGE.idle;
    await chrome.action.setBadgeBackgroundColor({ color: b.color });
    await chrome.action.setBadgeText({ text: b.text });
    await chrome.action.setTitle({ title: `블로그 브리지 — ${status.message}`.slice(0, 120) });
  } catch (e) { /* 아이콘을 못 그리는 환경은 무시 */ }
  return status;
}

async function notify(title, message) {
  try {
    await chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title,
      message: String(message).slice(0, 250),
    });
  } catch (e) { /* 알림 권한이 없어도 작업은 계속 */ }
}

/* ================================================================ 실제 입력 */
/*
 * 네이버 스마트에디터 ONE 은 content script 가 만든 합성 이벤트
 * (dispatchEvent, execCommand('insertText'), ClipboardEvent('paste'))를
 * isTrusted:false 라는 이유로 무시합니다. 그래서 사람이 마우스·키보드로 하는 것과
 * 똑같은 입력을 chrome.debugger(DevTools Protocol)의 Input.* 명령으로 만듭니다.
 *   - 클릭      : Input.dispatchMouseEvent (mouseMoved → mousePressed → mouseReleased)
 *   - 글자 입력 : Input.insertText (줄바꿈은 Enter keyDown/keyUp 으로 따로)
 *   - 붙여넣기  : Ctrl(맥은 ⌘)+V keyDown/keyUp  → 클립보드의 HTML·이미지가 그대로 들어감
 * 디버거는 글 작업이 끝나거나(성공·실패) 탭이 닫히면 반드시 detach 합니다.
 */

const CDP_VERSION = '1.3';
const ATTACH_LIFETIME_MS = 10 * 60 * 1000; // 10분 넘게 붙어 있으면 자동 해제(안전장치)
const attachedTabs = new Map(); // tabId -> { at, timer }
const attachQueue = new Map(); // tabId -> Promise (동시 attach 방지)

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function shortErr(e) {
  return String((e && e.message) || e).replace(/\s+/g, ' ').slice(0, 200);
}

function forgetAttached(tabId) {
  const rec = attachedTabs.get(tabId);
  if (!rec) return;
  clearTimeout(rec.timer);
  attachedTabs.delete(tabId);
}

async function attachDebugger(tabId) {
  if (typeof tabId !== 'number') throw new Error('탭 번호를 찾지 못했습니다.');
  if (attachedTabs.has(tabId)) return true;
  if (attachQueue.has(tabId)) return attachQueue.get(tabId);

  const job = (async () => {
    try {
      await chrome.debugger.attach({ tabId }, CDP_VERSION);
    } catch (e) {
      const msg = shortErr(e);
      if (!/already attached/i.test(msg)) {
        throw new Error(`자동 입력(디버거)을 연결하지 못했습니다: ${msg}`);
      }
      // 이미 붙어 있는 경우 — 확장이 재시작됐거나, 개발자 도구(F12)가 탭에 붙어 있는 경우
      try {
        await chrome.debugger.sendCommand({ tabId }, 'Runtime.evaluate', { expression: '1' });
      } catch (e2) {
        throw new Error('이 탭에 다른 디버거(개발자 도구 F12 창)가 붙어 있어 자동 입력을 쓸 수 없습니다. F12 창을 닫고 다시 시도해 주세요.');
      }
    }
    attachedTabs.set(tabId, {
      at: Date.now(),
      timer: setTimeout(() => { detachDebugger(tabId); }, ATTACH_LIFETIME_MS),
    });
    return true;
  })();

  attachQueue.set(tabId, job);
  try {
    return await job;
  } finally {
    attachQueue.delete(tabId);
  }
}

async function detachDebugger(tabId) {
  if (typeof tabId !== 'number') return false;
  forgetAttached(tabId);
  try {
    await chrome.debugger.detach({ tabId });
    return true;
  } catch (e) {
    return false; // 이미 떨어져 있음
  }
}

async function cdp(tabId, method, params) {
  await attachDebugger(tabId);
  try {
    return await chrome.debugger.sendCommand({ tabId }, method, params || {});
  } catch (e) {
    // 세션이 끊긴 경우(새로고침 등) 한 번만 다시 붙어서 재시도
    forgetAttached(tabId);
    await attachDebugger(tabId);
    return chrome.debugger.sendCommand({ tabId }, method, params || {});
  }
}

async function cdpClick(tabId, x, y) {
  const px = Math.max(0, Math.round(Number(x) || 0));
  const py = Math.max(0, Math.round(Number(y) || 0));
  await cdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseMoved', x: px, y: py, button: 'none', buttons: 0, clickCount: 0,
  });
  await sleep(30);
  await cdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mousePressed', x: px, y: py, button: 'left', buttons: 1, clickCount: 1,
  });
  await sleep(40);
  await cdp(tabId, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased', x: px, y: py, button: 'left', buttons: 0, clickCount: 1,
  });
  return { ok: true, x: px, y: py };
}

async function cdpEnter(tabId) {
  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyDown', key: 'Enter', code: 'Enter', text: '\r', unmodifiedText: '\r',
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
  await sleep(15);
  await cdp(tabId, 'Input.dispatchKeyEvent', {
    type: 'keyUp', key: 'Enter', code: 'Enter',
    windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
  });
}

// 특수 키(백스페이스 등) — 선택한 내용을 진짜 키로 지울 때 사용
const CDP_KEYS = {
  Backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  Delete: { key: 'Delete', code: 'Delete', vk: 46 },
  Tab: { key: 'Tab', code: 'Tab', vk: 9 },
};

async function cdpPressKey(tabId, key) {
  const k = CDP_KEYS[key];
  if (!k) throw new Error(`지원하지 않는 키입니다: ${key}`);
  const base = { key: k.key, code: k.code, windowsVirtualKeyCode: k.vk, nativeVirtualKeyCode: k.vk };
  await cdp(tabId, 'Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
  await sleep(20);
  await cdp(tabId, 'Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  return { ok: true, key };
}

// Input.insertText 는 줄바꿈(\n)을 넣지 못하므로, 줄마다 insertText + Enter 로 입력한다.
async function cdpInsertText(tabId, text) {
  const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  if (!raw) return { ok: true, typed: 0, lines: 0 };
  const lines = raw.split('\n');
  let typed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (i > 0) await cdpEnter(tabId);
    const line = lines[i];
    if (!line) continue;
    // 아주 긴 줄은 나눠서 (입력 유실 방지)
    for (let p = 0; p < line.length; p += 400) {
      const chunk = line.slice(p, p + 400);
      await cdp(tabId, 'Input.insertText', { text: chunk });
      typed += chunk.length;
    }
    await sleep(10);
  }
  return { ok: true, typed, lines: lines.length };
}

let cachedOs = null;
async function platformOs() {
  if (cachedOs) return cachedOs;
  try {
    const info = await chrome.runtime.getPlatformInfo();
    cachedOs = (info && info.os) ? info.os : 'win';
  } catch (e) {
    cachedOs = 'win';
  }
  return cachedOs;
}

async function cdpPaste(tabId) {
  const os = await platformOs();
  const mac = os === 'mac';
  const modifiers = mac ? 4 : 2; // 1:Alt, 2:Ctrl, 4:Meta(⌘), 8:Shift
  const base = {
    modifiers, key: 'v', code: 'KeyV',
    windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86,
  };
  await cdp(tabId, 'Input.dispatchKeyEvent', Object.assign({ type: 'rawKeyDown' }, base));
  await sleep(25);
  await cdp(tabId, 'Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  return { ok: true, os };
}

// 붙여넣기·타이핑은 그 탭이 앞에 있어야 확실히 들어간다.
async function ensureTabFront(tabId) {
  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab.active) await chrome.tabs.update(tabId, { active: true });
  } catch (e) { /* 탭이 없으면 아래에서 실패 */ }
  try { await cdp(tabId, 'Page.bringToFront', {}); } catch (e) { /* 무시 */ }
}

/* 디버거가 예기치 않게 떨어지면 기록도 함께 정리 */
chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === 'number') forgetAttached(source.tabId);
});

/* ------------------------------------------------------------- 알람/시작 */

async function ensureAlarm() {
  const alarm = await chrome.alarms.get(ALARM_NAME);
  if (!alarm) {
    await chrome.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  ensureAlarm()
    .then(() => addLog('확장 프로그램이 설치되었습니다.'))
    .then(() => poll('installed'))
    .catch(() => {});
});

chrome.runtime.onStartup.addListener(() => {
  ensureAlarm().then(() => poll('startup')).catch(() => {});
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) poll('alarm');
});

ensureAlarm();

/* ------------------------------------------------------------------ 폴링 */

function parseQueue(data) {
  const posts = Array.isArray(data) ? data : (data && Array.isArray(data.posts) ? data.posts : []);
  return posts.filter((p) => p && typeof p === 'object' && p.id);
}

function isDue(post, now) {
  if (!post.publishAt) return true;
  const t = Date.parse(post.publishAt);
  if (Number.isNaN(t)) return true; // 형식이 이상하면 바로 처리
  return t <= now;
}

async function poll(reason) {
  if (polling) return { ok: false, reason: 'busy' };
  polling = true;
  try {
    const st = await readState();

    if (st.inProgressId) {
      if (Date.now() - st.inProgressSince < STUCK_MS) {
        polling = false;
        return { ok: true, skipped: 'in-progress', id: st.inProgressId };
      }
      await chrome.storage.local.set({ inProgressId: null, inProgressSince: 0 });
      await addLog('이전 작업이 15분 넘게 멈춰 있어 자동으로 해제했습니다.');
      if (typeof st.writeTabId === 'number') await detachDebugger(st.writeTabId);
    }

    await chrome.storage.local.set({ lastCheckAt: Date.now() });
    await setStatus('checking', 'GitHub 대기열을 확인하는 중…');

    const res = await fetch(`${queueUrl(st.settings.repo)}?t=${Date.now()}`, { cache: 'no-store' });
    if (res.status === 404) {
      throw new Error(`대기열 파일을 찾을 수 없습니다 (${st.settings.repo} 저장소의 ${QUEUE_PATH})`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const raw = await res.text();
    let data;
    try {
      data = JSON.parse(raw);
    } catch (e) {
      throw new Error('pending.json 형식이 올바른 JSON이 아닙니다.');
    }

    const posts = parseQueue(data);
    await chrome.storage.local.set({
      queueCount: posts.length,
      queueIds: posts.map((p) => p.id),
      queueItems: posts.map((p) => ({
        id: p.id,
        title: p.title || '',
        mode: p.mode || 'publish',
        publishAt: p.publishAt || '',
      })),
    });

    const now = Date.now();
    const due = posts.filter((p) => !st.processedIds.includes(p.id) && !st.failed[p.id] && isDue(p, now));

    if (!due.length) {
      const msg = posts.length
        ? `새로 올릴 글이 없습니다. (대기열 ${posts.length}건 모두 처리됨)`
        : '대기열이 비어 있습니다. GitHub에 글이 올라오면 1분 안에 시작합니다.';
      await setStatus('idle', msg);
      return { ok: true, checked: posts.length };
    }

    const post = due[0];
    await addLog(`새 글 발견: ${post.title || post.id}`);
    await startPost(post);
    return { ok: true, started: post.id };
  } catch (e) {
    const message = (e && e.message) ? e.message : String(e);
    await setStatus('error', `GitHub 확인 실패: ${message}`);
    await addLog(`오류: ${message}`);
    return { ok: false, error: message };
  } finally {
    polling = false;
  }
}

/* ---------------------------------------------------------------- 발행 시작 */

async function getTab(tabId) {
  if (typeof tabId !== 'number') return null;
  try {
    return await chrome.tabs.get(tabId);
  } catch (e) {
    return null;
  }
}

async function startPost(post) {
  const st = await readState();
  const blogId = st.settings.blogId || 'asdf5a';
  const url = `https://blog.naver.com/${encodeURIComponent(blogId)}?Redirect=Write&nbb=${encodeURIComponent(post.id)}`;
  const prevTab = await getTab(st.writeTabId);

  let tab;
  try {
    if (prevTab) {
      tab = await chrome.tabs.update(prevTab.id, { url, active: true });
    } else {
      tab = await chrome.tabs.create({ url, active: true });
    }
  } catch (e) {
    throw new Error('글쓰기 탭을 열지 못했습니다: ' + (e.message || e));
  }

  await chrome.storage.local.set({
    currentPost: Object.assign({}, post, { _startedAt: Date.now() }),
    inProgressId: post.id,
    inProgressSince: Date.now(),
    writeTabId: tab.id,
    claim: null,
  });

  const title = (post.title || post.id).slice(0, 40);
  await setStatus('working', `「${title}」 글쓰기 화면을 여는 중…`, { postId: post.id });
  await addLog(`작업 시작: ${post.id}`);
  return tab;
}

/* ------------------------------------------------------------ 로그인 감지 */

async function checkLogin(tabId, url) {
  if (!url) return;
  const st = await readState();
  if (!st.inProgressId || st.writeTabId !== tabId) return;
  if (/nid\.naver\.com/.test(url)) {
    const now = Date.now();
    const last = st.status && st.status.state === 'login' ? st.status.at : 0;
    if (now - last < 60000) return;
    await setStatus('login', '네이버 로그인이 필요합니다. 열린 탭에서 로그인해 주세요. (로그인하면 자동으로 이어서 발행합니다)', { postId: st.inProgressId });
    await addLog('네이버 로그인 화면을 감지했습니다.');
    try { await chrome.tabs.update(tabId, { active: true }); } catch (e) {}
    await notify('네이버 로그인이 필요합니다', '열린 탭에서 로그인만 하면 글이 자동으로 올라갑니다.');
  }
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url || info.status === 'complete') {
    checkLogin(tabId, (info.url || (tab && tab.url)));
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  forgetAttached(tabId);
  const st = await readState();
  if (st.inProgressId && st.writeTabId === tabId) {
    // 발행이 막 끝난 직후 닫힌 것일 수 있으니 잠깐 기다려 보고 판단
    setTimeout(async () => {
      const s2 = await readState();
      if (!s2.inProgressId) return;
      if (s2.processedIds.includes(s2.inProgressId)) return;
      const id = s2.inProgressId;
      await chrome.storage.local.set({ inProgressId: null, inProgressSince: 0, writeTabId: null });
      const failed = Object.assign({}, s2.failed, { [id]: '글쓰기 탭이 닫혀 작업이 중단되었습니다.' });
      await chrome.storage.local.set({ failed });
      await setStatus('error', `「${id}」 작업이 중단되었습니다. (탭이 닫힘)`, { postId: id });
      await addLog(`작업 중단: ${id} (탭 닫힘)`);
    }, 4000);
  }
});

/* --------------------------------------------------------------- 메시지 */

function reply(sendResponse, payload) {
  try { sendResponse(payload); } catch (e) {}
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = msg && msg.type;
  if (!type) return;

  (async () => {
    /* ---- content.js: 이 탭에 맡겨진 글이 있는지 물어봄 (선점하지 않음) ---- */
    if (type === 'bridge:hello') {
      const st = await readState();
      const tabId = sender.tab && sender.tab.id;
      if (!st.currentPost || st.writeTabId !== tabId || st.inProgressId !== st.currentPost.id) {
        return reply(sendResponse, { ok: true, post: null });
      }
      return reply(sendResponse, { ok: true, post: { id: st.currentPost.id, title: st.currentPost.title || '' } });
    }

    /* ---- content.js: 편집기를 찾은 프레임이 작업을 선점 ---- */
    if (type === 'bridge:claim') {
      const st = await readState();
      const tabId = sender.tab && sender.tab.id;
      const frameId = sender.frameId || 0;
      if (!st.currentPost || st.writeTabId !== tabId || st.inProgressId !== st.currentPost.id) {
        return reply(sendResponse, { ok: false, reason: 'no-post' });
      }
      const key = `${tabId}:${frameId}`;
      const claim = st.claim;
      if (claim && claim.id === st.inProgressId && claim.key !== key
          && claim.tabId === tabId && Date.now() - claim.at < 30000) {
        return reply(sendResponse, { ok: false, reason: 'claimed' });
      }
      await chrome.storage.local.set({ claim: { id: st.inProgressId, key, tabId, at: Date.now() } });
      return reply(sendResponse, { ok: true, post: st.currentPost, blogId: st.settings.blogId });
    }

    /* ---- content.js: 진행 상황 ---- */
    if (type === 'bridge:status') {
      const st = await readState();
      if (st.inProgressId && msg.postId && msg.postId !== st.inProgressId) return reply(sendResponse, { ok: true });
      if (st.inProgressId) {
        await setStatus(msg.state || 'working', msg.message || '', { postId: st.inProgressId });
      }
      return reply(sendResponse, { ok: true });
    }

    if (type === 'bridge:log') {
      await addLog(msg.message || '');
      return reply(sendResponse, { ok: true });
    }

    /* ---- content.js: 진짜 마우스 클릭 (sender.tab.id 탭에서 실행) ---- */
    if (type === 'bridge:cdpClick') {
      const tabId = sender.tab && sender.tab.id;
      if (typeof tabId !== 'number') return reply(sendResponse, { ok: false, error: '탭 정보를 찾지 못했습니다.' });
      try {
        const r = await cdpClick(tabId, msg.x, msg.y);
        return reply(sendResponse, r);
      } catch (e) {
        await addLog(`마우스 클릭 실패: ${shortErr(e)}`);
        return reply(sendResponse, { ok: false, error: shortErr(e) });
      }
    }

    /* ---- content.js: 진짜 키보드 입력 (줄바꿈은 Enter) ---- */
    if (type === 'bridge:cdpType') {
      const tabId = sender.tab && sender.tab.id;
      if (typeof tabId !== 'number') return reply(sendResponse, { ok: false, error: '탭 정보를 찾지 못했습니다.' });
      try {
        await ensureTabFront(tabId);
        const r = await cdpInsertText(tabId, msg.text);
        return reply(sendResponse, r);
      } catch (e) {
        await addLog(`키보드 입력 실패: ${shortErr(e)}`);
        return reply(sendResponse, { ok: false, error: shortErr(e) });
      }
    }

    /* ---- content.js: 진짜 키 하나 누르기 (Backspace 등) ---- */
    if (type === 'bridge:cdpKey') {
      const tabId = sender.tab && sender.tab.id;
      if (typeof tabId !== 'number') return reply(sendResponse, { ok: false, error: '탭 정보를 찾지 못했습니다.' });
      try {
        await ensureTabFront(tabId);
        const r = await cdpPressKey(tabId, msg.key);
        return reply(sendResponse, r);
      } catch (e) {
        await addLog(`키 입력 실패(${msg.key}): ${shortErr(e)}`);
        return reply(sendResponse, { ok: false, error: shortErr(e) });
      }
    }

    /* ---- content.js: 진짜 Ctrl+V 붙여넣기 ---- */
    if (type === 'bridge:cdpPaste') {
      const tabId = sender.tab && sender.tab.id;
      if (typeof tabId !== 'number') return reply(sendResponse, { ok: false, error: '탭 정보를 찾지 못했습니다.' });
      try {
        await ensureTabFront(tabId);
        const r = await cdpPaste(tabId);
        return reply(sendResponse, r);
      } catch (e) {
        await addLog(`붙여넣기 실패: ${shortErr(e)}`);
        return reply(sendResponse, { ok: false, error: shortErr(e) });
      }
    }

    /* ---- content.js: 이미지 내려받기(페이지 CSP 영향 없이 백그라운드에서) ---- */
    if (type === 'bridge:images') {
      const urls = Array.isArray(msg.urls) ? msg.urls.slice(0, 12) : [];
      const out = [];
      let total = 0;
      for (const url of urls) {
        try {
          const r = await fetch(url, { cache: 'force-cache' });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const buf = await r.arrayBuffer();
          total += buf.byteLength;
          if (total > 25 * 1024 * 1024) throw new Error('이미지 용량이 너무 큽니다');
          const mime = r.headers.get('content-type') || 'image/jpeg';
          if (!/^image\//.test(mime)) throw new Error('이미지가 아닙니다');
          const name = (url.split('?')[0].split('/').pop() || 'image').slice(-40) || 'image';
          out.push({ ok: true, url, dataUrl: `data:${mime};base64,${toBase64(buf)}`, mime, name });
        } catch (e) {
          out.push({ ok: false, url, error: (e && e.message) || String(e) });
        }
      }
      return reply(sendResponse, { ok: true, images: out });
    }

    /* ---- content.js: 한 건 끝남 ---- */
    if (type === 'bridge:done') {
      const st = await readState();
      const id = msg.id || st.inProgressId;
      if (!id) return reply(sendResponse, { ok: true });
      if (st.processedIds.includes(id) && !st.inProgressId) return reply(sendResponse, { ok: true });

      if (msg.ok) {
        const processed = st.processedIds.filter((x) => x !== id);
        processed.push(id);
        const tabId = st.writeTabId;
        if (typeof tabId === 'number') await detachDebugger(tabId);
        await chrome.storage.local.set({
          processedIds: processed.slice(-MAX_PROCESSED),
          inProgressId: null,
          inProgressSince: 0,
          writeTabId: null,
          claim: null,
          lastPublished: {
            id,
            title: (st.currentPost && st.currentPost.title) || id,
            mode: msg.mode || 'publish',
            url: msg.url || '',
            at: Date.now(),
          },
        });
        const label = msg.mode === 'draft' ? '임시저장 완료' : '발행 완료';
        await setStatus('done', msg.message || label, { postId: id, url: msg.url || '', mode: msg.mode });
        await addLog(`${label}: ${id}${msg.url ? ' — ' + msg.url : ''}`);
        await notify(label, ((st.currentPost && st.currentPost.title) || id) + (msg.url ? `\n${msg.url}` : ''));
        // 발행 완료 시에만 끝난 글쓰기 탭 정리 (임시저장은 경고창 방지를 위해 탭 유지)
        if (typeof tabId === 'number' && msg.mode !== 'draft') {
          setTimeout(() => { chrome.tabs.remove(tabId).catch(() => {}); }, 2500);
        }
      } else {
        if (typeof st.writeTabId === 'number') await detachDebugger(st.writeTabId);
        const failed = Object.assign({}, st.failed, { [id]: msg.message || '알 수 없는 오류' });
        await chrome.storage.local.set({
          failed,
          inProgressId: null,
          inProgressSince: 0,
          writeTabId: null,
          claim: null,
        });
        await setStatus('error', `「${id}」 실패: ${msg.message || '알 수 없는 오류'}`, { postId: id });
        await addLog(`실패: ${id} — ${msg.message || ''}`);
        await notify('자동 발행 실패', `${(st.currentPost && st.currentPost.title) || id}\n${msg.message || ''}`);
      }
      return reply(sendResponse, { ok: true });
    }

    /* ---- popup ---- */
    if (type === 'bridge:getState') {
      const st = await readState();
      return reply(sendResponse, { ok: true, state: st });
    }

    if (type === 'bridge:checkNow') {
      const r = await poll('manual');
      const st = await readState();
      return reply(sendResponse, Object.assign({ state: st }, r));
    }

    if (type === 'bridge:reset') {
      await chrome.storage.local.set({
        processedIds: [], failed: {}, inProgressId: null, inProgressSince: 0,
        currentPost: null, writeTabId: null, claim: null, logs: [],
        status: { state: 'idle', message: '처리 기록을 초기화했습니다.', at: Date.now() },
      });
      return reply(sendResponse, { ok: true });
    }

    if (type === 'bridge:resetHistory') {
      await chrome.storage.local.set({ processedIds: [], failed: {} });
      await addLog('처리 기록을 초기화했습니다. (같은 글이 다시 올라갈 수 있습니다)');
      return reply(sendResponse, { ok: true });
    }

    if (type === 'bridge:retry') {
      const st = await readState();
      const id = msg.id;
      if (id && st.failed[id]) {
        const failed = Object.assign({}, st.failed);
        delete failed[id];
        await chrome.storage.local.set({ failed });
        await addLog(`다시 시도 대기: ${id}`);
      }
      return reply(sendResponse, { ok: true });
    }

    if (type === 'bridge:saveSettings') {
      const st = await readState();
      const settings = Object.assign({}, st.settings, msg.settings || {});
      settings.blogId = String(settings.blogId || 'asdf5a').trim().replace(/[^a-zA-Z0-9._-]/g, '') || 'asdf5a';
      const repo = String(settings.repo || REPO).trim()
        .replace(/^https?:\/\/github\.com\//, '')
        .replace(/\/$/, '')
        .replace(/\/blob\/.*$/, '');
      settings.repo = /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : REPO;
      await chrome.storage.local.set({ settings });
      return reply(sendResponse, { ok: true, settings });
    }

    if (type === 'bridge:testDraft') {
      const st = await readState();
      if (st.inProgressId) {
        return reply(sendResponse, { ok: false, error: '이미 작업 중인 글이 있습니다. 끝난 뒤에 시도해 주세요.' });
      }
      const now = new Date();
      const stamp = `${now.getMonth() + 1}/${now.getDate()} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const post = {
        id: `test-${Date.now()}`,
        mode: 'draft',
        title: `[테스트] 자동 발행 연결 확인 ${stamp}`,
        html: '<p>이 글은 <b>자동 발행 브리지</b>가 제대로 연결되었는지 확인하려고 만든 테스트 글입니다.</p>'
          + '<p>이 화면이 보이면 제목·본문 입력이 정상적으로 동작하는 것입니다.</p>'
          + '<p><span style="color:#00a84b;font-weight:bold">초록색 강조</span>도 함께 확인해 보세요.</p>'
          + '<p>확인 후에는 이 임시저장 글을 지우시면 됩니다.</p>',
        text: '[테스트] 자동 발행 연결 확인',
        images: [],
        tags: [],
      };
      await chrome.storage.local.set({ currentPost: post, inProgressId: post.id, inProgressSince: Date.now(), claim: null });
      try {
        const tab = await chrome.tabs.create({
          url: `https://blog.naver.com/${encodeURIComponent(st.settings.blogId)}?Redirect=Write&nbb=${encodeURIComponent(post.id)}`,
          active: true,
        });
        await chrome.storage.local.set({ writeTabId: tab.id });
      } catch (e) {
        await chrome.storage.local.set({ inProgressId: null, currentPost: null, writeTabId: null });
        return reply(sendResponse, { ok: false, error: '탭을 열지 못했습니다: ' + (e.message || e) });
      }
      await setStatus('working', '테스트 글을 임시저장하는 중…', { postId: post.id });
      return reply(sendResponse, { ok: true });
    }

    /* ---- popup: 새 대기열을 직접 밀어넣기(테스트용, GitHub 없이) ---- */
    if (type === 'bridge:queueLocal') {
      const st = await readState();
      if (st.inProgressId) return reply(sendResponse, { ok: false, error: '이미 작업 중인 글이 있습니다.' });
      const post = msg.post;
      if (!post || !post.id) return reply(sendResponse, { ok: false, error: '글 데이터가 없습니다.' });
      await startPost(post);
      return reply(sendResponse, { ok: true });
    }

    return reply(sendResponse, { ok: false, error: '알 수 없는 요청: ' + type });
  })().catch(async (e) => {
    await addLog(`내부 오류: ${(e && e.message) || e}`);
    reply(sendResponse, { ok: false, error: (e && e.message) || String(e) });
  });

  return true; // 비동기 응답
});

/* ------------------------------------------------------------- 유틸 */

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}
