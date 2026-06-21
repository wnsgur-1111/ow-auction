// ══════════════════════════════════════════════
//  OW Auction — Admin JS
// ══════════════════════════════════════════════

const socket = io();

const ROLE_ICON  = { tank:'🛡️', dps:'⚔️', support:'💚', flex:'🌀' };
const TIER_LABEL = {
  top500:'TOP500', grandmaster:'그랜드마스터', master:'마스터',
  diamond:'다이아', platinum:'플래티넘', gold:'골드',
  silver:'실버', bronze:'브론즈'
};
const COLORS = [
  '#EF4444','#F97316','#EAB308','#22C55E','#14B8A6',
  '#3B82F6','#6366F1','#A855F7','#EC4899','#1A2B4A'
];

let players = [], teams = [], auctionState = { active: false };
let selectedPlayerId = null;
let isAdmin = false;

// ── 소켓 ─────────────────────────────────────
socket.on('state_update', d => {
  players = d.players; teams = d.teams;
  renderPlayers(); renderTeams(); renderQueue();
  if (d.auction.active) updateLive(d.auction);
  else hideLive();
});

// ── 관리자 로그인 ─────────────────────────────
async function adminLogin() {
  const pw  = document.getElementById('al-pw').value;
  const err = document.getElementById('al-error');
  const res  = await fetch('/api/admin/login', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ password: pw })
  });
  const data = await res.json();
  if (data.error) { err.textContent = data.error; err.classList.add('show'); return; }
  isAdmin = true;
  document.getElementById('admin-login').classList.add('hide');
  document.getElementById('admin-name-tag').textContent = `· ${data.admin_name} 님`;
  loadAll();
  setDiscordUrl();
}

async function loadAll() {
  const [pr, tr] = await Promise.all([fetch('/api/players'), fetch('/api/teams')]);
  players = await pr.json(); teams = await tr.json();
  renderPlayers(); renderTeams(); renderQueue();
}

// ── 색상 팔레트 ──────────────────────────────
function initColors() {
  const row = document.getElementById('color-row');
  row.innerHTML = COLORS.map((c, i) => `
    <div class="c-swatch ${i===0?'active':''}" style="background:${c}"
      onclick="pickColor('${c}', this)" title="${c}"></div>`).join('');
}
function pickColor(c, el) {
  document.querySelectorAll('.c-swatch').forEach(s => s.classList.remove('active'));
  el.classList.add('active');
  document.getElementById('t-color').value = c;
}

// ── 선수 ─────────────────────────────────────
function renderPlayers() {
  const tbody = document.getElementById('player-tbody');
  document.getElementById('player-count').textContent = players.length + '명';
  if (!players.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="6">등록된 선수가 없습니다</td></tr>';
    return;
  }
  tbody.innerHTML = players.map(p => `
    <tr>
      <td><strong>${p.name}</strong></td>
      <td style="color:var(--muted);font-size:11px">${p.battletag||'-'}</td>
      <td><span class="role-chip role-${p.role}">${ROLE_ICON[p.role]} ${p.role}</span></td>
      <td><span class="tier-chip">${TIER_LABEL[p.tier]||p.tier}</span></td>
      <td>${p.is_auctioned
        ? `<span class="status-sold">✅ ${p.team_name||'유찰'}</span>`
        : '<span class="status-wait">대기</span>'}</td>
      <td><button class="icon-btn" onclick="delPlayer(${p.id})" title="삭제">🗑️</button></td>
    </tr>`).join('');
}

async function addPlayer() {
  const name = document.getElementById('p-name').value.trim();
  if (!name) { toast('이름을 입력하세요', 'err'); return; }
  const res  = await fetch('/api/players', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({
      name, battletag: document.getElementById('p-tag').value.trim(),
      role: document.getElementById('p-role').value,
      tier: document.getElementById('p-tier').value
    })
  });
  const d = await res.json();
  if (d.error) { toast(d.error, 'err'); return; }
  document.getElementById('p-name').value = '';
  document.getElementById('p-tag').value  = '';
  toast('✅ 선수 등록 완료', 'ok');
}

async function delPlayer(id) {
  if (!confirm('이 선수를 삭제하시겠습니까?')) return;
  await fetch(`/api/players/${id}`, { method:'DELETE' });
  toast('삭제되었습니다', 'ok');
}

// ── 팀 ───────────────────────────────────────
function renderTeams() {
  const tbody = document.getElementById('team-tbody');
  document.getElementById('team-count').textContent = teams.length + '팀';
  if (!teams.length) {
    tbody.innerHTML = '<tr class="empty-row"><td colspan="6">등록된 팀이 없습니다</td></tr>';
    return;
  }
  tbody.innerHTML = teams.map(t => `
    <tr>
      <td><span style="color:${t.color}">●</span> <strong>${t.name}</strong></td>
      <td style="color:var(--muted)">${t.manager}</td>
      <td style="font-family:'Rajdhani',sans-serif;color:var(--primary);font-weight:700">${t.budget}P</td>
      <td style="color:var(--muted)">${t.spent}P</td>
      <td style="color:var(--primary)">${t.players.length}/4명</td>
      <td><button class="icon-btn" onclick="delTeam(${t.id})" title="삭제">🗑️</button></td>
    </tr>`).join('');
}

async function addTeam() {
  const name = document.getElementById('t-name').value.trim();
  const mgr  = document.getElementById('t-manager').value.trim();
  const pw   = document.getElementById('t-pw').value;
  if (!name||!mgr||!pw) { toast('팀명, 팀장, 비밀번호를 모두 입력하세요', 'err'); return; }
  const res  = await fetch('/api/teams', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({
      name, manager: mgr, password: pw,
      budget: parseInt(document.getElementById('t-budget').value)||1000,
      color:  document.getElementById('t-color').value
    })
  });
  const d = await res.json();
  if (d.error) { toast(d.error, 'err'); return; }
  document.getElementById('t-name').value = '';
  document.getElementById('t-manager').value = '';
  document.getElementById('t-pw').value = '';
  toast('✅ 팀 등록 완료', 'ok');
}

async function delTeam(id) {
  if (!confirm('이 팀을 삭제하시겠습니까?\n소속 선수들의 배정이 초기화됩니다.')) return;
  await fetch(`/api/teams/${id}`, { method:'DELETE' });
  toast('삭제되었습니다', 'ok');
}

// ── 경매 제어 ─────────────────────────────────
function renderQueue() {
  const q = document.getElementById('player-queue');
  const pending = players.filter(p => !p.is_auctioned);
  if (!pending.length) {
    q.innerHTML = '<div style="color:var(--muted);font-size:13px;text-align:center;padding:16px">대기 중인 선수 없음</div>';
    return;
  }
  q.innerHTML = pending.map(p => `
    <div class="q-item ${selectedPlayerId===p.id?'selected':''}" onclick="selectPlayer(${p.id}, this)">
      <span>${ROLE_ICON[p.role]}</span>
      <span class="q-name">${p.name}</span>
      <span class="q-tier">${TIER_LABEL[p.tier]||p.tier}</span>
    </div>`).join('');
}

function selectPlayer(id, el) {
  if (auctionState.active) return;
  selectedPlayerId = id;
  document.querySelectorAll('.q-item').forEach(i => i.classList.remove('selected'));
  el.classList.add('selected');
}

async function startAuction() {
  if (!selectedPlayerId) { toast('선수를 선택하세요', 'err'); return; }
  if (auctionState.active) { toast('이미 경매 진행 중', 'err'); return; }
  const startBid = parseInt(document.getElementById('start-bid').value)||50;
  const res  = await fetch('/api/auction/start', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ player_id: selectedPlayerId, starting_bid: startBid })
  });
  const d = await res.json();
  if (d.error) toast(d.error, 'err');
  else { auctionState.active = true; disableStart(); toast('⚡ 경매 시작!', 'ok'); }
}

async function endAuction(sold) {
  const res  = await fetch('/api/auction/end', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body: JSON.stringify({ sold })
  });
  const d = await res.json();
  if (d.error) toast(d.error, 'err');
  else { auctionState.active = false; selectedPlayerId = null; enableStart(); toast(sold?'🔨 낙찰 완료':'유찰 처리','ok'); }
}

async function resetAll() {
  if (!confirm('모든 경매 결과를 초기화하시겠습니까?\n팀 배정과 포인트가 전부 리셋됩니다.')) return;
  await fetch('/api/auction/reset', { method:'POST' });
  auctionState.active = false; selectedPlayerId = null;
  enableStart(); toast('초기화 완료', 'ok');
}

function updateLive(d) {
  auctionState = { ...d };
  document.getElementById('live-ind').classList.add('show');
  document.getElementById('li-player').textContent = d.player?.name || '-';
  document.getElementById('li-bid').textContent    = `${d.current_bid}P`;
  document.getElementById('li-team').textContent   = d.current_team
    ? `최고 입찰: ${d.current_team.nickname || d.current_team.name}`
    : '입찰 없음';
  disableStart();
}
function hideLive() {
  document.getElementById('live-ind').classList.remove('show');
  enableStart();
}
function disableStart() {
  const btn = document.getElementById('start-btn');
  btn.disabled = true; btn.textContent = '경매 진행 중...';
}
function enableStart() {
  const btn = document.getElementById('start-btn');
  btn.disabled = false; btn.textContent = '▶ 경매 시작';
  renderQueue();
}

// ── 디스코드 ─────────────────────────────────
function setDiscordUrl() {
  const url = `${window.location.origin}/api/discord/register`;
  document.getElementById('dc-url').value = url;
}
function copyDiscordUrl() {
  const url = document.getElementById('dc-url').value;
  navigator.clipboard.writeText(url).then(() => toast('✅ URL 복사됨', 'ok'));
}

// ── 토스트 ───────────────────────────────────
function toast(msg, type='ok') {
  const c  = document.getElementById('toast');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = msg;
  c.appendChild(el);
  setTimeout(() => el.remove(), 3000);
}

// ── 초기화 ───────────────────────────────────
initColors();