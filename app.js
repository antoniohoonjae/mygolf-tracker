/**
 * app.js (v1.1.1.0-261224)
 * MyGolf Tracker 메인 컨트롤러
 * - initApp() 완료 후 초기 홈 화면 렌더링 및 하단 5개 탭(.nav-btn) 전환 핸들러 연결
 * - 완료 라운드 수정 동기화, 동반자/내 HC 자동 계산, 홀 정보 편집, 손실/리커버리 통계 로직 포함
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
import { syncOnRoundFinished, markRoundDirty, getDirtyRoundUids } from './drive.js';

let currentAccessToken = null;
let currentTab = 'home';

export function setDriveAccessToken(token) {
  currentAccessToken = token || null;
}

/**
 * 간단한 토스트 메시지 표시
 */
export function showToast(message, durationMs = 2400) {
  const toast = document.getElementById('app-toast');
  if (!toast) return;
  toast.textContent = message;
  toast.classList.add('show');
  window.clearTimeout(toast._timer);
  toast._timer = window.setTimeout(() => {
    toast.classList.remove('show');
  }, durationMs);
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
      <h3 class="card-title">타수 손실 및 리커버리 지표</h3>
      <div class="grid-2" style="margin-bottom: 12px;">
        <div><strong>GIR+1</strong>: ${fmtPct(stats.girPlusOneRate)}</div>
        <div><strong>스크램블링</strong>: ${fmtPct(stats.scramblingRate)}</div>
        <div><strong>샌드 세이브</strong>: ${fmtPct(stats.sandSaveRate)}</div>
        <div><strong>벌타 리커버리</strong>: ${fmtPct(stats.penaltyRecoveryRate)}</div>
      </div>
      <h4 style="margin: 10px 0 6px;">Par별 평균 오버파</h4>
      <div class="grid-3" style="margin-bottom: 12px;">
        <div>Par 3: ${fmtOver(stats.parOverAvg.par3)}</div>
        <div>Par 4: ${fmtOver(stats.parOverAvg.par4)}</div>
        <div>Par 5: ${fmtOver(stats.parOverAvg.par5)}</div>
      </div>
      <h4 style="margin: 10px 0 6px;">타수 손실 원인 TOP 3</h4>
      <ul style="margin: 0 0 12px 18px; padding: 0;">${lossHtml}</ul>
      <h4 style="margin: 10px 0 6px;">방향 + 구질 조합 요약</h4>
      <ul style="margin: 0 0 0 18px; padding: 0;">${comboHtml}</ul>
    </div>
  `;
}

/**
 * 홈 탭 렌더링
 */
async function renderHomeTab(container) {
  const [players, courses, rounds] = await Promise.all([
    getAll('player_info'),
    getAll('course_info'),
    getAll('rounds')
  ]);
  const me = players.find((p) => Number(p.id) === 1);
  const completedRounds = rounds.filter((r) => Number(r.status) === 2);
  const activeRounds = rounds.filter((r) => Number(r.status) === 1);
  const dirtyCount = getDirtyRoundUids().size;

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title">MyGolf Tracker 준비 완료</h2>
      <p style="color: var(--text-sub); margin: 0 0 12px 0;">
        데이터베이스가 정상적으로 초기화되었습니다.
      </p>
      <div class="grid-2" style="margin-bottom: 12px;">
        <div><strong>플레이어</strong>: ${me && me.player_name ? me.player_name : '미설정'}</div>
        <div><strong>핸디캡(HC)</strong>: ${me ? Number(me.handicap ?? 0) : 0}</div>
        <div><strong>등록 구장 수</strong>: ${courses.length}개</div>
        <div><strong>완료 라운드</strong>: ${completedRounds.length}회</div>
        <div><strong>진행 중 라운드</strong>: ${activeRounds.length}회</div>
        <div><strong>미동기화 변경</strong>: ${dirtyCount}건</div>
      </div>
      <button type="button" class="btn btn-primary btn-block" id="btn-go-stats">
        통계 화면 보기
      </button>
    </div>
  `;

  const btnStats = container.querySelector('#btn-go-stats');
  if (btnStats) {
    btnStats.addEventListener('click', () => switchTab('stats'));
  }
}

/**
 * 스코어카드 탭 렌더링
 */
async function renderRoundTab(container) {
  const rounds = await getAll('rounds');
  rounds.sort((a, b) => String(b.round_date || '').localeCompare(String(a.round_date || '')));

  const rowsHtml = rounds.length
    ? rounds
        .map((r) => {
          const statusLabel = Number(r.status) === 2 ? '완료' : '진행 중';
          return `<li>${r.round_date || '날짜 미지정'} (${statusLabel})</li>`;
        })
        .join('')
    : '<li>저장된 라운드 기록이 없습니다.</li>';

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title">스코어카드</h2>
      <p style="color: var(--text-sub); margin: 0 0 10px 0;">저장된 라운드 목록입니다.</p>
      <ul style="margin: 0; padding-left: 18px;">${rowsHtml}</ul>
    </div>
  `;
}

/**
 * 구장/동반자 탭 렌더링
 */
async function renderCoursesTab(container) {
  const [courses, players] = await Promise.all([
    getAll('course_info'),
    getAll('player_info')
  ]);
  const companions = players.filter((p) => Number(p.id) !== 1);

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title">구장 / 동반자 현황</h2>
      <div class="grid-2">
        <div><strong>등록 구장</strong>: ${courses.length}개</div>
        <div><strong>등록 동반자</strong>: ${companions.length}명</div>
      </div>
    </div>
  `;
}

/**
 * 드라이브 동기화 탭 렌더링
 */
async function renderSyncTab(container) {
  const dirtyCount = getDirtyRoundUids().size;
  const tokenStatus = currentAccessToken ? '연결됨' : '미연결';

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title">Google Drive 동기화</h2>
      <p style="color: var(--text-sub); margin: 0 0 10px 0;">
        액세스 토큰 상태: <strong>${tokenStatus}</strong><br />
        미동기화 라운드 변경: <strong>${dirtyCount}건</strong>
      </p>
      <button type="button" class="btn btn-secondary btn-block" id="btn-sync-refresh">
        상태 새로고침
      </button>
    </div>
  `;

  const btnRefresh = container.querySelector('#btn-sync-refresh');
  if (btnRefresh) {
    btnRefresh.addEventListener('click', () => {
      renderSyncTab(container);
      showToast('동기화 상태를 갱신했습니다.');
    });
  }
}

/**
 * 하단 네비게이션 탭 전환 처리
 */
export async function switchTab(tabName = 'home') {
  currentTab = tabName;
  const container = document.getElementById('app-content');
  if (!container) return;

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  switch (tabName) {
    case 'home':
      await renderHomeTab(container);
      break;
    case 'round':
      await renderRoundTab(container);
      break;
    case 'courses':
      await renderCoursesTab(container);
      break;
    case 'stats':
      await renderLossAndRecoveryStatsCard(container);
      break;
    case 'sync':
      await renderSyncTab(container);
      break;
    default:
      await renderHomeTab(container);
      break;
  }
}

function bindBottomNavigation() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    if (btn.dataset.bound === 'true') return;
    btn.dataset.bound = 'true';
    btn.addEventListener('click', () => {
      const targetTab = btn.dataset.tab || 'home';
      switchTab(targetTab).catch((err) => {
        console.error('[App] 탭 전환 오류:', err);
        showToast('화면을 불러오는 중 오류가 발생했습니다.');
      });
    });
  });
}

export async function initApp() {
  await initDB();
  await seedInitialData();
  await migrateLocalTeeCodesIfNeeded();
  bindBottomNavigation();
  await switchTab(currentTab);
}
