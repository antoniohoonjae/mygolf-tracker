/**
 * app.js (v1.1.1.0-261224)
 * MyGolf Tracker 메인 컨트롤러
 * - initApp() 완료 후 초기 홈 화면 렌더링 및 하단 5개 탭(.nav-btn) 전환 핸들러 연결
 * - 완료 라운드 수정 동기화, 동반자/내 HC 자동 계산, 홀 정보 편집, 손실/리커버리 통계 로직 포함
 * - 라운드 기록 목록 카드 클릭 -> 상세 보기 진입 및 상세 보기 내부 삭제 기능 지원
 */

import { GAME_MODES, WEATHER_CODES } from './codes.js';
import {
  getAll,
  getById,
  putRecord,
  deleteRecord,
  recordRoundTombstone,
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
 * HTML 이스케이프 헬퍼 (XSS 방지)
 */
function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
 * 라운드 및 하위 hole_cards, shots 삭제 처리 (tombstone 기록 포함)
 */
export async function deleteRoundWithCascade(roundId) {
  const targetId = Number(roundId);
  const round = await getById('rounds', targetId);
  if (!round) return { ok: false, reason: 'round_not_found' };

  const [holeCards, shots] = await Promise.all([
    getAll('hole_cards'),
    getAll('shots')
  ]);

  const targetCards = holeCards.filter((hc) => Number(hc.round_id) === targetId);
  const targetCardIds = new Set(targetCards.map((hc) => Number(hc.id)));
  const targetShots = shots.filter(
    (s) => Number(s.round_id) === targetId || targetCardIds.has(Number(s.hole_card_id))
  );

  for (const s of targetShots) {
    await deleteRecord('shots', s.id);
  }
  for (const hc of targetCards) {
    await deleteRecord('hole_cards', hc.id);
  }

  const rUid = ensureRoundUid(round);
  recordRoundTombstone(rUid);
  await deleteRecord('rounds', targetId);

  return { ok: true, roundUid: rUid };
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
        <div><strong>플레이어</strong>: ${escapeHtml(me && me.player_name ? me.player_name : '미설정')}</div>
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
 * 라운드 기록 상세 보기 렌더링 (삭제 버튼은 이 화면 내부에만 배치)
 */
export async function renderRoundDetail(container, roundId) {
  const targetId = Number(roundId);
  const [round, courses, clubs, allCards, allShots] = await Promise.all([
    getById('rounds', targetId),
    getAll('course_info'),
    getAll('club_info'),
    getAll('hole_cards'),
    getAll('shots')
  ]);

  if (!round) {
    showToast('해당 라운드 기록을 찾을 수 없습니다.');
    await renderRoundTab(container);
    return;
  }

  const course = courses.find((c) => Number(c.id) === Number(round.course_id));
  const club = course ? clubs.find((cl) => Number(cl.id) === Number(course.club_id)) : null;
  const clubName = club?.club_name || club?.name || course?.course_name || course?.name || '구장 미지정';
  const courseName = course?.course_name || course?.name || 'Main Course';
  const statusLabel = Number(round.status) === 2 ? '완료' : '진행 중';
  const gameModeLabel = GAME_MODES[Number(round.game_mode || 1)] || '일반 스트로크';
  const weatherLabel = WEATHER_CODES[Number(round.weather || 1)] || '-';

  const cards = allCards
    .filter((hc) => Number(hc.round_id) === targetId)
    .sort((a, b) => Number(a.hole_no) - Number(b.hole_no));

  const cardIds = new Set(cards.map((hc) => Number(hc.id)));
  const roundShots = allShots.filter(
    (s) => Number(s.round_id) === targetId || cardIds.has(Number(s.hole_card_id))
  );

  let scoreSum = 0;
  let parSum = 0;
  let puttsSum = 0;
  let playedCount = 0;

  for (const hc of cards) {
    parSum += Number(hc.par || 0);
    if (hc.my_score !== null && hc.my_score !== undefined && hc.my_score !== '') {
      scoreSum += Number(hc.my_score);
      playedCount += 1;
    }
    if (hc.putts !== null && hc.putts !== undefined && hc.putts !== '') {
      puttsSum += Number(hc.putts);
    }
  }

  const overPar = playedCount > 0 ? scoreSum - parSum : null;
  const overLabel =
    overPar === null ? '-' : overPar > 0 ? `+${overPar}` : overPar === 0 ? 'E' : `${overPar}`;

  const holeRowsHtml = cards.length
    ? cards
        .map((hc) => {
          const sc =
            hc.my_score !== null && hc.my_score !== undefined && hc.my_score !== ''
              ? hc.my_score
              : '-';
          const pt =
            hc.putts !== null && hc.putts !== undefined && hc.putts !== '' ? hc.putts : '-';
          const fir = hc.par === 3 ? '-' : hc.fir === true ? 'O' : hc.fir === false ? 'X' : '-';
          const gir = hc.gir === true ? 'O' : hc.gir === false ? 'X' : '-';
          return `
            <tr>
              <td>${Number(hc.hole_no)}</td>
              <td>${Number(hc.par || 4)}</td>
              <td><strong>${sc}</strong></td>
              <td>${pt}</td>
              <td>${fir}/${gir}</td>
              <td>${Number(hc.penalty_strokes || 0)}</td>
            </tr>
          `;
        })
        .join('')
    : '<tr><td colspan="6" style="color: var(--text-sub);">홀 카드 기록이 없습니다.</td></tr>';

  container.innerHTML = `
    <div class="card">
      <div class="detail-header">
        <button type="button" class="btn btn-outline btn-sm" id="btn-back-to-list">← 목록으로</button>
        <span class="round-status-badge ${Number(round.status) === 2 ? 'done' : 'active'}">${statusLabel}</span>
      </div>
      <h2 class="card-title" style="margin-top: 12px; margin-bottom: 4px;">${escapeHtml(clubName)}</h2>
      <p style="color: var(--text-sub); margin: 0 0 12px 0; font-size: 14px;">
        ${escapeHtml(round.round_date || '날짜 미지정')} ${escapeHtml(round.start_time || '')} · ${escapeHtml(courseName)} · ${escapeHtml(gameModeLabel)}
      </p>

      <div class="grid-3" style="margin-bottom: 12px;">
        <div class="summary-box">
          <div class="summary-label">스코어</div>
          <div class="summary-value">${playedCount > 0 ? scoreSum : '-'}</div>
        </div>
        <div class="summary-box">
          <div class="summary-label">오버파</div>
          <div class="summary-value">${overLabel}</div>
        </div>
        <div class="summary-box">
          <div class="summary-label">퍼트 / 샷</div>
          <div class="summary-value">${puttsSum || '-'} / ${roundShots.length}</div>
        </div>
      </div>

      <div class="detail-meta">
        <div><strong>날씨</strong>: ${escapeHtml(weatherLabel)}</div>
        <div><strong>Par 합계</strong>: ${parSum || '-'}</div>
        <div><strong>플레이 핸디</strong>: ${Number(round.my_handi ?? 0)}</div>
        ${round.memo ? `<div style="grid-column: 1 / -1;"><strong>메모</strong>: ${escapeHtml(round.memo)}</div>` : ''}
      </div>

      <div class="table-wrap" style="margin-top: 14px;">
        <table class="score-table">
          <thead>
            <tr>
              <th>홀</th>
              <th>Par</th>
              <th>타수</th>
              <th>퍼트</th>
              <th>FIR/GIR</th>
              <th>벌타</th>
            </tr>
          </thead>
          <tbody>${holeRowsHtml}</tbody>
        </table>
      </div>

      <div class="detail-actions">
        <button type="button" class="btn btn-danger btn-block" id="btn-delete-round">
          이 라운드 기록 삭제
        </button>
      </div>
    </div>
  `;

  const btnBack = container.querySelector('#btn-back-to-list');
  if (btnBack) {
    btnBack.addEventListener('click', () => renderRoundTab(container));
  }

  const btnDelete = container.querySelector('#btn-delete-round');
  if (btnDelete) {
    btnDelete.addEventListener('click', async () => {
      const ok = window.confirm(
        `${clubName} (${round.round_date || '날짜 미지정'}) 라운드 기록을 삭제하시겠습니까?\n삭제 후에는 복구할 수 없습니다.`
      );
      if (!ok) return;

      await deleteRoundWithCascade(targetId);
      showToast('라운드 기록이 삭제되었습니다.');
      await renderRoundTab(container);
    });
  }
}

/**
 * 스코어카드 탭 렌더링 (목록 카드 클릭 -> 상세 보기, 목록에는 삭제 버튼 미노출)
 */
async function renderRoundTab(container) {
  const [rounds, courses, clubs, holeCards] = await Promise.all([
    getAll('rounds'),
    getAll('course_info'),
    getAll('club_info'),
    getAll('hole_cards')
  ]);

  rounds.sort((a, b) => {
    const ka = `${a.round_date || ''} ${a.start_time || ''}`;
    const kb = `${b.round_date || ''} ${b.start_time || ''}`;
    return kb.localeCompare(ka);
  });

  const courseById = new Map(courses.map((c) => [Number(c.id), c]));
  const clubById = new Map(clubs.map((cl) => [Number(cl.id), cl]));
  const cardsByRound = new Map();
  for (const hc of holeCards) {
    const rid = Number(hc.round_id);
    if (!cardsByRound.has(rid)) cardsByRound.set(rid, []);
    cardsByRound.get(rid).push(hc);
  }

  const rowsHtml = rounds.length
    ? rounds
        .map((r) => {
          const course = courseById.get(Number(r.course_id));
          const club = course ? clubById.get(Number(course.club_id)) : null;
          const clubName =
            club?.club_name || club?.name || course?.course_name || course?.name || '구장 미지정';
          const courseName = course?.course_name || course?.name || 'Main Course';
          const cards = cardsByRound.get(Number(r.id)) || [];
          const holeCount = cards.length || Number(course?.hole_count || 18);
          let scoreSum = 0;
          let parSum = 0;
          let playedHoles = 0;
          for (const hc of cards) {
            parSum += Number(hc.par || 0);
            if (hc.my_score !== null && hc.my_score !== undefined && hc.my_score !== '') {
              scoreSum += Number(hc.my_score);
              playedHoles += 1;
            }
          }
          const scoreDisplay = playedHoles > 0 ? String(scoreSum) : '-';
          const handiDisplay =
            r.my_handi !== null && r.my_handi !== undefined ? Number(r.my_handi) : '-';
          const statusLabel = Number(r.status) === 2 ? '완료' : '진행 중';
          const statusClass = Number(r.status) === 2 ? 'done' : 'active';
          const gameModeLabel = GAME_MODES[Number(r.game_mode || 1)] || '일반 스트로크';

          return `
            <button type="button" class="round-card" data-round-id="${Number(r.id)}">
              <div class="round-card-top">
                <span class="round-date">${escapeHtml(r.round_date || '날짜 미지정')} ${escapeHtml(r.start_time || '')}</span>
                <span class="round-status-badge ${statusClass}">${statusLabel}</span>
              </div>
              <div class="round-card-main">
                <span class="round-club-name">${escapeHtml(clubName)}</span>
                <span class="round-score-wrap">
                  <strong class="round-score">${scoreDisplay}/${handiDisplay}</strong>
                  <span class="round-chevron" aria-hidden="true">›</span>
                </span>
              </div>
              <div class="round-card-meta">
                ${escapeHtml(courseName)} / ${holeCount}홀 / Par ${parSum || 72} / ${escapeHtml(gameModeLabel)}
              </div>
            </button>
          `;
        })
        .join('')
    : '<p style="color: var(--text-sub); margin: 0;">저장된 라운드 기록이 없습니다.</p>';

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title">라운드 기록 목록 (${rounds.length}건)</h2>
      <div class="round-list" id="round-list-container">
        ${rowsHtml}
      </div>
    </div>
  `;

  const listEl = container.querySelector('#round-list-container');
  if (listEl) {
    listEl.addEventListener('click', (event) => {
      const cardBtn = event.target.closest('.round-card[data-round-id]');
      if (!cardBtn) return;
      const roundId = cardBtn.dataset.roundId;
      renderRoundDetail(container, roundId).catch((err) => {
        console.error('[App] 라운드 상세 보기 오류:', err);
        showToast('라운드 상세 정보를 불러오는 중 오류가 발생했습니다.');
      });
    });
  }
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
