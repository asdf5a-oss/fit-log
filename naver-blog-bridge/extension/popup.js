/* 네이버 블로그 자동 발행 브리지 — popup.js */
'use strict';

const $ = (id) => document.getElementById(id);

const BADGE_TEXT = {
  idle: '대기',
  checking: '확인 중',
  working: '작업 중',
  login: '로그인 필요',
  done: '완료',
  error: '오류',
};

function call(type, payload) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(Object.assign({ type }, payload || {}), (res) => {
        void chrome.runtime.lastError;
        resolve(res || null);
      });
    } catch (e) {
      resolve(null);
    }
  });
}

function pad(n) {
  return String(n).padStart(2, '0');
}

function timeText(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = Date.now();
  const diffMin = Math.floor((now - ts) / 60000);
  let ago;
  if (diffMin < 1) ago = '방금';
  else if (diffMin < 60) ago = `${diffMin}분 전`;
  else if (diffMin < 60 * 24) ago = `${Math.floor(diffMin / 60)}시간 전`;
  else ago = `${Math.floor(diffMin / (60 * 24))}일 전`;
  return `${pad(d.getHours())}:${pad(d.getMinutes())} (${ago})`;
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function render(st, extra) {
  if (!st) return;

  const status = st.status || { state: 'idle', message: '아직 확인한 적이 없습니다.', at: 0 };
  const badge = $('badge');
  badge.textContent = BADGE_TEXT[status.state] || '대기';
  badge.className = `badge ${status.state || 'idle'}`;

  const card = $('statusCard');
  card.className = `card status ${status.state || 'idle'}`;
  $('statusMessage').textContent = status.message || '—';
  $('statusTime').textContent = status.at ? `${timeText(status.at)} 기준` : '—';

  $('lastCheck').textContent = st.lastCheckAt ? timeText(st.lastCheckAt) : '아직 없음';

  const processed = Array.isArray(st.processedIds) ? st.processedIds : [];
  const queueIds = Array.isArray(st.queueIds) ? st.queueIds : [];
  const waiting = queueIds.filter((id) => !processed.includes(id));
  $('queueInfo').textContent = queueIds.length
    ? `${queueIds.length}건 (새 글 ${waiting.length}건)`
    : '비어 있음';
  $('processedInfo').textContent = `${processed.length}건`;

  const last = st.lastPublished;
  const lastBox = $('lastBox');
  if (last) {
    lastBox.classList.remove('hidden');
    $('lastTitle').textContent = last.title || last.id;
    const link = $('lastLink');
    if (last.url) {
      link.href = last.url;
      link.classList.remove('hidden');
    } else {
      link.classList.add('hidden');
    }
  } else {
    lastBox.classList.add('hidden');
  }

  const failed = st.failed || {};

  // 대기 중인 글
  const pendingBox = $('pendingBox');
  const pendingList = $('pendingList');
  pendingList.innerHTML = '';
  const items = Array.isArray(st.queueItems) ? st.queueItems : [];
  const pending = items.filter((p) => p && p.id && !processed.includes(p.id) && !failed[p.id]);
  if (pending.length) {
    pendingBox.classList.remove('hidden');
    pending.slice(0, 5).forEach((p) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = p.title || p.id;
      name.title = p.id;
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = p.mode === 'draft' ? '임시저장' : '발행';
      li.appendChild(name);
      li.appendChild(tag);
      pendingList.appendChild(li);
    });
    if (pending.length > 5) {
      const li = document.createElement('li');
      const more = document.createElement('span');
      more.className = 'name';
      more.textContent = `외 ${pending.length - 5}건`;
      li.appendChild(more);
      pendingList.appendChild(li);
    }
  } else {
    pendingBox.classList.add('hidden');
  }

  // 실패한 글
  const ids = Object.keys(failed);
  const failedBox = $('failedBox');
  const list = $('failedList');
  list.innerHTML = '';
  if (ids.length) {
    failedBox.classList.remove('hidden');
    ids.slice(-5).forEach((id) => {
      const li = document.createElement('li');
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = `${id} — ${failed[id]}`;
      name.title = failed[id];
      const btn = document.createElement('button');
      btn.className = 'retry';
      btn.textContent = '다시 시도';
      btn.addEventListener('click', async () => {
        await call('bridge:retry', { id });
        await call('bridge:checkNow');
        refresh();
      });
      li.appendChild(name);
      li.appendChild(btn);
      list.appendChild(li);
    });
  } else {
    failedBox.classList.add('hidden');
  }

  // 최근 기록
  const logs = Array.isArray(st.logs) ? st.logs : [];
  const logList = $('logList');
  logList.innerHTML = '';
  logs.slice(-25).reverse().forEach((l) => {
    const li = document.createElement('li');
    const d = new Date(l.at);
    li.innerHTML = `<span class="t">${pad(d.getHours())}:${pad(d.getMinutes())}</span> <span class="name">${escapeHtml(l.message)}</span>`;
    logList.appendChild(li);
  });

  // 설정
  const settings = st.settings || {};
  if (document.activeElement !== $('blogId')) {
    $('blogId').value = settings.blogId || 'asdf5a';
  }
  $('blogIdPreview').textContent = settings.blogId || 'asdf5a';
  if (document.activeElement !== $('repo')) {
    $('repo').value = settings.repo || 'asdf5a-oss/fit-log';
  }
  const repo = settings.repo || 'asdf5a-oss/fit-log';
  $('linkQueue').href = `https://github.com/${repo}/blob/main/naver-blog-bridge/queue/pending.json`;
  $('linkRepo').href = `https://github.com/${repo}/tree/main/naver-blog-bridge`;
  $('linkGuide').href = `https://github.com/${repo}/tree/main/naver-blog-bridge#readme`;

  // 버튼 상태
  const busy = Boolean(st.inProgressId) || status.state === 'working' || status.state === 'checking';
  $('btnCheck').disabled = false;
  $('btnTest').disabled = busy;
  $('btnCheck').textContent = busy ? '작업 중… (새로 확인)' : '지금 바로 확인 및 실행';

  if (extra && extra.error) {
    $('statusMessage').textContent = extra.error;
  }
}

async function refresh() {
  const res = await call('bridge:getState');
  if (res && res.state) render(res.state);
}

$('btnCheck').addEventListener('click', async () => {
  const btn = $('btnCheck');
  btn.disabled = true;
  btn.textContent = '확인 중…';
  const res = await call('bridge:checkNow');
  btn.disabled = false;
  if (res && res.state) render(res.state, res);
  else refresh();
});

$('btnTest').addEventListener('click', async () => {
  const res = await call('bridge:testDraft');
  if (res && res.ok === false) {
    $('statusMessage').textContent = res.error || '테스트를 시작하지 못했습니다.';
    return;
  }
  await refresh();
});

$('btnReset').addEventListener('click', async () => {
  const ok = window.confirm('처리 기록과 실패 목록을 모두 지웁니다.\n대기열에 남아 있는 글은 다시 발행될 수 있습니다. 계속할까요?');
  if (!ok) return;
  await call('bridge:reset');
  await refresh();
});

$('btnSaveId').addEventListener('click', async () => {
  const blogId = $('blogId').value.trim();
  const repo = $('repo').value.trim();
  const res = await call('bridge:saveSettings', { settings: { blogId, repo } });
  if (res && res.settings) {
    $('blogId').value = res.settings.blogId;
    $('blogIdPreview').textContent = res.settings.blogId;
    $('repo').value = res.settings.repo;
    $('statusMessage').textContent = `${res.settings.blogId} 블로그 · ${res.settings.repo} 저장소로 저장했습니다.`;
    await refresh();
  }
});

$('blogId').addEventListener('input', () => {
  $('blogIdPreview').textContent = $('blogId').value.trim() || 'asdf5a';
});

document.addEventListener('DOMContentLoaded', refresh);
refresh();
setInterval(refresh, 2000);
