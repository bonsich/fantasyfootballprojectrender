const app = document.querySelector('#app');
const toastNode = document.querySelector('#toast');

const navItems = [
  ['lobby', '❖', 'Create / Join'],
  ['dashboard', '⌂', 'Home'],
  ['draft', '♟', 'Draft Room'],
  ['roster', '▤', 'My Roster'],
  ['players', '▥', 'Players & Stats'],
  ['standings', '♜', 'Standings'],
  ['settings', '☷', 'League Settings'],
];

const fallbackDraftPlayers = [
  { id: '1', name: 'Josh Allen', team: 'BUF', pos: 'QB', adp: '24.2', bye: 12, rank: 'QB1', proj: 356.4 },
  { id: '2', name: 'Bijan Robinson', team: 'ATL', pos: 'RB', adp: '11.4', bye: 12, rank: 'RB2', proj: 246.2 },
  { id: '3', name: 'Ja’Marr Chase', team: 'CIN', pos: 'WR', adp: '8.5', bye: 12, rank: 'WR1', proj: 254.0 },
  { id: '4', name: 'Trey McBride', team: 'ARI', pos: 'TE', adp: '42.7', bye: 11, rank: 'TE2', proj: 176.4 },
  { id: '5', name: 'Brandon Aubrey', team: 'DAL', pos: 'K', adp: '118.5', bye: 7, rank: 'K1', proj: 148.4 },
];

const state = {
  view: 'login',
  authMode: 'signup',
  sessionToken: null,
  currentUser: null,
  availableLeagues: [],
  leagueId: null,
  joinCode: '',
  leagueName: 'Custom Fantasy League',
  commissionerUserId: null,
  canEditRules: true,
  formatMode: 'Head-to-Head',
  maxTeams: 2,
  maxSupportedTeams: 8,
  maxPlayersPerTeam: 14,
  tournamentWeeks: 3,
  maxSupportedWeeks: 10,
  started: false,
  draftComplete: false,
  currentWeek: 0,
  availableWeeks: [0, 1, 2, 3],
  pickNumber: 1,
  currentTurnTeamId: null,
  remainingSeconds: 120,
  draftedIds: [],
  draftHistory: [],
  slotCounts: [1, 2, 2, 1, 1, 1, 6],
  teams: [],
  draftFilter: 'All',
  draftQuery: '',
  draftPlayers: [...fallbackDraftPlayers],
  playersLoadedFromApi: false,
  draftQueue: [],
  pendingFreeAgentId: null,
  watched: false,
  scoringMode: 'Half-PPR',
  standingsMode: 'H2H Record',
  globalSearch: '',
  selectedPlayerId: null,
  selectedPlayerDetail: null,
  selectedBenchIndex: null,
  lastWeekStepDirection: null,
  draftCompleteBannerShown: false,
};

let toastTimer;
let pollTimer;
let countdownTimer;

function html(value) {
  return String(value ?? '').replace(/[&<>"']/g, (c) => {
    if (c === '&') {
      return '&amp;';
    }
    if (c === '<') {
      return '&lt;';
    }
    if (c === '>') {
      return '&gt;';
    }
    if (c === '"') {
      return '&quot;';
    }
    return '&#39;';
  });
}

function badge(pos) {
  return `<span class="pill pos-${html(pos)}">${html(pos)}</span>`;
}

function makeInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return '??';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function normalizePos(pos) {
  const upper = String(pos || 'FLEX').trim().toUpperCase();
  if (upper === 'FB') {
    return 'RB';
  }
  return upper || 'FLEX';
}

function getActiveTeam() {
  if (!state.teams.length || !state.currentUser) {
    return null;
  }
  return state.teams.find((t) => String(t.ownerId) === String(state.currentUser.id)) || null;
}

function getTurnTeam() {
  if (!state.teams.length || !state.currentTurnTeamId) {
    return null;
  }
  return state.teams.find((t) => t.id === state.currentTurnTeamId) || null;
}

function getAvailableDraftPlayers() {
  const draftedSet = new Set(state.draftedIds.map((id) => String(id)));
  return state.draftPlayers.filter((player) => !draftedSet.has(String(player.id)));
}

function getDraftFilters() {
  const available = getAvailableDraftPlayers();
  const positions = Array.from(
    new Set(available.map((player) => normalizePos(player.pos)))
  ).filter(Boolean);
  return ['All', ...positions];
}

function getPlayerSuggestions(queryText, limit = 6) {
  const q = String(queryText || '').trim().toLowerCase();
  if (!q) {
    return state.draftPlayers.slice(0, limit);
  }
  return state.draftPlayers
    .filter((p) => {
      const haystack = `${p.name || ''} ${p.team || ''} ${p.pos || ''} ${p.id || ''}`.toLowerCase();
      return haystack.includes(q);
    })
    .slice(0, limit);
}

function notify(message) {
  if (!toastNode) {
    return;
  }
  toastNode.textContent = message;
  toastNode.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastNode.classList.remove('show'), 3600);
}

function setView(view) {
  state.view = view;
  render();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function applyServerState(serverState) {
  if (!serverState || !serverState.league) {
    return;
  }
  const previousLeagueId = state.leagueId;
  const wasComplete = state.draftComplete;

  state.currentUser = serverState.user || null;
  state.availableLeagues = Array.isArray(serverState.availableLeagues)
    ? serverState.availableLeagues
    : [];
  state.leagueId = serverState.league.leagueId || null;
  state.joinCode = serverState.league.joinCode || '';
  state.leagueName = serverState.league.leagueName || 'Custom Fantasy League';
  state.commissionerUserId = serverState.league.commissionerUserId || null;
  state.canEditRules = Boolean(serverState.league.canEditRules);
  state.formatMode = serverState.league.formatMode || 'Head-to-Head';
  state.maxTeams = Number(serverState.league.maxTeams || 2);
  state.maxSupportedTeams = Number(serverState.league.maxSupportedTeams || 8);
  state.maxPlayersPerTeam = Number(serverState.league.maxPlayersPerTeam || 14);
  state.tournamentWeeks = Number(serverState.league.tournamentWeeks || 3);
  state.maxSupportedWeeks = Number(serverState.league.maxSupportedWeeks || 10);
  state.started = Boolean(serverState.league.started);
  state.draftComplete = Boolean(serverState.league.draftComplete);
  state.currentWeek = Number(serverState.league.currentWeek ?? 0);
  state.availableWeeks = serverState.league.availableWeeks || [0];
  state.pickNumber = Number(serverState.league.pickNumber || 1);
  state.currentTurnTeamId = serverState.league.currentTurnTeamId || null;
  state.remainingSeconds = Number(serverState.league.remainingSeconds ?? 120);
  state.draftedIds = serverState.league.draftedIds || [];
  state.draftHistory = serverState.league.draftHistory || [];
  if (Array.isArray(serverState.league.slotCounts) && serverState.league.slotCounts.length === 7) {
    state.slotCounts = [...serverState.league.slotCounts];
  }
  state.teams = Array.isArray(serverState.league.teams) ? serverState.league.teams : [];

  if (previousLeagueId !== state.leagueId) {
    state.selectedBenchIndex = null;
    state.pendingFreeAgentId = null;
    state.draftCompleteBannerShown = false;
  }

  if (state.draftComplete && !wasComplete && !state.draftCompleteBannerShown) {
    state.draftCompleteBannerShown = true;
    notify('Everyone drafted all their players! You can return to Draft Room to swap free agents or advance weeks.');
  }
}

function authHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (state.sessionToken) {
    headers['x-session-token'] = state.sessionToken;
  }
  return headers;
}

function formatClock(totalSeconds) {
  const safe = Math.max(0, Number(totalSeconds) || 0);
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function renderSearchSuggestionsHtml() {
  const suggestions = state.globalSearch.trim() ? getPlayerSuggestions(state.globalSearch, 5) : [];
  if (!suggestions.length) {
    return '';
  }
  return `<div style="position:absolute;top:110%;left:0;right:0;z-index:40;background:var(--surface,#171a21);border:1px solid var(--border,#2a2f3a);border-radius:10px;padding:6px;display:flex;flex-direction:column;gap:4px;box-shadow:0 12px 28px rgba(0,0,0,0.45)">${suggestions
    .map(
      (p) =>
        `<button type="button" class="btn" style="justify-content:space-between;width:100%;text-align:left" data-action="select-player-profile" data-player-id="${html(p.id)}"><span><strong>${html(p.name)}</strong> · ${html(p.team)}</span><span class="pill">${html(normalizePos(p.pos))}</span></button>`
    )
    .join('')}</div>`;
}

function updateGlobalSearchSuggestions() {
  const container = document.querySelector('#global-search-suggestions');
  if (container) {
    container.innerHTML = renderSearchSuggestionsHtml();
  }
}

function sidebar() {
  const myTeam = getActiveTeam();
  const teamLabel = myTeam ? myTeam.name : 'No Team Joined';
  const userName = state.currentUser ? state.currentUser.name : 'Guest';
  const userInit = state.currentUser ? state.currentUser.initials : 'GU';

  return `<aside class="sidebar">
    <div class="brand"><span class="brand-mark">ϟ</span><div class="brand-copy"><div class="brand-name">CACHE MONEY</div><div class="brand-sub">Fantasy Football</div></div></div>
    <div class="league-switcher"><div class="eyebrow">Active League · ${html(state.joinCode)}</div><div class="league-name">${html(state.leagueName)}</div><div class="league-meta">${html(state.formatMode)} · ${state.teams.length}/${state.maxTeams} Teams · ${state.maxPlayersPerTeam}/Team</div></div>
    <div class="nav-label">Menu</div>
    <nav class="side-nav" aria-label="Main navigation">${navItems
      .map(([id, icon, label]) => {
        const displayLabel = id === 'draft' && state.draftComplete ? 'Draft / Free Agents' : label;
        return `<button class="nav-item ${state.view === id ? 'active' : ''}" data-view="${id}" aria-current="${state.view === id ? 'page' : 'false'}"><span class="nav-icon" aria-hidden="true">${icon}</span><span class="nav-copy">${displayLabel}</span></button>`;
      })
      .join('')}</nav>
    <div class="waiver-card"><div class="eyebrow">Active Week</div><div class="waiver-clock">Week ${state.currentWeek} of ${state.tournamentWeeks}</div><div class="waiver-note">${state.draftComplete ? 'Free Agency Open' : `${state.draftedIds.length} picks`}</div></div>
    <div class="profile"><div class="avatar">${html(userInit)}</div><div class="profile-copy"><div class="profile-name">${html(userName)}</div><div class="profile-team">${html(teamLabel)}</div></div><button class="signout" data-action="signout" aria-label="Sign out">↪</button></div>
  </aside>`;
}

function topbar() {
  const minWeek = 0;
  const maxWeek = state.tournamentWeeks;
  const myTeam = getActiveTeam();

  return `<header class="topbar">
    <div style="position:relative;flex:1;max-width:420px">
      <label class="search-wrap" style="max-width:100%"><span class="search-icon" aria-hidden="true">⌕</span><input id="global-search" class="search-input" type="search" placeholder="Search players, teams..." aria-label="Search players and teams" value="${state.globalSearch ? html(state.globalSearch) : ''}"></label>
      <div id="global-search-suggestions">${renderSearchSuggestionsHtml()}</div>
    </div>
    <div style="display:flex;align-items:center;gap:6px">
      <button class="btn" data-action="step-week" data-delta="-1" ${state.currentWeek <= minWeek ? 'disabled' : ''} aria-label="Previous week">◀</button>
      <span class="pill" id="week-indicator" style="padding:6px 10px;font-weight:700">Week ${state.currentWeek} / ${maxWeek}</span>
      <button class="btn" data-action="step-week" data-delta="1" ${state.currentWeek >= maxWeek ? 'disabled' : ''} aria-label="Next week">▶</button>
    </div>
    <span class="pill" style="padding:6px 10px">${html(state.currentUser ? `${state.currentUser.name} · ${myTeam ? myTeam.name : 'No Team'}` : 'Signed Out')}</span>
    <button class="icon-button" data-action="notifications" aria-label="Notifications">♧<span class="notification-dot"></span></button>
    <div class="avatar top-avatar">${html(state.currentUser ? state.currentUser.initials : '??')}</div>
  </header>`;
}

function shell(content) {
  const completeBanner =
    state.draftComplete && state.currentWeek < 1
      ? `<div class="panel" style="margin:14px 24px 0;padding:12px 16px;border-color:#22c55e;background:rgba(34,197,94,0.12);display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap"><div><strong>Everyone drafted!</strong> All teams filled their ${state.maxPlayersPerTeam} roster spots. Draft timer stopped — swap free agents in <strong>Draft / Free Agents</strong> or use <strong>▶</strong> in the top bar to step from Week ${state.currentWeek} into Week 1–${state.tournamentWeeks}.</div><div style="display:flex;gap:8px"><button class="btn" data-view="draft">Free Agents</button><button class="btn btn-primary" data-action="step-week" data-delta="1" ${state.currentWeek >= state.tournamentWeeks ? 'disabled' : ''}>Advance Week →</button></div></div>`
      : '';
  return `<div class="app-shell">${sidebar()}<div class="workspace">${topbar()}${completeBanner}${content}</div></div>`;
}

function heading(title, subtitle = '') {
  return `<div class="page-heading"><h1>${title}</h1>${subtitle ? `<div class="page-subtitle">${subtitle}</div>` : ''}</div>`;
}

function metric(label, value, note, noteClass = '') {
  return `<article class="panel metric-card"><div class="eyebrow">${label}</div><div class="metric-value">${value}</div><div class="metric-note ${noteClass}">${note}</div></article>`;
}

function playerRow(player, options = {}) {
  const action = options.action || 'noop';
  const actionText = options.actionText || '↔';
  return `<div class="player-row ${options.highlight ? 'highlight' : ''}">${badge(player.pos)}<div><div class="player-name">${html(player.name)}</div><div class="player-detail">${html(player.detail || `${player.team} · ${player.pos}`)}</div></div><div class="player-opponent">${html(player.matchup || '')}</div><div class="player-points">${html(player.points || '')}</div><button class="row-action" data-action="${action}" ${options.playerId ? `data-player-id="${html(player.id)}"` : ''} ${options.index != null ? `data-index="${options.index}"` : ''} aria-label="${options.actionLabel || 'Swap player'}">${actionText}</button></div>`;
}

const rosterSlots = [
  ['QB', 'Quarterback'],
  ['RB', 'Running back'],
  ['WR', 'Wide receiver'],
  ['TE', 'Tight end'],
  ['FLEX', 'RB / WR / TE'],
  ['K', 'Kicker'],
  ['BN', 'Bench'],
];

function lobby() {
  const myTeam = getActiveTeam();
  const canEdit = state.canEditRules && !state.started;

  const teamCards = state.teams.length
    ? state.teams
        .map((t, idx) => {
          const count = t.slots.filter((s) => s.player).length + t.bench.length;
          return `<div class="pick-list-item">
          <div>
            <div class="player-name">#${idx + 1} ${html(t.name)}</div>
            <div class="player-detail">Manager: ${html(t.ownerName)} · ${count} / ${state.maxPlayersPerTeam} drafted</div>
          </div>
          <span class="pill">${t.id === state.currentTurnTeamId ? 'NEXT PICK' : 'JOINED'}</span>
        </div>`;
        })
        .join('')
    : '<div class="empty-state">No teams have joined yet. Enter a team name and click Join League.</div>';

  const leagueListHtml = state.availableLeagues.length
    ? state.availableLeagues
        .map(
          (lg) => `<div class="pick-list-item">
          <div>
            <div class="player-name">${html(lg.leagueName)} <span class="pill">${html(lg.joinCode)}</span></div>
            <div class="player-detail">${html(lg.formatMode)} · ${lg.teamCount}/${lg.maxTeams} Teams · ${lg.started ? 'In Progress' : 'Open Lobby'}${lg.userJoined ? ' · Joined' : ''}</div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end">
            <button class="btn ${lg.isCurrent ? 'btn-primary' : ''}" data-action="switch-league" data-league-id="${html(lg.leagueId)}">${lg.isCurrent ? 'Active' : 'Switch'}</button>
            ${lg.userJoined ? `<button class="btn btn-ghost" data-action="leave-league" data-league-id="${html(lg.leagueId)}">Leave</button>` : ''}
            ${lg.isCreator ? `<button class="btn btn-danger" data-action="delete-league" data-league-id="${html(lg.leagueId)}">Delete</button>` : ''}
          </div>
        </div>`
        )
        .join('')
    : '<div class="empty-state">No leagues created yet.</div>';

  const slotInputs = rosterSlots
    .map(
      ([pos, label], i) => `<div class="slot-row">
    ${badge(pos)}<span>${label}</span>
    <div class="stepper">
      <button data-adjust="slot" data-index="${i}" data-delta="-1" ${canEdit ? '' : 'disabled'} aria-label="Remove ${label}">−</button>
      <output>${state.slotCounts[i]}</output>
      <button data-adjust="slot" data-index="${i}" data-delta="1" ${canEdit ? '' : 'disabled'} aria-label="Add ${label}">+</button>
    </div>
  </div>`
    )
    .join('');

  return shell(`${heading('Create or Join League', `Invite Code: <strong>${html(state.joinCode)}</strong> · ${state.started ? 'League has started — rules are locked' : canEdit ? 'Changes apply immediately for the league creator until the league starts' : 'Only the league creator can edit rules'}`)}
    <section class="panel panel-pad" style="margin-bottom:18px">
      <div class="section-head">
        <h2 class="section-title">Your Leagues & Join By Code</h2>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <span class="pill">Active Code: ${html(state.joinCode)}</span>
          <button class="btn btn-primary" data-action="create-new-league">+ Create New League</button>
        </div>
      </div>
      <div class="select-grid" style="margin-top:12px;align-items:end">
        <label>
          <span class="field-label">League Invite Code</span>
          <input id="lobby-join-code" class="select-control" placeholder="e.g. LG-1234" value="${html(state.joinCode)}">
        </label>
        <div>
          <button class="btn" data-action="switch-league-by-code">Load League By Code</button>
        </div>
      </div>
      <div class="my-picks" style="margin-top:12px">${leagueListHtml}</div>
    </section>
    <section class="settings-layout">
      <article class="panel panel-pad">
        <div class="section-head">
          <h2 class="section-title">League Rules</h2>
          <span class="pill">${state.started ? 'LOCKED' : canEdit ? 'CREATOR EDITABLE' : 'READ-ONLY'}</span>
        </div>
        <div class="form-field" style="margin-top:12px">
          <label class="field-label" for="lobby-league-name">League Name</label>
          <input id="lobby-league-name" class="select-control" data-rule-field="leagueName" value="${html(state.leagueName)}" ${canEdit ? '' : 'disabled'}>
        </div>
        <div class="select-grid">
          <label>
            <span class="field-label">Format</span>
            <select id="lobby-format" class="select-control" data-rule-field="formatMode" ${canEdit ? '' : 'disabled'}>
              <option value="Head-to-Head" ${state.formatMode === 'Head-to-Head' ? 'selected' : ''}>Head-to-Head</option>
              <option value="Tournament" ${state.formatMode === 'Tournament' ? 'selected' : ''}>Tournament</option>
            </select>
          </label>
          <label>
            <span class="field-label">Max Teams (2–${state.maxSupportedTeams})</span>
            <select id="lobby-max-teams" class="select-control" data-rule-field="maxTeams" ${canEdit ? '' : 'disabled'}>
              ${Array.from({ length: state.maxSupportedTeams - 1 }, (_, idx) => idx + 2)
                .map((n) => `<option value="${n}" ${Number(state.maxTeams) === n ? 'selected' : ''}>${n} Teams</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="select-grid" style="margin-top:10px">
          <label>
            <span class="field-label">Max Players Per Team</span>
            <input id="lobby-max-players" class="select-control" data-rule-field="maxPlayersPerTeam" type="number" min="1" max="25" value="${Number(state.maxPlayersPerTeam)}" ${canEdit ? '' : 'disabled'}>
          </label>
          <label>
            <span class="field-label">Tournament / Season Weeks (1–${state.maxSupportedWeeks})</span>
            <select id="lobby-weeks" class="select-control" data-rule-field="tournamentWeeks" ${canEdit ? '' : 'disabled'}>
              ${Array.from({ length: state.maxSupportedWeeks }, (_, idx) => idx + 1)
                .map((w) => `<option value="${w}" ${Number(state.tournamentWeeks) === w ? 'selected' : ''}>${w} ${w === 1 ? 'Week' : 'Weeks'}</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="section-head" style="margin-top:16px">
          <h3 class="section-title">Starting & Bench Slots</h3>
          <span class="muted" style="font-size:11px">Max roster cap: ${state.maxPlayersPerTeam}</span>
        </div>
        <div class="slot-list">${slotInputs}</div>
        <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">
          <button class="btn btn-primary" data-action="start-league" ${state.teams.length >= 2 && !state.started ? '' : 'disabled'}>Start League & Draft</button>
        </div>
      </article>
      <aside class="panel panel-pad">
        <div class="section-head">
          <h2 class="section-title">Join League With Your Team</h2>
          <span class="queue-count">${state.teams.length} / ${state.maxTeams} teams</span>
        </div>
        <div class="form-field" style="margin-top:12px">
          <label class="field-label" for="lobby-team-name">Your Team Name</label>
          <input id="lobby-team-name" class="select-control" placeholder="Enter your team name" value="${html(myTeam ? myTeam.name : '')}" ${state.started ? 'disabled' : ''}>
        </div>
        <div style="margin-bottom:16px">
          <button class="btn btn-primary" data-action="join-league" ${state.started ? 'disabled' : ''}>${myTeam ? 'Update Team Name' : 'Join League'}</button>
        </div>
        <div class="section-head">
          <h3 class="section-title">Joined Teams</h3>
          <span class="queue-count">${state.teams.length} joined</span>
        </div>
        <div class="my-picks">${teamCards}</div>
      </aside>
    </section>`);
}

function dashboard() {
  const myTeam =
    getActiveTeam() ||
    state.teams[0] || {
      name: 'No Team',
      ownerName: '—',
      initials: '—',
      wins: 0,
      losses: 0,
      currentWeekScore: { points: 0 },
      seasonPoints: 0,
    };
  const teamA = state.teams[0] || myTeam;
  const teamB = state.teams[1] || myTeam;
  const starters = (
    myTeam.currentWeekScore && myTeam.currentWeekScore.starters
      ? myTeam.currentWeekScore.starters
      : []
  ).slice(0, 6);
  const starterHtml = starters
    .map((s) =>
      playerRow(
        {
          id: s.id || s.slot,
          pos: s.pos || s.slot,
          name: s.name,
          detail: `${s.team} · Slot ${s.slot}`,
          points: Number(s.points || 0).toFixed(1),
        },
        {
          action: 'select-player-profile',
          playerId: s.id,
          actionText: '↗',
          actionLabel: `View ${s.name}`,
        }
      )
    )
    .join('');

  const ranked = [...state.teams].sort(
    (a, b) =>
      Number(b.wins || 0) - Number(a.wins || 0) ||
      Number(b.seasonPoints || 0) - Number(a.seasonPoints || 0)
  );
  const standingHtml = ranked.length
    ? ranked
        .map(
          (t, i) =>
            `<div class="standing-mini-row"><span class="rank">${i + 1}</span><div><div class="standing-team">${html(t.name)}</div><div class="standing-owner">${html(t.ownerName)}</div></div><div><div class="standing-record">${Number(t.wins || 0)}–${Number(t.losses || 0)}</div><div class="standing-points">${Number(t.seasonPoints || 0).toFixed(1)} pts</div></div></div>`
        )
        .join('')
    : '<div class="empty-state">No teams in league yet.</div>';

  const weekNote =
    state.currentWeek === 0
      ? 'Week 0 (Pre-season / Draft — 0 pts allotted until advancing to Week 1+)'
      : `Week ${state.currentWeek} of ${state.tournamentWeeks}`;

  return shell(`${heading('Home Dashboard', `${html(state.leagueName)} (${html(state.joinCode)}) · ${html(state.formatMode)} · ${weekNote}`)}
    <section class="dash-top">
      <article class="panel matchup">
        <div class="matchup-status"><span class="live-dot"></span><b>WEEK ${state.currentWeek} / ${state.tournamentWeeks}</b><span>${state.currentWeek === 0 ? 'Click ▶ to start Week 1 scoring' : 'Use ◀ / ▶ in top bar to step weeks'}</span><button class="text-link" data-view="roster">View lineup →</button></div>
        <div class="matchup-sides">
          <div class="team-block"><div class="team-logo">${html(teamA.initials || makeInitials(teamA.name))}</div><div class="team-name">${html(teamA.name)}</div><div class="team-record">${html(teamA.ownerName)} · ${Number(teamA.wins || 0)}–${Number(teamA.losses || 0)}</div><div class="hero-score">${Number(teamA.currentWeekScore ? teamA.currentWeekScore.points : 0).toFixed(1)}</div><div class="team-proj">Season ${Number(teamA.seasonPoints || 0).toFixed(1)}</div></div>
          <div class="versus">VS</div>
          <div class="team-block"><div class="team-logo">${html(teamB.initials || makeInitials(teamB.name))}</div><div class="team-name">${html(teamB.name)}</div><div class="team-record">${html(teamB.ownerName)} · ${Number(teamB.wins || 0)}–${Number(teamB.losses || 0)}</div><div class="hero-score">${Number(teamB.currentWeekScore ? teamB.currentWeekScore.points : 0).toFixed(1)}</div><div class="team-proj">Season ${Number(teamB.seasonPoints || 0).toFixed(1)}</div></div>
        </div>
      </article>
      <div class="mini-stat-list">
        <article class="panel stat-card"><div class="stat-label">Season points</div><div class="stat-number">${Number(myTeam.seasonPoints || 0).toFixed(1)}</div><div class="stat-foot">${html(myTeam.name)}</div></article>
        <article class="panel stat-card"><div class="stat-label">Week ${state.currentWeek} points</div><div class="stat-number">${Number(myTeam.currentWeekScore ? myTeam.currentWeekScore.points : 0).toFixed(1)}</div><div class="stat-foot">${state.currentWeek === 0 ? 'Pre-game week 0' : 'From weekly_stats.json'}</div></article>
        <article class="panel stat-card"><div class="stat-label">Draft pick</div><div class="stat-number">#${state.pickNumber}</div><div class="stat-foot">${state.draftComplete ? 'Free Agency Open' : `Turn: ${html(getTurnTeam() ? getTurnTeam().name : '—')}`}</div></article>
      </div>
    </section>
    <section class="dashboard-grid dashboard-panels">
      <article class="panel panel-pad"><div class="section-head"><h2 class="section-title">${html(myTeam.name)} · Week ${state.currentWeek} Starters</h2><button class="text-link" data-view="roster">Edit lineup →</button></div><div class="starter-list">${starterHtml || '<div class="empty-state">No starters drafted yet.</div>'}</div></article>
      <article class="panel panel-pad"><div class="section-head"><h2 class="section-title">League Standings</h2><button class="text-link" data-view="standings">Full table →</button></div><div class="standings-mini">${standingHtml}</div></article>
    </section>`);
}

function filteredDraftPlayers() {
  const q = state.draftQuery.trim().toLowerCase();
  const available = getAvailableDraftPlayers();
  const filtered = available.filter((p) => {
    const pos = normalizePos(p.pos);
    const matchesFilter = state.draftFilter === 'All' || pos === state.draftFilter;
    const matchesQuery = !q || `${p.name} ${p.team} ${pos} ${p.id}`.toLowerCase().includes(q);
    return matchesFilter && matchesQuery;
  });

  const queuedIds = new Set(state.draftQueue.map((id) => String(id)));
  return [...filtered].sort((a, b) => {
    const aQueued = queuedIds.has(String(a.id)) ? 1 : 0;
    const bQueued = queuedIds.has(String(b.id)) ? 1 : 0;
    return bQueued - aQueued;
  });
}

function draftRows() {
  const players = filteredDraftPlayers();
  if (!players.length) {
    return '<div class="empty-state">No available players match that filter or search.</div>';
  }
  const queuedIds = new Set(state.draftQueue.map((id) => String(id)));
  const isFreeAgency = state.started && state.draftComplete;
  return players
    .map((p, i) => {
      const pos = normalizePos(p.pos);
      const initials = makeInitials(p.name);
      const projVal = Number.isFinite(Number(p.proj)) ? Number(p.proj).toFixed(1) : '0.0';
      const isQueued = queuedIds.has(String(p.id));
      const isPendingFA = isFreeAgency && String(state.pendingFreeAgentId) === String(p.id);
      const actionAttr = isFreeAgency
        ? `data-action="select-free-agent" data-player-id="${html(p.id)}" aria-label="Swap in ${html(p.name)}"`
        : `data-action="draft-specific" data-player-id="${html(p.id)}" aria-label="Draft ${html(p.name)}"`;
      const actionLabel = isFreeAgency ? (isPendingFA ? 'Selected' : '⇄') : '✓';

      return `<div class="draft-player ${i === 0 ? 'featured' : ''}" style="${isPendingFA ? 'border-color:#22c55e;background:rgba(34,197,94,0.12)' : ''}">${badge(pos)}<div class="draft-identity"><div class="player-avatar" style="display:inline-grid;margin-right:10px;vertical-align:middle">${html(initials)}</div><span class="player-name">${html(p.name)}</span><div class="player-detail">${html(p.team)} · ${html(pos)} · ID ${html(p.id)}${isQueued ? ' · Queued' : ''}</div></div><span class="draft-adp">ADP ${html(p.adp)} · Bye ${html(p.bye)}</span><span class="draft-rank">${html(p.rank)}</span><span class="draft-projection">${html(projVal)}</span><div style="display:flex;gap:6px"><button class="row-action" data-action="queue-player" data-player-id="${html(p.id)}" aria-label="Queue ${html(p.name)}">${isQueued ? '★' : '＋'}</button><button class="row-action ${isPendingFA ? 'btn-primary' : ''}" ${actionAttr}>${actionLabel}</button></div></div>`;
    })
    .join('');
}

function draft() {
  const queue = state.draftQueue.length;
  const available = getAvailableDraftPlayers();
  const visiblePlayers = filteredDraftPlayers();
  const filters = getDraftFilters();
  const turnTeam = getTurnTeam();
  const myTeam = getActiveTeam();
  const isFreeAgency = state.started && state.draftComplete;
  const isMyTurn = Boolean(
    state.started &&
      !state.draftComplete &&
      turnTeam &&
      myTeam &&
      String(turnTeam.ownerId) === String(state.currentUser && state.currentUser.id)
  );

  const pendingFA =
    isFreeAgency && state.pendingFreeAgentId
      ? state.draftPlayers.find((p) => String(p.id) === String(state.pendingFreeAgentId))
      : null;

  let freeAgentSwapBox = '';
  if (isFreeAgency && myTeam) {
    const starterItems = (myTeam.slots || [])
      .filter((s) => s.player)
      .map((s) => ({ player: s.player, zone: `Starter (${s.slot})`, slotType: s.slot }));
    const benchItems = (myTeam.bench || []).map((p) => ({
      player: p,
      zone: 'Bench',
      slotType: 'BN',
    }));
    const rosterList = [...starterItems, ...benchItems];

    freeAgentSwapBox = `<div class="panel panel-pad" style="margin-bottom:16px;border-color:#3b82f6;background:rgba(59,130,246,0.08)">
      <div class="section-head">
        <h3 class="section-title">${pendingFA ? `Swap in ${html(pendingFA.name)} (${html(normalizePos(pendingFA.pos))})` : 'Free Agent Swaps'}</h3>
        ${pendingFA ? '<button class="btn" data-action="cancel-free-agent">Cancel</button>' : '<span class="pill">POST-DRAFT</span>'}
      </div>
      <div class="player-detail" style="margin-bottom:10px">${pendingFA ? 'Click a player on your roster below to drop in exchange:' : 'Click ⇄ next to any unowned player on the left to swap them onto your roster.'}</div>
      ${
        pendingFA
          ? `<div class="my-picks">${rosterList
              .map((item) => {
                const faPos = normalizePos(pendingFA.pos);
                const canReplace =
                  item.slotType === 'BN' ||
                  item.slotType === faPos ||
                  (item.slotType === 'FLEX' && ['RB', 'WR', 'TE'].includes(faPos));
                return `<div class="pick-list-item">
          ${badge(normalizePos(item.player.pos))}
          <div>
            <div class="player-name">${html(item.player.name)}</div>
            <div class="player-detail">${html(item.zone)} · ${html(item.player.team)}</div>
          </div>
          <button class="btn btn-primary" data-action="confirm-free-agent-swap" data-drop-player-id="${html(item.player.id)}" ${canReplace ? '' : 'disabled title="Position mismatch for starter slot"'}>Drop & Swap</button>
        </div>`;
              })
              .join('')}</div>`
          : ''
      }
    </div>`;
  }

  const historyHtml = state.draftHistory
    .slice(-10)
    .reverse()
    .map(
      (entry) =>
        `<div class="pick-list-item">${badge(normalizePos(entry.pos))}<div><div class="player-name">${html(entry.playerName)}</div><div class="player-detail">${html(entry.teamName)} (${html(entry.ownerName)}) · Pick #${entry.pickNumber} · ${html(entry.placement)}${entry.autoPicked ? ' · Auto' : ''}</div></div><span class="pick-success">✓</span></div>`
    )
    .join('');

  const teamStatusHtml = state.teams
    .map((t) => {
      const count = t.slots.filter((s) => s.player).length + t.bench.length;
      return `<div class="pick-list-item"><div><div class="player-name">${html(t.name)}</div><div class="player-detail">Manager: ${html(t.ownerName)} · ${count} / ${state.maxPlayersPerTeam} rostered</div></div><span class="pill">${state.draftComplete ? 'READY' : t.id === state.currentTurnTeamId ? 'ON CLOCK' : 'WAITING'}</span></div>`;
    })
    .join('');

  const clockDisplay = state.draftComplete ? 'FA OPEN' : formatClock(state.remainingSeconds);
  const turnLabel = state.draftComplete
    ? 'DRAFT COMPLETE · FREE AGENCY OPEN'
    : !state.started
      ? 'LEAGUE NOT STARTED'
      : isMyTurn
        ? 'YOUR TURN TO PICK'
        : `WAITING ON ${html(turnTeam ? `${turnTeam.name} (${turnTeam.ownerName})` : 'NEXT TEAM')}`;

  return shell(`${heading(isFreeAgency ? 'Free Agents & Draft Room' : 'Live Draft', `${available.length} unowned · ${state.draftedIds.length} rostered · ${state.draftComplete ? 'Swap free agents anytime' : `Turn: ${turnTeam ? `${turnTeam.name} (${turnTeam.ownerName})` : '—'}`}`)}
    <section class="draft-banner">
      <div>
        <div class="on-clock"><span class="live-dot"></span> &nbsp;${turnLabel}</div>
        <h2 class="draft-pick-title">${state.draftComplete ? 'Free Agent Wire — Swap Undrafted Players' : `${html(turnTeam ? turnTeam.name : 'Draft')} · Pick #${state.pickNumber}`}</h2>
        <div class="draft-hint">Signed in as ${html(state.currentUser ? `${state.currentUser.name} (${myTeam ? myTeam.name : 'No team joined'})` : 'Guest')}</div>
      </div>
      <div class="timer-block">
        <div class="timer" id="draft-countdown">${clockDisplay}</div>
        <div class="timer-caption">${state.draftComplete ? 'All teams full' : '2:00 auto-pick clock'}</div>
      </div>
      <div class="draft-actions">
        ${
          isFreeAgency
            ? '<button class="btn btn-primary" data-view="roster">View My Roster →</button>'
            : `<button class="btn" data-action="auto-pick" ${isMyTurn ? '' : 'disabled'}>Auto-pick Now</button>
             <button class="btn btn-primary" data-action="draft-player" ${isMyTurn ? '' : 'disabled'}>Draft Top Player</button>`
        }
      </div>
    </section>
    <section class="draft-grid">
      <article class="panel panel-pad">
        <div class="section-head"><h2 class="section-title">${isFreeAgency ? 'Available Free Agents' : 'Available Players'} (${visiblePlayers.length})</h2><span class="queue-count">Queue (${queue})</span></div>
        <div class="section-head" style="margin-bottom:12px">
          <div class="filter-row">${filters.map((f) => `<button class="filter-pill ${state.draftFilter === f ? 'selected' : ''}" data-filter="${html(f)}">${html(f)}</button>`).join('')}</div>
          <input class="inline-search" id="draft-search" type="search" placeholder="⌕  Search players" value="${html(state.draftQuery)}" aria-label="Search available players">
        </div>
        <div class="table-head"><span>Pos</span><span>Player</span><span>ADP · Bye</span><span>Rank</span><span>Pts</span><span></span></div>
        <div id="draft-player-rows">${draftRows()}</div>
      </article>
      <aside class="panel panel-pad">
        ${freeAgentSwapBox}
        <div class="section-head"><h2 class="section-title">League Teams</h2><span class="queue-count">${state.teams.length} / ${state.maxTeams}</span></div>
        <div class="my-picks" style="margin-bottom:16px">${teamStatusHtml || '<div class="empty-state">No teams joined.</div>'}</div>
        <div class="section-head"><h2 class="section-title">Draft History</h2><span class="queue-count">${state.draftHistory.length} picks</span></div>
        <div class="my-picks">${historyHtml || '<div class="empty-state">No picks made yet.</div>'}</div>
      </aside>
    </section>`);
}

function roster() {
  const myTeam =
    getActiveTeam() || {
      name: 'No Team Joined',
      slots: [],
      bench: [],
      seasonPoints: 0,
      currentWeekScore: { points: 0 },
    };
  const wkPts = Number(myTeam.currentWeekScore ? myTeam.currentWeekScore.points : 0).toFixed(1);
  const totalDrafted =
    (myTeam.slots || []).filter((s) => s.player).length + (myTeam.bench || []).length;

  const slotRows = (myTeam.slots || [])
    .map((slotObj, index) => {
      const p = slotObj.player;
      const pts = p
        ? Number(
            myTeam.currentWeekScore &&
              myTeam.currentWeekScore.starters &&
              myTeam.currentWeekScore.starters[index]
              ? myTeam.currentWeekScore.starters[index].points
              : 0
          ).toFixed(1)
        : '0.0';
      return `<div class="lineup-row">
      ${badge(slotObj.slot)}
      <div class="player-avatar">${p ? html(makeInitials(p.name)) : '—'}</div>
      <div>
        <div class="player-name">${p ? html(p.name) : `Empty ${html(slotObj.slot)} Slot`}</div>
        <div class="player-detail">${p ? `${html(p.team)} · ${html(p.pos)}` : 'Draft a player to fill this slot'}</div>
      </div>
      <div class="player-proj">Pts ${p ? Number(p.proj || 0).toFixed(1) : '—'}</div>
      <div class="player-points">${pts} pts</div>
      <button class="row-action" data-action="swap-slot" data-index="${index}" aria-label="Swap slot ${html(slotObj.slot)}">↔</button>
    </div>`;
    })
    .join('');

  const benchHtml = (myTeam.bench || []).length
    ? myTeam.bench
        .map((bp, idx) => {
          const selected = state.selectedBenchIndex === idx;
          return `<div class="bench-row ${selected ? 'ready' : ''}">
          ${badge(normalizePos(bp.pos))}
          <div>
            <div class="player-name">${html(bp.name)}</div>
            <div class="player-detail">${html(bp.team)} · ${html(bp.pos)}${selected ? ' · Selected (click ↔ on matching slot)' : ''}</div>
          </div>
          <div class="bench-score">Pts ${Number(bp.proj || 0).toFixed(1)}</div>
          <button class="btn ${selected ? 'btn-primary' : ''}" data-action="select-bench" data-index="${idx}">${selected ? 'Selected' : 'Select'}</button>
        </div>`;
        })
        .join('')
    : '<div class="empty-state">No bench players yet.</div>';

  return shell(`${heading('My Roster', `${html(myTeam.name)} · Week ${state.currentWeek} of ${state.tournamentWeeks} Lineup`)}
    <section class="metric-grid">
      ${metric(`Week ${state.currentWeek} Points`, wkPts, state.currentWeek === 0 ? 'Week 0 pre-game' : 'From weekly_stats.json')}
      ${metric('Season Points', Number(myTeam.seasonPoints || 0).toFixed(1), `Across weeks 1–${state.tournamentWeeks}`)}
      ${metric('Roster Count', `${totalDrafted} / ${state.maxPlayersPerTeam}`, 'League player cap')}
      ${metric('Bench Players', `${(myTeam.bench || []).length}`, 'Bench roster')}
    </section>
    <section class="roster-layout">
      <article class="panel roster-main">
        <div class="section-head"><h2 class="section-title">Starting Lineup (Week ${state.currentWeek})</h2><button class="btn btn-primary" data-view="draft">${state.draftComplete ? 'Swap Free Agents' : 'Go to Draft Room'}</button></div>
        <div class="roster-group">${slotRows}</div>
      </article>
      <aside class="roster-side">
        <article class="panel panel-pad">
          <div class="section-head"><h2 class="section-title">Bench</h2><span class="queue-count">${(myTeam.bench || []).length}</span></div>
          <div class="roster-group">${benchHtml}</div>
        </article>
      </aside>
    </section>`);
}

function chartBars(weeksData) {
  const entries =
    Array.isArray(weeksData) && weeksData.length
      ? weeksData.slice(0, state.tournamentWeeks)
      : Array.from({ length: state.tournamentWeeks }, (_, idx) => ({
          week: idx + 1,
          fantasyPoints: 0,
        }));

  const max = Math.max(25, ...entries.map((w) => Number(w.fantasyPoints || 0)));
  return entries
    .map((entry, i) => {
      const val = Number(entry.fantasyPoints || 0);
      const isCurrent = Number(entry.week) === Number(state.currentWeek);
      return `<div class="chart-column"><span class="chart-value">${val.toFixed(1)}</span><div class="chart-bar ${isCurrent ? 'current' : ''}" style="height:${val > 0 ? Math.max(6, (val / max) * 78) : 3}%"></div><span class="chart-week">W${entry.week || i + 1}</span></div>`;
    })
    .join('');
}

function buildWeekStatChips(w, pos) {
  const p = normalizePos(pos);
  const cmp = Number(w.completions ?? w.passCompletions ?? 0);
  const att = Number(w.attempts ?? w.passAttempts ?? 0);
  const passYds = Number(w.passingYards ?? w.passYards ?? 0);
  const passTds = Number(w.passingTouchdowns ?? w.passTouchdowns ?? w.passTDs ?? 0);
  const ints = Number(w.interceptions ?? w.ints ?? 0);

  const rushAtt = Number(w.rushingAttempts ?? w.rushAttempts ?? w.rushAtt ?? 0);
  const rushYds = Number(w.rushingYards ?? w.rushYards ?? 0);
  const rushTds = Number(w.rushingTouchdowns ?? w.rushTouchdowns ?? w.rushTDs ?? 0);

  const rec = Number(w.receptions ?? 0);
  const recYds = Number(w.receivingYards ?? w.recYards ?? 0);
  const recTds = Number(w.receivingTouchdowns ?? w.recTouchdowns ?? w.recTDs ?? 0);

  const fgMade = Number(w.fieldGoalsMade ?? w.fgMade ?? 0);
  const fgAtt = Number(w.fieldGoalAttempts ?? w.fieldGoalsAttempted ?? w.fgAttempts ?? 0);
  const xpMade = Number(w.extraPointsMade ?? w.xpMade ?? 0);
  const xpAtt = Number(w.extraPointAttempts ?? w.extraPointsAttempted ?? w.xpAttempts ?? 0);
  const longFg = Number(w.longFieldGoal ?? w.fgLong ?? 0);

  const tds = Number(w.touchdowns ?? passTds + rushTds + recTds);

  let items = [];
  if (p === 'QB') {
    items = [
      `Comp/Att: ${cmp}/${att}`,
      `Pass Yds: ${passYds}`,
      `Pass TDs: ${passTds}`,
      `INTs: ${ints}`,
      `Rush Yds: ${rushYds}`,
    ];
    if (rushTds) {
      items.push(`Rush TDs: ${rushTds}`);
    }
  } else if (p === 'RB') {
    items = [
      `Rush Att: ${rushAtt}`,
      `Rush Yds: ${rushYds}`,
      `Receptions: ${rec}`,
      `Rec Yds: ${recYds}`,
      `TDs: ${tds}`,
    ];
  } else if (p === 'WR' || p === 'TE') {
    items = [
      `Receptions: ${rec}`,
      `Rec Yds: ${recYds}`,
      `Rec TDs: ${recTds}`,
      `Rush Yds: ${rushYds}`,
      `TDs: ${tds}`,
    ];
  } else if (p === 'K') {
    items = [
      `FG Made/Att: ${fgMade}/${fgAtt}`,
      `XP Made/Att: ${xpMade}/${xpAtt}`,
      ...(longFg ? [`Long FG: ${longFg} yds`] : []),
    ];
  } else {
    items = [
      `Receptions: ${rec}`,
      `Rec Yds: ${recYds}`,
      `Rush Att: ${rushAtt}`,
      `Rush Yds: ${rushYds}`,
      `TDs: ${tds}`,
    ];
  }

  return items
    .map(
      (label) =>
        `<span style="display:inline-block;padding:3px 8px;border-radius:6px;background:rgba(255,255,255,0.06);font-size:12px;line-height:1.4;white-space:nowrap">${html(label)}</span>`
    )
    .join('');
}

function playerStats() {
  const fallbackPlayer = state.draftPlayers[0] || { id: '1', name: 'Player', team: 'FA', pos: 'WR' };
  const detail = state.selectedPlayerDetail;
  const activePlayer = detail
    ? { id: detail.id, name: detail.name, team: detail.team || 'FA', pos: normalizePos(detail.pos) }
    : state.draftPlayers.find((p) => String(p.id) === String(state.selectedPlayerId)) || fallbackPlayer;

  const weeksLog = detail && Array.isArray(detail.weeks) ? detail.weeks : [];
  const suggestions = getPlayerSuggestions(
    state.globalSearch || state.draftQuery || activePlayer.name,
    6
  );

  const logRowsHtml = weeksLog.length
    ? weeksLog
        .map((w) => {
          const oppPrefix = w.opponent ? `${w.isHome ? 'vs' : '@'} ${w.opponent}` : '—';
          const metaLine = [
            w.gameId ? `Game ID: ${w.gameId}` : '',
            `Week ${w.week}`,
            w.date ? `Date: ${w.date}` : '',
            oppPrefix,
          ]
            .filter(Boolean)
            .join(' · ');
          const statChips = buildWeekStatChips(w, activePlayer.pos);
          const pts = Number(w.fantasyPoints || 0).toFixed(2);

          return `<div style="display:flex;flex-direction:column;gap:8px;padding:12px;border:1px solid var(--border,#2a2f3a);border-radius:10px;background:rgba(255,255,255,0.02);height:auto;min-height:fit-content">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
            <span style="font-weight:600;font-size:12px;line-height:1.4;color:var(--muted,#9ca3af)">${html(metaLine)}</span>
            <span class="pill" style="font-weight:700;flex-shrink:0">${pts} pts</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center">${statChips}</div>
        </div>`;
        })
        .join('')
    : '<div class="empty-state">Select a player suggestion above to load weekly game log stats.</div>';

  return shell(`${heading('Players & Stats', `${html(activePlayer.name)} · ${html(activePlayer.pos)} · ${html(activePlayer.team)}`)}
    <section class="panel panel-pad" style="margin-bottom:18px">
      <div class="section-head"><h2 class="section-title">Search Players & Suggestions</h2><span class="queue-count">${state.draftPlayers.length} players</span></div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
        ${suggestions
          .map(
            (p) =>
              `<button class="filter-pill ${String(p.id) === String(activePlayer.id) ? 'selected' : ''}" data-action="select-player-profile" data-player-id="${html(p.id)}">${html(p.name)} (${html(normalizePos(p.pos))} · ${html(p.team)})</button>`
          )
          .join('')}
      </div>
    </section>
    <section class="panel player-profile"><div class="player-portrait">${html(makeInitials(activePlayer.name))}</div><div><div class="player-badges">${badge(activePlayer.pos)}<span class="pill">${html(activePlayer.team)}</span><span class="pill">ID ${html(activePlayer.id)}</span></div><h2>${html(activePlayer.name)}</h2></div><div class="player-profile-actions"><button class="btn btn-ghost" data-action="watchlist">${state.watched ? '✓ On Watchlist' : 'Add to Watchlist'}</button></div></section>
    <section class="player-analysis"><article class="panel panel-pad"><div class="section-head"><h2 class="section-title">Weekly Fantasy Points (Weeks 1–${state.tournamentWeeks})</h2><button class="text-link" data-action="scoring-toggle">${state.scoringMode}</button></div><div class="chart">${chartBars(weeksLog)}</div></article><article class="panel panel-pad"><div class="section-head"><h2 class="section-title">Game Log (${html(activePlayer.pos)})</h2></div><div style="display:flex;flex-direction:column;gap:10px;margin-top:10px;max-height:none;overflow:visible">${logRowsHtml}</div></article></section>`);
}

function slotsPanel(canEdit) {
  return `<article class="panel panel-pad"><div class="section-head"><h2 class="section-title">Position Slots</h2><span class="pill">${canEdit ? 'AUTO-SAVED' : 'LOCKED'}</span></div><div class="slot-list">${rosterSlots
    .map(
      ([pos, label], i) =>
        `<div class="slot-row">${badge(pos)}<span>${label}</span><div class="stepper"><button data-adjust="slot" data-index="${i}" data-delta="-1" ${canEdit ? '' : 'disabled'} aria-label="Remove ${label}">−</button><output>${state.slotCounts[i]}</output><button data-adjust="slot" data-index="${i}" data-delta="1" ${canEdit ? '' : 'disabled'} aria-label="Add ${label}">+</button></div></div>`
    )
    .join('')}</div></article>`;
}

function settings() {
  const canEdit = state.canEditRules && !state.started;
  return shell(`${heading('League Settings', canEdit ? 'Creator controls update immediately until the league starts' : 'Locked or restricted to league creator')}
    <section class="settings-layout">
      ${slotsPanel(canEdit)}
      <article class="panel panel-pad">
        <h2 class="section-title">Mode, Teams & Length</h2>
        <div class="form-field" style="margin-top:12px">
          <label class="field-label" for="settings-league-name">League Name</label>
          <input id="settings-league-name" class="select-control" data-rule-field="leagueName" value="${html(state.leagueName)}" ${canEdit ? '' : 'disabled'}>
        </div>
        <div class="select-grid">
          <label>
            <span class="field-label">Format</span>
            <select id="settings-format" class="select-control" data-rule-field="formatMode" ${canEdit ? '' : 'disabled'}>
              <option value="Head-to-Head" ${state.formatMode === 'Head-to-Head' ? 'selected' : ''}>Head-to-Head</option>
              <option value="Tournament" ${state.formatMode === 'Tournament' ? 'selected' : ''}>Tournament</option>
            </select>
          </label>
          <label>
            <span class="field-label">Max Teams (2–${state.maxSupportedTeams})</span>
            <select id="settings-max-teams" class="select-control" data-rule-field="maxTeams" ${canEdit ? '' : 'disabled'}>
              ${Array.from({ length: state.maxSupportedTeams - 1 }, (_, idx) => idx + 2)
                .map((n) => `<option value="${n}" ${Number(state.maxTeams) === n ? 'selected' : ''}>${n} Teams</option>`)
                .join('')}
            </select>
          </label>
        </div>
        <div class="select-grid" style="margin-top:10px">
          <label>
            <span class="field-label">Max Players Per Team</span>
            <input id="settings-max-players" class="select-control" data-rule-field="maxPlayersPerTeam" type="number" min="1" max="25" value="${Number(state.maxPlayersPerTeam)}" ${canEdit ? '' : 'disabled'}>
          </label>
          <label>
            <span class="field-label">Weeks (1–${state.maxSupportedWeeks})</span>
            <select id="settings-weeks" class="select-control" data-rule-field="tournamentWeeks" ${canEdit ? '' : 'disabled'}>
              ${Array.from({ length: state.maxSupportedWeeks }, (_, idx) => idx + 1)
                .map((w) => `<option value="${w}" ${Number(state.tournamentWeeks) === w ? 'selected' : ''}>${w} ${w === 1 ? 'Week' : 'Weeks'}</option>`)
                .join('')}
            </select>
          </label>
        </div>
      </article>
    </section>`);
}

function standings() {
  const safeTeams = Array.isArray(state.teams) ? state.teams : [];
  const rows = [...safeTeams].sort((a, b) => {
    if (state.standingsMode === 'Total Points') {
      return Number(b.seasonPoints || 0) - Number(a.seasonPoints || 0);
    }
    const winDiff = Number(b.wins || 0) - Number(a.wins || 0);
    if (winDiff !== 0) {
      return winDiff;
    }
    return Number(b.seasonPoints || 0) - Number(a.seasonPoints || 0);
  });

  const leagueEnded = state.started && Number(state.currentWeek) >= Number(state.tournamentWeeks);
  const winner = leagueEnded && rows.length > 0 ? rows[0] : null;
  const runnerUp = leagueEnded && rows.length > 1 ? rows[1] : null;

  const summaryBanner = winner
    ? `<section class="panel panel-pad" style="margin-bottom:18px;border-color:#eab308;background:rgba(234,179,8,0.14)">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div>
            <div style="font-size:12px;font-weight:700;color:#eab308;letter-spacing:0.04em">🏆 LEAGUE FINAL RESULT · WEEK ${state.currentWeek} OF ${state.tournamentWeeks} COMPLETE</div>
            <h2 class="section-title" style="margin-top:4px;font-size:20px">🏆 Champion: ${html(winner.name)} (${html(winner.ownerName)})</h2>
            <div class="player-detail" style="margin-top:4px">Final Record: ${Number(winner.wins || 0)}–${Number(winner.losses || 0)} · Total: ${Number(winner.seasonPoints || 0).toFixed(1)} pts${runnerUp ? ` · Runner-Up: ${html(runnerUp.name)} (${Number(runnerUp.seasonPoints || 0).toFixed(1)} pts)` : ''}</div>
          </div>
          <span class="pill" style="background:rgba(234,179,8,0.22);color:#facc15;font-weight:700;padding:8px 14px">🏆 ${Number(winner.seasonPoints || 0).toFixed(1)} TOTAL PTS</span>
        </div>
      </section>`
    : `<section class="panel panel-pad" style="margin-bottom:18px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div>
            <div class="eyebrow">League Scoreboard</div>
            <div class="player-name" style="margin-top:2px">${state.started ? `In Progress — Week ${state.currentWeek} of ${state.tournamentWeeks}` : 'Pre-Season Lobby — League Not Started'}</div>
          </div>
          <span class="pill">${rows.length} Teams · ${html(state.formatMode)}</span>
        </div>
      </section>`;

  const podium = rows
    .slice(0, 3)
    .map((team, i) => {
      const isChamp = Boolean(winner && team.id === winner.id);
      const cardStyle = isChamp ? 'border-color:#eab308;background:rgba(234,179,8,0.12)' : '';
      const pillStyle = isChamp ? 'background:rgba(234,179,8,0.25);color:#facc15' : '';
      return `<article class="panel podium-card" style="${cardStyle}">
      <div class="rank-number">${isChamp ? '🏆' : i + 1}</div>
      <div>
        <span class="pill" style="${pillStyle}">${isChamp ? '🏆 CHAMPION' : `#${i + 1}`}</span>
        <strong>${html(team.name)}</strong>
        <div class="player-detail">${html(team.ownerName || 'Manager')} · ${Number(team.seasonPoints || 0).toFixed(1)} pts</div>
      </div>
      <div class="record">${Number(team.wins || 0)}–${Number(team.losses || 0)}</div>
    </article>`;
    })
    .join('');

  const tableRows = rows.length
    ? rows
        .map((t, i) => {
          const isChamp = Boolean(winner && t.id === winner.id);
          const wkPts = Number(t.currentWeekScore ? t.currentWeekScore.points : 0).toFixed(1);
          const rowStyle = isChamp ? 'background:rgba(234,179,8,0.12)' : '';
          const monoStyle = isChamp ? 'background:#eab308;color:#111827' : '';
          const statusText = leagueEnded ? (isChamp ? '🏆 Champion' : `Finished #${i + 1}`) : 'Active';
          return `<tr style="${rowStyle}">
          <td>${isChamp ? '🏆' : i + 1}</td>
          <td>
            <div class="team-cell">
              <span class="team-monogram" style="${monoStyle}">${html(t.initials || makeInitials(t.name))}</span>
            <div>
                <div class="player-name">${isChamp ? '🏆 ' : ''}${html(t.name)}</div>
                <div class="player-detail">${html(t.ownerName || 'Manager')}</div>
              </div>
            </div>
          </td>
          <td>${Number(t.wins || 0)}–${Number(t.losses || 0)}</td>
          <td class="mono">${Number(t.seasonPoints || 0).toFixed(1)}</td>
          <td class="mono">${wkPts}</td>
          <td><span class="pill">${statusText}</span></td>
        </tr>`;
        })
        .join('')
    : '<tr><td colspan="6"><div class="empty-state">No teams have joined yet. Go to <strong>Create / Join</strong> to add teams.</div></td></tr>';

  return shell(`${heading('Standings & League Results', `${html(state.leagueName)} · ${html(state.formatMode)} · Week ${state.currentWeek} of ${state.tournamentWeeks}`)}
    ${summaryBanner}
    <section class="grid-3">${podium || '<div class="empty-state">No teams in league yet.</div>'}</section>
    <section class="panel panel-pad" style="margin-top:22px">
    <div class="section-head"><h2 class="section-title">League Table</h2><div class="segmented"><button class="${state.standingsMode === 'H2H Record' ? 'selected' : ''}" data-standings-mode="H2H Record">H2H Record</button><button class="${state.standingsMode === 'Total Points' ? 'selected' : ''}" data-standings-mode="Total Points">Total Points</button></div></div>
      <div class="table-wrap"><table class="standings-table"><thead><tr><th>#</th><th>Team</th><th>W–L</th><th>Total League Score</th><th>Week ${state.currentWeek} Pts</th><th>Result</th></tr></thead><tbody>${tableRows}</tbody></table></div>
    </section>`);
}

function login() {
  const isSignup = state.authMode === 'signup';
  return `<main class="auth-screen">
    <section class="auth-hero">
      <div class="auth-brand"><span class="brand-mark">ϟ</span><div><div class="brand-name">CACHE MONEY</div></div></div>
      <div class="auth-copy">
        <div class="season-tag"><span class="live-dot"></span>Week 0 Start · Up to ${state.maxSupportedWeeks} Weeks · Multi-League Draft</div>
        <h1>DRAFT.<br>STEP WEEKS.<br>WIN THE LEAGUE.</h1>
        <p>Sign up or log in from any browser tab or device, create or join multiple leagues with invite codes, choose your own team name, take turns drafting on a 2-minute clock, and step forward or backward across weeks.</p>
      </div>
    </section>
    <section class="auth-panel">
      <div class="auth-form-wrap">
        <h2>${isSignup ? 'Create Account' : 'League Sign In'}</h2>
        <p class="auth-intro">${isSignup ? 'Create your manager account to enter the league lobby.' : 'Sign in to your manager account.'}</p>
        <div class="auth-tabs">
          <button class="${isSignup ? 'active' : ''}" data-auth-mode="signup">Sign Up</button>
          <button class="${!isSignup ? 'active' : ''}" data-auth-mode="login">Log In</button>
        </div>
        <form id="auth-form">
          ${isSignup ? '<div class="form-field"><label for="auth-name">Your Name</label><input id="auth-name" class="auth-input" placeholder="Your name" required></div>' : ''}
          <div class="form-field"><label for="auth-email">Email</label><input id="auth-email" class="auth-input" type="email" placeholder="you@example.com" required></div>
          <div class="form-field"><label for="auth-password">Password</label><input id="auth-password" class="auth-input" type="password" placeholder="Password" required></div>
          <button class="btn btn-primary auth-submit" type="submit">${isSignup ? 'Create Account' : 'Log In'}</button>
        </form>
      </div>
    </section>
  </main>`;
}

function render() {
  if (!app) {
    return;
  }
  if (state.view === 'login') {
    app.innerHTML = login();
  } else if (state.view === 'lobby') {
    app.innerHTML = lobby();
  } else if (state.view === 'dashboard') {
    app.innerHTML = dashboard();
  } else if (state.view === 'draft') {
    app.innerHTML = draft();
  } else if (state.view === 'roster') {
    app.innerHTML = roster();
  } else if (state.view === 'players') {
    app.innerHTML = playerStats();
  } else if (state.view === 'settings') {
    app.innerHTML = settings();
  } else {
    app.innerHTML = standings();
  }
}

function updateDraftRows() {
  const target = document.querySelector('#draft-player-rows');
  if (target) {
    target.innerHTML = draftRows();
  }
}

async function syncLeagueRulesToServer(overrides = {}) {
  if (!state.canEditRules || state.started) {
    return;
  }

  const payload = {
    leagueName: overrides.leagueName !== undefined ? overrides.leagueName : state.leagueName,
    formatMode: overrides.formatMode !== undefined ? overrides.formatMode : state.formatMode,
    maxTeams: overrides.maxTeams !== undefined ? overrides.maxTeams : state.maxTeams,
    maxPlayersPerTeam:
      overrides.maxPlayersPerTeam !== undefined ? overrides.maxPlayersPerTeam : state.maxPlayersPerTeam,
    tournamentWeeks:
      overrides.tournamentWeeks !== undefined ? overrides.tournamentWeeks : state.tournamentWeeks,
    slotCounts: overrides.slotCounts !== undefined ? overrides.slotCounts : state.slotCounts,
  };

  try {
    const res = await fetch('/api/league/create', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Could not update league rules.');
      return;
    }
    applyServerState(data.state);
    render();
  } catch (err) {
    notify('Failed to sync league rules.');
  }
}

async function openPlayerProfile(playerId) {
  const targetId = playerId || (state.draftPlayers[0] && state.draftPlayers[0].id) || '1';
  state.selectedPlayerId = String(targetId);
  state.view = 'players';
  render();

  try {
    const res = await fetch(`/api/players/${encodeURIComponent(state.selectedPlayerId)}/gamelog`);
    if (res.ok) {
      const data = await res.json();
      state.selectedPlayerDetail = data;
      render();
    }
  } catch (err) {
    console.warn('Could not fetch player gamelog:', err);
  }
}

async function loginWithCredentials(email, password, mode = 'login', name = '') {
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, mode, name }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Authentication failed.');
      return;
    }
    state.sessionToken = data.token;
    applyServerState(data.state);
    setView('lobby');
    notify(`Signed in as ${state.currentUser.name}`);
  } catch (err) {
    notify('Could not reach server to authenticate.');
  }
}

async function performDraftPick(playerId, autoPick = false) {
  if (state.draftComplete) {
    notify('Everyone has finished drafting all their players! Use Free Agents to swap undrafted players.');
    return;
  }

  let targetId = playerId || null;
  if (!targetId && !autoPick && state.draftQueue.length > 0) {
    const availableIds = new Set(getAvailableDraftPlayers().map((p) => String(p.id)));
    const queuedAvailable = state.draftQueue.find((id) => availableIds.has(String(id)));
    if (queuedAvailable) {
      targetId = queuedAvailable;
    }
  }

  try {
    const res = await fetch('/api/draft/pick', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ playerId: targetId, autoPick: autoPick }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Could not make pick.');
      return;
    }
    if (data.picked && data.picked.id) {
      state.draftQueue = state.draftQueue.filter((id) => String(id) !== String(data.picked.id));
    }
    applyServerState(data.state);
    render();
    if (data.draftComplete || state.draftComplete) {
      notify('Everyone drafted all their players! Free agency is open.');
    } else {
      notify(`${data.picked.name} drafted (${data.placement})`);
    }
  } catch (err) {
    notify('Draft request failed.');
  }
}

async function performFreeAgentSwap(dropPlayerId) {
  if (!state.pendingFreeAgentId) {
    notify('Select a free agent first.');
    return;
  }
  try {
    const res = await fetch('/api/free-agent/swap', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        addPlayerId: String(state.pendingFreeAgentId),
        dropPlayerId: String(dropPlayerId),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Could not swap free agent.');
      return;
    }
    state.pendingFreeAgentId = null;
    applyServerState(data.state);
    render();
    notify(`Signed ${data.added.name} from free agency!`);
  } catch (err) {
    notify('Free agent swap failed.');
  }
}

async function stepWeek(delta) {
  const dir = Number(delta);
  try {
    const res = await fetch('/api/week/step', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ delta: dir }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Could not step week.');
      return;
    }
    state.lastWeekStepDirection = dir < 0 ? 'back' : 'forward';
    applyServerState(data.state);
    render();
    if (state.currentWeek >= state.tournamentWeeks) {
      notify(`Final Week ${state.currentWeek} of ${state.tournamentWeeks} reached! Check Standings for final results.`);
    } else {
      notify(`Now at Week ${state.currentWeek} of ${state.tournamentWeeks}`);
    }
  } catch (err) {
    notify('Week step request failed.');
  }
}

async function swapSlotWithSelectedBench(slotIndex) {
  if (state.selectedBenchIndex === null || state.selectedBenchIndex === undefined) {
    notify('Select a bench player first, then click ↔ on a matching slot.');
    return;
  }
  try {
    const res = await fetch('/api/roster/swap', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        slotIndex: Number(slotIndex),
        benchIndex: Number(state.selectedBenchIndex),
      }),
    });
    const data = await res.json();
    if (!res.ok) {
      notify(data.error || 'Swap not allowed.');
      return;
    }
    state.selectedBenchIndex = null;
    applyServerState(data.state);
    render();
    notify(`Lineup updated for Week ${state.currentWeek}`);
  } catch (err) {
    notify('Lineup swap failed.');
  }
}

async function doAction(action, element) {
  if (action === 'notifications') {
    notify(`Week ${state.currentWeek} / ${state.tournamentWeeks} · Pick #${state.pickNumber}`);
  } else if (action === 'signout') {
    try {
      await fetch('/api/auth/logout', { method: 'POST', headers: authHeaders() });
    } catch (err) {
      console.warn('Logout error:', err);
    }
    state.sessionToken = null;
    state.currentUser = null;
    setView('login');
    notify('Signed out.');
  } else if (action === 'step-week') {
    await stepWeek(Number(element.dataset.delta));
  } else if (action === 'create-new-league') {
    const nameInput = document.querySelector('#lobby-league-name');
    const desiredName = nameInput && nameInput.value.trim()
      ? `${nameInput.value.trim()} (New)`
      : 'New Fantasy League';
    try {
      const res = await fetch('/api/league/new', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          leagueName: desiredName,
          formatMode: state.formatMode,
          maxTeams: state.maxTeams,
          maxPlayersPerTeam: state.maxPlayersPerTeam,
          tournamentWeeks: state.tournamentWeeks,
          slotCounts: state.slotCounts,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not create new league.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Created "${state.leagueName}" — Invite Code: ${state.joinCode}`);
    } catch (err) {
      notify('Failed to create new league.');
    }
  } else if (action === 'switch-league') {
    try {
      const res = await fetch('/api/league/switch', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ leagueId: element.dataset.leagueId }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not switch league.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Switched to "${state.leagueName}" (${state.joinCode})`);
    } catch (err) {
      notify('Switch league failed.');
    }
  } else if (action === 'leave-league') {
    const leagueName = state.availableLeagues.find((lg) => lg.leagueId === element.dataset.leagueId)?.leagueName || 'this league';
    if (!window.confirm(`Leave "${leagueName}"?`)) {
      return;
    }
    try {
      const res = await fetch('/api/league/leave', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ leagueId: element.dataset.leagueId }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not leave league.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Left "${leagueName}".`);
    } catch (err) {
      notify('Leave league failed.');
    }
  } else if (action === 'delete-league') {
    const leagueName = state.availableLeagues.find((lg) => lg.leagueId === element.dataset.leagueId)?.leagueName || 'this league';
    if (!window.confirm(`Delete "${leagueName}" permanently?`)) {
      return;
    }
    try {
      const res = await fetch('/api/league/delete', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ leagueId: element.dataset.leagueId }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not delete league.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Deleted "${leagueName}".`);
    } catch (err) {
      notify('Delete league failed.');
    }
  } else if (action === 'switch-league-by-code') {
    const codeInput = document.querySelector('#lobby-join-code');
    const codeVal = codeInput ? codeInput.value.trim() : '';
    if (!codeVal) {
      notify('Enter a league invite code first.');
      return;
    }
    try {
      const res = await fetch('/api/league/switch', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ joinCode: codeVal }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'League code not found.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Loaded league "${state.leagueName}" (${state.joinCode})`);
    } catch (err) {
      notify('Could not look up league by code.');
    }
  } else if (action === 'join-league') {
    const teamInput = document.querySelector('#lobby-team-name');
    const teamName = teamInput ? teamInput.value.trim() : '';
    const codeInput = document.querySelector('#lobby-join-code');
    const joinCode = codeInput ? codeInput.value.trim() : state.joinCode;
    try {
      const res = await fetch('/api/league/join', {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ teamName: teamName, joinCode: joinCode }),
      });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not join league.');
        return;
      }
      applyServerState(data.state);
      render();
      notify(`Joined "${state.leagueName}" with team "${teamName}"`);
    } catch (err) {
      notify('Join league failed.');
    }
  } else if (action === 'start-league') {
    try {
      const res = await fetch('/api/league/start', { method: 'POST', headers: authHeaders() });
      const data = await res.json();
      if (!res.ok) {
        notify(data.error || 'Could not start league.');
        return;
      }
      applyServerState(data.state);
      setView('draft');
      notify('League started at Week 0 — rules are now locked');
    } catch (err) {
      notify('Start league failed.');
    }
  } else if (action === 'auto-pick') {
    await performDraftPick(null, true);
  } else if (action === 'draft-player') {
    await performDraftPick(null, false);
  } else if (action === 'draft-specific') {
    await performDraftPick(element.dataset.playerId, false);
  } else if (action === 'select-free-agent') {
    state.pendingFreeAgentId = String(element.dataset.playerId);
    render();
    notify('Select a player from your roster on the right to drop in exchange.');
  } else if (action === 'cancel-free-agent') {
    state.pendingFreeAgentId = null;
    render();
  } else if (action === 'confirm-free-agent-swap') {
    await performFreeAgentSwap(element.dataset.dropPlayerId);
  } else if (action === 'queue-player') {
    const id = String(element.dataset.playerId);
    const exists = state.draftQueue.includes(id);
    state.draftQueue = exists ? state.draftQueue.filter((x) => x !== id) : [...state.draftQueue, id];
    render();
    notify(`${exists ? 'Removed from' : 'Added to'} your queue`);
  } else if (action === 'select-bench') {
    const idx = Number(element.dataset.index);
    state.selectedBenchIndex = state.selectedBenchIndex === idx ? null : idx;
    render();
  } else if (action === 'swap-slot') {
    await swapSlotWithSelectedBench(Number(element.dataset.index));
  } else if (action === 'watchlist') {
    state.watched = !state.watched;
    render();
    notify(state.watched ? 'Added to watchlist' : 'Removed from watchlist');
  } else if (action === 'scoring-toggle') {
    state.scoringMode = state.scoringMode === 'Half-PPR' ? 'Full PPR' : 'Half-PPR';
    render();
  } else if (action === 'select-player-profile') {
    await openPlayerProfile(element.dataset.playerId);
  }
}

async function pollServerState() {
  try {
    const stateRes = await fetch('/api/state', { headers: authHeaders() });
    if (stateRes.ok) {
      const sData = await stateRes.json();
      const prevPick = state.pickNumber;
      const prevWeek = state.currentWeek;
      const prevStarted = state.started;
      const prevComplete = state.draftComplete;
      const prevTeamCount = state.teams.length;
      const prevTurn = state.currentTurnTeamId;
      const prevLeagueId = state.leagueId;
      applyServerState(sData);

      if (
        state.view !== 'login' &&
        (prevPick !== state.pickNumber ||
          prevWeek !== state.currentWeek ||
          prevStarted !== state.started ||
          prevComplete !== state.draftComplete ||
          prevTeamCount !== state.teams.length ||
          prevTurn !== state.currentTurnTeamId ||
          prevLeagueId !== state.leagueId)
      ) {
        const activeId = document.activeElement && document.activeElement.id;
        if (activeId !== 'global-search' && activeId !== 'draft-search') {
          render();
        }
      }
    }
  } catch (err) {
    console.warn('Polling /api/state failed:', err);
  }
}

async function hydrateInitialData() {
  await pollServerState();

  try {
    const draftRes = await fetch('/api/draft-board');
    if (draftRes.ok) {
      const draftData = await draftRes.json();
      if (Array.isArray(draftData.players) && draftData.players.length > 0) {
        state.draftPlayers = draftData.players;
        state.playersLoadedFromApi = true;
        if (!state.selectedPlayerId) {
          state.selectedPlayerId = String(draftData.players[0].id);
        }
      }
    }
  } catch (err) {
    console.warn('Could not load /api/draft-board:', err);
  }

  render();
}

app.addEventListener('click', async (event) => {
  const view = event.target.closest('[data-view]');
  if (view) {
    if (view.dataset.view === 'players') {
      await openPlayerProfile(state.selectedPlayerId);
      return;
    }
    setView(view.dataset.view);
    return;
  }
  const authMode = event.target.closest('[data-auth-mode]');
  if (authMode) {
    state.authMode = authMode.dataset.authMode;
    render();
    return;
  }
  const filter = event.target.closest('[data-filter]');
  if (filter) {
    state.draftFilter = filter.dataset.filter;
    render();
    return;
  }
  const mode = event.target.closest('[data-standings-mode]');
  if (mode) {
    state.standingsMode = mode.dataset.standingsMode;
    render();
    return;
  }
  const adjust = event.target.closest('[data-adjust]');
  if (adjust) {
    if (!state.canEditRules || state.started) {
      notify('Only the league creator can edit rules before the league starts.');
      return;
    }
    const index = Number(adjust.dataset.index);
    const nextVal = Math.max(0, state.slotCounts[index] + Number(adjust.dataset.delta));
    const nextSlots = [...state.slotCounts];
    nextSlots[index] = nextVal;
    state.slotCounts = nextSlots;
    await syncLeagueRulesToServer({ slotCounts: nextSlots });
    return;
  }
  const action = event.target.closest('[data-action]');
  if (action) {
    await doAction(action.dataset.action, action);
  }
});

app.addEventListener('change', async (event) => {
  const field = event.target.dataset.ruleField;
  if (!field || !state.canEditRules || state.started) {
    return;
  }
  if (field === 'leagueName') {
    await syncLeagueRulesToServer({ leagueName: event.target.value.trim() });
  } else if (field === 'formatMode') {
    await syncLeagueRulesToServer({ formatMode: event.target.value });
  } else if (field === 'maxTeams') {
    await syncLeagueRulesToServer({ maxTeams: Number(event.target.value) });
  } else if (field === 'maxPlayersPerTeam') {
    await syncLeagueRulesToServer({ maxPlayersPerTeam: Number(event.target.value) });
  } else if (field === 'tournamentWeeks') {
    await syncLeagueRulesToServer({ tournamentWeeks: Number(event.target.value) });
  }
});

app.addEventListener('submit', async (event) => {
  if (event.target.id === 'auth-form') {
    event.preventDefault();
    if (!event.target.reportValidity()) {
      return;
    }
    const email = document.querySelector('#auth-email').value.trim();
    const password = document.querySelector('#auth-password').value;
    const nameNode = document.querySelector('#auth-name');
    const name = nameNode ? nameNode.value.trim() : '';
    await loginWithCredentials(email, password, state.authMode, name);
  }
});

app.addEventListener('input', (event) => {
  if (event.target.id === 'draft-search') {
    state.draftQuery = event.target.value;
    updateDraftRows();
  } else if (event.target.id === 'global-search') {
    state.globalSearch = event.target.value;
    updateGlobalSearchSuggestions();
  }
});

app.addEventListener('keydown', async (event) => {
  if (event.target.id === 'global-search' && event.key === 'Enter') {
    event.preventDefault();
    state.globalSearch = event.target.value;
    const matches = getPlayerSuggestions(state.globalSearch, 1);
    await openPlayerProfile(matches[0] ? matches[0].id : state.selectedPlayerId);
  }
});

countdownTimer = setInterval(() => {
  if (state.started && !state.draftComplete && state.currentTurnTeamId && state.remainingSeconds > 0) {
    state.remainingSeconds -= 1;
    const clockNode = document.querySelector('#draft-countdown');
    if (clockNode) {
      clockNode.textContent = formatClock(state.remainingSeconds);
    }
  }
}, 1000);

pollTimer = setInterval(() => {
  pollServerState();
}, 2500);

render();
hydrateInitialData();