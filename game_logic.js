/**
 * game_logic.js (v1.1.1.0-261224)
 * 라운딩 통계 계산, 좌충우돌 순위/이월/강등 로직,
 * 샷 기록 기반 홀 자동 집계 및 에이밍·컨택·공방향·구질 통계
 * - course_par(실제 18홀 Par 합계) 기반 오버타 검증 및 CR/SR 기반 Differential(Index) 계산 추가
 */

import {
  CLUB_CODES,
  SHORT_LIE_CODES,
  SHORT_AIMING_CODES,
  SHORT_CONTACT_CODES,
  SHORT_DIRECTION_CODES,
  SHORT_CURVE_CODES,
  SHORT_PENALTY_CODES,
  AIMING_CODES,
  CONTACT_CODES,
  DIRECTION_CODES,
  CURVE_CODES,
  getShortResultSpotLabel
} from './codes.js';

/**
 * CR/SR 기반 WHS Score Differential (Index) 계산
 * 공식: ((adjustedGrossScore - courseRating) * 113) / slopeRating
 * 계산 불가(CR/SR 누락 또는 유효하지 않은 값, 총타 누락) 시 null 반환
 */
export function calculateScoreDifferential(totalScore, courseRating, slopeRating) {
  const score = Number(totalScore);
  const cr = Number(courseRating);
  const sr = Number(slopeRating);
  if (
    totalScore === null ||
    totalScore === undefined ||
    totalScore === '' ||
    !Number.isFinite(score) ||
    score <= 0 ||
    !Number.isFinite(cr) ||
    cr <= 0 ||
    !Number.isFinite(sr) ||
    sr <= 0
  ) {
    return null;
  }
  const diff = ((score - cr) * 113) / sr;
  return Math.round(diff * 10) / 10;
}

export function calculateRoundStats(holeCards) {
  let playedHoles = 0;
  let totalScore = 0;
  let totalParPlayed = 0;
  let coursePar = 0;
  let totalPutts = 0;
  let puttHoles = 0;

  let firHit = 0;
  let firOpps = 0;
  let girHit = 0;
  let girOpps = 0;
  let girPlusOneHit = 0;
  let girPlusOneOpps = 0;

  const distribution = {
    eagleOrBetter: 0,
    birdie: 0,
    par: 0,
    bogey: 0,
    doubleBogey: 0,
    tripleOrWorse: 0
  };

  for (const h of holeCards) {
    const par = Number(h.par || 4);
    coursePar += par;

    if (h.my_score != null) {
      playedHoles += 1;
      const score = Number(h.my_score);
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
      const isGir =
        h.gir !== null && h.gir !== undefined
          ? Number(h.gir) === 1
          : h.putts != null
          ? score - Number(h.putts) <= par - 2
          : false;
      if (isGir) girHit += 1;

      if (h.putts != null) {
        girPlusOneOpps += 1;
        if (score - Number(h.putts) <= par - 1) girPlusOneHit += 1;
      }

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

  const isFullCoursePlayed = holeCards.length > 0 && playedHoles === holeCards.length;
  const toPar = isFullCoursePlayed ? totalScore - coursePar : totalScore - totalParPlayed;

  return {
    playedHoles,
    totalHoles: holeCards.length,
    totalScore,
    coursePar,
    totalParPlayed,
    toPar,
    totalPutts,
    puttHoles,
    avgPuttsPerHole: puttHoles > 0 ? Math.round((totalPutts / puttHoles) * 100) / 100 : null,
    fir: {
      hits: firHit,
      opportunities: firOpps,
      rate: firOpps > 0 ? Math.round((firHit / firOpps) * 10000) / 100 : null
    },
    gir: {
      hits: girHit,
      opportunities: girOpps,
      rate: girOpps > 0 ? Math.round((girHit / girOpps) * 10000) / 100 : null
    },
    girPlusOne: {
      hits: girPlusOneHit,
      opportunities: girPlusOneOpps,
      rate: girPlusOneOpps > 0 ? Math.round((girPlusOneHit / girPlusOneOpps) * 10000) / 100 : null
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
    const isGreen = (spot >= 70 && spot <= 79) || spot === 99;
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

export function formatShotSingleLine(shot) {
  const p = getShotFormattedParts(shot);
  return `${p.club} | ${p.lie} | ${p.aiming} | ${p.remainDist} | ${p.contact} | ${p.dir} | ${p.curve} | ${p.spot} | ${p.penalty}`;
}

export function getShotFormattedParts(shot) {
  const dash = '-';
  const clubCode = shot?.club ? Number(shot.club) : null;
  const club = clubCode && CLUB_CODES[clubCode] ? CLUB_CODES[clubCode].short : dash;

  const lieCode = shot?.lie ? Number(shot.lie) : null;
  const lie = lieCode && SHORT_LIE_CODES[lieCode] ? SHORT_LIE_CODES[lieCode] : dash;
  const isTroubleLie = lieCode === 8;

  const aimingCode = shot?.aiming ? Number(shot.aiming) : null;
  const aiming =
    aimingCode && SHORT_AIMING_CODES[aimingCode] ? SHORT_AIMING_CODES[aimingCode] : dash;

  const rawRemain =
    shot?.remain_distance !== null && shot?.remain_distance !== undefined && shot?.remain_distance !== ''
      ? shot.remain_distance
      : shot?.distance;
  const remainDist =
    rawRemain !== null && rawRemain !== undefined && rawRemain !== '' && Number(rawRemain) > 0
      ? String(Number(rawRemain))
      : dash;

  const contactCode = shot?.contact ? Number(shot.contact) : null;
  const contact =
    contactCode && SHORT_CONTACT_CODES[contactCode] ? SHORT_CONTACT_CODES[contactCode] : dash;
  const isTroubleContact = contactCode != null && [3, 4, 7, 8, 10, 11, 12].includes(contactCode);

  const dirCode = shot?.target_dir ? Number(shot.target_dir) : null;
  const dir = dirCode && SHORT_DIRECTION_CODES[dirCode] ? SHORT_DIRECTION_CODES[dirCode] : dash;

  const curveCodeRaw = shot?.curve || shot?.miss_shape;
  const curveCode = curveCodeRaw ? Number(curveCodeRaw) : null;
  const curve = curveCode && SHORT_CURVE_CODES[curveCode] ? SHORT_CURVE_CODES[curveCode] : dash;
  const isTroubleCurve = curveCode != null && [4, 7, 9].includes(curveCode);

  const spotRaw =
    shot?.result_spot !== null && shot?.result_spot !== undefined && shot?.result_spot !== ''
      ? Number(shot.result_spot)
      : null;
  const spotLabel = getShortResultSpotLabel(spotRaw);
  const spot = spotLabel && spotLabel !== '선택 안 함' ? spotLabel : dash;
  const isTroubleSpot =
    spotRaw != null &&
    ([40, 50, 55].includes(spotRaw) ||
      (spotRaw >= 60 && spotRaw <= 69) ||
      (spotRaw >= 90 && spotRaw <= 98) ||
      (spotRaw >= 100 && spotRaw <= 109));

  const penNum = Number(shot?.penalty || 0);
  const penalty = penNum > 0 ? SHORT_PENALTY_CODES[penNum] || String(penNum) : dash;
  const isTroublePenalty = penNum > 0;

  return {
    shotNo: shot?.shot_no ?? '',
    club,
    lie,
    isTroubleLie,
    aiming,
    remainDist,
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
 * 뒷땅(3), 탑핑(4), 스카이(8), 생크(7), 약뒷땅(10), 약탑핑(11), 덜맞음(12)의
 * 전체 샷 대비 % 및 최근 10 라운딩 / 최근 5 라운딩 기준 % 계산
 */
export const TROUBLE_CONTACT_CODES = [3, 4, 7, 8, 10, 11, 12];

export function calculateKeyContactMetrics(
  allShotsRaw,
  recent10ShotsRaw,
  recent5ShotsRaw = []
) {
  const notPutt = (s) => Number(s.club) !== 90;
  const allShots = Array.isArray(allShotsRaw) ? allShotsRaw.filter(notPutt) : [];
  const recent10Shots = Array.isArray(recent10ShotsRaw) ? recent10ShotsRaw.filter(notPutt) : [];
  const recent5Shots = Array.isArray(recent5ShotsRaw) ? recent5ShotsRaw.filter(notPutt) : [];

  const totalAllShots = allShots.length;
  const totalRecent10Shots = recent10Shots.length;
  const totalRecent5Shots = recent5Shots.length;

  const isTrouble = (s) => TROUBLE_CONTACT_CODES.includes(Number(s.contact));

  const allCount = allShots.filter(isTrouble).length;
  const recent10Count = recent10Shots.filter(isTrouble).length;
  const recent5Count = recent5Shots.filter(isTrouble).length;

  const pct2 = (num, den) => (den > 0 ? Math.round((num / den) * 10000) / 100 : 0);

  return [
    {
      key: 'trouble_shot',
      codes: TROUBLE_CONTACT_CODES,
      label: '트러블 샷',
      allCount,
      allPct: pct2(allCount, totalAllShots),
      allTotal: totalAllShots,
      recent10Count,
      recent10Pct: pct2(recent10Count, totalRecent10Shots),
      recent10Total: totalRecent10Shots,
      recent5Count,
      recent5Pct: pct2(recent5Count, totalRecent5Shots),
      recent5Total: totalRecent5Shots
    }
  ];
}

function getGroupedDirection(dirCode) {
  const num = Number(dirCode);
  // 정면(1), 약한푸쉬(4), 약한풀(5) -> 정타/안정권
  if (num === 1 || num === 4 || num === 5) {
    return { key: 'stable', label: '정면·안정', isTrouble: false, side: 'center' };
  }
  if (num === 2) {
    return { key: 'push', label: '푸쉬', isTrouble: true, side: 'right' };
  }
  if (num === 3) {
    return { key: 'pull', label: '풀', isTrouble: true, side: 'left' };
  }
  return null;
}

function getGroupedCurve(curveCode) {
  const num = Number(curveCode);
  if (num === 1) return { key: 'straight', label: '스트레이트', isSevere: false, side: 'center' };
  if (num === 2) return { key: 'draw', label: '드로우', isSevere: false, side: 'left' };
  if (num === 3) return { key: 'hook', label: '훅', isSevere: false, side: 'left' };
  if (num === 4) return { key: 'hook', label: '훅', isSevere: true, side: 'left' }; // 악성 훅 -> 훅 합산
  if (num === 5) return { key: 'fade', label: '페이드', isSevere: false, side: 'right' };
  if (num === 6) return { key: 'slice', label: '슬라이스', isSevere: false, side: 'right' };
  if (num === 7) return { key: 'slice', label: '슬라이스', isSevere: true, side: 'right' }; // 악성 슬라이스 -> 슬라이스 합산
  if (num === 8) return { key: 'punch', label: '번치샷', isSevere: false, side: 'center' };
  if (num === 9) return { key: 'snake', label: '뱀샷', isSevere: true, side: 'center' };
  return null;
}

export function analyzeShotTendencies(shots, recent10Shots = [], recent5Shots = []) {
  const aimingMap = {};
  const contactMap = {};
  const dirMap = {};
  const curveMap = {};

  const nonPuttShots = (Array.isArray(shots) ? shots : []).filter((s) => Number(s.club) !== 90);
  const comboMap = {};
  let validDirCurveCount = 0;
  let stableStartCount = 0;
  let leftFamilyCount = 0;
  let rightFamilyCount = 0;
  let severeHookCount = 0;
  let severeSliceCount = 0;

  for (const s of nonPuttShots) {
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

    const dGrp = s.target_dir ? getGroupedDirection(s.target_dir) : null;
    const cGrp = curveVal ? getGroupedCurve(curveVal) : null;
    if (dGrp || cGrp) {
      validDirCurveCount += 1;
      if (dGrp?.key === 'stable') stableStartCount += 1;
      if (dGrp?.side === 'left' || cGrp?.side === 'left') leftFamilyCount += 1;
      if (dGrp?.side === 'right' || cGrp?.side === 'right') rightFamilyCount += 1;
      if (Number(curveVal) === 4) severeHookCount += 1;
      if (Number(curveVal) === 7) severeSliceCount += 1;

      const dLabel = dGrp ? dGrp.label : '미입력';
      const cLabel = cGrp ? cGrp.label : '미입력';
      const comboKey = `${dGrp?.key || 'none'}__${cGrp?.key || 'none'}`;
      if (!comboMap[comboKey]) {
        comboMap[comboKey] = {
          key: comboKey,
          label: `${dLabel} + ${cLabel}`,
          count: 0,
          severeCount: 0,
          isTroubleStart: Boolean(dGrp?.isTrouble)
        };
      }
      comboMap[comboKey].count += 1;
      if (cGrp?.isSevere) comboMap[comboKey].severeCount += 1;
    }
  }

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

  const directionCurveCombos = Object.values(comboMap).sort((a, b) => b.count - a.count);

  const keyContactMetrics = calculateKeyContactMetrics(nonPuttShots, recent10Shots, recent5Shots);

  return {
    totalShotsRecorded: nonPuttShots.length,
    totalRecent10Shots: (Array.isArray(recent10Shots) ? recent10Shots : []).filter((s) => Number(s.club) !== 90).length,
    totalRecent5Shots: (Array.isArray(recent5Shots) ? recent5Shots : []).filter((s) => Number(s.club) !== 90).length,
    keyContactMetrics,
    topAimings,
    topContacts,
    topDirections,
    topCurves,
    directionCurveSummary: {
      total: validDirCurveCount,
      stableStartCount,
      stableStartPct: validDirCurveCount > 0 ? Math.round((stableStartCount / validDirCurveCount) * 10000) / 100 : 0,
      leftFamilyCount,
      leftFamilyPct: validDirCurveCount > 0 ? Math.round((leftFamilyCount / validDirCurveCount) * 10000) / 100 : 0,
      rightFamilyCount,
      rightFamilyPct: validDirCurveCount > 0 ? Math.round((rightFamilyCount / validDirCurveCount) * 10000) / 100 : 0,
      severeHookCount,
      severeSliceCount,
      combos: directionCurveCombos
    }
  };
}

/**
 * 유효 홀 풀(validHoles)과 전체 샷(allShots)을 이용해
 * 타수 손실(더블+ 원인 TOP 3, Par별 평균 오버파, 리커버리) 및
 * 3종 만회 지표(벙커 만회, 1벌타 만회, 2벌타+ 만회) 계산
 */
export function calculateLossAndRecoveryStats(validHoles = [], allShots = []) {
  const shotsByCardId = new Map();
  for (const s of allShots) {
    const cid = Number(s.hole_card_id);
    if (!shotsByCardId.has(cid)) shotsByCardId.set(cid, []);
    shotsByCardId.get(cid).push(s);
  }

  let doublePlusHoles = 0;
  let totalScoredHoles = 0;

  let causePenalty = 0;
  let causeTroubleContact = 0;
  let causeShortGameOr3Putt = 0;

  const parStats = {
    3: { count: 0, overSum: 0 },
    4: { count: 0, overSum: 0 },
    5: { count: 0, overSum: 0 }
  };

  let recoveryOpps = 0;
  let recoverySaves = 0;

  let bunkerSaveOpps = 0;
  let bunkerSaves = 0;

  let pen1Opps = 0;
  let pen1Saves = 0;

  let pen2Opps = 0;
  let pen2Saves = 0;

  for (const h of validHoles) {
    if (h.my_score == null) continue;
    totalScoredHoles += 1;

    const score = Number(h.my_score);
    const par = Number(h.par || 4);
    const diff = score - par;
    const putts = h.putts != null ? Number(h.putts) : null;
    const hShots = shotsByCardId.get(Number(h.id)) || [];

    if (par === 3 || par === 4 || par === 5) {
      parStats[par].count += 1;
      parStats[par].overSum += diff;
    }

    const shotPenSum = hShots.reduce((acc, s) => acc + Number(s.penalty || 0), 0);
    const totalPen = Math.max(Number(h.penalty_strokes || 0), shotPenSum);

    const hasHazardOrObSpot = hShots.some((s) => [50, 55].includes(Number(s.result_spot)));
    const hasTroubleContact = hShots.some(
      (s) => Number(s.club) !== 90 && TROUBLE_CONTACT_CODES.includes(Number(s.contact))
    );

    if (diff >= 2) {
      doublePlusHoles += 1;
      if (totalPen > 0 || hasHazardOrObSpot) {
        causePenalty += 1;
      } else if (hasTroubleContact) {
        causeTroubleContact += 1;
      } else if (putts != null && putts >= 3) {
        causeShortGameOr3Putt += 1;
      } else {
        causeShortGameOr3Putt += 1;
      }
    }

    // 리커버리 (Up & Down): GIR 실패 홀 중 파 이상 저장
    const isGir =
      h.gir !== null && h.gir !== undefined
        ? Number(h.gir) === 1
        : putts != null
        ? score - putts <= par - 2
        : false;
    if (!isGir && putts != null) {
      recoveryOpps += 1;
      if (score <= par) recoverySaves += 1;
    }

    // 벙커 만회 (그린사이드 벙커 result_spot 60~69 진입 후 1퍼트 마무리)
    const hadGsBunker = hShots.some((s) => {
      const sp = Number(s.result_spot || 0);
      return sp >= 60 && sp <= 69;
    });
    if (hadGsBunker && putts != null) {
      bunkerSaveOpps += 1;
      if (putts <= 1) bunkerSaves += 1;
    }

    // 1벌타 만회: penalty === 1 인 홀에서 score <= par
    if (totalPen === 1) {
      pen1Opps += 1;
      if (score <= par) pen1Saves += 1;
    }

    // 2벌타+ 만회: penalty >= 2 인 홀에서 score <= par + penalty - 1
    if (totalPen >= 2) {
      pen2Opps += 1;
      if (score <= par + totalPen - 1) pen2Saves += 1;
    }
  }

  const avgOver = (p) =>
    parStats[p].count > 0 ? Math.round((parStats[p].overSum / parStats[p].count) * 100) / 100 : null;

  const rate2 = (num, den) => (den > 0 ? Math.round((num / den) * 10000) / 100 : 0);

  return {
    totalScoredHoles,
    doublePlusHoles,
    doublePlusRate: rate2(doublePlusHoles, totalScoredHoles),
    parOver: {
      par3: avgOver(3),
      par4: avgOver(4),
      par5: avgOver(5)
    },
    recovery: {
      saves: recoverySaves,
      opps: recoveryOpps,
      rate: rate2(recoverySaves, recoveryOpps)
    },
    causes: [
      { key: 'penalty', label: '벌타·OB·해저드 시작', count: causePenalty },
      { key: 'contact', label: '트러블 컨택 시작', count: causeTroubleContact },
      { key: 'short_putt', label: '그린 주변/3퍼트 손실', count: causeShortGameOr3Putt }
    ].sort((a, b) => b.count - a.count),
    saves3: {
      bunker: { saves: bunkerSaves, opps: bunkerSaveOpps, rate: rate2(bunkerSaves, bunkerSaveOpps) },
      pen1: { saves: pen1Saves, opps: pen1Opps, rate: rate2(pen1Saves, pen1Opps) },
      pen2Plus: { saves: pen2Saves, opps: pen2Opps, rate: rate2(pen2Saves, pen2Opps) }
    }
  };
}


/**
 * 내 정보 HC 자동 계산 (전체 완료 18홀 라운드 평균 총타 - 72 기준)
 * - 18홀(또는 전체 홀) 점수가 모두 0보다 큰 완료 라운드만 집계
 * - 산식: Math.max(0, Math.floor(평균총타 - 72))
 * - 유효 라운드가 없으면 null 반환
 */
export function calculateAverageScoreHandicap(rounds = [], allHoleCards = []) {
  const cardsByRound = new Map();
  for (const hc of allHoleCards) {
    const rid = Number(hc.round_id);
    if (!cardsByRound.has(rid)) cardsByRound.set(rid, []);
    cardsByRound.get(rid).push(hc);
  }

  const totals = [];
  for (const r of rounds) {
    if (Number(r?.status) !== 2) continue;
    const rCards = cardsByRound.get(Number(r.id)) || [];
    if (rCards.length !== 18 && rCards.length !== 9) continue;
    const allValid = rCards.every((h) => {
      const v = Number(h.my_score);
      return h.my_score !== null && h.my_score !== undefined && h.my_score !== '' && Number.isFinite(v) && v > 0;
    });
    if (!allValid) continue;
    const sum = rCards.reduce((acc, h) => acc + Number(h.my_score), 0);
    totals.push(rCards.length === 9 ? sum * 2 : sum);
  }

  if (totals.length === 0) return null;
  const avg = totals.reduce((acc, v) => acc + v, 0) / totals.length;
  return {
    handicap: Math.max(0, Math.floor(avg - 72)),
    avgScore: Math.round(avg * 10) / 10,
    roundCount: totals.length
  };
}

/**
 * [v1 간이안] 동반자 HC 자동 계산 함수
 * - 목적: 동반자의 정밀 WHS 통계 없이, 완료 라운드 스코어만으로 빠르게 핸디캡을 보정하기 위한 간이 계산 (이전 HC 근거 삭제·이력 관리·정밀 통계는 v2로 이관)
 * - 전홀 입력 판정 기준: hole_cards 기준 1~18홀(9홀 라운드는 1~9홀) 모두 0보다 큰 유효 숫자여야 하며, 하나라도 누락/0 이하이면 계산 및 저장 스킵(null 반환)
 * - 중복 반영 가드: 동일 round_id가 이미 appliedRoundIds에 포함되어 있으면 누적 왜곡 방지를 위해 스킵(null 반환)
 * - 갱신 산식:
 *   · 당일HC = 당일총타 - 기준파(coursePar가 유효하면 coursePar, 없으면 72)
 *   · 기존 HC가 유효한 숫자로 있으면 Math.floor((기존HC + 당일HC) / 2), 없으면 당일HC 적용
 * - 표기·부호 규칙: 소수점 이하 버림 + 양수 표시(Math.max(0, Math.floor(...)))
 */
export function calculateCompanionHandicapV1(
  holeCards = [],
  scoreField = 'comp1_score',
  coursePar = 72,
  existingHandi = null,
  roundId = null,
  appliedRoundIds = []
) {
  if (roundId != null && Array.isArray(appliedRoundIds) && appliedRoundIds.map(String).includes(String(roundId))) {
    return null;
  }

  if (!Array.isArray(holeCards)) return null;
  const expectedHoleCount = holeCards.length === 9 ? 9 : 18;
  if (holeCards.length < expectedHoleCount) return null;

  const targetCards = holeCards
    .filter((h) => Number(h.hole_no) >= 1 && Number(h.hole_no) <= expectedHoleCount)
    .sort((a, b) => Number(a.hole_no) - Number(b.hole_no));

  if (targetCards.length !== expectedHoleCount) return null;

  let dayTotal = 0;
  for (let i = 0; i < expectedHoleCount; i++) {
    const h = targetCards[i];
    if (Number(h.hole_no) !== i + 1) return null;
    const raw = h[scoreField];
    const num = Number(raw);
    if (raw === null || raw === undefined || raw === '' || !Number.isFinite(num) || num <= 0) {
      return null;
    }
    dayTotal += num;
  }

  const basePar = Number(coursePar) > 0 ? Number(coursePar) : 72;
  const dayHc = dayTotal - basePar;

  const hasExisting =
    existingHandi !== null &&
    existingHandi !== undefined &&
    existingHandi !== '' &&
    Number.isFinite(Number(existingHandi));

  const rawNext = hasExisting
    ? Math.floor((Number(existingHandi) + dayHc) / 2)
    : Math.floor(dayHc);

  return Math.max(0, rawNext);
}
