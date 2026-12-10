const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
    user: 'postgres',
    host: 'localhost',
    database: 'fantasy_db',
    password: 'abc123',
    port: 5432,
});

function toSafeNumber(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '' || rawValue === '-') {
        return 0;
    }

    const numericValue = Number(rawValue);
    if (Number.isNaN(numericValue) || !Number.isFinite(numericValue)) {
        return 0;
    }

    return numericValue;
}

function parseMadeAttemptPair(rawValue) {
    if (rawValue === null || rawValue === undefined || rawValue === '' || rawValue === '-') {
        return { made: 0, att: 0 };
    }

    if (typeof rawValue === 'number') {
        const safeNum = Number.isFinite(rawValue) ? rawValue : 0;
        return { made: safeNum, att: safeNum };
    }

    const str = String(rawValue).trim();
    if (str.includes('-')) {
        const parts = str.split('-');
        return {
            made: toSafeNumber(parts[0]),
            att: toSafeNumber(parts[1])
        };
    }

    const singleNum = toSafeNumber(str);
    return { made: singleNum, att: singleNum };
}

function normalizePosition(rawPosition) {
    const upperPos = (rawPosition || '').trim().toUpperCase();
    if (upperPos === 'FB') {
        return 'RB';
    }
    return upperPos || 'UNKNOWN';
}

function calculateFantasyPoints(position, stats) {
    let points = 0;

    if (position === 'QB') {
        points += stats.passingYards * 0.04;
        points += stats.passingTouchdowns * 4;
        points += stats.interceptions * -2;
        points += stats.rushingYards * 0.1;
        points += stats.rushingTouchdowns * 6;
    } else if (position === 'RB' || position === 'WR' || position === 'TE') {
        points += stats.rushingYards * 0.1;
        points += stats.rushingTouchdowns * 6;
        points += stats.receptions * 1; // Adjust to 0.5 for half-PPR or 0 for standard
        points += stats.receivingYards * 0.1;
        points += stats.receivingTouchdowns * 6;
    } else if (position === 'K') {
        points += stats.fieldGoalsMade * 3;
        points += stats.extraPointsMade * 1;
    }

    return Number(points.toFixed(2));
}

async function buildDraftAndWeeklyStats() {
    const client = await pool.connect();

    try {
        const query = `
            SELECT p.espn_id, p.name, p.position, p.sleeper_id, g.season, g.gamelog_data
            FROM players p
            JOIN gamelogs g ON p.espn_id = g.espn_id;
        `;
        const result = await client.query(query);

        const weeklyRecords = [];
        const draftBoard = [];

        for (const row of result.rows) {
            const gamelog = row.gamelog_data;
            if (!gamelog || !Array.isArray(gamelog.seasonTypes)) {
                continue;
            }

            const position = normalizePosition(row.position);
            const statNames = Array.isArray(gamelog.names) ? gamelog.names : [];
            const eventsMeta = gamelog.events || {};

            let playerTeam = 'FA';
            for (const eventId of Object.keys(eventsMeta)) {
                const meta = eventsMeta[eventId];
                if (meta && meta.team && meta.team.abbreviation) {
                    playerTeam = meta.team.abbreviation;
                    break;
                }
            }

            // Group by eventId so multiple categories in the same game combine cleanly
            const gamesByEventId = new Map();

            for (const seasonType of gamelog.seasonTypes) {
                const categories = Array.isArray(seasonType.categories) ? seasonType.categories : [];

                for (const category of categories) {
                    const categoryStatNames = Array.isArray(category.names) && category.names.length > 0
                        ? category.names
                        : (Array.isArray(category.labels) && category.labels.length > 0 ? category.labels : statNames);

                    if (!Array.isArray(category.events)) {
                        continue;
                    }

                    for (const event of category.events) {
                        const eventId = String(event.eventId);
                        const meta = eventsMeta[eventId] || {};

                        if (!gamesByEventId.has(eventId)) {
                            const rawDate = meta.gameDate || event.gameDate || event.date || '';
                            const formattedDate = rawDate ? rawDate.split('T')[0] : 'TBD';
                            const weekNumber = meta.week || event.week || null;
                            const opponentAbbr = (meta.opponent && meta.opponent.abbreviation)
                                ? meta.opponent.abbreviation
                                : ((event.opponent && event.opponent.abbreviation) ? event.opponent.abbreviation : '');
                            const homeAway = meta.atVs || 'vs';

                            gamesByEventId.set(eventId, {
                                espnId: String(row.espn_id),
                                sleeperId: row.sleeper_id || null,
                                name: row.name,
                                position: position,
                                team: (meta.team && meta.team.abbreviation) ? meta.team.abbreviation : playerTeam,
                                season: row.season || 2026,
                                week: weekNumber,
                                gameId: eventId,
                                date: formattedDate,
                                opponent: opponentAbbr,
                                homeAway: homeAway,
                                rawMap: {}
                            });
                        }

                        const gameEntry = gamesByEventId.get(eventId);
                        const eventStats = Array.isArray(event.stats) ? event.stats : [];

                        for (let i = 0; i < categoryStatNames.length; i++) {
                            const statKey = categoryStatNames[i];
                            const rawVal = eventStats[i];
                            if (rawVal !== undefined) {
                                gameEntry.rawMap[statKey] = toSafeNumber(rawVal);
                                if (typeof rawVal === 'string' && rawVal.includes('-')) {
                                    gameEntry.rawMap[`__pair_${statKey}`] = parseMadeAttemptPair(rawVal);
                                }
                            }
                        }
                    }
                }
            }

            const seasonTotals = {
                passingYards: 0,
                passingTouchdowns: 0,
                interceptions: 0,
                rushingAttempts: 0,
                rushingYards: 0,
                rushingTouchdowns: 0,
                receptions: 0,
                receivingYards: 0,
                receivingTouchdowns: 0,
                fieldGoalsMade: 0,
                fieldGoalAttempts: 0,
                extraPointsMade: 0,
                extraPointAttempts: 0,
                totalKickingPoints: 0,
                fantasyPoints: 0
            };

            let gamesPlayed = 0;

            for (const game of gamesByEventId.values()) {
                const raw = game.rawMap;
                const combinedTouchdowns = toSafeNumber(raw.touchdowns);
                const rushTds = raw.rushingTouchdowns !== undefined ? toSafeNumber(raw.rushingTouchdowns) : combinedTouchdowns;
                const recTds = raw.receivingTouchdowns !== undefined ? toSafeNumber(raw.receivingTouchdowns) : 0;

                const fgPair = raw['__pair_fieldGoalsMade-fieldGoalAttempts']
                    || parseMadeAttemptPair(raw['fieldGoalsMade-fieldGoalAttempts']);
                const xpPair = raw['__pair_extraPointsMade-extraPointAttempts']
                    || parseMadeAttemptPair(raw['extraPointsMade-extraPointAttempts']);

                const fgMade = raw.fieldGoalsMade !== undefined ? toSafeNumber(raw.fieldGoalsMade) : fgPair.made;
                const fgAtt = raw.fieldGoalAttempts !== undefined
                    ? toSafeNumber(raw.fieldGoalAttempts)
                    : (raw.fieldGoalsAttempted !== undefined ? toSafeNumber(raw.fieldGoalsAttempted) : fgPair.att);

                const xpMade = raw.extraPointsMade !== undefined ? toSafeNumber(raw.extraPointsMade) : xpPair.made;
                const xpAtt = raw.extraPointAttempts !== undefined
                    ? toSafeNumber(raw.extraPointAttempts)
                    : (raw.extraPointsAttempted !== undefined ? toSafeNumber(raw.extraPointsAttempted) : xpPair.att);

                const stats = {
                    completions: toSafeNumber(raw.completions),
                    passingAttempts: toSafeNumber(raw.passingAttempts),
                    passingYards: toSafeNumber(raw.passingYards),
                    passingTouchdowns: toSafeNumber(raw.passingTouchdowns),
                    interceptions: toSafeNumber(raw.interceptions),
                    rushingAttempts: toSafeNumber(raw.rushingAttempts),
                    rushingYards: toSafeNumber(raw.rushingYards),
                    rushingTouchdowns: rushTds,
                    receptions: toSafeNumber(raw.receptions),
                    receivingYards: toSafeNumber(raw.receivingYards),
                    receivingTouchdowns: recTds,
                    fieldGoalsMade: fgMade,
                    fieldGoalAttempts: fgAtt,
                    extraPointsMade: xpMade,
                    extraPointAttempts: xpAtt
                };

                const fantasyPoints = calculateFantasyPoints(position, stats);

                weeklyRecords.push({
                    espnId: game.espnId,
                    sleeperId: game.sleeperId,
                    name: game.name,
                    position: game.position,
                    team: game.team,
                    season: game.season,
                    week: game.week,
                    gameId: game.gameId,
                    date: game.date,
                    opponent: game.opponent,
                    homeAway: game.homeAway,
                    stats: stats,
                    fantasyPoints: fantasyPoints
                });

                gamesPlayed += 1;
                seasonTotals.passingYards += stats.passingYards;
                seasonTotals.passingTouchdowns += stats.passingTouchdowns;
                seasonTotals.interceptions += stats.interceptions;
                seasonTotals.rushingAttempts += stats.rushingAttempts;
                seasonTotals.rushingYards += stats.rushingYards;
                seasonTotals.rushingTouchdowns += stats.rushingTouchdowns;
                seasonTotals.receptions += stats.receptions;
                seasonTotals.receivingYards += stats.receivingYards;
                seasonTotals.receivingTouchdowns += stats.receivingTouchdowns;
                seasonTotals.fieldGoalsMade += stats.fieldGoalsMade;
                seasonTotals.fieldGoalAttempts += stats.fieldGoalAttempts;
                seasonTotals.extraPointsMade += stats.extraPointsMade;
                seasonTotals.extraPointAttempts += stats.extraPointAttempts;
                seasonTotals.totalKickingPoints += position === 'K'
                    ? stats.fieldGoalsMade * 3 + stats.extraPointsMade
                    : 0;
                seasonTotals.fantasyPoints = Number((seasonTotals.fantasyPoints + fantasyPoints).toFixed(2));
            }

            const avgFantasyPoints = gamesPlayed > 0
                ? Number((seasonTotals.fantasyPoints / gamesPlayed).toFixed(2))
                : 0;

            draftBoard.push({
                espnId: String(row.espn_id),
                sleeperId: row.sleeper_id || null,
                name: row.name,
                position: position,
                team: playerTeam,
                gamesPlayed: gamesPlayed,
                avgFantasyPoints: avgFantasyPoints,
                seasonTotals: seasonTotals
            });
        }

        draftBoard.sort((a, b) => b.seasonTotals.fantasyPoints - a.seasonTotals.fantasyPoints);

        fs.writeFileSync(path.join(__dirname, 'weekly_stats.json'), JSON.stringify(weeklyRecords, null, 2));
        fs.writeFileSync(path.join(__dirname, 'draft_board.json'), JSON.stringify(draftBoard, null, 2));

        console.log(`Exported ${weeklyRecords.length} weekly player-game records and ${draftBoard.length} draft board entries.`);
    } catch (err) {
        console.error('Error building draft stats:', err);
    } finally {
        client.release();
        await pool.end();
    }
}

buildDraftAndWeeklyStats();
