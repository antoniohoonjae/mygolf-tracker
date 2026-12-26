/**
 * game_logic.js (v1.1.1.0-261224)
 * 핸디캡 계산, 샷 기반 지표 재계산, 손실/리커버리 통계 분석 모듈
 * - [중요] codes.js의 getContactLabel, getDirectionLabel, getCurveLabel과 연동
 */

import {
  getContactLabel,
  getDirectionLabel,
  getCurveLabel
} from './codes.js';

/**
 * 샷 기록 배열을 기반으로 홀의 FIR / GIR을 재계산합니다.
 * - [중요] Par 3 홀은 페어웨이 개념이 없으므로 FIR = null
 * - [중요] GIR: (Par - 2)타 이내에 On Green(70~79) 또는 홀인(99) 도달 여부
 */
export function deriveHoleMetricsFromShots(par, shots = []) {
  const numericPar = Number(par) || 4;
  const sorted = [...shots].sort((a, b) => Number(a.shot_no || 0) - Number(b.shot_no || 0));

  // Par 3는 페어웨이 개념이 없으므로 FIR = null
  let fir = null;
  if (numericPar >= 4 && sorted.length > 0) {
    const teeShot = sorted[0];
    const spot = Number(teeShot.result_spot);
    if (spot === 10 || spot === 70 || spot === 99) {
      fir = true;
    } else if (spot > 0) {
      fir = false;
    }
  }

  // GIR: (Par - 2)타 이내에 On Green(70~79) 또는 홀인(99)
  let gir = null;
  const girTarget = Math.max(1, numericPar - 2);
  if (sorted.length > 0) {
    const onGreenShotIndex = sorted.findIndex((s) => {
      const spot = Number(s.result_spot);
      return (spot >= 70 && spot <= 79) || spot === 99;
    });
    if (onGreenShotIndex >= 0) {
      gir = onGreenShotIndex + 1 <= girTarget;
    } else if (sorted.length >= girTarget) {
      gir = false;
    }
  }

  return { fir, gir };
}

/**
 * 동반자 핸디캡(HC) 자동 계산
 * - [중요] 멀티 기기 동기화 후 로컬 id가 바뀌어도 중복 반영되지 않도록 round_uid 기준으로 관리
 * - [중요] 구버전 데이터(hc_applied_round_ids) 하위 호환 유지
 * - 지수평활(기존 HC 80% + 18홀 환산 오버파 20%) 적용, 최소 9홀 이상 완료 라운드만 반영
 */
export function calculateCompanionHandicapV1(companion, rounds = [], holeCardsByRound = new Map()) {
  if (!companion) return { nextHandicap: 0, appliedRoundUids: [] };

  const appliedRaw = Array.isArray(companion.hc_applied_round_uids)
    ? companion.hc_applied_round_uids.map(String)
    : Array.isArray(companion.hc_applied_round_ids)
    ? companion.hc_applied_round_ids.map(String)
    : [];
  const appliedSet = new Set(appliedRaw);

  let currentHc = Number(companion.handicap ?? 0);
  const compId = Number(companion.id);

  const eligible = rounds
    .filter((r) => Number(r.status) === 2)
    .filter((r) => r.include_in_stats !== false)
    .filter(
      (r) =>
        Number(r.comp1_id) === compId ||
        Number(r.comp2_id) === compId ||
        Number(r.comp3_id) === compId
    )
    .sort((a, b) => String(a.round_date || '').localeCompare(String(b.round_date || '')));

  for (const r of eligible) {
    const rUid = String(r.round_uid || r.id);
    // round_uid 및 구버전 id 모두 중복 체크
    if (appliedSet.has(rUid) || appliedSet.has(String(r.id))) continue;

    const slot =
      Number(r.comp1_id) === compId ? 1 : Number(r.comp2_id) === compId ? 2 : 3;
    const scoreField = `comp${slot}_score`;
    const cards = holeCardsByRound.get(Number(r.id)) || [];

    let totalScore = 0;
    let totalPar = 0;
    let playedHoles = 0;

    for (const hc of cards) {
      const sc = hc[scoreField];
      if (sc !== null && sc !== undefined && sc !== '') {
        totalScore += Number(sc);
        totalPar += Number(hc.par || 4);
        playedHoles += 1;
      }
    }

    if (playedHoles < 9 || totalPar <= 0) continue;

    const normalizedDiff = ((totalScore - totalPar) * 18) / playedHoles;
    currentHc = Number(((currentHc * 0.8) + (normalizedDiff * 0.2)).toFixed(1));
    appliedSet.add(rUid);
  }

  return {
    nextHandicap: currentHc,
    appliedRoundUids: Array.from(appliedSet)
  };
}

/**
 * 내 평균 스코어 기반 핸디캡 자동 계산
 * - [중요] include_in_stats === false 라운드 제외
 * - [중요] 고정 72 대신 각 라운드의 실제 코스 Par 합계를 기준으로 18홀 환산 오버파 계산
 * - 최근 최대 20개 라운드 평균 사용
 */
export function calculateAverageScoreHandicap(rounds = [], holeCards = []) {
  const cardsByRound = new Map();
  for (const hc of holeCards) {
    const rid = Number(hc.round_id);
    if (!cardsByRound.has(rid)) cardsByRound.set(rid, []);
    cardsByRound.get(rid).push(hc);
  }

  const diffs = [];
  for (const r of rounds) {
    if (Number(r.status) !== 2) continue;
    if (r.include_in_stats === false) continue;

    const cards = cardsByRound.get(Number(r.id)) || [];
    let scoreSum = 0;
    let parSum = 0;
    let holeCount = 0;

    for (const hc of cards) {
      if (hc.my_score !== null && hc.my_score !== undefined && hc.my_score !== '') {
        scoreSum += Number(hc.my_score);
        parSum += Number(hc.par || 4);
        holeCount += 1;
      }
    }

    if (holeCount < 9 || parSum <= 0) continue;
    const diff18 = ((scoreSum - parSum) * 18) / holeCount;
    diffs.push(diff18);
  }

  if (diffs.length === 0) return null;
  const recent = diffs.slice(-20);
  const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
  return Number(Math.max(0, avg).toFixed(1));
}

/**
 * GIR+1, 방향+구질 조합 요약, 타수 손실 원인 TOP 3, Par별 평균 오버파, 리커버리·3종 만회 지표 계산
 * - 완료(status=2) 및 통계 포함(include_in_stats !== false) 라운드만 집계
 */
export function calculateLossAndRecoveryStats(rounds = [], holeCards = [], shots = []) {
  const includedRoundIds = new Set(
    rounds
      .filter((r) => Number(r.status) === 2 && r.include_in_stats !== false)
      .map((r) => Number(r.id))
  );

  const cards = holeCards.filter((hc) => includedRoundIds.has(Number(hc.round_id)));
  const cardById = new Map(cards.map((hc) => [Number(hc.id), hc]));

  const shotsByCardId = new Map();
  for (const s of shots) {
    if (!cardById.has(Number(s.hole_card_id))) continue;
    const cid = Number(s.hole_card_id);
    if (!shotsByCardId.has(cid)) shotsByCardId.set(cid, []);
    shotsByCardId.get(cid).push(s);
  }

  let totalHoles = 0;
  let girPlusOneHits = 0;
  let scrambleChances = 0;
  let scrambleSaves = 0;
  let sandChances = 0;
  let sandSaves = 0;
  let penaltyRecoveryChances = 0;
  let penaltyRecoverySaves = 0;

  const parBuckets = {
    3: { count: 0, overSum: 0 },
    4: { count: 0, overSum: 0 },
    5: { count: 0, overSum: 0 }
  };

  const lossReasons = {
    'OB / 해저드 벌타': 0,
    '쓰리퍼트 이상': 0,
    '어프로치/숏게임 미스': 0,
    '벙커 트러블': 0,
    '컨택 미스(탑/뒤땅 등)': 0
  };

  const dirCurveCounts = new Map();

  for (const hc of cards) {
    if (hc.my_score === null || hc.my_score === undefined || hc.my_score === '') continue;
    const par = Number(hc.par || 4);
    const score = Number(hc.my_score);
    const over = score - par;
    const putts = hc.putts != null && hc.putts !== '' ? Number(hc.putts) : null;
    const hShots = (shotsByCardId.get(Number(hc.id)) || []).sort(
      (a, b) => Number(a.shot_no || 0) - Number(b.shot_no || 0)
    );

    totalHoles += 1;
    if (parBuckets[par]) {
      parBuckets[par].count += 1;
      parBuckets[par].overSum += over;
    }

    // GIR+1: (Par - 1)타 이내 온그린
    const girPlusOneTarget = Math.max(1, par - 1);
    const onGreenIdx = hShots.findIndex((s) => {
      const sp = Number(s.result_spot);
      return (sp >= 70 && sp <= 79) || sp === 99;
    });
    if (onGreenIdx >= 0 && onGreenIdx + 1 <= girPlusOneTarget) {
      girPlusOneHits += 1;
    } else if (hc.gir === true) {
      girPlusOneHits += 1;
    }

    // 스크램블링 / 리커버리 (GIR 실패 후 Par 이하 마무리)
    if (hc.gir === false) {
      scrambleChances += 1;
      if (score <= par) scrambleSaves += 1;
    }

    // 샌드 세이브 (벙커 30 또는 60~69 진입 후 Par 이하 마무리)
    const hitSand = hShots.some((s) => {
      const sp = Number(s.result_spot);
      return sp === 30 || (sp >= 60 && sp <= 69);
    });
    if (hitSand) {
      sandChances += 1;
      if (score <= par) sandSaves += 1;
      if (over > 0) lossReasons['벙커 트러블'] += 1;
    }

    // 벌타 리커버리 (벌타 발생 후 보기 이하 마무리)
    const hasPenalty = Number(hc.penalty_strokes || 0) > 0 || hShots.some((s) => Number(s.penalty || 0) > 0);
    if (hasPenalty) {
      penaltyRecoveryChances += 1;
      if (score <= par + 1) penaltyRecoverySaves += 1;
      lossReasons['OB / 해저드 벌타'] += Number(hc.penalty_strokes || 1);
    }

    if (putts !== null && putts >= 3) {
      lossReasons['쓰리퍼트 이상'] += putts - 2;
    }

    for (const s of hShots) {
      const c = Number(s.contact || 0);
      // 정타(1), 어프러치(2) 외에는 컨택 미스로 집계
      if (c && c !== 1 && c !== 2) {
        lossReasons['컨택 미스(탑/뒤땅 등)'] += 1;
      }
      // codes.js의 getDirectionLabel / getCurveLabel을 사용해 방향+구질 조합 집계
      if (s.direction && s.curve) {
        const key = `${getDirectionLabel(s.direction)} + ${getCurveLabel(s.curve)}`;
        dirCurveCounts.set(key, (dirCurveCounts.get(key) || 0) + 1);
      }
    }

    if (over > 0 && hc.gir === false && putts !== null && putts <= 2 && !hasPenalty && !hitSand) {
      lossReasons['어프로치/숏게임 미스'] += 1;
    }
  }

  const topLossReasons = Object.entries(lossReasons)
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([reason, count]) => ({ reason, count }));

  const directionCurveSummary = Array.from(dirCurveCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([combo, count]) => ({ combo, count }));

  const parOverAvg = {
    par3: parBuckets[3].count > 0 ? Number((parBuckets[3].overSum / parBuckets[3].count).toFixed(2)) : null,
    par4: parBuckets[4].count > 0 ? Number((parBuckets[4].overSum / parBuckets[4].count).toFixed(2)) : null,
    par5: parBuckets[5].count > 0 ? Number((parBuckets[5].overSum / parBuckets[5].count).toFixed(2)) : null
  };

  const pct = (num, den) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : null);

  return {
    totalHoles,
    girPlusOneRate: pct(girPlusOneHits, totalHoles),
    scramblingRate: pct(scrambleSaves, scrambleChances),
    sandSaveRate: pct(sandSaves, sandChances),
    penaltyRecoveryRate: pct(penaltyRecoverySaves, penaltyRecoveryChances),
    parOverAvg,
    topLossReasons,
    directionCurveSummary
  };
}
