// ══════════════════════════════════════════════
//  OW Auction — Main JS
// ══════════════════════════════════════════════

const socket = io();

// 상수
const ROLE_ICON  = { tank:'🛡️', dps:'⚔️', support:'💚', flex:'🌀' };
const ROLE_LABEL = { tank:'탱커', dps:'딜러', support:'힐러', flex:'플렉스' };
const TIER_LABEL = {
  top500:'TOP500', grandmaster:'그랜드마스터', master:'마스터',
  diamond:'다이아', platinum:'플래티넘', gold:'골드',
  silver:'실버', bronze:'브론즈'
};
const TIER_ORDER = ['top500','grandmaster','master','diamond','platinum','gold','silver','bronze','flex'];

// 앱 상태
let myTeam     = null;   // 로그인한 팀 정보
let allTeams   = [];
let allPlayers = [];
let auction    = { active: false, player: null, current_bid: 0, current_team: null, timer: 15 };
let currentFilter = 'all';
let dragPlayerId  = null;
let timerInterval = null;
const MAX_TIMER = 15;

// ── 소켓 이벤트 ──────────────────────────────
socket.on('state_update', d => {
  allTeams   = d.teams;
  allPlayers = d.players;
  auction    = d.auction;
  renderLeft();
  renderPlayers();
  if (d.auction.active) restoreAuction(d.auction);
  updateMyBudget();
});

socket.on('auction_started', d => {
  auction = d;
  showAuction(d);
  startTimer(d.timer);
  document.getElementById('live-pill').classList.add('show');
  document.getElementById('h-phase').textContent = '경매 진행 중';
  enableBid(true);
  toast('⚡ 경매 시작!', 'ok');
});

socket.on('bid_placed', d => {
  auction = d;
  updateBidBoard(d);
  resetTimer(d.timer);
  appendHistory(d.history[0]);
  toast(`💰 ${d.current_team.nickname || d.current_team.name} — ${d.current_bid}P 입찰!`, 'ok');
  updateMyBudget();
});

socket.on('timer_tick', d => {
  auction.timer = d.timer;
  updateTimerUI(d.timer);
});

socket.on('auction_ended', d => {
  auction = { ...auction, active: false };
  stopTimer();
  document.getElementById('live-pill').classList.remove('show');
  document.getElementById('h-phase').textContent = '대기 중';
  enableBid(false);
  showResult(d);
  setTimeout(() => resetAuctionUI(), 500);
});

socket.on('auction_reset', () => {
  auction = { active: false };
  resetAuctionUI();
  renderPlayers();
  renderLeft();
});

// ── 로그인 ───────────────────────────────────
async function loadTeams() {
  const res  = await fetch('/api/teams/public');
  const data = await res.json();
  const grid = document.getElementById('team-grid');
  if (!data.length) {
    grid.innerHTML = '<div style="color:rgba(255,255,255,0.3);font-size:13px;text-align:center;grid-column:1/-1;padding:20px">등록된 팀이 없습니다.<br>관리자에서 팀을 먼저 추가하세요.</div>';
    return;
  }
  grid.innerHTML = data.map(t => `
    <div class="tg-btn" id="tgb-${t.id}" style="--tc:${t.color}" onclick="selectTeam(${t.id}, this)">
      <div class="tg-dot" style="background:${t.color}">${t.name[0]}</div>
      <div class="tg-name">${t.name}</div>
      <div class="tg-mgr">${t.manager}</div>
    </div>`).join('');
}

let selectedTeamId = null;
function selectTeam(id, el) {
  selectedTeamId = id;
  document.querySelectorAll('.tg-btn').forEach(b => b.classList.remove('selected'));
  el.classList.add('selected');
}

async function doLogin() {
  const err = document.getElementById('team-error');
  err.classList.remove('show');
  if (!selectedTeamId) { err.textContent = '팀을 선택하세요'; err.classList.add('show'); return; }
  const pw = document.getElementById('team-pw').value;
  if (!pw) { err.textContent = '비밀번호를 입력하세요'; err.classList.add('show'); return; }

  const res  = await fetch('/api/team/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ team_id: selectedTeamId, password: pw })
  });
  const data = await res.json();
  if (data.error) { err.textContent = data.error; err.classList.add('show'); return; }

  myTeam = data.team;
  // 이미 닉네임 설정돼있으면 바로 입장
  if (myTeam.nickname && myTeam.avatar) {
    enterAuction();
  } else {
    document.getElementById('profile-nickname').value = myTeam.nickname || myTeam.manager;
    document.getElementById('step-team').classList.remove('active');
    document.getElementById('step-profile').classList.add('active');
  }
}

function handleAvatar(input) {
  const file = input.files[0]; if (!file) return;
  const reader = new FileReader();
  reader.onload = e => {
    const prev = document.getElementById('avatar-preview');
    prev.innerHTML = `<img src="${e.target.result}">`;
    prev._data = e.target.result;
  };
  reader.readAsDataURL(file);
}

async function saveProfile() {
  const nickname = document.getElementById('profile-nickname').value.trim();
  const prev = document.getElementById('avatar-preview');
  const avatar = prev._data || null;
  if (!nickname) { toast('닉네임을 입력하세요', 'err'); return; }

  const res  = await fetch('/api/team/profile', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ team_id: myTeam.id, nickname, avatar })
  });
  const data = await res.json();
  if (data.error) { toast(data.error, 'err'); return; }
  myTeam = data.team;
  enterAuction();
}

async function skipProfile() {
  await fetch('/api/team/profile', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ team_id: myTeam.id, nickname: myTeam.manager, avatar: null })
  });
  enterAuction();
}

function enterAuction() {
  document.getElementById('login-overlay').classList.add('hide');
  updateHeader();
  updateMyBudget();
  toast(`✅ ${myTeam.nickname || myTeam.name} 팀으로 입장했습니다!`, 'ok');
}

async function doLogout() {
  await fetch('/api/team/logout', { method: 'POST' });
  myTeam = null;
  document.getElementById('login-overlay').classList.remove('hide');
  document.getElementById('step-team').classList.add('active');
  document.getElementById('step-profile').classList.remove('active');
  document.getElementById('team-pw').value = '';
  selectedTeamId = null;
  document.querySelectorAll('.tg-btn').forEach(b => b.classList.remove('selected'));
}

// ── 헤더 업데이트 ────────────────────────────
function updateHeader() {
  if (!myTeam) return;
  const av = document.getElementById('h-my-avatar');
  if (myTeam.avatar) {
    av.innerHTML = `<img src="${myTeam.avatar}">`;
  } else {
    av.textContent = (myTeam.nickname || myTeam.name)[0];
  }
  document.getElementById('h-my-name').textContent = myTeam.nickname || myTeam.name;
}

function updateMyBudget() {
  if (!myTeam) return;
  const t = allTeams.find(x => x.id === myTeam.id);
  if (!t) return;
  myTeam.remaining = t.remaining;
  const el = document.getElementById('h-budget');
  el.textContent = t.remaining;
  el.className = 'h-budget-val' + (t.remaining < 100 ? ' critical' : t.remaining < 300 ? ' low' : '');
  document.getElementById('my-budget-val').textContent = `${t.remaining} P`;
}

// ── 왼쪽 팀 패널 ─────────────────────────────
function renderLeft() {
  const panel = document.getElementById('left-panel');
  if (!allTeams.length) {
    panel.innerHTML = '<div style="color:var(--muted);font-size:13px;text-align:center;padding:20px">팀 없음</div>';
    return;
  }
  panel.innerHTML = allTeams.map(t => {
    const rem = t.remaining;
    const pct = rem / t.budget;
    const budgetClass = pct < 0.15 ? 'critical' : pct < 0.35 ? 'low' : '';
    const isMe = myTeam && t.id === myTeam.id;
    const initials = (t.nickname || t.name)[0];
    const avatarHtml = t.avatar
      ? `<img src="${t.avatar}">`
      : `<span>${initials}</span>`;
    const readyDot = t.ready ? 'on' : '';

    // 슬롯 4칸
    const slots = [1,2,3,4].map(sl => {
      const p = t.players.find(x => x.slot === sl);
      if (p) {
        return `<div class="slot filled">
          <div class="slot-num">${sl}</div>
          <div class="slot-player-name">${p.name}</div>
          <div class="slot-player-role">${ROLE_ICON[p.role]} ${ROLE_LABEL[p.role]}</div>
          <div class="slot-player-pts">${p.points}P</div>
        </div>`;
      }
      return `<div class="slot" data-team="${t.id}" data-slot="${sl}"
        ondragover="onSlotDragOver(event,this)"
        ondragleave="onSlotDragLeave(event,this)"
        ondrop="onSlotDrop(event,${t.id},${sl})">
        <div class="slot-num">${sl}</div>
        <span>빈 슬롯</span>
      </div>`;
    }).join('');

    return `<div class="team-block" style="border-color:${isMe ? t.color : 'var(--border)'}">
      <div class="team-block-header">
        <div class="tb-ready-dot ${readyDot}"></div>
        <div class="tb-avatar" style="background:${t.color}">${avatarHtml}</div>
        <div class="tb-info">
          <div class="tb-nickname">${t.nickname || t.name}</div>
          <div class="tb-role">${t.name} · 팀장</div>
        </div>
        <div class="tb-budget ${budgetClass}">${rem}P</div>
      </div>
      <div class="team-slots">${slots}</div>
    </div>`;
  }).join('');
}

// ── 오른쪽 선수 목록 ─────────────────────────
function renderPlayers() {
  const list = document.getElementById('player-list');
  const remaining = allPlayers.filter(p => !p.is_auctioned);
  const total     = allPlayers.length;
  document.getElementById('rp-count').textContent = `대기 ${remaining.length}/${total}`;

  let filtered = currentFilter === 'all'
    ? allPlayers
    : allPlayers.filter(p => p.tier === currentFilter);

  if (!filtered.length) {
    list.innerHTML = '<div class="h-empty">선수가 없습니다</div>';
    return;
  }

  // 티어별 그룹
  const grouped = {};
  filtered.forEach(p => {
    if (!grouped[p.tier]) grouped[p.tier] = [];
    grouped[p.tier].push(p);
  });

  let html = '';
  const tierOrder = ['top500','grandmaster','master','diamond','platinum','gold','silver','bronze','flex'];
  tierOrder.forEach(tier => {
    if (!grouped[tier]) return;
    if (currentFilter === 'all') {
      html += `<div class="queue-tier-label">⭐ ${TIER_LABEL[tier] || tier}</div>`;
    }
    grouped[tier].forEach(p => {
      const done = p.is_auctioned;
      const doneHtml = done
        ? `<div class="pc-done">✅ ${p.team_name || '유찰'}</div>`
        : '';
      html += `<div class="player-card ${done ? 'auctioned' : 'pending'}"
        draggable="${!done}"
        data-id="${p.id}"
        ondragstart="onDragStart(event,${p.id})"
        ondragend="onDragEnd(event)">
        <div class="pc-role">${ROLE_ICON[p.role]}</div>
        <div class="pc-info">
          <div class="pc-name">${p.name}</div>
          <div class="pc-tag">${p.battletag || '-'}</div>
        </div>
        <div class="pc-tier">${TIER_LABEL[p.tier] || p.tier}</div>
        ${doneHtml}
      </div>`;
    });
  });

  list.innerHTML = html;
}

function filterTier(tier, el) {
  currentFilter = tier;
  document.querySelectorAll('.tier-tab').forEach(t => t.classList.remove('active'));
  el.classList.add('active');
  renderPlayers();
}

// ── 드래그 & 드롭 ────────────────────────────
function onDragStart(e, pid) {
  dragPlayerId = pid;
  setTimeout(() => e.target.classList.add('dragging'), 0);
  e.dataTransfer.effectAllowed = 'move';
}
function onDragEnd(e) {
  e.target.classList.remove('dragging');
  dragPlayerId = null;
}
function onDragOver(e) {
  e.preventDefault();
  if (!auction.active) document.getElementById('drop-zone').classList.add('drag-over');
}
function onDragLeave(e) {
  document.getElementById('drop-zone').classList.remove('drag-over');
}
async function onDrop(e) {
  e.preventDefault();
  document.getElementById('drop-zone').classList.remove('drag-over');
  if (auction.active) { toast('이미 경매가 진행 중입니다', 'err'); return; }
  if (!dragPlayerId) return;
  if (!myTeam) { toast('로그인이 필요합니다', 'err'); return; }

  // 관리자 권한 없어도 드래그 가능하게 (관리자가 시작 처리)
  const res  = await fetch('/api/auction/start', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ player_id: dragPlayerId, starting_bid: 50 })
  });
  const data = await res.json();
  if (data.error) toast(data.error, 'err');
}

// 팀 슬롯 드래그
function onSlotDragOver(e, el) {
  e.preventDefault(); e.stopPropagation();
  el.classList.add('drag-over');
}
function onSlotDragLeave(e, el) {
  el.classList.remove('drag-over');
}
async function onSlotDrop(e, teamId, slot) {
  e.preventDefault(); e.stopPropagation();
  document.querySelectorAll('.slot').forEach(s => s.classList.remove('drag-over'));
  // (낙찰 후 자동배정이 기본, 직접 배정은 추가 기능)
}

// ── 경매 UI ──────────────────────────────────
function showAuction(d) {
  const p = d.player;
  document.getElementById('dz-empty').style.display = 'none';
  const card = document.getElementById('auction-player-card');
  card.classList.add('show');
  document.getElementById('drop-zone').classList.add('has-player');

  document.getElementById('ap-avatar').textContent = ROLE_ICON[p.role] || '🎮';
  document.getElementById('ap-name').textContent = p.name;
  document.getElementById('ap-tag').textContent  = p.battletag || '';
  document.getElementById('ap-badges').innerHTML = `
    <span class="badge badge-${p.role}">${ROLE_ICON[p.role]} ${ROLE_LABEL[p.role]}</span>
    <span class="badge badge-tier">⭐ ${TIER_LABEL[p.tier] || p.tier}</span>`;

  updateBidBoard(d);
  document.getElementById('bid-history').innerHTML = '<div class="h-empty">첫 입찰을 기다리는 중...</div>';
}

function restoreAuction(d) {
  if (!d.active || !d.player) return;
  showAuction(d);
  enableBid(true);
  document.getElementById('live-pill').classList.add('show');
  document.getElementById('h-phase').textContent = '경매 진행 중';
  startTimer(d.timer);
  if (d.history && d.history.length) {
    document.getElementById('bid-history').innerHTML = '';
    d.history.forEach(h => appendHistory(h));
  }
}

function resetAuctionUI() {
  document.getElementById('dz-empty').style.display = '';
  document.getElementById('auction-player-card').classList.remove('show');
  document.getElementById('drop-zone').classList.remove('has-player');
  document.getElementById('bb-amount').textContent = '— P';
  document.getElementById('bb-team').textContent   = '—';
  document.getElementById('bid-input').value = '';
  updateTimerUI(MAX_TIMER);
}

function updateBidBoard(d) {
  const el = document.getElementById('bb-amount');
  el.textContent = `${d.current_bid} P`;
  el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop');
  document.getElementById('bb-team').textContent = d.current_team
    ? (d.current_team.nickname || d.current_team.name)
    : '—';
  // 추천 입찰가 세팅
  document.getElementById('bid-input').placeholder = d.current_bid + 10;
}

function enableBid(on) {
  ['bid-input','bid-submit','qb1','qb2','qb3','qb4'].forEach(id => {
    document.getElementById(id).disabled = !on;
  });
}

// ── 입찰 ─────────────────────────────────────
async function submitBid() {
  if (!myTeam) { toast('로그인이 필요합니다', 'err'); return; }
  const amount = parseInt(document.getElementById('bid-input').value);
  if (!amount || amount <= 0) { toast('포인트를 입력하세요', 'err'); return; }

  const res  = await fetch('/api/auction/bid', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ team_id: myTeam.id, amount })
  });
  const data = await res.json();
  if (data.error) { toast(data.error, 'err'); return; }
  document.getElementById('bid-input').value = '';
}

function quickBid(add) {
  const cur  = auction.current_bid || 0;
  const next = cur + add;
  document.getElementById('bid-input').value = next;
}

// ── 타이머 ───────────────────────────────────
function startTimer(t) {
  stopTimer();
  auction.timer = t;
  updateTimerUI(t);
  timerInterval = setInterval(() => {
    auction.timer = Math.max(0, auction.timer - 1);
    updateTimerUI(auction.timer);
    fetch('/api/auction/timer', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({ timer: auction.timer })
    });
    if (auction.timer <= 0) stopTimer();
  }, 1000);
}
function resetTimer(t) { startTimer(t); }
function stopTimer()   { if (timerInterval) { clearInterval(timerInterval); timerInterval = null; } }

function updateTimerUI(t) {
  const arc = document.getElementById('tr-arc');
  const num = document.getElementById('timer-num');
  const c   = 2 * Math.PI * 30;   // r=30
  arc.style.strokeDasharray  = c;
  arc.style.strokeDashoffset = c * (1 - t / MAX_TIMER);
  arc.className = 'tr-arc' + (t <= 3 ? ' urgent' : t <= 7 ? ' warn' : '');
  num.textContent  = t;
  num.className    = 'timer-num' + (t <= 3 ? ' urgent' : t <= 7 ? ' warn' : '');
}

// ── 기록 ─────────────────────────────────────
function appendHistory(h) {
  if (!h) return;
  const box = document.getElementById('bid-history');
  const empty = box.querySelector('.h-empty');
  if (empty) empty.remove();
  const el = document.createElement('div');
  el.className = 'h-item';
  el.innerHTML = `
    <div class="h-dot" style="background:${h.color}"></div>
    <div class="h-name">${h.team}</div>
    <div class="h-pts">${h.amount}P</div>
    <div class="h-time">${h.time}</div>`;
  box.insertBefore(el, box.firstChild);
}

// ── 결과 ─────────────────────────────────────
function showResult(d) {
  const sold = d.sold && d.current_team;
  document.getElementById('rc-emoji').textContent = sold ? '🎉' : '😔';
  const title = document.getElementById('rc-title');
  title.textContent = sold ? '낙찰!' : '유찰';
  title.className   = 'rc-title ' + (sold ? 'sold' : 'passed');
  document.getElementById('rc-sub').innerHTML = sold
    ? `<strong>${d.player.name}</strong><br>→ <strong>${d.current_team.nickname || d.current_team.name}</strong><br><span class="rc-price">${d.current_bid}P</span>`
    : `<strong>${d.player?.name}</strong> 유찰`;
  document.getElementById('result-overlay').classList.add('show');
  setTimeout(() => document.getElementById('result-overlay').classList.remove('show'), 5000);
}

// ── 토스트 ───────────────────────────────────
function toast(msg, type='ok') {
  const c  = document.getElementById('toast');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

// ── 초기화 ───────────────────────────────────
loadTeams();