/**
 * game_logic.js
 * 라운딩 통계 계산, 좌충우돌 순위/이월/강등 로직,
 * 샷 기록 기반 홀 자동 집계 및 에이밍·컨택·공방향·구질·클럽별 통계
 */

import {
  CLUB_CODES,
  LIE_CODES,
  AIMING_CODES,
  CONTACT_CODES,
  DIRECTION_CODES,
  CURVE_CODES,
  PENALTY_CODES,
  getResultSpotLabel
} from './codes.js';

export function calculateRoundStats(holeCards) {
  let playedHoles = 0;
  let totalScore = 0;
  let totalParPlayed = 0;
  let totalPutts = 0;
  let puttHoles = 0;

  let firHit = 0;
  let firOpps = 0;
  let girHit = 0;
  let girOpps = 0;

  const distribution = {
    eagleOrBetter: 0,
    birdie: 0,
    par: 0,
    bogey: 0,
    doubleBogey: 0,
    tripleOrWorse: 0
  };

  for (const h of holeCards) {
    if (h.my_score != null) {
      playedHoles += 1;
      const score = Number(h.my_score);
      const par = Number(h.par || 4);
      totalScore += score;
      totalParPlayed += par;

      const diff = score - par;
      if (diff <= -2) distribution.eagleOrBetter += 1;
      else if (diff === -1) distribution.birdie += 1;
      else if (diff === 0) distribution.par += 1;
      else if (diff === 1) distribution.bogey += 1;
      else if (diff === 2) distribution.doubleBogey += 1;
      else distribution.tripleOrWorse += 1;

      girOpps += 1;
      if (Number(h.gir) === 1) girHit += 1;

      if (par >= 4 && h.fir !== null && h.fir !== undefined) {
        firOpps += 1;
        if (Number(h.fir) === 1) firHit += 1;
      }
    }

    if (h.putts != null) {
      totalPutts += Number(h.putts);
      puttHoles += 1;
    }
  }

  return {
    playedHoles,
    totalScore,
    toPar: totalScore - totalParPlayed,
    totalPutts,
    avgPuttsPerHole: puttHoles > 0 ? Math.round((totalPutts / puttHoles) * 10) / 10 : null,
    fir: {
      hits: firHit,
      opportunities: firOpps,
      rate: firOpps > 0 ? Math.round((firHit / firOpps) * 100) : null
    },
    gir: {
      hits: girHit,
      opportunities: girOpps,
      rate: girOpps > 0 ? Math.round((girHit / girOpps) * 100) : null
    },
    distribution
  };
}

export function resolvePartnerIndex(holeCard) {
  if (holeCard.my_partner != null && [1, 2, 3].includes(Number(holeCard.my_partner))) {
    return Number(holeCard.my_partner);
  }
  const hNo = Number(holeCard.hole_no || 1);
  if (hNo <= 6) return 1;
  if (hNo <= 12) return 2;
  return 3;
}

export function calculateJwachongudol(holeCards, playerNames) {
  const sorted = [...holeCards].sort((a, b) => a.hole_no - b.hole_no);

  const totals = { my: 0, comp1: 0, comp2: 0, comp3: 0 };
  const segments = {
    1: { my: 0, comp1: 0, comp2: 0, comp3: 0 },
    2: { my: 0, comp1: 0, comp2: 0, comp3: 0 },
    3: { my: 0, comp1: 0, comp2: 0, comp3: 0 }
  };

  let carryOver = 0;
  const holeResults = [];

  for (const h of sorted) {
    const segIdx = h.hole_no <= 6 ? 1 : h.hole_no <= 12 ? 2 : 3;
    const adj = Number(h.manual_adj || 0);
    if (adj !== 0) {
      totals.my += adj;
      segments[segIdx].my += adj;
    }

    if (
      h.my_score == null ||
      h.comp1_score == null ||
      h.comp2_score == null ||
      h.comp3_score == null
    ) {
      holeResults.push({
        hole_no: h.hole_no,
        played: false,
        winner_team: null,
        carry_over_next: carryOver
      });
      continue;
    }

    const net = {
      my: Number(h.my_score) - Number(h.my_game_handi || 0),
      comp1: Number(h.comp1_score) - Number(h.comp1_game_handi || 0),
      comp2: Number(h.comp2_score) - Number(h.comp2_game_handi || 0),
      comp3: Number(h.comp3_score) - Number(h.comp3_game_handi || 0)
    };

    const partnerIdx = resolvePartnerIndex(h);
    const partnerKey = `comp${partnerIdx}`;
    const oppKeys = ['comp1', 'comp2', 'comp3'].filter((k) => k !== partnerKey);

    const myTeamSum = net.my + net[partnerKey];
    const oppTeamSum = net[oppKeys[0]] + net[oppKeys[1]];

    const stake = 1 + carryOver;
    let winnerTeam = 'TIE';

    if (myTeamSum < oppTeamSum) {
      winnerTeam = 'MY_TEAM';
      totals.my += stake;
      totals[partnerKey] += stake;
      segments[segIdx].my += stake;
      segments[segIdx][partnerKey] += stake;
      carryOver = 0;
    } else if (oppTeamSum < myTeamSum) {
      winnerTeam = 'OPP_TEAM';
      totals[oppKeys[0]] += stake;
      totals[oppKeys[1]] += stake;
      segments[segIdx][oppKeys[0]] += stake;
      segments[segIdx][oppKeys[1]] += stake;
      carryOver = 0;
    } else {
      carryOver += 1;
    }

    holeResults.push({
      hole_no: h.hole_no,
      played: true,
      winner_team: winnerTeam,
      carry_over_next: carryOver
    });
  }

  const rawList = [
    { key: 'my', name: playerNames.me || '나', points: totals.my },
    { key: 'comp1', name: playerNames.comp1 || '동반자1', points: totals.comp1 },
    { key: 'comp2', name: playerNames.comp2 || '동반자2', points: totals.comp2 },
    { key: 'comp3', name: playerNames.comp3 || '동반자3', points: totals.comp3 }
  ];

  const freq = {};
  rawList.forEach((p) => {
    freq[p.points] = (freq[p.points] || 0) + 1;
  });

  const nonTied = rawList
    .filter((p) => freq[p.points] === 1)
    .sort((a, b) => b.points - a.points);
  const tied = rawList
    .filter((p) => freq[p.points] > 1)
    .sort((a, b) => b.points - a.points);

  const standings = [];
  let rankCursor = 1;
  nonTied.forEach((p) => {
    standings.push({ ...p, rank: rankCursor++, is_demoted: false });
  });
  tied.forEach((p) => {
    standings.push({ ...p, rank: 4, is_demoted: true });
  });

  const resultLabel =
    nonTied.length === 0
      ? '승자 없음 (전원 동률)'
      : `1위: ${standings[0].name} (${standings[0].points}점)`;

  return {
    holeResults,
    segments,
    ranking: {
      standings,
      result_label: resultLabel
    }
  };
}

export function deriveHoleMetricsFromShots(par, shots) {
  if (!shots || shots.length === 0) return null;

  const sorted = [...shots].sort((a, b) => a.shot_no - b.shot_no);
  const totalPenalties = sorted.reduce((acc, s) => acc + Number(s.penalty || 0), 0);
  const totalScore = sorted.length + totalPenalties;
  const putts = sorted.filter((s) => Number(s.club) === 90).length;

  let fir = null;
  if (Number(par) >= 4 && sorted[0].result_spot != null && sorted[0].result_spot !== '') {
    fir = Number(sorted[0].result_spot) === 10 ? 1 : 0;
  }

  const targetOnGreenShotNo = Number(par) - 2;
  let gir = 0;
  for (let i = 0; i < sorted.length; i++) {
    const spot = Number(sorted[i].result_spot || 0);
    const isGreen = (spot >= 71 && spot <= 79) || spot === 99;
    const strokeCountAtMoment =
      i + 1 + sorted.slice(0, i + 1).reduce((acc, s) => acc + Number(s.penalty || 0), 0);
    if (isGreen && strokeCountAtMoment <= targetOnGreenShotNo) {
      gir = 1;
      break;
    }
  }

  return {
    my_score: totalScore,
    putts,
    penalty_strokes: totalPenalties,
    fir,
    gir
  };
}

function formatCurveLabel(curveCode) {
  if (!curveCode || !CURVE_CODES[curveCode]) return '-';
  const full = CURVE_CODES[curveCode];
  const koPart = full.split('(')[0].trim();
  return koPart || '-';
}

export function formatShotSingleLine(shot) {
  const dash = '-';
  const club = shot?.club && CLUB_CODES[shot.club] ? CLUB_CODES[shot.club].short : dash;
  const aiming =
    shot?.aiming && AIMING_CODES[shot.aiming] ? AIMING_CODES[shot.aiming].split(' ')[0] : dash;
  const lie = shot?.lie && LIE_CODES[shot.lie] ? LIE_CODES[shot.lie].split(' ')[0] : dash;
  const contact =
    shot?.contact && CONTACT_CODES[shot.contact] ? CONTACT_CODES[shot.contact].split(' ')[0] : dash;
  const dir =
    shot?.target_dir && DIRECTION_CODES[shot.target_dir]
      ? DIRECTION_CODES[shot.target_dir].split(' ')[0]
      : dash;
  const curveCode = shot?.curve || shot?.miss_shape;
  const curve = formatCurveLabel(curveCode);
  const spotLabel = getResultSpotLabel(shot?.result_spot);
  const spot = spotLabel && spotLabel !== '선택 안 함' ? spotLabel : dash;
  const penNum = Number(shot?.penalty || 0);
  const penalty =
    penNum > 0 ? PENALTY_CODES[penNum]?.split(' ')[0] || `+${penNum}벌타` : dash;

  return `${club} | ${aiming} | ${lie} | ${contact} | ${dir} | ${curve} | ${spot} | ${penalty}`;
}

export function getShotFormattedParts(shot) {
  const dash = '-';
  const club = shot?.club && CLUB_CODES[shot.club] ? CLUB_CODES[shot.club].short : dash;
  const aiming =
    shot?.aiming && AIMING_CODES[shot.aiming] ? AIMING_CODES[shot.aiming].split(' ')[0] : dash;
  const lie = shot?.lie && LIE_CODES[shot.lie] ? LIE_CODES[shot.lie].split(' ')[0] : dash;

  const contactCode = shot?.contact ? Number(shot.contact) : null;
  const contact =
    contactCode && CONTACT_CODES[contactCode] ? CONTACT_CODES[contactCode].split(' ')[0] : dash;
  const isTroubleContact = contactCode != null && [3, 4, 7, 8].includes(contactCode);

  const dir =
    shot?.target_dir && DIRECTION_CODES[shot.target_dir]
      ? DIRECTION_CODES[shot.target_dir].split(' ')[0]
      : dash;

  const curveCodeRaw = shot?.curve || shot?.miss_shape;
  const curveCode = curveCodeRaw ? Number(curveCodeRaw) : null;
  const curve = formatCurveLabel(curveCode);
  const isTroubleCurve = curveCode != null && [4, 7].includes(curveCode);

  const spotRaw =
    shot?.result_spot !== null && shot?.result_spot !== undefined && shot?.result_spot !== ''
      ? Number(shot.result_spot)
      : null;
  const spotLabel = getResultSpotLabel(spotRaw);
  const spot = spotLabel && spotLabel !== '선택 안 함' ? spotLabel : dash;
  const isTroubleSpot =
    spotRaw != null &&
    ([40, 50, 55].includes(spotRaw) ||
      (spotRaw >= 60 && spotRaw <= 69) ||
      (spotRaw >= 90 && spotRaw <= 98));

  const penNum = Number(shot?.penalty || 0);
  const penalty =
    penNum > 0 ? PENALTY_CODES[penNum]?.split(' ')[0] || `+${penNum}벌타` : dash;
  const isTroublePenalty = penNum > 0;

  return {
    shotNo: shot?.shot_no ?? '',
    club,
    aiming,
    lie,
    contact,
    isTroubleContact,
    dir,
    curve,
    isTroubleCurve,
    spot,
    isTroubleSpot,
    penalty,
    isTroublePenalty
  };
}

/**
 * 뒷땅(3), 탑핑(4), 하이볼/스카이(8), 생크(7)의
 * 전체 샷 대비 % 및 최근 10 라운딩 기준 % 계산
 */
export function calculateKeyContactMetrics(allShots, recent10Shots) {
  const totalAllShots = Array.isArray(allShots) ? allShots.length : 0;
  const totalRecent10Shots = Array.isArray(recent10Shots) ? recent10Shots.length : 0;

  const targets = [
    { code: 3, label: '뒷땅' },
    { code: 4, label: '탑핑' },
    { code: 8, label: '하이볼 (스카이/뽕샷)' },
    { code: 7, label: '생크' }
  ];

  return targets.map((t) => {
    const allCount = (allShots || []).filter((s) => Number(s.contact) === t.code).length;
    const recent10Count = (recent10Shots || []).filter((s) => Number(s.contact) === t.code).length;

    const allPct = totalAllShots > 0 ? Math.round((allCount / totalAllShots) * 1000) / 10 : 0;
    const recent10Pct =
      totalRecent10Shots > 0 ? Math.round((recent10Count / totalRecent10Shots) * 1000) / 10 : 0;

    return {
      code: t.code,
      label: t.label,
      allCount,
      allPct,
      recent10Count,
      recent10Pct
    };
  });
}

export function analyzeShotTendencies(shots, recent10Shots = []) {
  const clubMap = {};
  const aimingMap = {};
  const contactMap = {};
  const dirMap = {};
  const curveMap = {};

  for (const s of shots) {
    const cCode = Number(s.club);
    if (cCode && CLUB_CODES[cCode]) {
      if (!clubMap[cCode]) {
        clubMap[cCode] = {
          code: cCode,
          short: CLUB_CODES[cCode].short,
          isPutter: cCode === 90,
          count: 0,
          distSum: 0,
          distCount: 0
        };
      }
      clubMap[cCode].count += 1;
      if (s.distance && Number(s.distance) > 0) {
        clubMap[cCode].distSum += Number(s.distance);
        clubMap[cCode].distCount += 1;
      }
    }

    if (cCode !== 90) {
      if (s.aiming && AIMING_CODES[s.aiming]) {
        aimingMap[s.aiming] = (aimingMap[s.aiming] || 0) + 1;
      }
      if (s.contact && CONTACT_CODES[s.contact]) {
        contactMap[s.contact] = (contactMap[s.contact] || 0) + 1;
      }
      if (s.target_dir && DIRECTION_CODES[s.target_dir]) {
        dirMap[s.target_dir] = (dirMap[s.target_dir] || 0) + 1;
      }
      const curveVal = s.curve || s.miss_shape;
      if (curveVal && CURVE_CODES[curveVal]) {
        curveMap[curveVal] = (curveMap[curveVal] || 0) + 1;
      }
    }
  }

  const clubList = Object.values(clubMap)
    .map((item) => ({
      ...item,
      avgDistance:
        item.distCount > 0
          ? item.isPutter
            ? Math.round((item.distSum / item.distCount) * 10) / 10
            : Math.round(item.distSum / item.distCount)
          : null
    }))
    .sort((a, b) => a.code - b.code);

  const topAimings = Object.entries(aimingMap)
    .map(([k, count]) => ({ code: Number(k), label: AIMING_CODES[k], count }))
    .sort((a, b) => b.count - a.count);

  const topContacts = Object.entries(contactMap)
    .map(([k, count]) => ({ code: Number(k), label: CONTACT_CODES[k], count }))
    .sort((a, b) => b.count - a.count);

  const topDirections = Object.entries(dirMap)
    .map(([k, count]) => ({ code: Number(k), label: DIRECTION_CODES[k], count }))
    .sort((a, b) => b.count - a.count);

  const topCurves = Object.entries(curveMap)
    .map(([k, count]) => ({ code: Number(k), label: CURVE_CODES[k], count }))
    .sort((a, b) => b.count - a.count);

  const keyContactMetrics = calculateKeyContactMetrics(shots, recent10Shots);

  return {
    totalShotsRecorded: shots.length,
    totalRecent10Shots: recent10Shots.length,
    keyContactMetrics,
    clubList,
    topAimings,
    topContacts,
    topDirections,
    topCurves
  };
}