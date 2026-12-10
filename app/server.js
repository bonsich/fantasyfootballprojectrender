const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = process.env.PORT || 3000;
const publicDirectory = path.join(__dirname, 'public');
const csvPath = path.join(__dirname, '..', 'player_ids.csv');
const draftBoardPath = path.join(__dirname, '..', 'draft_board.json');
const weeklyStatsPath = path.join(__dirname, '..', 'weekly_stats.json');
const gamesInfoPath = path.join(__dirname, '..', 'games_info.json');

const DRAFT_TIMER_SECONDS = 120;
const MAX_SUPPORTED_WEEKS = 10;
const MAX_TEAMS = 8;
const initialSlotCounts = [1, 2, 2, 1, 1, 1, 6];

app.use(express.json());

app.get('/api/health', (req, res) => {
  res.status(200).json({ ok: true, service: 'cache-money-fantasy-football' });
});

function readJsonFile(filePath, fallbackValue) {
  if (!fs.existsSync(filePath)) {
    return fallbackValue;
  }
  const raw = fs.readFileSync(filePath, 'utf8').trim();
  if (!raw) {
    return fallbackValue;
  }
  return JSON.parse(raw);
}

function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }

  fields.push(current.trim());
  return fields;
}

function loadPlayersFromCsv() {
  if (!fs.existsSync(csvPath)) {
    return [];
  }

  const raw = fs.readFileSync(csvPath, 'utf8').trim();
  if (!raw) {
    return [];
  }

  const lines = raw.split(/\r?\n/).filter((line) => line.trim().length > 0);
  if (lines.length < 2) {
    return [];
  }

  const headers = parseCsvLine(lines[0]).map((h) => h.toLowerCase());

  return lines.slice(1).map((line, index) => {
    const values = parseCsvLine(line);
    const row = {};
    headers.forEach((header, idx) => {
      row[header] = values[idx] !== undefined ? values[idx] : '';
    });

    const fullName =
      row.full_name ||
      row.player_name ||
      row.sleeper_name ||
      row.espn_name ||
      row.name ||
      [row.first_name, row.last_name].filter(Boolean).join(' ') ||
      `Player ${index + 1}`;

    const rawPos = (
      row.position ||
      row.pos ||
      row.sleeper_position ||
      row.fantasy_position ||
      'FLEX'
    ).toUpperCase();
    const position = rawPos === 'FB' ? 'RB' : rawPos;
    const team = (row.team || row.team_abbr || row.nfl_team || 'FA').toUpperCase();
    const id = row.espn_id || row.player_id || row.id || row.sleeper_id || `csv-${index + 1}`;
    const bye = row.bye_week || row.bye || '—';
    const adp = row.adp || row.search_rank || index + 1;
    const proj = Number(row.proj || row.projected_points || row.points || 0);

    return {
      id: String(id),
      espnId: row.espn_id ? String(row.espn_id) : String(id),
      sleeperId: row.sleeper_id ? String(row.sleeper_id) : null,
      name: String(fullName),
      team: String(team),
      pos: String(position),
      bye: bye,
      adp: String(adp),
      rank: `${position}${index + 1}`,
      proj: Number.isFinite(proj) ? proj : 0,
      raw: row,
    };
  });
}

function calculateKickerFantasyPoints(stats) {
  const fg0to39 = Number(stats.fg0to39 || 0);
  const fg40to49 = Number(stats.fg40to49 || 0);
  const fg50plus = Number(stats.fg50plus || 0);
  const fgMade = Number(stats.fieldGoalsMade || 0);
  const fgAtt = Number(stats.fieldGoalsAttempted || 0);
  const xpMade = Number(stats.extraPointsMade || 0);
  const xpAtt = Number(stats.extraPointsAttempted || 0);
  const longFg = Number(stats.longFieldGoal || 0);

  let points = 0;
  const bucketedFgs = fg0to39 + fg40to49 + fg50plus;

  if (bucketedFgs > 0) {
    points += fg0to39 * 3;
    points += fg40to49 * 4;
    points += fg50plus * 5;
  } else if (fgMade > 0) {
    if (longFg >= 50) {
      points += 5 + (fgMade - 1) * 3;
    } else if (longFg >= 40) {
      points += 4 + (fgMade - 1) * 3;
    } else {
      points += fgMade * 3;
    }
  }

  points += xpMade * 1;

  const missedFgs = Math.max(0, fgAtt - (bucketedFgs > 0 ? bucketedFgs : fgMade));
  const missedXps = Math.max(0, xpAtt - xpMade);
  points -= missedFgs * 1;
  points -= missedXps * 1;

  return Number(points.toFixed(2));
}

function buildMergedDraftPlayers() {
  const csvPlayers = loadPlayersFromCsv();
  const draftBoard = readJsonFile(draftBoardPath, []);

  if (!Array.isArray(draftBoard) || draftBoard.length === 0) {
    return csvPlayers;
  }

  const csvByEspnId = new Map();
  csvPlayers.forEach((player) => {
    csvByEspnId.set(String(player.espnId), player);
  });

  const posCounts = {};
  const merged = draftBoard.map((entry, index) => {
    const espnId = String(entry.espnId || entry.id || index + 1);
    const csvMeta = csvByEspnId.get(espnId) || {};
    const rawPos = String(entry.position || entry.pos || csvMeta.pos || 'FLEX').toUpperCase();
    const pos = rawPos === 'FB' ? 'RB' : rawPos;

    posCounts[pos] = (posCounts[pos] || 0) + 1;

    let seasonPoints =
      entry.seasonTotals && Number.isFinite(Number(entry.seasonTotals.fantasyPoints))
        ? Number(entry.seasonTotals.fantasyPoints)
        : 0;

    if (pos === 'K' && seasonPoints === 0 && entry.seasonTotals) {
      seasonPoints = calculateKickerFantasyPoints(entry.seasonTotals);
    }

    return {
      id: espnId,
      espnId: espnId,
      sleeperId: entry.sleeperId || csvMeta.sleeperId || null,
      name: entry.name || csvMeta.name || `Player ${index + 1}`,
      team: (entry.team && entry.team !== 'FA' ? entry.team : csvMeta.team) || 'FA',
      pos: pos,
      bye: csvMeta.bye || '—',
      adp: csvMeta.adp || String(index + 1),
      rank: `${pos}${posCounts[pos]}`,
      proj: seasonPoints,
      avgPoints: Number.isFinite(Number(entry.avgFantasyPoints)) ? Number(entry.avgFantasyPoints) : 0,
      gamesPlayed: Number.isFinite(Number(entry.gamesPlayed)) ? Number(entry.gamesPlayed) : 0,
      seasonTotals: entry.seasonTotals || {},
    };
  });

  const seenIds = new Set(merged.map((p) => p.id));
  csvPlayers.forEach((player) => {
    if (!seenIds.has(player.id)) {
      const pos = player.pos;
      posCounts[pos] = (posCounts[pos] || 0) + 1;
      merged.push({
        ...player,
        rank: `${pos}${posCounts[pos]}`,
        avgPoints: 0,
        gamesPlayed: 0,
        seasonTotals: {},
      });
    }
  });

  return merged;
}

function normalizeWeekStatEntry(entry) {
  const statsObj = entry.stats && typeof entry.stats === 'object' ? entry.stats : entry;
  const pickNum = (...keys) => {
    for (const k of keys) {
      const val = statsObj[k] !== undefined ? statsObj[k] : entry[k];
      if (val !== undefined && val !== null && val !== '' && Number.isFinite(Number(val))) {
        return Number(val);
      }
    }
    return 0;
  };
  const pickStr = (...keys) => {
    for (const k of keys) {
      const val = statsObj[k] !== undefined ? statsObj[k] : entry[k];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
    return '';
  };

  const pos = pickStr('position', 'pos').toUpperCase();
  const completions = pickNum('completions', 'passCompletions', 'cmp', 'comp');
  const attempts = pickNum('attempts', 'passAttempts', 'att');
  const passingYards = pickNum('passingYards', 'passYards', 'pass_yds', 'ydsPassing');
  const passingTouchdowns = pickNum('passingTouchdowns', 'passTouchdowns', 'passTDs', 'pass_tds', 'tdPassing');
  const interceptions = pickNum('interceptions', 'ints', 'int');

  const rushingAttempts = pickNum('rushingAttempts', 'rushAttempts', 'rushAtt', 'rush_att', 'carries', 'car');
  const rushingYards = pickNum('rushingYards', 'rushYards', 'rush_yds', 'ydsRushing');
  const rushingTouchdowns = pickNum('rushingTouchdowns', 'rushTouchdowns', 'rushTDs', 'rush_tds', 'tdRushing');

  const receptions = pickNum('receptions', 'rec', 'catches');
  const receivingYards = pickNum('receivingYards', 'recYards', 'rec_yds', 'ydsReceiving');
  const receivingTouchdowns = pickNum('receivingTouchdowns', 'recTouchdowns', 'recTDs', 'rec_tds', 'tdReceiving');

  const fg0to39 = pickNum('fg0to39', 'fg_0_39', 'fgs0to39', 'fgUnder40', 'fg_under_40');
  const fg40to49 = pickNum('fg40to49', 'fg_40_49', 'fgs40to49');
  const fg50plus = pickNum('fg50plus', 'fg_50_plus', 'fgs50plus', 'fg50Plus');

  const rawFgMade = pickNum('fieldGoalsMade', 'fgMade', 'fg_made', 'fgsMade', 'fgs_made', 'fgm');
  const fieldGoalsMade = rawFgMade > 0 ? rawFgMade : fg0to39 + fg40to49 + fg50plus;
  const fieldGoalsAttempted = pickNum('fieldGoalAttempts', 'fieldGoalsAttempted', 'fieldGoalsAttempted', 'fgAttempts', 'fgAtt', 'fg_att', 'fgsAttempted', 'fga');
  const extraPointsMade = pickNum('extraPointsMade', 'xpMade', 'xp_made', 'patMade', 'pat_made', 'xpm');
  const extraPointsAttempted = pickNum('extraPointAttempts', 'extraPointsAttempted', 'xpAttempts', 'xpAtt', 'xp_att', 'patAttempts', 'pat_att', 'xpa');
  const longFieldGoal = pickNum('longFieldGoal', 'fgLong', 'fg_long', 'longestFg', 'long_fg');
  const kickingPoints = pickNum('kickingPoints', 'kicking_points', 'fgPoints', 'fg_points');

  const totalTouchdowns =
    pickNum('touchdowns', 'tds', 'totalTDs') ||
    passingTouchdowns + rushingTouchdowns + receivingTouchdowns;

  let fantasyPoints = pickNum('fantasyPoints', 'fantasy_points', 'points', 'pts');
  if (fantasyPoints === 0 && kickingPoints > 0) {
    fantasyPoints = kickingPoints;
  } else if (fantasyPoints === 0 && pos === 'K') {
    fantasyPoints = calculateKickerFantasyPoints({
      fg0to39,
      fg40to49,
      fg50plus,
      fieldGoalsMade,
      fieldGoalsAttempted,
      extraPointsMade,
      extraPointsAttempted,
      longFieldGoal,
    });
  }

  return {
    ...entry,
    week: Number(entry.week || 0),
    gameId: pickStr('gameId', 'game_id', 'eventId', 'id'),
    date: pickStr('date', 'gameDate', 'game_date'),
    opponent: pickStr('opponent', 'opp', 'opponentTeam'),
    isHome: Boolean(entry.isHome ?? statsObj.isHome ?? entry.homeAway === 'home'),
    completions,
    attempts,
    passingYards,
    passingTouchdowns,
    interceptions,
    rushingAttempts,
    rushingYards,
    rushingTouchdowns,
    receptions,
    receivingYards,
    receivingTouchdowns,
    fieldGoalsMade,
    fieldGoalsAttempted,
    extraPointsMade,
    extraPointsAttempted,
    longFieldGoal,
    kickingPoints,
    touchdowns: totalTouchdowns,
    fantasyPoints: Number(fantasyPoints.toFixed(2)),
  };
}

function getPlayerPointsForWeek(playerId, week) {
  if (!playerId || Number(week) < 1) {
    return 0;
  }
  const allStats = readJsonFile(weeklyStatsPath, []);
  const match = allStats.find(
    (entry) => String(entry.espnId ?? entry.playerId ?? entry.id ?? '') === String(playerId) &&
      Number(entry.week) === Number(week)
  );
  if (!match) {
    return 0;
  }
  const normalized = normalizeWeekStatEntry(match);
  const pts = Number(normalized.fantasyPoints);
  return Number.isFinite(pts) ? Number(pts.toFixed(2)) : 0;
}

function makeInitialSlots(slotCounts) {
  const order = ['QB', 'RB', 'WR', 'TE', 'FLEX', 'K'];
  const slots = [];
  order.forEach((pos, idx) => {
    const count = Math.max(0, Number(slotCounts[idx] || 0));
    for (let i = 0; i < count; i += 1) {
      slots.push({
        slot: pos,
        player: null,
      });
    }
  });
  return slots;
}

function makeInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) {
    return 'TM';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function generateJoinCode() {
  const digits = crypto.randomInt(1000, 9999);
  return `LG-${digits}`;
}

const accounts = [];
const sessions = new Map();
const leagues = new Map();
const userActiveLeague = new Map();

function createLeagueRecord(creatorUserId, options = {}) {
  const leagueId = crypto.randomBytes(6).toString('hex');
  let joinCode = generateJoinCode();
  const existingCodes = new Set(Array.from(leagues.values()).map((l) => l.joinCode));
  while (existingCodes.has(joinCode)) {
    joinCode = generateJoinCode();
  }

  const nextName = String(options.leagueName || 'Custom Fantasy League').trim() || 'Custom Fantasy League';
  const nextFormat = options.formatMode === 'Tournament' ? 'Tournament' : 'Head-to-Head';
  const rawWeeks = Number(options.tournamentWeeks ?? 3);
  const clampedWeeks = Math.min(
    MAX_SUPPORTED_WEEKS,
    Math.max(1, Number.isFinite(rawWeeks) ? Math.round(rawWeeks) : 3)
  );
  const rawMaxTeams = Number(options.maxTeams ?? 2);
  const clampedTeams = Math.min(
    MAX_TEAMS,
    Math.max(2, Number.isFinite(rawMaxTeams) ? Math.round(rawMaxTeams) : 2)
  );
  const rawMaxPlayers = Number(options.maxPlayersPerTeam ?? 14);
  const clampedPlayers = Math.min(
    25,
    Math.max(1, Number.isFinite(rawMaxPlayers) ? Math.round(rawMaxPlayers) : 14)
  );
  const nextSlots =
    Array.isArray(options.slotCounts) && options.slotCounts.length === 7
      ? options.slotCounts.map((n) => Math.max(0, Math.min(12, Number(n) || 0)))
      : [...initialSlotCounts];

  const league = {
    leagueId: leagueId,
    joinCode: joinCode,
    leagueName: nextName,
    commissionerUserId: creatorUserId || null,
    formatMode: nextFormat,
    maxTeams: clampedTeams,
    maxPlayersPerTeam: clampedPlayers,
    tournamentWeeks: clampedWeeks,
    started: false,
    draftComplete: false,
    currentWeek: 0,
    pickNumber: 1,
    currentTurnTeamId: null,
    turnDeadline: Date.now() + DRAFT_TIMER_SECONDS * 1000,
    draftedIds: [],
    draftHistory: [],
    slotCounts: nextSlots,
    teams: [],
  };

  leagues.set(leagueId, league);
  return league;
}

const defaultLeague = createLeagueRecord(null, {
  leagueName: 'Cache Money Main League',
  formatMode: 'Head-to-Head',
  maxTeams: 4,
  maxPlayersPerTeam: 14,
  tournamentWeeks: 3,
});

function getSessionFromReq(req) {
  const token = req.headers['x-session-token'];
  if (!token) {
    return null;
  }
  return sessions.get(String(token)) || null;
}

function getLeagueForUser(userId) {
  if (!userId) {
    return defaultLeague;
  }
  const preferredId = userActiveLeague.get(String(userId));
  if (preferredId && leagues.has(preferredId)) {
    return leagues.get(preferredId);
  }
  const joinedLeague = Array.from(leagues.values()).find((lg) =>
    lg.teams.some((t) => String(t.ownerId) === String(userId))
  );
  if (joinedLeague) {
    userActiveLeague.set(String(userId), joinedLeague.leagueId);
    return joinedLeague;
  }
  return defaultLeague;
}

function getTeamForUser(league, userId) {
  if (!league || !userId) {
    return null;
  }
  return league.teams.find((t) => String(t.ownerId) === String(userId)) || null;
}

function canFillSlot(slotType, playerPos) {
  const pos = String(playerPos || '').toUpperCase();
  if (slotType === 'FLEX') {
    return pos === 'RB' || pos === 'WR' || pos === 'TE';
  }
  return slotType === pos;
}

function getTeamTotalPlayers(team) {
  const starters = team.slots.filter((s) => s.player).length;
  const bench = team.bench.length;
  return starters + bench;
}

function checkAllTeamsDrafted(league) {
  if (!league.teams.length) {
    return false;
  }
  return league.teams.every(
    (t) => getTeamTotalPlayers(t) >= league.maxPlayersPerTeam
  );
}

function assignPlayerToTeam(league, team, player) {
  if (getTeamTotalPlayers(team) >= league.maxPlayersPerTeam) {
    return null;
  }

  const openStarter = team.slots.find((s) => !s.player && canFillSlot(s.slot, player.pos));
  if (openStarter) {
    openStarter.player = {
      id: String(player.id),
      name: player.name,
      team: player.team || 'FA',
      pos: String(player.pos || 'FLEX').toUpperCase(),
      proj: Number(player.proj || 0),
    };
    return `Started at ${openStarter.slot}`;
  }

  team.bench.push({
    id: String(player.id),
    name: player.name,
    team: player.team || 'FA',
    pos: String(player.pos || 'FLEX').toUpperCase(),
    proj: Number(player.proj || 0),
  });
  return 'Added to Bench';
}

function saveLineupSnapshotForWeek(team, week) {
  const starters = team.slots
    .filter((s) => s.player)
    .map((s) => ({
      slot: s.slot,
      id: s.player.id,
      name: s.player.name,
      team: s.player.team,
      pos: s.player.pos,
    }));

  const bench = team.bench.map((p) => ({
    id: p.id,
    name: p.name,
    team: p.team,
    pos: p.pos,
  }));

  team.weeklyLineups[String(week)] = {
    week: Number(week),
    starters: starters,
    bench: bench,
  };
}

function recalculateTeamSeasonTotals(league, team) {
  let seasonSum = 0;
  let wCount = 0;
  let lCount = 0;
  Object.keys(team.weeklyScores).forEach((wkKey) => {
    const wkNum = Number(wkKey);
    if (wkNum >= 1 && wkNum <= league.tournamentWeeks) {
      const rec = team.weeklyScores[wkKey];
      seasonSum += Number(rec.points || 0);
      if (rec.result === 'W') {
        wCount += 1;
      } else if (rec.result === 'L') {
        lCount += 1;
      }
    }
  });
  team.seasonPoints = Number(seasonSum.toFixed(2));
  team.wins = wCount;
  team.losses = lCount;
}

function evaluateWeekScores(league, week) {
  if (Number(week) < 1) {
    league.teams.forEach((team) => {
      team.weeklyScores['0'] = {
        week: 0,
        points: 0,
        result: null,
        starters: team.slots.map((s) => ({
          slot: s.slot,
          id: s.player ? s.player.id : null,
          name: s.player ? s.player.name : 'Empty',
          team: s.player ? s.player.team : '—',
          pos: s.player ? s.player.pos : s.slot,
          points: 0,
        })),
      };
      recalculateTeamSeasonTotals(league, team);
    });
    return;
  }

  const snapshot = league.teams.map((team) => {
    const saved = team.weeklyLineups[String(week)];
    const starters = saved
      ? saved.starters
      : team.slots.filter((s) => s.player).map((s) => ({
          slot: s.slot,
          id: s.player.id,
          name: s.player.name,
          team: s.player.team,
          pos: s.player.pos,
        }));

    if (!saved) {
      saveLineupSnapshotForWeek(team, week);
    }

    let weekTotal = 0;
    const starterBreakdowns = starters.map((st) => {
      const pts = getPlayerPointsForWeek(st.id, week);
      weekTotal += pts;
      return {
        ...st,
        points: pts,
      };
    });

    weekTotal = Number(weekTotal.toFixed(2));
    team.weeklyScores[String(week)] = {
      week: Number(week),
      points: weekTotal,
      starters: starterBreakdowns,
    };

    return { team, weekTotal };
  });

  if (snapshot.length >= 2) {
    const sorted = [...snapshot].sort((a, b) => b.weekTotal - a.weekTotal);
    const topScore = sorted[0].weekTotal;
    const bottomScore = sorted[sorted.length - 1].weekTotal;

    if (topScore === bottomScore) {
      snapshot.forEach((entry) => {
        entry.team.weeklyScores[String(week)].result = 'T';
      });
    } else {
      snapshot.forEach((entry) => {
        if (entry.weekTotal === topScore) {
          entry.team.weeklyScores[String(week)].result = 'W';
        } else {
          entry.team.weeklyScores[String(week)].result = 'L';
        }
      });
    }
  } else if (snapshot.length === 1) {
    snapshot[0].team.weeklyScores[String(week)].result = 'W';
  }

  league.teams.forEach((team) => {
    recalculateTeamSeasonTotals(league, team);
  });
}

function advanceTurnToNextEligibleTeam(league, fromTeamId) {
  if (!league.teams.length) {
    league.currentTurnTeamId = null;
    return null;
  }

  const startIdx = Math.max(0, league.teams.findIndex((t) => t.id === fromTeamId));
  for (let offset = 1; offset <= league.teams.length; offset += 1) {
    const candidate = league.teams[(startIdx + offset) % league.teams.length];
    if (getTeamTotalPlayers(candidate) < league.maxPlayersPerTeam) {
      league.currentTurnTeamId = candidate.id;
      return candidate;
    }
  }

  league.currentTurnTeamId = null;
  league.draftComplete = true;
  return null;
}

function executeDraftPickInternal(league, requestedPlayerId, isAutoPick) {
  if (checkAllTeamsDrafted(league)) {
    league.draftComplete = true;
    league.currentTurnTeamId = null;
    return { error: 'Everyone has finished drafting all their players.' };
  }

  if (!league.currentTurnTeamId && league.teams.length > 0) {
    league.currentTurnTeamId = league.teams[0].id;
  }

  const activeTeam = league.teams.find((t) => t.id === league.currentTurnTeamId);
  if (!activeTeam) {
    return { error: 'No active team on the clock.' };
  }

  if (getTeamTotalPlayers(activeTeam) >= league.maxPlayersPerTeam) {
    const nextTeam = advanceTurnToNextEligibleTeam(league, activeTeam.id);
    if (!nextTeam) {
      return { error: 'Everyone has finished drafting all their players.' };
    }
    return executeDraftPickInternal(league, requestedPlayerId, isAutoPick);
  }

  const allPlayers = buildMergedDraftPlayers();
  const draftedSet = new Set(league.draftedIds.map((id) => String(id)));
  const available = allPlayers.filter((p) => !draftedSet.has(String(p.id)));

  if (available.length === 0) {
    return { error: 'No players remaining to draft.' };
  }

  const chosen = requestedPlayerId
    ? available.find((p) => String(p.id) === String(requestedPlayerId)) || available[0]
    : available[0];

  if (!chosen) {
    return { error: 'Player unavailable or already drafted.' };
  }

  const placement = assignPlayerToTeam(league, activeTeam, chosen);
  if (!placement) {
    return { error: `${activeTeam.name} has reached the league limit of ${league.maxPlayersPerTeam} players.` };
  }

  league.started = true;
  league.draftedIds.push(String(chosen.id));
  league.draftHistory.push({
    pickNumber: league.pickNumber,
    week: league.currentWeek,
    teamId: activeTeam.id,
    teamName: activeTeam.name,
    ownerId: activeTeam.ownerId,
    ownerName: activeTeam.ownerName,
    playerId: String(chosen.id),
    playerName: chosen.name,
    pos: chosen.pos,
    team: chosen.team,
    placement: placement,
    autoPicked: Boolean(isAutoPick),
  });

  saveLineupSnapshotForWeek(activeTeam, league.currentWeek);
  evaluateWeekScores(league, league.currentWeek);

  league.pickNumber += 1;

  if (checkAllTeamsDrafted(league)) {
    league.draftComplete = true;
    league.currentTurnTeamId = null;
  } else {
    advanceTurnToNextEligibleTeam(league, activeTeam.id);
    league.turnDeadline = Date.now() + DRAFT_TIMER_SECONDS * 1000;
  }

  return {
    picked: chosen,
    placement: placement,
    teamName: activeTeam.name,
    draftComplete: league.draftComplete,
  };
}

function syncDraftTimer(league) {
  if (!league.started || league.draftComplete || !league.currentTurnTeamId) {
    return;
  }

  if (checkAllTeamsDrafted(league)) {
    league.draftComplete = true;
    league.currentTurnTeamId = null;
    return;
  }

  let guard = 0;
  while (!league.draftComplete && Date.now() >= league.turnDeadline && guard < 40) {
    const result = executeDraftPickInternal(league, null, true);
    if (result.error) {
      break;
    }
    guard += 1;
  }
}

function buildClientState(session) {
  const league = session ? getLeagueForUser(session.userId) : defaultLeague;
  syncDraftTimer(league);

  const weeks = Array.from({ length: league.tournamentWeeks + 1 }, (_, idx) => idx);
  const currentWeek = league.currentWeek;
  const remainingSeconds = league.draftComplete
    ? 0
    : Math.max(0, Math.ceil((league.turnDeadline - Date.now()) / 1000));
  const myTeam = session ? getTeamForUser(league, session.userId) : null;

  const activeTeams = league.teams.map((team) => {
    const wkScore = team.weeklyScores[String(currentWeek)] || {
      week: currentWeek,
      points: 0,
      result: null,
      starters: team.slots.map((s) => ({
        slot: s.slot,
        id: s.player ? s.player.id : null,
        name: s.player ? s.player.name : 'Empty',
        team: s.player ? s.player.team : '—',
        pos: s.player ? s.player.pos : s.slot,
        points: currentWeek >= 1 && s.player ? getPlayerPointsForWeek(s.player.id, currentWeek) : 0,
      })),
    };

    return {
      id: team.id,
      ownerId: team.ownerId,
      ownerName: team.ownerName,
      name: team.name,
      initials: team.initials,
      slots: team.slots,
      bench: team.bench,
      weeklyLineups: team.weeklyLineups,
      weeklyScores: team.weeklyScores,
      currentWeekScore: wkScore,
      seasonPoints: team.seasonPoints,
      wins: team.wins,
      losses: team.losses,
    };
  });

  const canEditRules = Boolean(
    session &&
      !league.started &&
      (!league.commissionerUserId || String(league.commissionerUserId) === String(session.userId))
  );

  const availableLeagues = Array.from(leagues.values()).map((lg) => {
    const userJoined = session ? lg.teams.some((t) => String(t.ownerId) === String(session.userId)) : false;
    const isCreator = Boolean(session && lg.commissionerUserId && String(lg.commissionerUserId) === String(session.userId));
    return {
      leagueId: lg.leagueId,
      joinCode: lg.joinCode,
      leagueName: lg.leagueName,
      formatMode: lg.formatMode,
      teamCount: lg.teams.length,
      maxTeams: lg.maxTeams,
      tournamentWeeks: lg.tournamentWeeks,
      started: lg.started,
      isCurrent: lg.leagueId === league.leagueId,
      userJoined: userJoined,
      isCreator: isCreator,
    };
  });

  return {
    authenticated: Boolean(session),
    user: session
      ? {
          id: session.userId,
          name: session.name,
          email: session.email,
          initials: session.initials,
          teamId: myTeam ? myTeam.id : null,
          teamName: myTeam ? myTeam.name : null,
        }
      : null,
    availableLeagues: availableLeagues,
    league: {
      leagueId: league.leagueId,
      joinCode: league.joinCode,
      leagueName: league.leagueName,
      commissionerUserId: league.commissionerUserId,
      canEditRules: canEditRules,
      formatMode: league.formatMode,
      maxTeams: league.maxTeams,
      maxSupportedTeams: MAX_TEAMS,
      maxPlayersPerTeam: league.maxPlayersPerTeam,
      tournamentWeeks: league.tournamentWeeks,
      maxSupportedWeeks: MAX_SUPPORTED_WEEKS,
      started: league.started,
      draftComplete: league.draftComplete,
      currentWeek: currentWeek,
      availableWeeks: weeks,
      pickNumber: league.pickNumber,
      currentTurnTeamId: league.currentTurnTeamId,
      remainingSeconds: remainingSeconds,
      draftedIds: league.draftedIds,
      draftHistory: league.draftHistory,
      slotCounts: league.slotCounts,
      teams: activeTeams,
    },
  };
}

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const mode = String(req.body.mode || 'login').toLowerCase();
  const nameInput = String(req.body.name || '').trim();

  if (!email) {
    return res.status(400).json({ error: 'Email is required.' });
  }

  let account = accounts.find((a) => a.email.toLowerCase() === email);

  if (mode === 'signup') {
    if (account) {
      return res.status(409).json({ error: 'An account with that email already exists. Switch to Log In.' });
    }
    const displayName = nameInput || email.split('@')[0] || 'Manager';
    account = {
      id: `user-${crypto.randomBytes(4).toString('hex')}`,
      email: email,
      password: password || 'password123',
      name: displayName,
      initials: makeInitials(displayName),
    };
    accounts.push(account);
  } else {
    if (!account) {
      return res.status(401).json({ error: 'Account not found. Use Sign Up to create your account first.' });
    }
    if (account.password !== password) {
      return res.status(401).json({ error: 'Invalid password.' });
    }
  }

  const token = crypto.randomBytes(16).toString('hex');
  const session = {
    token: token,
    userId: account.id,
    email: account.email,
    name: account.name,
    initials: account.initials,
  };
  sessions.set(token, session);

  res.json({
    token: token,
    state: buildClientState(session),
  });
});

app.post('/api/auth/logout', (req, res) => {
  const token = req.headers['x-session-token'];
  if (token) {
    sessions.delete(String(token));
  }
  res.json({ state: buildClientState(null) });
});

app.get('/api/state', (req, res) => {
  const session = getSessionFromReq(req);
  res.json(buildClientState(session));
});

app.post('/api/league/new', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const created = createLeagueRecord(session.userId, req.body || {});
  userActiveLeague.set(String(session.userId), created.leagueId);

  res.json({
    leagueId: created.leagueId,
    joinCode: created.joinCode,
    state: buildClientState(session),
  });
});

app.post('/api/league/switch', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const targetId = String(req.body.leagueId || '').trim();
  const targetCode = String(req.body.joinCode || '').trim().toUpperCase();

  let targetLeague = null;
  if (targetId && leagues.has(targetId)) {
    targetLeague = leagues.get(targetId);
  } else if (targetCode) {
    targetLeague = Array.from(leagues.values()).find(
      (lg) => String(lg.joinCode).toUpperCase() === targetCode
    );
  }

  if (!targetLeague) {
    return res.status(404).json({ error: 'League not found. Check the league code and try again.' });
  }

  userActiveLeague.set(String(session.userId), targetLeague.leagueId);
  res.json({ state: buildClientState(session) });
});

app.post('/api/league/leave', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const leagueId = String(req.body.leagueId || '').trim();
  const league = leagueId && leagues.has(leagueId)
    ? leagues.get(leagueId)
    : getLeagueForUser(session.userId);

  if (!league || !leagues.has(league.leagueId)) {
    return res.status(404).json({ error: 'League not found.' });
  }

  const teamIndex = league.teams.findIndex((team) => String(team.ownerId) === String(session.userId));
  if (teamIndex === -1) {
    return res.status(400).json({ error: 'You are not a member of this league.' });
  }

  const removedTeam = league.teams.splice(teamIndex, 1)[0];
  if (league.currentTurnTeamId === removedTeam.id) {
    league.currentTurnTeamId = league.teams.length > 0
      ? league.teams[Math.min(teamIndex, league.teams.length - 1)].id
      : null;
  }

  const fallbackLeague = Array.from(leagues.values()).find((lg) =>
    lg.leagueId !== league.leagueId && lg.teams.some((t) => String(t.ownerId) === String(session.userId))
  );
  if (fallbackLeague) {
    userActiveLeague.set(String(session.userId), fallbackLeague.leagueId);
  } else {
    userActiveLeague.delete(String(session.userId));
  }

  res.json({
    leftLeagueId: league.leagueId,
    state: buildClientState(session),
  });
});

app.post('/api/league/delete', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const leagueId = String(req.body.leagueId || '').trim();
  const league = leagueId && leagues.has(leagueId)
    ? leagues.get(leagueId)
    : getLeagueForUser(session.userId);

  if (!league || !leagues.has(league.leagueId)) {
    return res.status(404).json({ error: 'League not found.' });
  }

  if (!league.commissionerUserId || String(league.commissionerUserId) !== String(session.userId)) {
    return res.status(403).json({ error: 'Only the league creator can delete this league.' });
  }

  leagues.delete(league.leagueId);
  for (const [userId, activeLeagueId] of userActiveLeague.entries()) {
    if (activeLeagueId === league.leagueId) {
      userActiveLeague.delete(userId);
    }
  }

  res.json({
    deletedLeagueId: league.leagueId,
    state: buildClientState(session),
  });
});

app.post('/api/league/create', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const league = getLeagueForUser(session.userId);

  if (league.started) {
    return res.status(400).json({ error: 'League settings are locked because the draft/league has already started.' });
  }

  if (league.commissionerUserId && String(league.commissionerUserId) !== String(session.userId)) {
    return res.status(403).json({ error: 'Only the manager who created the league can change its rules.' });
  }

  const nextName = String(req.body.leagueName ?? league.leagueName).trim() || 'Custom Fantasy League';
  const nextFormat = req.body.formatMode === 'Tournament' ? 'Tournament' : 'Head-to-Head';
  const rawWeeks = Number(req.body.tournamentWeeks ?? league.tournamentWeeks);
  const clampedWeeks = Math.min(
    MAX_SUPPORTED_WEEKS,
    Math.max(1, Number.isFinite(rawWeeks) ? Math.round(rawWeeks) : 3)
  );

  const rawMaxTeams = Number(req.body.maxTeams ?? league.maxTeams);
  const clampedTeams = Math.min(
    MAX_TEAMS,
    Math.max(2, Number.isFinite(rawMaxTeams) ? Math.round(rawMaxTeams) : 2)
  );

  const rawMaxPlayers = Number(req.body.maxPlayersPerTeam ?? league.maxPlayersPerTeam);
  const clampedPlayers = Math.min(
    25,
    Math.max(1, Number.isFinite(rawMaxPlayers) ? Math.round(rawMaxPlayers) : 14)
  );

  const nextSlots =
    Array.isArray(req.body.slotCounts) && req.body.slotCounts.length === 7
      ? req.body.slotCounts.map((n) => Math.max(0, Math.min(12, Number(n) || 0)))
      : [...league.slotCounts];

  const existingTeams = league.teams.slice(0, clampedTeams).map((t) => ({
    ...t,
    slots: makeInitialSlots(nextSlots),
    bench: [],
  }));

  league.leagueName = nextName;
  league.commissionerUserId = session.userId;
  league.formatMode = nextFormat;
  league.maxTeams = clampedTeams;
  league.maxPlayersPerTeam = clampedPlayers;
  league.tournamentWeeks = clampedWeeks;
  league.currentWeek = 0;
  league.draftComplete = false;
  league.slotCounts = nextSlots;
  league.teams = existingTeams;
  league.currentTurnTeamId = existingTeams.length > 0 ? existingTeams[0].id : null;
  league.turnDeadline = Date.now() + DRAFT_TIMER_SECONDS * 1000;

  res.json({ state: buildClientState(session) });
});

app.post('/api/league/join', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const customTeamName = String(req.body.teamName || '').trim();
  if (!customTeamName) {
    return res.status(400).json({ error: 'Enter a team name to join the league.' });
  }

  const codeInput = String(req.body.joinCode || '').trim().toUpperCase();
  let league = getLeagueForUser(session.userId);

  if (codeInput) {
    const matchedLeague = Array.from(leagues.values()).find(
      (lg) => String(lg.joinCode).toUpperCase() === codeInput
    );
    if (!matchedLeague) {
      return res.status(404).json({ error: `No league found with code "${codeInput}".` });
    }
    league = matchedLeague;
    userActiveLeague.set(String(session.userId), league.leagueId);
  }

  const existingTeam = getTeamForUser(league, session.userId);
  if (existingTeam) {
    if (!league.started) {
      existingTeam.name = customTeamName;
      existingTeam.initials = makeInitials(customTeamName);
    }
    return res.json({ state: buildClientState(session) });
  }

  if (league.started) {
    return res.status(400).json({ error: 'Cannot join after the league has already started.' });
  }

  if (league.teams.length >= league.maxTeams) {
    return res.status(400).json({ error: `League is full (${league.maxTeams}/${league.maxTeams} teams).` });
  }

  if (!league.commissionerUserId) {
    league.commissionerUserId = session.userId;
  }

  const newTeam = {
    id: `team-${crypto.randomBytes(4).toString('hex')}`,
    ownerId: session.userId,
    ownerName: session.name,
    name: customTeamName,
    initials: makeInitials(customTeamName),
    slots: makeInitialSlots(league.slotCounts),
    bench: [],
    weeklyLineups: {},
    weeklyScores: {},
    seasonPoints: 0,
    wins: 0,
    losses: 0,
  };

  league.teams.push(newTeam);
  if (!league.currentTurnTeamId) {
    league.currentTurnTeamId = newTeam.id;
  }

  res.json({ state: buildClientState(session) });
});

app.post('/api/league/start', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in first.' });
  }

  const league = getLeagueForUser(session.userId);

  if (league.teams.length < 2) {
    return res.status(400).json({ error: 'At least 2 teams must join before starting the league and draft.' });
  }

  if (!league.started) {
    league.started = true;
    league.currentWeek = 0;
    league.draftComplete = checkAllTeamsDrafted(league);
    if (!league.draftComplete && !league.currentTurnTeamId) {
      league.currentTurnTeamId = league.teams[0].id;
    }
    league.turnDeadline = Date.now() + DRAFT_TIMER_SECONDS * 1000;
    evaluateWeekScores(league, 0);
  }

  res.json({ state: buildClientState(session) });
});

app.post('/api/draft/pick', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in to draft.' });
  }

  const league = getLeagueForUser(session.userId);
  syncDraftTimer(league);

  if (!league.started) {
    return res.status(400).json({ error: 'Start the league first before drafting.' });
  }

  if (league.draftComplete || checkAllTeamsDrafted(league)) {
    league.draftComplete = true;
    league.currentTurnTeamId = null;
    return res.status(400).json({ error: 'Everyone has finished drafting all their players.' });
  }

  const activeTeam = league.teams.find((t) => t.id === league.currentTurnTeamId);
  if (!activeTeam) {
    return res.status(400).json({ error: 'No active team on the clock.' });
  }

  if (String(activeTeam.ownerId) !== String(session.userId)) {
    return res.status(403).json({ error: `It is ${activeTeam.name} (${activeTeam.ownerName})'s turn to draft.` });
  }

  const isAutoPick = Boolean(req.body.autoPick);
  const requestedId = req.body.playerId ? String(req.body.playerId) : null;
  const result = executeDraftPickInternal(league, requestedId, isAutoPick);

  if (result.error) {
    return res.status(400).json({ error: result.error });
  }

  res.json({
    picked: result.picked,
    placement: result.placement,
    draftComplete: league.draftComplete,
    state: buildClientState(session),
  });
});

app.post('/api/free-agent/swap', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Not signed in.' });
  }

  const league = getLeagueForUser(session.userId);
  if (!league.started || !league.draftComplete) {
    return res.status(400).json({ error: 'Free agent swaps unlock after the draft is complete.' });
  }

  const team = getTeamForUser(league, session.userId);
  if (!team) {
    return res.status(400).json({ error: 'You do not have a team in this league.' });
  }

  const addPlayerId = String(req.body.addPlayerId || '');
  const dropPlayerId = String(req.body.dropPlayerId || '');
  if (!addPlayerId || !dropPlayerId) {
    return res.status(400).json({ error: 'Select both a free agent to add and a roster player to drop.' });
  }

  if (league.draftedIds.map(String).includes(addPlayerId)) {
    return res.status(400).json({ error: 'That player is already on a roster.' });
  }

  const allPlayers = buildMergedDraftPlayers();
  const freeAgent = allPlayers.find((p) => String(p.id) === addPlayerId);
  if (!freeAgent) {
    return res.status(404).json({ error: 'Free agent not found.' });
  }

  const rawPos = String(freeAgent.pos || 'FLEX').toUpperCase();
  const faPos = rawPos === 'FB' ? 'RB' : rawPos;

  const slotIdx = team.slots.findIndex((s) => s.player && String(s.player.id) === dropPlayerId);
  const benchIdx = team.bench.findIndex((p) => String(p.id) === dropPlayerId);

  if (slotIdx === -1 && benchIdx === -1) {
    return res.status(400).json({ error: 'Player to drop was not found on your roster.' });
  }

  if (slotIdx !== -1) {
    const slotType = team.slots[slotIdx].slot;
    if (!canFillSlot(slotType, faPos)) {
      return res.status(400).json({
        error: `${freeAgent.name} (${faPos}) cannot directly replace a ${slotType} starter slot. Swap with a bench player or matching position.`,
      });
    }
    team.slots[slotIdx].player = {
      id: String(freeAgent.id),
      name: freeAgent.name,
      team: freeAgent.team || 'FA',
      pos: faPos,
      proj: Number(freeAgent.proj || 0),
    };
  } else {
    team.bench[benchIdx] = {
      id: String(freeAgent.id),
      name: freeAgent.name,
      team: freeAgent.team || 'FA',
      pos: faPos,
      proj: Number(freeAgent.proj || 0),
    };
  }

  league.draftedIds = league.draftedIds.filter((id) => String(id) !== dropPlayerId);
  league.draftedIds.push(addPlayerId);

  saveLineupSnapshotForWeek(team, league.currentWeek);
  evaluateWeekScores(league, league.currentWeek);

  return res.json({
    ok: true,
    added: freeAgent,
    state: buildClientState(session),
  });
});

app.post('/api/roster/swap', (req, res) => {
  const session = getSessionFromReq(req);
  if (!session) {
    return res.status(401).json({ error: 'Please log in to edit lineup.' });
  }

  const league = getLeagueForUser(session.userId);
  const team = getTeamForUser(league, session.userId);
  if (!team) {
    return res.status(404).json({ error: 'Join the league with a team first.' });
  }

  const slotIndex = Number(req.body.slotIndex);
  const benchIndex = Number(req.body.benchIndex);
  const slotObj = team.slots[slotIndex];
  const benchPlayer = team.bench[benchIndex];

  if (!slotObj || !benchPlayer) {
    return res.status(400).json({ error: 'Invalid slot or bench selection.' });
  }

  if (!canFillSlot(slotObj.slot, benchPlayer.pos)) {
    return res.status(400).json({ error: `${benchPlayer.name} (${benchPlayer.pos}) cannot play ${slotObj.slot}.` });
  }

  const previousStarter = slotObj.player;
  slotObj.player = benchPlayer;
  if (previousStarter) {
    team.bench[benchIndex] = previousStarter;
  } else {
    team.bench.splice(benchIndex, 1);
  }

  saveLineupSnapshotForWeek(team, league.currentWeek);
  evaluateWeekScores(league, league.currentWeek);

  res.json({ state: buildClientState(session) });
});

app.post('/api/week/step', (req, res) => {
  const session = getSessionFromReq(req);
  const league = session ? getLeagueForUser(session.userId) : defaultLeague;
  const delta = Number(req.body.delta || 0);
  const minWeek = 0;
  const maxWeek = league.tournamentWeeks;

  league.teams.forEach((team) => {
    saveLineupSnapshotForWeek(team, league.currentWeek);
  });
  evaluateWeekScores(league, league.currentWeek);

  const nextWeek = Math.min(maxWeek, Math.max(minWeek, league.currentWeek + delta));
  league.currentWeek = nextWeek;

  league.teams.forEach((team) => {
    if (!team.weeklyLineups[String(nextWeek)]) {
      saveLineupSnapshotForWeek(team, nextWeek);
    }
  });
  evaluateWeekScores(league, nextWeek);

  res.json({
    week: nextWeek,
    minWeek: minWeek,
    maxWeek: maxWeek,
    state: buildClientState(session),
  });
});

app.get('/api/players', (req, res) => {
  try {
    const players = buildMergedDraftPlayers();
    res.json({ players });
  } catch (err) {
    console.error('Failed to load players:', err);
    res.status(500).json({ error: 'Unable to load players' });
  }
});

app.get('/api/draft-board', (req, res) => {
  try {
    const players = buildMergedDraftPlayers();
    res.json({ players });
  } catch (err) {
    console.error('Failed to load draft board:', err);
    res.status(500).json({ error: 'Unable to load draft_board.json' });
  }
});

app.get('/api/weekly-stats', (req, res) => {
  try {
    const allStats = readJsonFile(weeklyStatsPath, []);
    const weekFilter = req.query.week ? Number(req.query.week) : null;
    const playerFilter = req.query.espnId ? String(req.query.espnId) : null;
    const posFilter = req.query.pos ? String(req.query.pos).toUpperCase() : null;

    const filtered = allStats
      .filter((item) => {
        if (weekFilter !== null && Number(item.week) !== weekFilter) {
          return false;
        }
        if (playerFilter !== null && String(item.espnId) !== playerFilter) {
          return false;
        }
        if (posFilter !== null && String(item.position || item.pos || '').toUpperCase() !== posFilter) {
          return false;
        }
        return true;
      })
      .map(normalizeWeekStatEntry);

    res.json({ stats: filtered });
  } catch (err) {
    console.error('Failed to load weekly_stats.json:', err);
    res.status(500).json({ error: 'Unable to load weekly_stats.json' });
  }
});

app.get('/api/players/:id/gamelog', (req, res) => {
  try {
    const playerId = String(req.params.id);
    const allStats = readJsonFile(weeklyStatsPath, []);
    const draftBoard = readJsonFile(draftBoardPath, []);

    const weeks = allStats
      .filter((entry) => String(entry.espnId ?? entry.playerId ?? entry.id ?? '') === playerId)
      .map(normalizeWeekStatEntry)
      .sort((a, b) => Number(a.week || 0) - Number(b.week || 0));

    const summary = draftBoard.find((entry) => String(entry.espnId ?? entry.id ?? '') === playerId) || null;

    if (weeks.length === 0 && !summary) {
      return res.status(404).json({ error: 'Player stats not found' });
    }

    const first = weeks[0] || summary;

    res.json({
      id: playerId,
      name: (summary && summary.name) || first.name || `Player ${playerId}`,
      pos: (summary && (summary.position || summary.pos)) || first.position || first.pos || 'FLEX',
      team: (summary && summary.team) || first.team || 'FA',
      summary: summary,
      weeks: weeks,
    });
  } catch (err) {
    console.error('Failed to load player gamelog:', err);
    res.status(500).json({ error: 'Unable to load player gamelog' });
  }
});

app.get('/api/games', (req, res) => {
  try {
    const games = readJsonFile(gamesInfoPath, []);
    const weekFilter = req.query.week ? Number(req.query.week) : null;

    const filtered = weekFilter !== null
      ? games.filter((game) => Number(game.week) === weekFilter)
      : games;

    res.json({ games: filtered });
  } catch (err) {
    console.error('Failed to load games_info.json:', err);
    res.status(500).json({ error: 'Unable to load games_info.json' });
  }
});

app.use(express.static(publicDirectory));

app.use((req, res) => {
  res.sendFile(path.join(publicDirectory, 'index.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running at http://localhost:${PORT}`);
});