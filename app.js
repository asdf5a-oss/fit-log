/* ─────────────────────────────────────────────
   원희의 핏로그 — 앱 로직
   저장: 브라우저 localStorage (기기 안에만 저장)
   ───────────────────────────────────────────── */
(function () {
  'use strict';

  const TARGET_CAL = 1200;
  const RING_LEN = 2 * Math.PI * 56;

  /* ── 기본 데이터 (기존 projects/diet-fit-log 기록 그대로) ── */
  const DEFAULT_WEIGHTS = [
    { date: '11/24', fullDate: '2026-11-24', weight: 70.8, note: '첫 기록' },
    { date: '11/27', fullDate: '2026-11-27', weight: 71.0, note: '수영 후' },
    { date: '12/02', fullDate: '2026-12-02', weight: 70.1, note: '수영 후 (-0.9kg)' },
    { date: '12/03', fullDate: '2026-12-03', weight: 69.4, note: '아침 (-0.7kg)' }
  ];

  const DEFAULT_DIET = {
    '2026-12-02': [
      { id: 1, name: '플라이밀 고구마 단백질 쉐이크', cal: 150 },
      { id: 2, name: '아메리카노 1잔', cal: 10 },
      { id: 3, name: '햄버거 1개', cal: 650 },
      { id: 4, name: '일반 콜라 1잔', cal: 140 }
    ]
  };

  const DEFAULT_WORKOUTS = {
    '2026-11-27': { type: '수영', done: true },
    '2026-11-30': { type: '수영', done: true },
    '2026-12-01': { type: '런닝', done: true },
    '2026-12-02': { type: '수영', done: true }
  };

  /* ── 날짜 유틸 ── */
  const DAY_NAMES = ['일', '월', '화', '수', '목', '금', '토'];

  function pad(n) { return String(n).padStart(2, '0'); }

  function keyOf(d) {
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseKey(k) {
    const [y, m, d] = k.split('-').map(Number);
    return new Date(y, m - 1, d);
  }

  function mdLabel(k) {
    const [, m, d] = k.split('-').map(Number);
    return `${m}/${pad(d)}`;
  }

  const TODAY = new Date();
  const TODAY_KEY = keyOf(TODAY);

  /* ── 저장소 ── */
  const store = {
    get(key, fallback) {
      try {
        const raw = localStorage.getItem(key);
        if (raw !== null) return JSON.parse(raw);
      } catch (e) { /* 저장소를 쓸 수 없는 환경 */ }
      return fallback;
    },
    set(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* 무시 */ }
    }
  };

  /* ── 상태 ── */
  let weights = store.get('fit_weights_list', null) || DEFAULT_WEIGHTS.slice();
  weights = weights.filter(w => w && w.fullDate).sort((a, b) => a.fullDate.localeCompare(b.fullDate));

  let selectedDate = TODAY_KEY;
  let viewYear = TODAY.getFullYear();
  let viewMonth = TODAY.getMonth() + 1;

  function getDiet(dateKey) {
    const saved = store.get('diet_' + dateKey, null);
    if (saved) return saved;
    if (DEFAULT_DIET[dateKey]) return DEFAULT_DIET[dateKey].map(x => ({ ...x }));
    return [];
  }

  function saveDiet(dateKey, list) {
    store.set('diet_' + dateKey, list);
  }

  function workoutTypeFor(dateKey) {
    const dow = parseKey(dateKey).getDay();
    return (dow === 1 || dow === 3 || dow === 5) ? '수영' : '런닝';
  }

  function getWorkout(dateKey) {
    const saved = store.get('workout_' + dateKey, null);
    if (saved) return saved;
    if (DEFAULT_WORKOUTS[dateKey]) return { ...DEFAULT_WORKOUTS[dateKey] };
    return { type: workoutTypeFor(dateKey), done: false };
  }

  function saveWorkout(dateKey, obj) { store.set('workout_' + dateKey, obj); }

  function getShot(dateKey) { return store.get('mounjaro_' + dateKey, { done: false, time: null }); }
  function saveShot(dateKey, obj) { store.set('mounjaro_' + dateKey, obj); }

  function saveWeights() {
    store.set('fit_weights_list', weights);
    weights.forEach(w => store.set('weight_' + w.fullDate, w));
  }

  function nextFriday() {
    const d = new Date(TODAY);
    const diff = (5 - d.getDay() + 7) % 7;
    d.setDate(d.getDate() + diff);
    return d;
  }

  /* ── 요소 ── */
  const $ = (id) => document.getElementById(id);

  /* ═════════════ 헤더 ═════════════ */
  function renderHeader() {
    const dow = DAY_NAMES[TODAY.getDay()];
    $('today-date-text').textContent = `${TODAY.getFullYear()}년 ${TODAY.getMonth() + 1}월 ${TODAY.getDate()}일 ${dow}요일`;
    const isSwim = TODAY.getDay() === 1 || TODAY.getDay() === 3 || TODAY.getDay() === 5;
    $('badge-routine').textContent = isSwim ? '🏊‍♀️ 수영 데이' : '🏃‍♀️ 런닝 데이';
  }

  /* ═════════════ 홈 히어로 ═════════════ */
  function renderHero() {
    const items = getDiet(TODAY_KEY);
    const cal = items.reduce((s, i) => s + Number(i.cal || 0), 0);
    const pct = Math.min(Math.round((cal / TARGET_CAL) * 100), 100);
    const over = cal > TARGET_CAL;

    $('ring-kcal').textContent = cal.toLocaleString('ko-KR');
    $('ring-pct').textContent = `${Math.round((cal / TARGET_CAL) * 100)}%`;
    $('ring-pct').style.background = over ? '#FEF3C7' : '';
    $('ring-pct').style.color = over ? '#B45309' : '';

    const fill = $('ring-fill');
    fill.style.strokeDasharray = String(RING_LEN);
    fill.style.strokeDashoffset = String(RING_LEN * (1 - pct / 100));
    fill.style.stroke = over ? '#F59E0B' : 'url(#ringGrad)';

    $('stat-cal').textContent = cal.toLocaleString('ko-KR');
    $('stat-target').textContent = TARGET_CAL.toLocaleString('ko-KR');
    $('stat-remain').textContent = Math.abs(TARGET_CAL - cal).toLocaleString('ko-KR');
    $('stat-remain').previousElementSibling.textContent = over ? '초과' : '남은 양';
    $('stat-remain').style.color = over ? '#B45309' : '';

    // 체중
    if (weights.length === 0) {
      $('dash-weight').textContent = '-';
      $('dash-weight-diff').textContent = '기록 없음';
      $('dash-weight-diff').className = 'badge-loss flat';
      $('dash-weight-sub').textContent = '첫 기록을 남겨 주세요';
      return;
    }
    const latest = weights[weights.length - 1];
    const first = weights[0];
    $('dash-weight').textContent = Number(latest.weight).toFixed(1);

    const total = latest.weight - first.weight;
    const badge = $('dash-weight-diff');
    if (total < 0) {
      badge.className = 'badge-loss';
      badge.textContent = `🔻 ${Math.abs(total).toFixed(1)} kg 감량`;
    } else if (total > 0) {
      badge.className = 'badge-loss up';
      badge.textContent = `🔺 +${total.toFixed(1)} kg`;
    } else {
      badge.className = 'badge-loss flat';
      badge.textContent = '변화 없음';
    }

    if (weights.length >= 2) {
      const prev = weights[weights.length - 2];
      const diff = latest.weight - prev.weight;
      const sign = diff > 0 ? '+' : '';
      $('dash-weight-sub').textContent = `${latest.date} 기록 · ${prev.date} 대비 ${sign}${diff.toFixed(1)}kg`;
    } else {
      $('dash-weight-sub').textContent = `${latest.date} 첫 기록`;
    }
  }

  /* ═════════════ 식단 ═════════════ */
  function dietTotals(items) {
    return items.reduce((s, i) => s + Number(i.cal || 0), 0);
  }

  function renderDietInto(listEl, countEl, dateKey, isHome) {
    const items = getDiet(dateKey);
    listEl.innerHTML = '';

    if (items.length === 0) {
      const div = document.createElement('div');
      div.className = 'empty-state';
      div.textContent = isHome
        ? '아직 오늘 식단이 없어요. 위 버튼이나 아래 칸에서 추가해 주세요.'
        : '이 날 기록된 식단이 없어요. 아래에서 추가할 수 있어요.';
      listEl.appendChild(div);
    } else {
      items.forEach((item, idx) => {
        const row = document.createElement('div');
        row.className = 'diet-item';

        const name = document.createElement('div');
        name.className = 'diet-item-name';
        name.textContent = item.name;

        const right = document.createElement('div');
        right.className = 'diet-item-right';

        const cal = document.createElement('span');
        cal.className = 'diet-item-cal';
        cal.textContent = `${Number(item.cal).toLocaleString('ko-KR')} kcal`;

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-del';
        del.setAttribute('aria-label', '삭제');
        del.textContent = '✕';
        del.addEventListener('click', () => {
          const list = getDiet(dateKey);
          list.splice(idx, 1);
          saveDiet(dateKey, list);
          refreshAll();
        });

        right.appendChild(cal);
        right.appendChild(del);
        row.appendChild(name);
        row.appendChild(right);
        listEl.appendChild(row);
      });
    }

    countEl.textContent = `${items.length}개 · ${dietTotals(items).toLocaleString('ko-KR')}kcal`;
  }

  function renderDiet() {
    renderDietInto($('diet-list-home'), $('diet-count'), TODAY_KEY, true);
    renderDietInto($('diet-list-cal'), $('diet-count-cal'), selectedDate, selectedDate === TODAY_KEY);

    const isToday = selectedDate === TODAY_KEY;
    const d = parseKey(selectedDate);
    $('diet-card-title-cal').textContent = isToday ? '오늘 먹은 식단' : `${d.getMonth() + 1}월 ${d.getDate()}일 식단`;
  }

  function addDiet(dateKey, name, cal) {
    const list = getDiet(dateKey);
    list.push({ id: Date.now() + Math.random(), name, cal });
    saveDiet(dateKey, list);
  }

  /* ═════════════ 자동완성 ═════════════ */
  function norm(s) { return String(s).toLowerCase().replace(/\s+/g, ''); }

  function searchFoods(q) {
    const nq = norm(q);
    if (!nq) {
      return POPULAR_FOODS.map(name => FOOD_DB.find(f => f.n === name)).filter(Boolean);
    }
    const scored = [];
    FOOD_DB.forEach(f => {
      const name = norm(f.n);
      const keys = norm(f.k || '');
      let score = -1;
      if (name.startsWith(nq)) score = 0;
      else if (name.includes(nq)) score = 1;
      else if (keys.includes(nq)) score = 2;
      if (score >= 0) scored.push({ f, score });
    });
    scored.sort((a, b) => a.score - b.score || a.f.n.length - b.f.n.length);
    return scored.slice(0, 8).map(x => x.f);
  }

  function setupAutocomplete(input, box, calInput, hint) {
    let items = [];
    let active = -1;

    function close() {
      box.classList.remove('show');
      box.innerHTML = '';
      active = -1;
    }

    function choose(f) {
      input.value = f.n;
      calInput.value = f.c;
      hint.textContent = `✓ ${f.n} · ${f.u} 기준 ${f.c}kcal — 수정할 수 있어요`;
      hint.className = 'form-hint ok';
      close();
    }

    function renderList() {
      const results = searchFoods(input.value);
      items = results;
      active = -1;
      box.innerHTML = '';
      if (results.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'ac-empty';
        empty.textContent = '사전에 없는 음식이에요. 칼로리를 직접 입력해 주세요.';
        box.appendChild(empty);
        box.classList.add('show');
        return;
      }
      results.forEach(f => {
        const row = document.createElement('div');
        row.className = 'ac-item';
        row.setAttribute('role', 'option');
        const left = document.createElement('div');
        left.style.minWidth = '0';
        const nm = document.createElement('div');
        nm.className = 'ac-name';
        nm.textContent = f.n;
        const meta = document.createElement('div');
        meta.className = 'ac-meta';
        meta.textContent = f.u;
        left.appendChild(nm);
        left.appendChild(meta);
        const cal = document.createElement('span');
        cal.className = 'ac-cal';
        cal.textContent = `${f.c} kcal`;
        row.appendChild(left);
        row.appendChild(cal);
        row.addEventListener('pointerdown', (e) => { e.preventDefault(); choose(f); });
        row.addEventListener('click', (e) => { e.preventDefault(); choose(f); });
        box.appendChild(row);
      });
      box.classList.add('show');
    }

    input.addEventListener('input', () => {
      if (calInput.value) calInput.value = '';
      hint.textContent = '';
      hint.className = 'form-hint';
      renderList();
    });

    input.addEventListener('focus', () => {
      if (!input.value.trim()) renderList();
    });

    input.addEventListener('keydown', (e) => {
      if (!box.classList.contains('show') || items.length === 0) return;
      const rows = box.querySelectorAll('.ac-item');
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        active = e.key === 'ArrowDown'
          ? (active + 1) % rows.length
          : (active - 1 + rows.length) % rows.length;
        rows.forEach((r, i) => r.classList.toggle('hover', i === active));
        rows[active].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        choose(items[active]);
      } else if (e.key === 'Escape') {
        close();
      }
    });

    document.addEventListener('pointerdown', (e) => {
      if (!box.contains(e.target) && e.target !== input) close();
    });

    return { close };
  }

  function setupForm(formEl, nameEl, calEl, hintEl, getDateKey) {
    formEl.addEventListener('submit', (e) => {
      e.preventDefault();
      const name = nameEl.value.trim();
      let cal = calEl.value.trim();

      if (!name) { nameEl.focus(); return; }

      if (cal === '') {
        const results = searchFoods(name);
        const exact = results.find(f => norm(f.n) === norm(name)) || (results.length === 1 ? results[0] : null);
        if (exact) {
          cal = String(exact.c);
          hintEl.textContent = `✓ ${exact.n} · ${exact.u} 기준 ${exact.c}kcal 로 기록했어요`;
          hintEl.className = 'form-hint ok';
        } else {
          hintEl.textContent = '칼로리를 함께 입력해 주세요. (위 목록에서 음식을 고르면 자동 입력돼요)';
          hintEl.className = 'form-hint';
          calEl.focus();
          return;
        }
      }

      const num = parseInt(cal, 10);
      if (isNaN(num) || num < 0) { calEl.focus(); return; }

      addDiet(getDateKey(), name, num);
      nameEl.value = '';
      calEl.value = '';
      refreshAll();
    });
  }

  /* ═════════════ 마운자로 ═════════════ */
  function renderMounjaro() {
    const f = nextFriday();
    const fk = keyOf(f);
    const shot = getShot(fk);
    const days = Math.round((parseKey(fk) - parseKey(TODAY_KEY)) / 86400000);
    const label = days === 0 ? '오늘' : (days === 1 ? '내일' : `D-${days}`);

    $('mounjaro-title').textContent = `${f.getMonth() + 1}월 ${f.getDate()}일 (금) 20:00 주사 · ${label}`;
    const box = $('mounjaro-box');
    const sub = $('mounjaro-sub');
    const badge = $('mounjaro-badge');

    if (shot.done) {
      box.classList.add('done');
      sub.textContent = shot.time ? `${shot.time} 접종 완료` : '접종 완료';
      badge.textContent = '맞았어요 ✓';
    } else {
      box.classList.remove('done');
      sub.textContent = '아직 맞기 전 · 터치해서 완료 체크';
      badge.textContent = '미완료';
    }
  }

  $('mounjaro-box').addEventListener('click', () => {
    const fk = keyOf(nextFriday());
    const shot = getShot(fk);
    shot.done = !shot.done;
    const now = new Date();
    shot.time = shot.done ? `${now.getMonth() + 1}/${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}` : null;
    saveShot(fk, shot);
    refreshAll();
  });

  /* ═════════════ 주간 루틴 ═════════════ */
  function weekDates() {
    const base = new Date(TODAY);
    const dow = base.getDay();
    const mondayOffset = dow === 0 ? -6 : 1 - dow;
    const monday = new Date(base.getFullYear(), base.getMonth(), base.getDate() + mondayOffset);
    return Array.from({ length: 7 }, (_, i) =>
      new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i));
  }

  function renderRoutine() {
    const grid = $('routine-grid');
    grid.innerHTML = '';
    weekDates().forEach(d => {
      const k = keyOf(d);
      const w = getWorkout(k);
      const isSwim = w.type === '수영';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'routine-day' + (w.done ? ' active' : '') + (k === TODAY_KEY ? ' today' : '');
      btn.setAttribute('aria-label', `${d.getMonth() + 1}월 ${d.getDate()}일 ${w.type} ${w.done ? '완료' : '미완료'}`);

      const name = document.createElement('div');
      name.className = 'routine-day-name';
      name.textContent = DAY_NAMES[d.getDay()];

      const icon = document.createElement('div');
      icon.className = 'routine-day-icon';
      icon.textContent = isSwim ? '🏊‍♀️' : '🏃‍♀️';

      const sub = document.createElement('div');
      sub.className = 'routine-day-sub';
      sub.textContent = w.done ? '완료' : (d.getDay() === 5 ? '수영·주사' : w.type);

      btn.appendChild(name);
      btn.appendChild(icon);
      btn.appendChild(sub);
      btn.addEventListener('click', () => {
        w.done = !w.done;
        saveWorkout(k, w);
        refreshAll();
      });
      grid.appendChild(btn);
    });
  }

  /* ═════════════ 달력 ═════════════ */
  function renderCalendar() {
    $('cal-month-label').textContent = `${viewYear}년 ${viewMonth}월`;
    const grid = $('cal-grid');
    grid.innerHTML = '';

    const firstDow = new Date(viewYear, viewMonth - 1, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth, 0).getDate();

    for (let i = 0; i < firstDow; i++) {
      const empty = document.createElement('div');
      empty.className = 'cal-day empty';
      grid.appendChild(empty);
    }

    for (let day = 1; day <= daysInMonth; day++) {
      const dk = `${viewYear}-${pad(viewMonth)}-${pad(day)}`;
      const dow = new Date(viewYear, viewMonth - 1, day).getDay();
      const cell = document.createElement('div');
      cell.className = 'cal-day' + (dow === 0 ? ' sun' : dow === 6 ? ' sat' : '');

      if (dk === TODAY_KEY) cell.classList.add('today');
      if (dk === selectedDate) cell.classList.add('selected');
      if (dk > TODAY_KEY) cell.classList.add('future');

      const num = document.createElement('span');
      num.className = 'cal-day-num';
      num.textContent = day;
      cell.appendChild(num);

      const wRec = weights.find(w => w.fullDate === dk);
      if (wRec) {
        const tag = document.createElement('span');
        tag.className = 'cal-weight-tag';
        tag.textContent = Number(wRec.weight).toFixed(1);
        cell.appendChild(tag);
      }

      const dots = document.createElement('div');
      dots.className = 'cal-dots';
      const addDot = (cls) => {
        const s = document.createElement('span');
        s.className = 'cal-dot ' + cls;
        dots.appendChild(s);
      };
      if (getDiet(dk).length > 0) addDot('dot-diet');
      if (getWorkout(dk).done) addDot('dot-workout');
      if (getShot(dk).done) addDot('dot-shot');
      cell.appendChild(dots);

      if (dk <= TODAY_KEY) {
        cell.addEventListener('click', () => {
          selectedDate = dk;
          renderCalendar();
          renderDaySummary();
          renderDiet();
        });
      }

      grid.appendChild(cell);
    }
  }

  function renderDaySummary() {
    const d = parseKey(selectedDate);
    const dow = DAY_NAMES[d.getDay()];
    const isToday = selectedDate === TODAY_KEY;
    const items = getDiet(selectedDate);
    $('selected-day-banner').textContent =
      `${d.getMonth() + 1}월 ${d.getDate()}일 (${dow})${isToday ? ' · 오늘' : ''} · ${dietTotals(items).toLocaleString('ko-KR')}kcal`;

    const wRec = weights.find(w => w.fullDate === selectedDate);
    $('day-sum-weight').textContent = wRec ? `${Number(wRec.weight).toFixed(1)}kg` : '미기록';

    const w = getWorkout(selectedDate);
    $('day-sum-workout-label').textContent = w.type === '수영' ? '🏊‍♀️ 수영' : '🏃‍♀️ 런닝';
    $('day-sum-workout').textContent = w.done ? '완료 ✓' : '미완료';
    $('pill-workout').classList.toggle('done', w.done);

    const shot = getShot(selectedDate);
    $('day-sum-mounjaro').textContent = shot.done ? '맞음 ✓' : (d.getDay() === 5 ? '예정' : '-');
    $('pill-shot').classList.toggle('done', shot.done);

    $('day-weight-input').placeholder = wRec
      ? `이 날 몸무게 (현재 ${Number(wRec.weight).toFixed(1)}kg)`
      : '이 날 몸무게 (kg)';
  }

  $('cal-prev').addEventListener('click', () => {
    viewMonth -= 1;
    if (viewMonth < 1) { viewMonth = 12; viewYear -= 1; }
    renderCalendar();
  });

  $('cal-next').addEventListener('click', () => {
    viewMonth += 1;
    if (viewMonth > 12) { viewMonth = 1; viewYear += 1; }
    renderCalendar();
  });

  $('pill-workout').addEventListener('click', () => {
    const w = getWorkout(selectedDate);
    w.done = !w.done;
    saveWorkout(selectedDate, w);
    refreshAll();
  });

  $('pill-shot').addEventListener('click', () => {
    const shot = getShot(selectedDate);
    shot.done = !shot.done;
    const now = new Date();
    shot.time = shot.done ? `${now.getMonth() + 1}/${now.getDate()} ${pad(now.getHours())}:${pad(now.getMinutes())}` : null;
    saveShot(selectedDate, shot);
    refreshAll();
  });

  $('form-day-weight').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('day-weight-input');
    const val = parseFloat(input.value);
    if (isNaN(val)) { input.focus(); return; }
    upsertWeight(selectedDate, val, '');
    input.value = '';
    refreshAll();
  });

  /* ═════════════ 체중 ═════════════ */
  function upsertWeight(dateKey, value, note) {
    const d = parseKey(dateKey);
    const existing = weights.find(w => w.fullDate === dateKey);
    if (existing) {
      existing.weight = value;
      if (note) existing.note = note;
    } else {
      weights.push({
        date: `${d.getMonth() + 1}/${pad(d.getDate())}`,
        fullDate: dateKey,
        weight: value,
        note: note || '기록'
      });
      weights.sort((a, b) => a.fullDate.localeCompare(b.fullDate));
    }
    saveWeights();
  }

  function renderWeightStats() {
    if (weights.length === 0) return;
    const first = weights[0];
    const latest = weights[weights.length - 1];
    const total = latest.weight - first.weight;

    $('stat-start').textContent = Number(first.weight).toFixed(1);
    $('stat-start-date').textContent = first.date + ' · ' + (first.note || '기록');
    $('stat-now').textContent = Number(latest.weight).toFixed(1);
    $('stat-now-date').textContent = latest.date + ' · ' + (latest.note || '기록');
    $('stat-loss').textContent = (total > 0 ? '+' : '') + total.toFixed(1);
    $('stat-loss-sub').textContent = total < 0 ? `${Math.abs(total).toFixed(1)}kg 감량` : (total > 0 ? '증가' : '변화 없음');
    $('stat-loss').style.color = total <= 0 ? '#047857' : '#B91C1C';
    $('today-label').textContent = `${TODAY.getMonth() + 1}/${TODAY.getDate()} 기준`;
  }

  function renderWeightChart() {
    const svg = $('weight-svg');
    const list = weights.slice(-8);
    $('chart-count').textContent = `최근 ${list.length}회`;
    if (list.length === 0) { svg.innerHTML = ''; return; }

    const W = 340, H = 200;
    const padL = 30, padR = 16, padT = 26, padB = 30;
    const values = list.map(d => Number(d.weight));
    let minV = Math.min(...values) - 0.4;
    let maxV = Math.max(...values) + 0.4;
    if (maxV - minV < 1.2) { const mid = (maxV + minV) / 2; minV = mid - 0.6; maxV = mid + 0.6; }

    const x = (i) => padL + (list.length === 1 ? (W - padL - padR) / 2 : i * (W - padL - padR) / (list.length - 1));
    const y = (v) => H - padB - ((v - minV) / (maxV - minV)) * (H - padT - padB);

    let html = `
      <defs>
        <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#8B5CF6" stop-opacity="0.26"/>
          <stop offset="100%" stop-color="#8B5CF6" stop-opacity="0"/>
        </linearGradient>
        <linearGradient id="lineGrad" x1="0" y1="0" x2="1" y2="0">
          <stop offset="0%" stop-color="#A78BFA"/>
          <stop offset="100%" stop-color="#6D28D9"/>
        </linearGradient>
      </defs>`;

    // 가로 기준선 3개
    for (let i = 0; i < 3; i++) {
      const v = minV + (maxV - minV) * (i / 2);
      const yy = y(v);
      html += `<line x1="${padL - 8}" y1="${yy}" x2="${W - padR}" y2="${yy}" stroke="#EDE9FE" stroke-width="1" stroke-dasharray="3 4"/>`;
      html += `<text x="${padL - 12}" y="${yy + 3}" text-anchor="end" fill="#B3ACC4" font-size="8.5" font-weight="700">${v.toFixed(1)}</text>`;
    }

    const pts = list.map((d, i) => `${x(i)},${y(Number(d.weight))}`);
    const bottom = H - padB + 6;

    if (list.length > 1) {
      html += `<polygon points="${x(0)},${bottom} ${pts.join(' ')} ${x(list.length - 1)},${bottom}" fill="url(#areaGrad)"/>`;
      html += `<polyline points="${pts.join(' ')}" fill="none" stroke="url(#lineGrad)" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>`;
    }

    list.forEach((d, i) => {
      const cx = x(i), cy = y(Number(d.weight));
      html += `<circle cx="${cx}" cy="${cy}" r="4.4" fill="#fff" stroke="#7C3AED" stroke-width="2.2"/>`;
      html += `<text x="${cx}" y="${cy - 9}" text-anchor="middle" fill="#3B3350" font-size="9.5" font-weight="800">${Number(d.weight).toFixed(1)}</text>`;
      html += `<text x="${cx}" y="${H - 10}" text-anchor="middle" fill="#A9A2BC" font-size="8.5" font-weight="700">${d.date}</text>`;
      html += `<rect x="${cx - 14}" y="${padT - 10}" width="28" height="${H - padT - padB + 20}" fill="transparent" data-i="${i}" class="chart-hit"/>`;
    });

    svg.innerHTML = html;

    svg.querySelectorAll('.chart-hit').forEach(rect => {
      rect.addEventListener('click', () => {
        const i = Number(rect.getAttribute('data-i'));
        const d = list[i];
        const tip = $('chart-tooltip');
        tip.textContent = `${d.date} · ${Number(d.weight).toFixed(1)}kg${d.note ? ' · ' + d.note : ''}`;
        const box = svg.getBoundingClientRect();
        const scale = box.width / W;
        tip.style.left = `${x(i) * scale}px`;
        tip.style.top = `${y(Number(d.weight)) * scale}px`;
        tip.style.display = 'block';
        clearTimeout(tip._t);
        tip._t = setTimeout(() => { tip.style.display = 'none'; }, 2600);
      });
    });

    $('chart-x-labels').innerHTML = '';
  }

  function renderWeightList() {
    const listEl = $('weight-list');
    listEl.innerHTML = '';
    $('record-count').textContent = `${weights.length}건`;

    if (weights.length === 0) {
      listEl.innerHTML = '<div class="empty-state">아직 몸무게 기록이 없어요.</div>';
      return;
    }

    [...weights].reverse().forEach((w) => {
      const idx = weights.findIndex(x => x.fullDate === w.fullDate);
      const prev = weights[idx - 1];
      const delta = prev ? w.weight - prev.weight : null;

      const row = document.createElement('div');
      row.className = 'weight-row';

      const left = document.createElement('div');
      left.style.minWidth = '0';
      const dateEl = document.createElement('div');
      dateEl.className = 'weight-row-date';
      dateEl.textContent = w.fullDate.replace(/-/g, '.');
      const noteEl = document.createElement('div');
      noteEl.className = 'weight-row-note';
      noteEl.textContent = w.note || '';
      left.appendChild(dateEl);
      left.appendChild(noteEl);

      const right = document.createElement('div');
      right.className = 'weight-row-right';
      const val = document.createElement('span');
      val.className = 'weight-row-val';
      val.textContent = `${Number(w.weight).toFixed(1)}kg`;
      right.appendChild(val);

      if (delta !== null) {
        const dEl = document.createElement('span');
        dEl.className = 'weight-row-delta' + (delta > 0 ? ' up' : delta === 0 ? ' flat' : '');
        dEl.textContent = (delta > 0 ? '+' : '') + delta.toFixed(1);
        right.appendChild(dEl);
      }

      row.appendChild(left);
      row.appendChild(right);
      listEl.appendChild(row);
    });
  }

  $('form-weight').addEventListener('submit', (e) => {
    e.preventDefault();
    const wInput = $('input-weight');
    const nInput = $('input-weight-note');
    const val = parseFloat(wInput.value);
    if (isNaN(val)) { wInput.focus(); return; }
    upsertWeight(TODAY_KEY, val, nInput.value.trim());
    wInput.value = '';
    nInput.value = '';
    refreshAll();
  });

  /* ═════════════ 탭 ═════════════ */
  function switchTab(name) {
    document.querySelectorAll('.tab-panel').forEach(p => {
      p.classList.toggle('active', p.id === 'tab-' + name);
    });
    document.querySelectorAll('.tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === name);
    });
    window.scrollTo({ top: 0, behavior: 'instant' in window ? 'instant' : 'auto' });
  }

  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  /* ═════════════ 전체 갱신 ═════════════ */
  function refreshAll() {
    renderHero();
    renderDiet();
    renderMounjaro();
    renderRoutine();
    renderCalendar();
    renderDaySummary();
    renderWeightStats();
    renderWeightChart();
    renderWeightList();
  }

  /* ═════════════ 초기화 ═════════════ */
  document.querySelectorAll('.chip-btn').forEach(chip => {
    chip.addEventListener('click', () => {
      addDiet(TODAY_KEY, chip.dataset.name, Number(chip.dataset.cal));
      // 오늘 기록 중이 아니더라도 홈 화면에 반영
      refreshAll();
      const hint = $('hint-home');
      hint.textContent = `✓ ${chip.dataset.name} · ${chip.dataset.cal}kcal 추가`;
      hint.className = 'form-hint ok';
      setTimeout(() => { if (hint.textContent.startsWith('✓')) { hint.textContent = ''; hint.className = 'form-hint'; } }, 2500);
    });
  });

  setupAutocomplete($('food-name-home'), $('ac-home'), $('food-cal-home'), $('hint-home'));
  setupAutocomplete($('food-name-cal'), $('ac-cal'), $('food-cal-cal'), $('hint-cal'));

  setupForm($('form-home'), $('food-name-home'), $('food-cal-home'), $('hint-home'), () => TODAY_KEY);
  setupForm($('form-cal'), $('food-name-cal'), $('food-cal-cal'), $('hint-cal'), () => selectedDate);

  renderHeader();
  refreshAll();

  // 오늘 날짜가 지나면 새 날짜로 갱신
  let lastDay = TODAY_KEY;
  setInterval(() => {
    if (keyOf(new Date()) !== lastDay) location.reload();
  }, 60 * 1000);

  /* iOS 홈 화면 앱 모드에서는 설치 안내 숨김 */
  const standalone = window.navigator.standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches;
  if (standalone) $('install-hint').classList.add('hide');

  /* 서비스 워커 (오프라인에서도 앱처럼 열림) */
  const swAllowed = location.protocol === 'https:' ||
    location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  if ('serviceWorker' in navigator && swAllowed) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    });
  }
})();
