/**
 * app.js (v1.1.1.0-261224)
 * MyGolf Tracker 메인 컨트롤러
 */

import {
  getAll,
  getById,
  putRecord,
  updateHoleCardInfo,
  ensureRoundUid,
  initDB,
  seedInitialData,
  migrateLocalTeeCodesIfNeeded
} from './db.js';
import {
  deriveHoleMetricsFromShots,
  calculateCompanionHandicapV1,
  calculateAverageScoreHandicap,
  calculateLossAndRecoveryStats
} from './game_logic.js';
import { syncOnRoundFinished, markRoundDirty } from './drive.js';

let currentAccessToken = null;

export function setDriveAccessToken(token) {
  currentAccessToken = token || null;
}

/**
 * 완료 라운드 수정 후 안전하게 동기화 await 처리
 */
export async function handleCompletedRoundEdited(roundId) {
  const round = await getById('rounds', Number(roundId));
  if (!round) return { ok: false, reason: 'round_not_found' };

  const nowIso = new Date().toISOString();
  round.round_uid = ensureRoundUid(round);
  round.is_edited = true;
  round.edited_at = nowIso;
  round.last_edited_at = nowIso;
  round.updated_at = nowIso;

  await putRecord('rounds', round);
  markRoundDirty(round.round_uid);

  if (currentAccessToken) {
    return await syncOnRoundFinished(currentAccessToken, round.id);
  }
  return { ok: true, localOnly: true };
}

/**
 * 동반자 HC 업데이트 (round_uid 기준 중복 반영 방지)
 */
export async function recalculateAndSaveCompanionHandicaps() {
  const [players, rounds, holeCards] = await Promise.all([
    getAll('player_info'),
    getAll('rounds'),
    getAll('hole_cards')
  ]);

  const cardsByRound = new Map();
  for (const hc of holeCards) {
    const rid = Number(hc.round_id);
    if (!cardsByRound.has(rid)) cardsByRound.set(rid, []);
    cardsByRound.get(rid).push(hc);
  }

  for (const p of players) {
    if (Number(p.id) === 1 || !p.auto_save_hc) continue;
    const { nextHandicap, appliedRoundUids } = calculateCompanionHandicapV1(
      p,
      rounds,
      cardsByRound
    );
    await putRecord('player_info', {
      ...p,
      handicap: nextHandicap,
      hc_applied_round_uids: appliedRoundUids
    });
  }
}

/**
 * 내 HC 자동 계산 (include_in_stats !== false & 실제 코스 Par 합계 기준)
 */
export async function recalculateMyHandicap() {
  const [players, rounds, holeCards] = await Promise.all([
    getAll('player_info'),
    getAll('rounds'),
    getAll('hole_cards')
  ]);
  const me = players.find((p) => Number(p.id) === 1);
  if (!me || !me.auto_save_hc) return null;

  const avgHc = calculateAverageScoreHandicap(rounds, holeCards);
  if (avgHc !== null) {
    await putRecord('player_info', { ...me, handicap: avgHc });
  }
  return avgHc;
}

/**
 * 홀 정보 편집 저장 (Par 3~5 검증 + 샷 기반 FIR/GIR 자동 재계산)
 */
export async function saveHoleEditModal(holeCardId, { par, handicap, distance }) {
  const nextPar = Number(par);
  if (![3, 4, 5].includes(nextPar)) {
    throw new Error('Par 값은 3, 4, 5만 입력할 수 있습니다.');
  }

  const card = await getById('hole_cards', Number(holeCardId));
  if (!card) return null;

  const allShots = await getAll('shots');
  const holeShots = allShots.filter((s) => Number(s.hole_card_id) === Number(card.id));

  let nextFir = nextPar === 3 ? null : card.fir;
  let nextGir = card.gir;

  if (holeShots.length > 0) {
    const derived = deriveHoleMetricsFromShots(nextPar, holeShots);
    nextFir = nextPar === 3 ? null : derived.fir;
    nextGir = derived.gir;
  }

  return await updateHoleCardInfo(holeCardId, {
    par: nextPar,
    handicap: Number(handicap),
    distance: Number(distance),
    fir: nextFir,
    gir: nextGir
  });
}

/**
 * 통계 탭용 손실/리커버리 지표 카드 렌더링
 */
export async function renderLossAndRecoveryStatsCard(containerEl) {
  if (!containerEl) return;
  const [rounds, holeCards, shots] = await Promise.all([
    getAll('rounds'),
    getAll('hole_cards'),
    getAll('shots')
  ]);

  const stats = calculateLossAndRecoveryStats(rounds, holeCards, shots);

  const fmtPct = (v) => (v !== null ? `${v}%` : '-');
  const fmtOver = (v) => (v !== null ? (v > 0 ? `+${v}` : `${v}`) : '-');

  const lossHtml = stats.topLossReasons.length
    ? stats.topLossReasons
        .map((item, idx) => `<li>${idx + 1}. ${item.reason} (${item.count}회)</li>`)
        .join('')
    : '<li>기록된 손실 원인이 없습니다.</li>';

  const comboHtml = stats.directionCurveSummary.length
    ? stats.directionCurveSummary
        .map((item) => `<li>${item.combo} (${item.count}회)</li>`)
        .join('')
    : '<li>방향+구질 조합 데이터가 없습니다.</li>';

  containerEl.innerHTML = `
    <div class="card">
      <h3>타수 손실 및 리커버리 지표</h3>
      <div class="stats-grid">
        <div><strong>GIR+1</strong>: ${fmtPct(stats.girPlusOneRate)}</div>
        <div><strong>스크램블링</strong>: ${fmtPct(stats.scramblingRate)}</div>
        <div><strong>샌드 세이브</strong>: ${fmtPct(stats.sandSaveRate)}</div>
        <div><strong>벌타 리커버리</strong>: ${fmtPct(stats.penaltyRecoveryRate)}</div>
      </div>
      <h4>Par별 평균 오버파</h4>
      <div class="stats-grid">
        <div>Par 3: ${fmtOver(stats.parOverAvg.par3)}</div>
        <div>Par 4: ${fmtOver(stats.parOverAvg.par4)}</div>
        <div>Par 5: ${fmtOver(stats.parOverAvg.par5)}</div>
      </div>
      <h4>타수 손실 원인 TOP 3</h4>
      <ul>${lossHtml}</ul>
      <h4>방향 + 구질 조합 요약</h4>
      <ul>${comboHtml}</ul>
    </div>
  `;
}

export async function initApp() {
  await initDB();
  await seedInitialData();
  await migrateLocalTeeCodesIfNeeded();
}
