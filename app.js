/**
 * app.js (v1.3.2.10.261230)
 * - 구장 입력 시 실시간 이름 확인/중복 알림 배지 및 구장·티박스 삭제 확인/Tombstone(삭제 이력) 기록 추가
 * 메인 화면 라우팅, 구장/동반자 관리, 모바일 원터치 스코어카드, 드라이브 연결 해제 및 로컬 초기화
 * - player_info 이름 필드 player_name 우선 + second_name/first_name 폴백 정리
 * - 온라인 복귀 시 대기 큐(mygolf_dirty_round_uids) 자동 재전송
 * - 라운드 삭제 시 Tombstone 기록(recordRoundTombstone)
 * - 드라이브 동기화 탭에서 원격 modifiedTime vs 로컬 syncedAt 비교 및 대기 큐 경고 UI 표시
 * - 새 구장 등록 시 중복 구장·코스·티박스 확인 및 폼 중복 제출 방지
 */

import {
  TEE_CODES,
  TEE_ORDER,
  GENDER_CODES,
  GAME_MODES,
  SHOT_INPUT_MODES,
  CLUB_CODES,
  START_SPOT_CODES,
  AIMING_CODES,
  CONTACT_CODES,
  CONTACT_ORDER,
  DIRECTION_CODES,
  DIRECTION_ORDER,
  CURVE_CODES,
  CURVE_ORDER,
  RESULT_SPOT_BASE,
  RESULT_SPOT_ZONES,
  GRID_3X3_LABELS,
  PENALTY_CODES,
  getResultSpotLabel,
  spotToStartSpotCode,
  startSpotToResultSpotCode,
  normalizeTeeCode,
  SLOPE_DIR_BALL_FEET,
  SLOPE_DIR_LEFT_RIGHT,
  SLOPE_STRENGTH,
  normalizeSlopeCode,
  parseSlopeCode,
  getSlopeLabel
} from './codes.js';

import {
  getAll,
  getById,
  getByIndex,
  addRecord,
  putRecord,
  deleteRecord,
  createNewRound,
  ensureRoundUid,
  stampUpdatedAt,
  recordRoundTombstone,
  recordMasterTombstone,
  getMasterKey,
  resetIndexedDBOnly,
  resetLocalStorageOnly,
  resetAllLocalData,
  migrateLocalTeeCodesIfNeeded,
  safeParseJSON
} from './db.js';

import {
  calculateRoundStats,
  calculateJwachongudol,
  resolvePartnerIndex,
  deriveHoleMetricsFromShots,
  getShotFormattedParts,
  analyzeShotTendencies,
  calculateLossAndRecoveryStats
} from './game_logic.js';

import {
  APP_VERSION,
  AUTHORIZED_JS_ORIGIN,
  isGoogleDriveLoggedIn,
  loginGoogleDrive,
  disconnectGoogleDrive,
  mergePendingAndSyncBackup,
  runDailyInitialPullIfNeeded,
  syncOnRoundFinished,
  flushDirtyRoundsIfOnline,
  getDirtyRoundUids,
  getLocalSyncMeta,
  downloadLocalBackupFile,
  restoreFromLocalFile
} from './drive.js';

// 전역 UI/편집 상태 저장소 (탭, 라운드 목록/상세, 샷 작성 드래프트, 모달 선택값)
const state = {
  currentTab: 'home',
  roundViewMode: 'list', // 'list' | 'detail' (스코어카드 2단계 흐름)
  syncView: 'drive', // 'drive' | 'profile' 분리
  coursesView: 'courses', // 'courses' | 'players' 분리
  activeRoundId: null,
  selectedHoleNo: 1,
  editingShotId: null,
  lastSyncedEditingShotId: null,
  editingTeeId: null,
  editingPlayerId: null,
  shotDraftZone: null,
  shotDraftGridPos: null,
  draftStartSpot: null,
  draftSlopeCode: '1111',
  draftSpot: null
};

const TROUBLE_TEXT_COLOR = '#dc2626';
const SHOT_FORMAT_GUIDE = '클럽 | 라이 | 경사 | 에이밍 | 남은거리 | 컨택 | 공방향 | 구질 | 낙하지점 | 벌타';
let onlineListenerBound = false;

export function showToast(message, duration = 2400) {
  const toastEl = document.getElementById('app-toast');
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.add('show');
  clearTimeout(toastEl._timer);
  toastEl._timer = setTimeout(() => {
    toastEl.classList.remove('show');
  }, duration);
}

function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function normalizeText(str) {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

function isClubNameMatched(existingClubName, inputClubName) {
  const a = normalizeText(existingClubName);
  const b = normalizeText(inputClubName);
  if (!a || !b) return false;
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  const longer = Math.max(a.length, b.length);
  if (shorter >= 4 && shorter / longer >= 0.6) {
    return a.includes(b) || b.includes(a);
  }
  return false;
}


function recordDeletedCourseInfo({ clubName, courseName, teeCode, teeId, courseId, clubId, usedRoundCount = 0 }) {
  try {
    const key = 'mygolf_deleted_courses_log';
    const raw = localStorage.getItem(key);
    const list = raw ? JSON.parse(raw) : [];
    const entry = {
      deleted_at: new Date().toISOString(),
      club_name: clubName || '',
      course_name: courseName || '',
      tee_code: teeCode != null ? Number(teeCode) : null,
      tee_id: teeId != null ? Number(teeId) : null,
      course_id: courseId != null ? Number(courseId) : null,
      club_id: clubId != null ? Number(clubId) : null,
      used_round_count: Number(usedRoundCount || 0)
    };
    list.unshift(entry);
    localStorage.setItem(key, JSON.stringify(list.slice(0, 100)));
  } catch (_) {}
}

function getDeletedCoursesLog() {
  const list = safeParseJSON(localStorage.getItem('mygolf_deleted_courses_log'), []);
  return Array.isArray(list) ? list : [];
}

// 구장·코스·티박스 중복 등록 사전 탐지 (수정 시 자기 자신 제외)
function findDuplicateCourseTee({
  clubName,
  courseName,
  teeCode,
  clubs,
  courses,
  tees,
  excludeTeeId = null
}) {
  const normCourse = normalizeText(courseName);
  const targetTeeCode = Number(teeCode);

  for (const t of tees) {
    if (excludeTeeId != null && Number(t.id) === Number(excludeTeeId)) continue;
    if (Number(t.tee_code) !== targetTeeCode) continue;

    const course = courses.find((c) => Number(c.id) === Number(t.course_id));
    if (!course) continue;
    if (normalizeText(course.name) !== normCourse) continue;

    const club = clubs.find((cl) => Number(cl.id) === Number(course.club_id));
    if (!club) continue;

    if (isClubNameMatched(club.name, clubName)) {
      return {
        tee: t,
        course,
        club
      };
    }
  }
  return null;
}

function renderColoredShotLineHtml(shot) {
  const p = getShotFormattedParts(shot);
  const red = (text, active) =>
    active
      ? `<span style="color:${TROUBLE_TEXT_COLOR}; font-weight:800;">${escapeHtml(text)}</span>`
      : escapeHtml(text);

  return `<span style="font-weight:400;"><strong>#${escapeHtml(p.shotNo)}</strong> ${escapeHtml(p.club)} | ${red(
    p.startSpot,
    p.isTroubleStartSpot
  )} | ${escapeHtml(p.slope)} | ${escapeHtml(p.aiming)} | ${escapeHtml(p.remainDist)} | ${red(
    p.contact,
    p.isTroubleContact
  )} | ${escapeHtml(p.dir)} | ${red(p.curve, p.isTroubleCurve)} | ${red(
    p.spot,
    p.isTroubleSpot
  )} | ${red(p.penalty, p.isTroublePenalty)}</span>`;
}

function getTodayISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

async function touchRoundUpdatedAt(round) {
  if (!round || typeof round !== 'object') return;
  round.round_uid = ensureRoundUid(round);
  stampUpdatedAt(round);
  await putRecord('rounds', round);
}

function getPlayerRawName(player) {
  if (!player) return '';
  const unified = String(player.player_name || '').trim();
  if (unified) return unified;
  const legacy = `${player.second_name || ''}${player.first_name || ''}`.trim();
  if (legacy) return legacy;
  const fallbackName = String(player.name || '').trim();
  return fallbackName;
}

function compareAlpha(a, b) {
  return String(a || '').localeCompare(String(b || ''), ['ko', 'en'], {
    sensitivity: 'base',
    numeric: true
  });
}

function sortTeesAlphabetically(tees, courses, clubs) {
  return [...tees].sort((a, b) => {
    const cA = courses.find((c) => Number(c.id) === Number(a.course_id));
    const clA = cA ? clubs.find((cl) => Number(cl.id) === Number(cA.club_id)) : null;
    const cB = courses.find((c) => Number(c.id) === Number(b.course_id));
    const clB = cB ? clubs.find((cl) => Number(cl.id) === Number(cB.club_id)) : null;
    const byClub = compareAlpha(clA?.name || '', clB?.name || '');
    if (byClub !== 0) return byClub;
    const byCourse = compareAlpha(cA?.name || '', cB?.name || '');
    if (byCourse !== 0) return byCourse;
    return TEE_ORDER.indexOf(Number(a.tee_code)) - TEE_ORDER.indexOf(Number(b.tee_code));
  });
}

function sortPlayersAlphabetically(players) {
  return [...players].sort((a, b) => compareAlpha(formatPlayerName(a), formatPlayerName(b)));
}

function formatPlayerName(player) {
  if (!player) return '미지정';
  const raw = getPlayerRawName(player);
  if (raw) return raw;
  return Number(player.id) === 1 ? '미입력' : `선수 #${player.id}`;
}

function buildTeeSelectOptionsHtml(selectedTee = null, includeUnset = true) {
  const norm = normalizeTeeCode(selectedTee);
  const unsetOpt = includeUnset
    ? `<option value="" ${norm === null ? 'selected' : ''}>티박스</option>`
    : '';
  const opts = TEE_ORDER.filter((k) => TEE_CODES[k])
    .map(
      (k) =>
        `<option value="${k}" ${norm === Number(k) ? 'selected' : ''}>${escapeHtml(TEE_CODES[k].label)}</option>`
    )
    .join('');
  return unsetOpt + opts;
}

function compareRoundsDesc(a, b) {
  const dateCmp = String(b?.round_date || '').localeCompare(String(a?.round_date || ''));
  if (dateCmp !== 0) return dateCmp;
  const timeCmp = String(b?.start_time || '00:00').localeCompare(String(a?.start_time || '00:00'));
  if (timeCmp !== 0) return timeCmp;
  return Number(b?.id || 0) - Number(a?.id || 0);
}

function calcDifferential(totalScore, tee) {
  const score = Number(totalScore);
  const cr = Number(tee?.course_rating);
  const sr = Number(tee?.slope_rating);
  if (!Number.isFinite(score) || score <= 0 || !Number.isFinite(cr) || !Number.isFinite(sr) || sr <= 0) {
    return null;
  }
  return Math.round(((score - cr) * 113) / sr * 10) / 10;
}

/**
 * 공식 WHS (World Handicap System) 기준 핸디캡 인덱스 계산
 * 최근 최대 20라운드 중 유효한 Score Differential 개수의 상위 기록 평균 + 규정 조정치 적용
 */
// 최근 최대 20개 18홀 Differential 기반 WHS 핸디캡 인덱스 및 규정 조정치 산출
function calculateWHSHandicapIndex(differentials) {
  const valid = differentials
    .filter((d) => typeof d === 'number' && Number.isFinite(d))
    .slice(0, 20);
  const n = valid.length;
  if (n < 3) {
    return { index: null, usedCount: 0, totalCount: n, adjustment: 0, needed: 3 - n };
  }

  let pick = 1;
  let adj = 0;
  if (n === 3) { pick = 1; adj = -2.0; }
  else if (n === 4) { pick = 1; adj = -1.0; }
  else if (n === 5) { pick = 1; adj = 0.0; }
  else if (n === 6) { pick = 2; adj = -1.0; }
  else if (n >= 7 && n <= 8) { pick = 2; adj = 0.0; }
  else if (n >= 9 && n <= 11) { pick = 3; adj = 0.0; }
  else if (n >= 12 && n <= 14) { pick = 4; adj = 0.0; }
  else if (n >= 15 && n <= 16) { pick = 5; adj = 0.0; }
  else if (n >= 17 && n <= 18) { pick = 6; adj = 0.0; }
  else if (n === 19) { pick = 7; adj = 0.0; }
  else { pick = 8; adj = 0.0; }

  const sorted = [...valid].sort((a, b) => a - b);
  const selected = sorted.slice(0, pick);
  const avg = selected.reduce((sum, v) => sum + v, 0) / pick;
  const rawIdx = avg + adj;
  // WHS: 소수점 첫째 자리 반올림(일반) / 최대 상한 54.0 제한
  const index = Math.min(54.0, Math.round(rawIdx * 10) / 10);

  return { index, usedCount: pick, totalCount: n, adjustment: adj, needed: 0 };
}

function formatDateTimeDisplay(roundDate, startTime) {
  const dStr = String(roundDate || getTodayISO()).replace(/-/g, '.');
  const tStr = String(startTime || '08:00').slice(0, 5);
  return `${dStr} ${tStr}`;
}

// 통계 포함 여부 판별: 명시적 include_in_stats 우선, 없으면 기본 티박스 일치 여부
function isRoundIncludedInStats(round, myPlayer) {
  if (!round) return false;
  if (typeof round.include_in_stats === 'boolean') {
    return round.include_in_stats;
  }
  const myTee = normalizeTeeCode(round.my_tee);
  const defaultTee = normalizeTeeCode(myPlayer?.default_tee);
  if (myTee !== null && defaultTee !== null) {
    return myTee === defaultTee;
  }
  return true;
}

/**
 * 통계 기준(include_in_stats)에 포함된 전체 홀 기록으로
 * 내 18홀 환산 평균 타수(소수점 이하 버림) 계산
 */
function computeMyAvgHandicap(rounds, holeCards, myPlayer) {
  const includedRounds = (rounds || []).filter((r) => isRoundIncludedInStats(r, myPlayer));
  const includedRoundIds = new Set(includedRounds.map((r) => Number(r.id)));
  const includedCards = (holeCards || []).filter((hc) => includedRoundIds.has(Number(hc.round_id)));
  const overall = calculateRoundStats(includedCards);
  if (overall.playedHoles <= 0) return 0;
  return Math.floor((overall.totalScore / overall.playedHoles) * 18);
}

/**
 * 라운딩 완료 시 동반자 핸디캡 자동 갱신
 * - 기존 핸디캡이 0 이하: 첫 라운딩 총 점수
 * - 기존 핸디캡이 0 초과: Math.floor((저장된 핸디캡 + 라운딩 총 점수) / 2)
 */
async function promptAndUpdateHandicapAfterDelete() {
  const [players, allRounds, allCards] = await Promise.all([
    getAll('player_info'),
    getAll('rounds'),
    getAll('hole_cards')
  ]);
  const mePlayer = players.find((p) => Number(p.id) === 1);
  if (!mePlayer) return;

  const suggestedHc = computeMyAvgHandicap(allRounds, allCards, mePlayer);
  const curHc = Number(mePlayer.handicap ?? 0);
  if (suggestedHc !== curHc) {
    const applyHc = confirm(
      `라운드 기록이 삭제되었습니다.\n\n현재 내 HC: ${curHc} → 평균 총타수 기준 HC: ${suggestedHc}\n\n다시 계산하여 내 HC를 ${suggestedHc}로 반영하시겠습니까?`
    );
    if (applyHc) {
      mePlayer.handicap = suggestedHc;
      await putRecord('player_info', mePlayer);
      showToast(`내 HC가 ${suggestedHc}로 업데이트되었습니다.`);
    }
  }
}

// 라운드 완료 시 동반자 핸디캡 누적 평균 갱신
async function updateCompanionHandicapsOnRoundFinish(round, holeCards, players) {
  const byId = new Map(players.map((p) => [Number(p.id), p]));
  const compSlots = [
    { idKey: 'comp1_id', scoreKey: 'comp1_score' },
    { idKey: 'comp2_id', scoreKey: 'comp2_score' },
    { idKey: 'comp3_id', scoreKey: 'comp3_score' }
  ];

  for (const slot of compSlots) {
    const compId = round[slot.idKey] ? Number(round[slot.idKey]) : null;
    if (!compId) continue;
    const player = byId.get(compId);
    if (!player) continue;

    const playedScores = holeCards
      .map((h) => h[slot.scoreKey])
      .filter((v) => v !== null && v !== undefined && v !== '')
      .map((v) => Number(v))
      .filter((v) => Number.isFinite(v));

    if (playedScores.length === 0) continue;
    const totalScore = playedScores.reduce((sum, v) => sum + v, 0);
    const savedHc = Number(player.handicap ?? 0);

    const nextHc =
      !Number.isFinite(savedHc) || savedHc <= 0
        ? Math.floor(totalScore)
        : Math.floor((savedHc + totalScore) / 2);

    player.handicap = nextHc;
    await putRecord('player_info', player);
  }
}

async function finalizeRoundTeeSettings(round, players) {
  const byId = new Map(players.map((p) => [Number(p.id), p]));
  const slots = [
    { id: 1, teeField: 'my_tee' },
    { id: round.comp1_id ? Number(round.comp1_id) : null, teeField: 'comp1_tee' },
    { id: round.comp2_id ? Number(round.comp2_id) : null, teeField: 'comp2_tee' },
    { id: round.comp3_id ? Number(round.comp3_id) : null, teeField: 'comp3_tee' }
  ];

  let myConfirmedDefaultTee = normalizeTeeCode(byId.get(1)?.default_tee);
  for (const slot of slots) {
    if (!slot.id) continue;
    const player = byId.get(slot.id);
    if (!player) continue;
    const finalTee = normalizeTeeCode(round[slot.teeField]);
    const masterTee = normalizeTeeCode(player.default_tee);
    if (masterTee === null && finalTee !== null) {
      player.default_tee = finalTee;
      await putRecord('player_info', player);
      if (slot.id === 1) {
        myConfirmedDefaultTee = finalTee;
      }
    }
  }

  const finalMyTee = normalizeTeeCode(round.my_tee);
  if (finalMyTee !== null && myConfirmedDefaultTee !== null) {
    round.include_in_stats = finalMyTee === myConfirmedDefaultTee;
  } else {
    round.include_in_stats = true;
  }
}

function resetShotDraft() {
  state.editingShotId = null;
  state.lastSyncedEditingShotId = null;
  state.shotDraftZone = null;
  state.shotDraftGridPos = null;
  state.draftStartSpot = null;
  state.draftSlopeCode = '1111';
  state.draftSpot = null;
}

function syncSpotDraftStateFromCode(spotCode) {
  if (spotCode === null || spotCode === undefined || spotCode === '') {
    state.draftSpot = null;
    state.shotDraftZone = null;
    state.shotDraftGridPos = null;
    return;
  }
  const num = Number(spotCode);
  state.draftSpot = num;
  if (num >= 61 && num <= 89) {
    state.shotDraftZone = Math.floor(num / 10) * 10;
    state.shotDraftGridPos = num % 10;
  } else if (num >= 91 && num <= 98) {
    state.shotDraftZone = 100;
    state.shotDraftGridPos = num % 10;
  } else if (num >= 101 && num <= 109) {
    state.shotDraftZone = 100;
    state.shotDraftGridPos = num % 10;
  } else {
    state.shotDraftZone = null;
    state.shotDraftGridPos = null;
  }
}

// 앱 부팅: 네비게이션/온라인복귀 리스너 바인딩 -> 티 마이그레이션 -> 일일 Pull -> 활성 라운드 복원
export async function initApp() {
  const headerElInit = document.getElementById('header-title');
  if (headerElInit) headerElInit.textContent = `⛳ MyGolf Tracker v${APP_VERSION}`;
  const navButtons = document.querySelectorAll('.nav-btn');
  navButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      switchTab(btn.dataset.tab);
    });
  });

  if (!onlineListenerBound) {
    onlineListenerBound = true;
    window.addEventListener('online', async () => {
      const flushRes = await flushDirtyRoundsIfOnline();
      if (flushRes?.ok && flushRes.flushed > 0) {
        showToast(`온라인 복귀: 미전송 라운드 ${flushRes.flushed}건을 드라이브에 동기화했습니다.`);
        if (state.currentTab === 'sync') {
          await renderCurrentTab();
        }
      }
    });
  }

  await migrateLocalTeeCodesIfNeeded();
  const dailyPull = await runDailyInitialPullIfNeeded();
  if (dailyPull.pulled) {
    showToast(
      dailyPull.flushedDirty
        ? '미전송 라운드를 우선 반영하고 드라이브 데이터를 동기화했습니다.'
        : '오늘 첫 시작 드라이브 데이터를 불러왔습니다.'
    );
  }

  const rounds = await getAll('rounds');
  const inProgress = rounds
    .filter((r) => Number(r.status) === 1)
    .sort((a, b) => b.id - a.id);

  if (inProgress.length > 0) {
    state.activeRoundId = inProgress[0].id;
  } else if (rounds.length > 0) {
    state.activeRoundId = rounds.sort((a, b) => b.id - a.id)[0].id;
  }

  const headerEl = document.getElementById('header-title');
  if (headerEl) headerEl.textContent = `⛳ MyGolf Tracker v${APP_VERSION}`;

  await renderCurrentTab();
}

export async function switchTab(tabName) {
  state.currentTab = tabName;
  if (tabName === 'round') {
    state.roundViewMode = 'list';
  }
  state.editingTeeId = null;
  state.editingPlayerId = null;
  resetShotDraft();

  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });

  const headerEl = document.getElementById('header-title');
  if (headerEl) headerEl.textContent = `⛳ MyGolf Tracker v${APP_VERSION}`;

  await renderCurrentTab();
}

async function renderCurrentTab() {
  const container = document.getElementById('app-content');
  if (!container) return;

  switch (state.currentTab) {
    case 'home':
      await renderHomeTab(container);
      break;
    case 'round':
      await renderRoundTab(container);
      break;
    case 'courses':
      await renderCoursesAndPlayersTab(container);
      break;
    case 'stats':
      await renderStatsTab(container);
      break;
    case 'sync':
      await renderDriveSyncTab(container);
      break;
    default:
      await renderHomeTab(container);
  }
}

// 홈 탭: 새 라운딩 생성 폼, 일시 피커, 동반자 중복 선택 방지 및 검증
async function renderHomeTab(container) {
  const [clubs, courses, tees, players, rounds, holeCards] = await Promise.all([
    getAll('club_info'),
    getAll('course_info'),
    getAll('tee_info'),
    getAll('player_info'),
    getAll('rounds'),
    getAll('hole_cards')
  ]);

  const me = players.find((p) => Number(p.id) === 1) || {
    id: 1,
    player_name: '',
    handicap: 0,
    default_tee: null,
    gender: ''
  };
  const myAvgHandicap = computeMyAvgHandicap(rounds, holeCards, me);
  const homeMyHandiValue =
    me.handicap !== null && me.handicap !== undefined && me.handicap !== ''
      ? me.handicap
      : myAvgHandicap;
  const myRawName = getPlayerRawName(me);
  const isMyInfoMissing = !myRawName;
  const companions = sortPlayersAlphabetically(players.filter((p) => Number(p.id) !== 1));

  const teeOptions = sortTeesAlphabetically(tees, courses, clubs).map((t) => {
    const course = courses.find((c) => Number(c.id) === Number(t.course_id));
    const club = course ? clubs.find((cl) => Number(cl.id) === Number(course.club_id)) : null;
    const teeLabel = TEE_CODES[t.tee_code]?.label || `Tee ${t.tee_code}`;
    return {
      id: t.id,
      label: `${club ? club.name : '구장'} - ${course ? course.name : '코스'} (${teeLabel})`
    };
  });

  const companionSelectOptions = companions
    .map((p) => {
      const gMark = p.gender === 'M' ? ' ♂' : p.gender === 'F' ? ' ♀' : '';
      return `<option value="${p.id}" data-handi="${p.handicap ?? 0}" data-tee="${normalizeTeeCode(p.default_tee) ?? ''}">${escapeHtml(
        formatPlayerName(p)
      )}${gMark}</option>`;
    })
    .join('');

  const todayISO = getTodayISO();
  const [defY, defM, defD] = todayISO.split('-').map(Number);
  const defaultDate = '';
  const defaultTime = '';

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title"><span>🆕 새 라운딩 시작</span></h2>

      ${
        teeOptions.length === 0
          ? `
        <p style="color: var(--text-sub); margin: 0 0 12px 0; font-size: 14px;">
          등록된 골프장 티박스가 없습니다. 먼저 구장과 18홀 정보를 등록해 주세요.
        </p>
        <button type="button" class="btn btn-primary btn-block" id="btn-go-add-course">
          + 골프장 · 18홀 정보 등록하러 가기
        </button>
      `
          : `
        <form id="new-round-form" style="display: grid; gap: 12px; min-width: 0;">
          <div style="min-width: 0;">
            <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">구장 / 티박스 선택</label>
            <select name="tee_id" id="home-tee-id-select" required style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
              <option value="" selected>구장을 선택하세요</option>
              ${teeOptions.map((o) => `<option value="${o.id}">${escapeHtml(o.label)}</option>`).join('')}
            </select>
          </div>

          <div style="display:grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr); gap:10px;">
            <div style="min-width:0;">
              <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">라운딩 시작 일시</label>
              <button type="button" id="btn-round-datetime-picker"
                style="width:100%; padding:10px 12px; border:1px solid var(--border); border-radius:8px; background:#fff; text-align:left; font-size:14px; font-weight:700; cursor:pointer; white-space:nowrap;">
                <span id="round-datetime-display">--.--.-- --:--</span>
              </button>
              <input type="hidden" name="round_date" id="round-date-input" value="${defaultDate}" />
              <input type="hidden" name="start_time" id="round-time-input" value="${defaultTime}" />
              <div id="round-datetime-popover" style="display:none; margin-top:6px; padding:10px; border:1.5px solid var(--primary); border-radius:10px; background:#fff; box-shadow:0 6px 18px rgba(0,0,0,0.12);">
                <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px;">
                  <div>
                    <div style="font-size:11px; font-weight:700; color:var(--text-sub); margin-bottom:4px;">날짜 (년/월/일)</div>
                    <div style="display:grid; grid-template-columns: 1.3fr 1fr 1fr; gap:4px;">
                      <select id="picker-year" style="padding:6px 2px; font-size:12px;">
                        ${[defY - 1, defY, defY + 1].map((y) => `<option value="${y}" ${y === defY ? 'selected' : ''}>${y}</option>`).join('')}
                      </select>
                      <select id="picker-month" style="padding:6px 2px; font-size:12px;">
                        ${Array.from({ length: 12 }, (_, i) => i + 1).map((m) => `<option value="${m}" ${m === defM ? 'selected' : ''}>${String(m).padStart(2, '0')}</option>`).join('')}
                      </select>
                      <select id="picker-day" style="padding:6px 2px; font-size:12px;">
                        ${Array.from({ length: 31 }, (_, i) => i + 1).map((d) => `<option value="${d}" ${d === defD ? 'selected' : ''}>${String(d).padStart(2, '0')}</option>`).join('')}
                      </select>
                    </div>
                  </div>
                  <div>
                    <div style="font-size:11px; font-weight:700; color:var(--text-sub); margin-bottom:4px;">시간 (시/분)</div>
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:4px;">
                      <select id="picker-hour" style="padding:6px 2px; font-size:12px;">
                        ${Array.from({ length: 24 }, (_, i) => i).map((h) => `<option value="${h}" ${h === 8 ? 'selected' : ''}>${String(h).padStart(2, '0')}시</option>`).join('')}
                      </select>
                      <select id="picker-minute" style="padding:6px 2px; font-size:12px;">
                        ${[0, 10, 15, 20, 30, 40, 45, 50].map((min) => `<option value="${min}">${String(min).padStart(2, '0')}분</option>`).join('')}
                      </select>
                    </div>
                  </div>
                </div>
                <div style="display:flex; justify-content:flex-end; gap:6px; margin-top:8px;">
                  <button type="button" id="btn-picker-confirm" class="btn btn-primary" style="min-height:32px; padding:4px 12px; font-size:12px;">적용</button>
                </div>
              </div>
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">게임 방식</label>
              <select name="game_mode" style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                ${Object.entries(GAME_MODES)
                  .map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`)
                  .join('')}
              </select>
            </div>
          </div>

          <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:8px;">
            <div style="min-width:0;">
              <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">내 핸디 ${
                isMyInfoMissing
                  ? `<span style="color:var(--danger); font-weight:700;">(정보입력)</span>`
                  : `(${escapeHtml(myRawName)})`
              }</label>
              <input type="number" step="0.1" name="my_handi" value="${homeMyHandiValue}" required
                style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px;" />
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">내 티박스</label>
              <select name="my_tee" id="my-tee-select" style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                ${buildTeeSelectOptionsHtml(me.default_tee, true)}
              </select>
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:13px; font-weight:600; margin-bottom:4px;">샷 기록</label>
              <select name="shot_input_mode" style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                ${Object.entries(SHOT_INPUT_MODES)
                  .map(([k, v]) => `<option value="${k}" ${k === 'detail' ? 'selected' : ''}>${escapeHtml(v)}</option>`)
                  .join('')}
              </select>
            </div>
          </div>

          <div style="border-top:1px solid var(--border); padding-top:10px; min-width:0;">
            <div style="font-size:13px; font-weight:700; margin-bottom:8px; color:var(--text-sub);">
              동반자 선택 (좌충우돌 시 3명 모두 선택)
            </div>
            ${[1, 2, 3]
              .map(
                (idx) => `
              <div style="display:grid; grid-template-columns: minmax(0, 1.8fr) minmax(0, 0.8fr) minmax(0, 1.1fr); gap:6px; margin-bottom:8px;">
                <select name="comp${idx}_id" class="comp-select" data-idx="${idx}"
                  style="width:100%; min-width:0; padding:9px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                  <option value="">동반자${idx} 없음</option>
                  ${companionSelectOptions}
                </select>
                <input type="number" step="1" name="comp${idx}_handi" id="comp${idx}_handi" placeholder="핸디"
                  style="width:100%; min-width:0; padding:9px; border:1px solid var(--border); border-radius:8px;" />
                <select name="comp${idx}_tee" id="comp${idx}_tee"
                  style="width:100%; min-width:0; padding:9px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                  ${buildTeeSelectOptionsHtml(null, true)}
                </select>
              </div>
            `
              )
              .join('')}
          </div>

          <div style="min-width:0;">
            <input type="text" name="memo" placeholder="라운딩 메모 (선택)"
              style="width:100%; min-width:0; padding:10px; border:1px solid var(--border); border-radius:8px;" />
          </div>

          <button type="submit" class="btn btn-primary btn-block" id="btn-start-round" disabled style="opacity:0.5; cursor:not-allowed;">
            🏌️ 18홀 스코어카드 생성 및 시작
          </button>
        </form>
      `
      }
    </div>


  `;

  document.getElementById('btn-go-add-course')?.addEventListener('click', () => {
    switchTab('courses');
  });

  const homeTeeSelect = document.getElementById('home-tee-id-select');
  const startRoundBtn = document.getElementById('btn-start-round');
  const syncStartRoundBtnState = () => {
    if (!startRoundBtn) return;
    const noCourse = !homeTeeSelect || !homeTeeSelect.value;
    const disabled = isMyInfoMissing || noCourse;
    startRoundBtn.disabled = disabled;
    startRoundBtn.style.opacity = disabled ? '0.5' : '1';
    startRoundBtn.style.cursor = disabled ? 'not-allowed' : 'pointer';
  };
  homeTeeSelect?.addEventListener('change', syncStartRoundBtnState);
  syncStartRoundBtnState();

  homeTeeSelect?.addEventListener('change', (e) => {
    const dateInp = document.getElementById('round-date-input');
    const timeInp = document.getElementById('round-time-input');
    const disp = document.getElementById('round-datetime-display');
    if (!e.target.value) {
      if (dateInp) dateInp.value = '';
      if (timeInp) timeInp.value = '';
      if (disp) disp.textContent = '--.--.-- --:--';
      return;
    }
    const now = new Date();
    const y = now.getFullYear();
    const m = now.getMonth() + 1;
    const d = now.getDate();
    const h = now.getHours();
    const min = now.getMinutes();
    const dateVal = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    const timeVal = `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
    if (dateInp) dateInp.value = dateVal;
    if (timeInp) timeInp.value = timeVal;
    if (disp) disp.textContent = formatDateTimeDisplay(dateVal, timeVal);

    const pY = document.getElementById('picker-year');
    const pM = document.getElementById('picker-month');
    const pD = document.getElementById('picker-day');
    const pH = document.getElementById('picker-hour');
    const pMin = document.getElementById('picker-minute');
    if (pY) pY.value = String(y);
    if (pM) pM.value = String(m);
    if (pD) pD.value = String(d);
    if (pH) pH.value = String(h);
    if (pMin) {
      const minValStr = String(min);
      if (!Array.from(pMin.options).some((opt) => opt.value === minValStr)) {
        const opt = document.createElement('option');
        opt.value = minValStr;
        opt.textContent = `${String(min).padStart(2, '0')}분`;
        pMin.appendChild(opt);
      }
      pMin.value = minValStr;
    }
  });

  const dtPickerBtn = document.getElementById('btn-round-datetime-picker');
  const dtPopover = document.getElementById('round-datetime-popover');
  const dtConfirmBtn = document.getElementById('btn-picker-confirm');
  dtPickerBtn?.addEventListener('click', () => {
    if (!dtPopover) return;
    dtPopover.style.display = dtPopover.style.display === 'none' ? 'block' : 'none';
  });
  dtConfirmBtn?.addEventListener('click', () => {
    const y = document.getElementById('picker-year')?.value || defY;
    const m = String(document.getElementById('picker-month')?.value || defM).padStart(2, '0');
    const d = String(document.getElementById('picker-day')?.value || defD).padStart(2, '0');
    const h = String(document.getElementById('picker-hour')?.value || 8).padStart(2, '0');
    const min = String(document.getElementById('picker-minute')?.value || 0).padStart(2, '0');
    const dateVal = `${y}-${m}-${d}`;
    const timeVal = `${h}:${min}`;
    const dateInp = document.getElementById('round-date-input');
    const timeInp = document.getElementById('round-time-input');
    const disp = document.getElementById('round-datetime-display');
    if (dateInp) dateInp.value = dateVal;
    if (timeInp) timeInp.value = timeVal;
    if (disp) disp.textContent = formatDateTimeDisplay(dateVal, timeVal);
    if (dtPopover) dtPopover.style.display = 'none';
  });

  const syncCompanionDuplicateOptions = () => {
    const selects = Array.from(container.querySelectorAll('.comp-select'));
    const chosenByIdx = new Map();
    selects.forEach((sel) => {
      const idx = String(sel.dataset.idx || '');
      const val = String(sel.value || '').trim();
      if (val) chosenByIdx.set(idx, val);
    });

    selects.forEach((sel) => {
      const myIdx = String(sel.dataset.idx || '');
      const myVal = String(sel.value || '').trim();
      const takenByOthers = new Set(
        Array.from(chosenByIdx.entries())
          .filter(([idx]) => idx !== myIdx)
          .map(([, val]) => val)
      );
      Array.from(sel.options).forEach((opt) => {
        if (!opt.value) {
          opt.disabled = false;
          return;
        }
        opt.disabled = opt.value !== myVal && takenByOthers.has(opt.value);
      });
    });
  };

  container.querySelectorAll('.comp-select').forEach((sel) => {
    sel.addEventListener('change', (e) => {
      const idx = e.target.dataset.idx;
      const selectedOpt = e.target.selectedOptions[0];
      const handiInput = document.getElementById(`comp${idx}_handi`);
      if (handiInput) {
        handiInput.value = selectedOpt?.dataset?.handi || '';
      }
      const teeSel = document.getElementById(`comp${idx}_tee`);
      if (teeSel) {
        teeSel.value = selectedOpt?.dataset?.tee || '';
      }
      syncCompanionDuplicateOptions();
    });
  });
  syncCompanionDuplicateOptions();

  const newRoundForm = document.getElementById('new-round-form');
  if (newRoundForm) {
    let submitting = false;
    newRoundForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (submitting) return;
      if (isMyInfoMissing) {
        showToast('설정 > 내 정보 탭에서 내 정보를 먼저 입력해 주세요.');
        return;
      }
      const fd = new FormData(e.target);

      const selectedTeeId = fd.get('tee_id');
      if (!selectedTeeId) {
        showToast('구장을 선택하세요.');
        return;
      }

      const gameMode = Number(fd.get('game_mode'));
      const myTee = normalizeTeeCode(fd.get('my_tee'));
      const c1 = fd.get('comp1_id');
      const c2 = fd.get('comp2_id');
      const c3 = fd.get('comp3_id');
      const c1Tee = c1 ? normalizeTeeCode(fd.get('comp1_tee')) : null;
      const c2Tee = c2 ? normalizeTeeCode(fd.get('comp2_tee')) : null;
      const c3Tee = c3 ? normalizeTeeCode(fd.get('comp3_tee')) : null;

      if (myTee === null) {
        showToast(`${formatPlayerName(me)}님의 티박스가 설정되지 않았습니다.`);
        return;
      }
      for (const [cid, ctee] of [[c1, c1Tee], [c2, c2Tee], [c3, c3Tee]]) {
        if (cid && ctee === null) {
          const p = players.find((pl) => Number(pl.id) === Number(cid));
          showToast(`${formatPlayerName(p)}님의 티박스가 설정되지 않았습니다.`);
          return;
        }
      }

      const nonEmptyCompIds = [c1, c2, c3].map((v) => String(v || '').trim()).filter(Boolean);
      if (new Set(nonEmptyCompIds).size !== nonEmptyCompIds.length) {
        showToast('동반자는 중복으로 선택할 수 없습니다.');
        return;
      }

      if (gameMode === 2 && (!c1 || !c2 || !c3)) {
        showToast('좌충우돌 모드는 동반자 3명을 모두 선택해야 합니다.');
        return;
      }

      const myDefaultTee = normalizeTeeCode(me.default_tee);
      const includeInStats = myDefaultTee === null ? true : myTee === myDefaultTee;

      submitting = true;
      try {
        const nowSubmit = new Date();
        const fallbackDate = `${nowSubmit.getFullYear()}-${String(nowSubmit.getMonth() + 1).padStart(2, '0')}-${String(nowSubmit.getDate()).padStart(2, '0')}`;
        const fallbackTime = `${String(nowSubmit.getHours()).padStart(2, '0')}:${String(nowSubmit.getMinutes()).padStart(2, '0')}`;
        const newId = await createNewRound({
          tee_id: Number(selectedTeeId),
          round_date: fd.get('round_date') || fallbackDate,
          start_time: fd.get('start_time') || fallbackTime,
          game_mode: gameMode,
          my_handi: Number(fd.get('my_handi')),
          my_tee: myTee,
          comp1_id: c1 ? Number(c1) : null,
          comp1_handi: c1 ? Number(fd.get('comp1_handi') || 0) : null,
          comp1_tee: c1 ? c1Tee : null,
          comp2_id: c2 ? Number(c2) : null,
          comp2_handi: c2 ? Number(fd.get('comp2_handi') || 0) : null,
          comp2_tee: c2 ? c2Tee : null,
          comp3_id: c3 ? Number(c3) : null,
          comp3_handi: c3 ? Number(fd.get('comp3_handi') || 0) : null,
          comp3_tee: c3 ? c3Tee : null,
          include_in_stats: includeInStats,
          shot_input_mode: fd.get('shot_input_mode') === 'simple' ? 'simple' : 'detail',
          memo: fd.get('memo')
        });

        state.activeRoundId = newId;
        state.selectedHoleNo = 1;
        state.roundViewMode = 'detail';
        resetShotDraft();
        showToast('새 라운딩 18홀 카드가 생성되었습니다!');
        await switchTab('round');
      } catch (err) {
        showToast(`라운딩 생성 오류: ${err.message}`);
      } finally {
        submitting = false;
      }
    });
  }

  container.querySelectorAll('.btn-open-round').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.activeRoundId = Number(btn.dataset.id);
      state.selectedHoleNo = 1;
      resetShotDraft();
      await switchTab('round');
    });
  });

  container.querySelectorAll('.btn-delete-round').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const rId = Number(btn.dataset.id);
      if (!confirm('이 라운딩과 모든 홀/샷 기록을 삭제하시겠습니까?')) return;

      const targetRound = await getById('rounds', rId);
      if (targetRound) {
        const uid = ensureRoundUid(targetRound);
        recordRoundTombstone(uid);
      }

      const cards = await getByIndex('hole_cards', 'round_id', rId);
      for (const card of cards) {
        const shots = await getByIndex('shots', 'hole_card_id', card.id);
        for (const s of shots) {
          await deleteRecord('shots', s.id);
        }
        await deleteRecord('hole_cards', card.id);
      }
      await deleteRecord('rounds', rId);

      if (state.activeRoundId === rId) state.activeRoundId = null;
      showToast('라운딩 기록이 삭제되었습니다.');
      await promptAndUpdateHandicapAfterDelete();
      await renderCurrentTab();
    });
  });
}

async function renderCompletedRoundReport(container, round, holeCards, players, clubs, courses, tees) {
  holeCards.sort((a, b) => a.hole_no - b.hole_no);

  const tee = tees.find((t) => Number(t.id) === Number(round.tee_id));
  const course = tee ? courses.find((c) => Number(c.id) === Number(tee.course_id)) : null;
  const club = course ? clubs.find((cl) => Number(cl.id) === Number(course.club_id)) : null;

  const playerNames = {
    me: formatPlayerName(players.find((p) => Number(p.id) === 1)),
    comp1: round.comp1_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp1_id)))
      : '동반자1',
    comp2: round.comp2_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp2_id)))
      : '동반자2',
    comp3: round.comp3_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp3_id)))
      : '동반자3'
  };

  const stats = calculateRoundStats(holeCards);
  const isJwachong = Number(round.game_mode) === 2;
  const jwachongData = isJwachong ? calculateJwachongudol(holeCards, playerNames) : null;

  const allShots = await getAll('shots');
  const cardIdSet = new Set(holeCards.map((h) => Number(h.id)));
  const uniqueShotsById = new Map();
  for (const s of allShots) {
    if (cardIdSet.has(Number(s.hole_card_id)) && !uniqueShotsById.has(Number(s.id))) {
      uniqueShotsById.set(Number(s.id), s);
    }
  }
  const roundShots = Array.from(uniqueShotsById.values());

  const playerScoreSummary = [
    {
      label: `${playerNames.me} (나)`,
      handi: round.my_handi ?? '-',
      total: holeCards.reduce((sum, h) => sum + (h.my_score != null ? Number(h.my_score) : 0), 0)
    },
    round.comp1_id
      ? {
          label: playerNames.comp1,
          handi: round.comp1_handi ?? '-',
          total: holeCards.reduce((sum, h) => sum + (h.comp1_score != null ? Number(h.comp1_score) : 0), 0)
        }
      : null,
    round.comp2_id
      ? {
          label: playerNames.comp2,
          handi: round.comp2_handi ?? '-',
          total: holeCards.reduce((sum, h) => sum + (h.comp2_score != null ? Number(h.comp2_score) : 0), 0)
        }
      : null,
    round.comp3_id
      ? {
          label: playerNames.comp3,
          handi: round.comp3_handi ?? '-',
          total: holeCards.reduce((sum, h) => sum + (h.comp3_score != null ? Number(h.comp3_score) : 0), 0)
        }
      : null
  ].filter(Boolean);

  container.innerHTML = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
      <button type="button" id="btn-back-to-round-list" class="btn btn-outline" style="min-height:36px; padding:6px 12px; font-size:12px; font-weight:700;">
        ◀ 기록 목록으로
      </button>
      <span style="font-size:12px; color:var(--text-sub); font-weight:600;">완료된 라운드 상세</span>
    </div>
    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:10px;">
        <div style="min-width:0;">
          <span style="background:#e8f5ee; color:#0f5132; font-size:11px; font-weight:700; padding:2px 8px; border-radius:999px;">완료된 스코어카드</span>
          <h2 style="margin:6px 0 2px 0; font-size:17px;">${escapeHtml(round.round_date)} · ${escapeHtml(club?.name || '구장')}</h2>
          <div style="font-size:12px; color:var(--text-sub);">${escapeHtml(course?.name || '')} · ${escapeHtml(
    GAME_MODES[round.game_mode] || ''
  )}</div>
        </div>
        <button type="button" id="btn-reopen-round" class="btn btn-outline" style="min-height:36px; padding:6px 10px; font-size:12px; flex-shrink:0;">
          수정
        </button>
      </div>

      <div style="display:grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap:6px; text-align:center; background:var(--bg); padding:10px; border-radius:10px;">
        <div>
          <div style="font-size:11px; color:var(--text-sub);">총 타수</div>
          <strong style="font-size:16px; color:var(--primary);">${stats.totalScore} (${
    stats.toPar >= 0 ? '+' + stats.toPar : stats.toPar
  })</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">Index / HC</div>
          <strong style="font-size:16px;">${(() => {
            const diffVal = calcDifferential(stats.totalScore, tee);
            const idxStr = diffVal != null ? diffVal.toFixed(1) : '-';
            return `${idxStr} / ${round.my_handi ?? '-'}`;
          })()}</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">FIR</div>
          <strong style="font-size:15px;">${stats.fir.rate ?? '-'}%</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">GIR</div>
          <strong style="font-size:15px;">${stats.gir.rate ?? '-'}%</strong>
        </div>
      </div>
    </div>

    <div class="card">
      <h2 class="card-title"><span>👥 동반자 점수 요약</span></h2>
      <div style="display:grid; gap:6px;">
        ${playerScoreSummary
          .map(
            (ps) => `
          <div style="display:flex; justify-content:space-between; align-items:center; padding:8px 10px; background:var(--bg); border-radius:8px; font-size:13px;">
            <strong>${escapeHtml(ps.label)} <span style="color:var(--text-sub); font-weight:500;">(HC ${escapeHtml(
              ps.handi
            )})</span></strong>
            <strong style="font-size:15px; color:var(--primary);">${ps.total}타</strong>
          </div>
        `
          )
          .join('')}
      </div>
    </div>

    ${
      isJwachong && jwachongData
        ? `
      <div class="card">
        <h2 class="card-title">
          <span>🎲 좌충우돌 게임 결과</span>
          <span style="font-size:12px; color:var(--primary);">${escapeHtml(jwachongData.ranking.result_label)}</span>
        </h2>
        <div style="overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; font-size:12px; text-align:center;">
            <thead>
              <tr style="background:var(--bg); border-bottom:1px solid var(--border);">
                <th style="padding:6px 4px; text-align:left;">플레이어</th>
                <th style="padding:6px 4px;">1-6H</th>
                <th style="padding:6px 4px;">7-12H</th>
                <th style="padding:6px 4px;">13-18H</th>
                <th style="padding:6px 4px;">합계</th>
                <th style="padding:6px 4px;">순위</th>
              </tr>
            </thead>
            <tbody>
              ${jwachongData.ranking.standings
                .map(
                  (st) => `
                <tr style="border-bottom:1px solid var(--border);">
                  <td style="padding:6px 4px; text-align:left; font-weight:700;">${escapeHtml(st.name)}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[1][st.key]}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[2][st.key]}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[3][st.key]}</td>
                  <td style="padding:6px 4px; font-weight:800; color:var(--primary);">${st.points}</td>
                  <td style="padding:6px 4px; font-weight:700; color:${
                    st.is_demoted ? 'var(--danger)' : 'inherit'
                  };">${st.rank}위${st.is_demoted ? '(강등)' : ''}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `
        : ''
    }

    <div class="card">
      <h2 class="card-title"><span>🎯 ${round.shot_input_mode === 'simple' ? '전 홀 기록 (탭하여 수정)' : '전 홀 샷 기록 (탭하여 수정)'}</span></h2>
      ${
        round.shot_input_mode === 'simple'
          ? ''
          : `<div style="font-size:11px; color:var(--text-sub); margin-bottom:8px;">
        형식: ${SHOT_FORMAT_GUIDE} · <span style="color:${TROUBLE_TEXT_COLOR}; font-weight:700;">붉은색 글자 = 트러블/마이너스</span>
      </div>`
      }
      <div style="display:grid; gap:10px;">
        ${holeCards
          .map((hc) => {
            const hShots = roundShots
              .filter((s) => Number(s.hole_card_id) === Number(hc.id))
              .sort((a, b) => a.shot_no - b.shot_no);
            const hideEmptyShotRow = round.shot_input_mode === 'simple' && hShots.length === 0;

            return `
              <div style="border:1px solid var(--border); border-radius:10px; padding:10px; background:#fff; min-width:0;">
                <div style="display:flex; justify-content:space-between; align-items:center;${hideEmptyShotRow ? '' : ' margin-bottom:6px;'}">
                  <strong style="font-size:13px; color:var(--primary);">
                    ${hc.hole_no}H (Par ${hc.par}) · 내 점수 ${hc.my_score ?? '-'}타
                  </strong>
                  <button type="button" class="btn-goto-hole-edit" data-hole="${hc.hole_no}"
                    style="border:1px solid var(--primary); background:var(--primary-soft); color:var(--primary); font-size:11px; font-weight:700; padding:3px 8px; border-radius:6px; cursor:pointer;">
                    이 홀 수정
                  </button>
                </div>
                ${
                  hShots.length === 0
                    ? (round.shot_input_mode === 'simple' ? '' : `<div style="font-size:12px; color:var(--text-sub);">- | - | - | - | - | - | - | - | -</div>`)
                    : `<div style="display:grid; gap:4px;">
                        ${hShots
                          .map(
                            (s) => `
                              <div class="report-shot-line shot-line-wrap" data-hole="${hc.hole_no}" data-shot-id="${s.id}"
                                style="font-size:12px; background:var(--bg); padding:6px 8px; border-radius:6px; cursor:pointer;">
                                ${renderColoredShotLineHtml(s)}
                              </div>
                            `
                          )
                          .join('')}
                      </div>`
                }
              </div>
            `;
          })
          .join('')}
      </div>
    </div>

    <div style="margin-top: 12px;">
      <button type="button" id="btn-delete-completed-round" class="btn btn-outline btn-block"
        style="color:var(--danger); border-color:#fca5a5; background:#fef2f2; font-weight:700;">
        🗑️ 이 라운드 기록 삭제
      </button>
    </div>
  `;

  document.getElementById('btn-back-to-round-list')?.addEventListener('click', async () => {
    state.roundViewMode = 'list';
    resetShotDraft();
    await renderCurrentTab();
  });

  document.getElementById('btn-reopen-round')?.addEventListener('click', async () => {
    round.status = 1;
    stampUpdatedAt(round);
    await putRecord('rounds', round);
    showToast('라운딩 수정 모드로 전환했습니다.');
    await renderCurrentTab();
  });

  document.getElementById('btn-delete-completed-round')?.addEventListener('click', async () => {
    if (!confirm('이 라운딩과 모든 홀/샷 기록을 삭제하시겠습니까?')) return;
    recordRoundTombstone(ensureRoundUid(round));
    const cards = await getByIndex('hole_cards', 'round_id', round.id);
    for (const card of cards) {
      const shots = await getByIndex('shots', 'hole_card_id', card.id);
      for (const s of shots) await deleteRecord('shots', s.id);
      await deleteRecord('hole_cards', card.id);
    }
    await deleteRecord('rounds', round.id);
    if (state.activeRoundId === round.id) state.activeRoundId = null;
    state.roundViewMode = 'list';
    resetShotDraft();
    showToast('라운딩 기록이 삭제되었습니다.');
    await promptAndUpdateHandicapAfterDelete();
    await renderCurrentTab();
  });

  container.querySelectorAll('.btn-goto-hole-edit').forEach((btn) => {
    btn.addEventListener('click', async () => {
      round.status = 1;
      stampUpdatedAt(round);
      await putRecord('rounds', round);
      state.selectedHoleNo = Number(btn.dataset.hole);
      resetShotDraft();
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.report-shot-line').forEach((el) => {
    el.addEventListener('click', async () => {
      round.status = 1;
      stampUpdatedAt(round);
      await putRecord('rounds', round);
      state.selectedHoleNo = Number(el.dataset.hole);
      state.editingShotId = Number(el.dataset.shotId);
      await renderCurrentTab();
    });
  });
}

async function renderRoundListStep(container) {
  const [rounds, clubs, courses, tees, holeCards] = await Promise.all([
    getAll('rounds'),
    getAll('club_info'),
    getAll('course_info'),
    getAll('tee_info'),
    getAll('hole_cards')
  ]);

  const sortedRounds = [...rounds].sort(compareRoundsDesc);

  container.innerHTML = `
    <div class="card">
      <h2 class="card-title"><span>📋 라운드 기록 목록 (${sortedRounds.length}건)</span></h2>
      ${
        sortedRounds.length === 0
          ? `
        <p style="font-size:14px; color:var(--text-sub); margin:0 0 12px 0;">
          저장된 라운드 기록이 없습니다. 홈 탭에서 새 라운딩을 시작해 주세요.
        </p>
        <button type="button" class="btn btn-primary btn-block" id="btn-go-home-from-list">홈으로 이동</button>
      `
          : `
        <div style="display:grid; gap:8px;">
          ${sortedRounds
            .map((r) => {
              const rTee = tees.find((t) => Number(t.id) === Number(r.tee_id));
              const rCourse = rTee ? courses.find((c) => Number(c.id) === Number(rTee.course_id)) : null;
              const rClub = rCourse ? clubs.find((cl) => Number(cl.id) === Number(rCourse.club_id)) : null;
              const rCards = holeCards.filter((h) => Number(h.round_id) === Number(r.id));
              const rStats = calculateRoundStats(rCards);
              const isFinished = Number(r.status) === 2;
              const isEditingCompleted = !isFinished && Boolean(r.completed_at);
              const statusBadge = isFinished
                ? `<span style="background:#e8f5ee; color:#0f5132; font-size:11px; font-weight:700; padding:2px 7px; border-radius:999px;">완료</span>`
                : isEditingCompleted
                ? `<span style="background:#dbeafe; color:#1d4ed8; font-size:11px; font-weight:700; padding:2px 7px; border-radius:999px;">수정중</span>`
                : `<span style="background:#fef3c7; color:#b45309; font-size:11px; font-weight:700; padding:2px 7px; border-radius:999px;">진행중</span>`;
              const diffVal = rStats.playedHoles > 0 ? calcDifferential(rStats.totalScore, rTee) : null;
              const idxStr = diffVal != null ? diffVal.toFixed(1) : '-';
              const scoreIdxDisplay = rStats.playedHoles > 0 ? `${rStats.totalScore}/${idxStr}` : `-/-`;
              const holeCountVal = rCards.length || Number(rCourse?.hole_count) || 18;
              const parVal = rCards.length > 0 ? rStats.coursePar : (rCourse?.par || 72);

              return `
                <div style="border:1px solid var(--border); border-radius:10px; padding:10px 12px; background:#fff; display:flex; justify-content:space-between; align-items:center; gap:8px;">
                  <button type="button" class="btn-open-round-detail" data-id="${r.id}"
                    style="flex:1; min-width:0; text-align:left; background:none; border:none; padding:0; cursor:pointer;">
                    <div style="display:flex; align-items:center; gap:6px; margin-bottom:4px; flex-wrap:wrap;">
                      <strong style="font-size:13px;">${escapeHtml(formatDateTimeDisplay(r.round_date, r.start_time))}</strong>
                      ${statusBadge}
                    </div>
                    <div style="display:flex; justify-content:space-between; align-items:baseline; gap:8px;">
                      <div style="font-size:16px; font-weight:800; color:var(--primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                        ${escapeHtml(rClub?.name || '구장')}
                      </div>
                      <div style="font-size:15px; font-weight:800; color:var(--text-main); flex-shrink:0;">
                        ${escapeHtml(scoreIdxDisplay)}
                      </div>
                    </div>
                    <div style="font-size:12px; color:var(--text-sub); margin-top:3px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                      ${escapeHtml(rCourse?.name || 'Main Course')} / ${holeCountVal}홀 / Par ${parVal} / ${escapeHtml(GAME_MODES[r.game_mode] || '')}
                    </div>
                  </button>

                </div>
              `;
            })
            .join('')}
        </div>
      `
      }
    </div>
  `;

  document.getElementById('btn-go-home-from-list')?.addEventListener('click', () => switchTab('home'));

  container.querySelectorAll('.btn-open-round-detail').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.activeRoundId = Number(btn.dataset.id);
      state.selectedHoleNo = 1;
      state.roundViewMode = 'detail';
      resetShotDraft();
      await renderCurrentTab();
    });
  });
}

// 스코어카드 탭: 18홀 네비게이션, 점수/퍼팅/벌타/FIR/GIR, 좌충우돌, 샷 3종 모달 기록
async function renderRoundTab(container) {
  if (state.roundViewMode !== 'detail' || !state.activeRoundId) {
    await renderRoundListStep(container);
    return;
  }

  const [round, holeCards, players, clubs, courses, tees, myBag] = await Promise.all([
    getById('rounds', state.activeRoundId),
    getByIndex('hole_cards', 'round_id', state.activeRoundId),
    getAll('player_info'),
    getAll('club_info'),
    getAll('course_info'),
    getAll('tee_info'),
    getAll('my_bag')
  ]);

  if (!round || holeCards.length === 0) {
    state.activeRoundId = null;
    await renderRoundTab(container);
    return;
  }

  if (Number(round.status) === 2 && state.editingShotId == null) {
    await renderCompletedRoundReport(container, round, holeCards, players, clubs, courses, tees);
    return;
  }

  holeCards.sort((a, b) => a.hole_no - b.hole_no);
  const currentCard =
    holeCards.find((h) => Number(h.hole_no) === Number(state.selectedHoleNo)) || holeCards[0];
  state.selectedHoleNo = currentCard.hole_no;

  const holeShots = await getByIndex('shots', 'hole_card_id', currentCard.id);
  holeShots.sort((a, b) => a.shot_no - b.shot_no);

  const editingShot =
    state.editingShotId != null
      ? holeShots.find((s) => Number(s.id) === Number(state.editingShotId)) || null
      : null;

  if (state.editingShotId != null && !editingShot) {
    resetShotDraft();
  }

  const isFirstNewShot = !editingShot && holeShots.length === 0;

  const prevShot = editingShot
    ? holeShots.find((s) => Number(s.shot_no) === Number(editingShot.shot_no) - 1) || null
    : holeShots.length > 0
    ? holeShots[holeShots.length - 1]
    : null;

  const currentEditingShotId = editingShot ? Number(editingShot.id) : null;
  if (state.lastSyncedEditingShotId !== currentEditingShotId) {
    state.lastSyncedEditingShotId = currentEditingShotId;
    if (editingShot) {
      syncSpotDraftStateFromCode(editingShot.result_spot);
      const rawStartSpot = editingShot.start_spot;
      state.draftStartSpot = rawStartSpot != null && rawStartSpot !== '' ? Number(rawStartSpot) : null;
      state.draftSlopeCode = normalizeSlopeCode(editingShot.slope_code);
    } else {
      state.draftSpot = null;
      state.shotDraftZone = null;
      state.shotDraftGridPos = null;
      state.draftStartSpot = null;
      state.draftSlopeCode = '1111';
    }
  }

  if (state.draftSpot == null && state.shotDraftZone == null && state.shotDraftGridPos == null) {
    if (editingShot && editingShot.result_spot != null && editingShot.result_spot !== '') {
      syncSpotDraftStateFromCode(editingShot.result_spot);
    }
  }

  if (state.draftStartSpot == null) {
    const rawStartSpotFallback = editingShot?.start_spot;
    if (editingShot && rawStartSpotFallback != null && rawStartSpotFallback !== '') {
      state.draftStartSpot = Number(rawStartSpotFallback);
    } else if (isFirstNewShot) {
      state.draftStartSpot = 1;
    } else if (prevShot && prevShot.result_spot != null && prevShot.result_spot !== '') {
      state.draftStartSpot = spotToStartSpotCode(prevShot.result_spot);
    }
  }

  const isHoledOut = holeShots.some((s) => Number(s.result_spot) === 99);
  const showShotForm = Boolean(editingShot) || !isHoledOut;

  const initialSpot = state.draftSpot != null ? String(state.draftSpot) : '';

  const playerNames = {
    me: formatPlayerName(players.find((p) => Number(p.id) === 1)),
    comp1: round.comp1_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp1_id)))
      : '동반자1',
    comp2: round.comp2_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp2_id)))
      : '동반자2',
    comp3: round.comp3_id
      ? formatPlayerName(players.find((p) => Number(p.id) === Number(round.comp3_id)))
      : '동반자3'
  };

  const stats = calculateRoundStats(holeCards);
  const isJwachong = Number(round.game_mode) === 2;
  const jwachongData = isJwachong ? calculateJwachongudol(holeCards, playerNames) : null;
  const currentHoleJwachong = jwachongData
    ? jwachongData.holeResults.find((hr) => hr.hole_no === currentCard.hole_no)
    : null;

  const activePartnerIdx =
    currentCard.my_partner != null
      ? Number(currentCard.my_partner)
      : isJwachong
      ? resolvePartnerIndex(currentCard)
      : null;

  const activeClubs = myBag
    .filter((c) => Number(c.is_active) === 1)
    .sort((a, b) => a.club_code - b.club_code);

  const selectedClubCode = editingShot ? Number(editingShot.club) : null;
  const isPutterSelected = selectedClubCode === 90;
  const editingRemainVal = editingShot?.remain_distance ?? editingShot?.distance ?? '';

  const clubSelectHtml =
    activeClubs.length > 0
      ? activeClubs
          .map((c) => {
            const info = CLUB_CODES[c.club_code];
            const sel = selectedClubCode === Number(c.club_code) ? 'selected' : '';
            return `<option value="${c.club_code}" ${sel}>${info ? info.short : c.club_code} - ${escapeHtml(
              c.brand_model || info?.name || ''
            )}</option>`;
          })
          .join('')
      : Object.entries(CLUB_CODES)
          .map(([k, v]) => {
            const sel = selectedClubCode === Number(k) ? 'selected' : '';
            return `<option value="${k}" ${sel}>${v.short} (${v.name})</option>`;
          })
          .join('');

  const activePlayerRows = [
    {
      key: 'my',
      compIdx: null,
      name: `${playerNames.me} (나)`,
      score: currentCard.my_score,
      handi: Number(currentCard.my_game_handi || 0),
      tee: normalizeTeeCode(round.my_tee),
      isPartner: false
    },
    round.comp1_id
      ? {
          key: 'comp1',
          compIdx: 1,
          name: playerNames.comp1,
          score: currentCard.comp1_score,
          handi: Number(currentCard.comp1_game_handi || 0),
          tee: normalizeTeeCode(round.comp1_tee),
          isPartner: activePartnerIdx === 1
        }
      : null,
    round.comp2_id
      ? {
          key: 'comp2',
          compIdx: 2,
          name: playerNames.comp2,
          score: currentCard.comp2_score,
          handi: Number(currentCard.comp2_game_handi || 0),
          tee: normalizeTeeCode(round.comp2_tee),
          isPartner: activePartnerIdx === 2
        }
      : null,
    round.comp3_id
      ? {
          key: 'comp3',
          compIdx: 3,
          name: playerNames.comp3,
          score: currentCard.comp3_score,
          handi: Number(currentCard.comp3_game_handi || 0),
          tee: normalizeTeeCode(round.comp3_tee),
          isPartner: activePartnerIdx === 3
        }
      : null
  ].filter(Boolean);

  const renderHolePill = (h) => {
    const isSelected = Number(h.hole_no) === Number(currentCard.hole_no);
    const isDone = h.my_score != null;
    let bg = '#ffffff';
    let border = 'var(--border)';
    let color = 'var(--text-main)';
    if (isSelected) {
      bg = 'var(--primary)';
      border = 'var(--primary)';
      color = '#ffffff';
    } else if (isDone) {
      bg = 'var(--primary-soft)';
      border = 'var(--primary-light)';
    }
    return `
      <button type="button" class="hole-pill-btn" data-hole="${h.hole_no}"
        style="width:100%; min-width:0; height:38px; border-radius:8px; border:1.5px solid ${border}; background:${bg}; color:${color}; display:flex; align-items:center; justify-content:center; cursor:pointer; padding:2px; font-size:12px; font-weight:800;">
        ${h.hole_no}H
      </button>
    `;
  };

  const frontNineHoles = holeCards.filter((h) => h.hole_no >= 1 && h.hole_no <= 9);
  const backNineHoles = holeCards.filter((h) => h.hole_no >= 10 && h.hole_no <= 18);

  const startSpotHintHtml = isFirstNewShot
    ? '<span style="font-size:11px; color:var(--primary);">(첫 샷 자동 티박스)</span>'
    : prevShot
    ? '<span style="font-size:11px; color:var(--primary);">(이전 샷 연동)</span>'
    : '';

  const orderedContactOptions = CONTACT_ORDER.filter((k) => CONTACT_CODES[k])
    .map((k) => {
      const sel = editingShot && Number(editingShot.contact) === Number(k) ? 'selected' : '';
      return `<option value="${k}" ${sel}>${escapeHtml(CONTACT_CODES[k])}</option>`;
    })
    .join('');

  const orderedDirectionOptions = DIRECTION_ORDER.filter((k) => DIRECTION_CODES[k])
    .map((k) => {
      const sel = editingShot && Number(editingShot.target_dir) === Number(k) ? 'selected' : '';
      return `<option value="${k}" ${sel}>${escapeHtml(DIRECTION_CODES[k])}</option>`;
    })
    .join('');

  const orderedCurveOptions = CURVE_ORDER.filter((k) => CURVE_CODES[k])
    .map((k) => {
      const curVal = editingShot ? editingShot.curve || editingShot.miss_shape : null;
      const sel = Number(curVal) === Number(k) ? 'selected' : '';
      return `<option value="${k}" ${sel}>${escapeHtml(CURVE_CODES[k])}</option>`;
    })
    .join('');

  const savedRoundsListHtml = `
    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
      <button type="button" id="btn-back-to-round-list" class="btn btn-outline" style="min-height:36px; padding:6px 12px; font-size:12px; font-weight:700;">
        ◀ 기록 목록으로
      </button>
      <span style="font-size:12px; color:var(--text-sub); font-weight:600;">상세 내역</span>
    </div>
  `;

  container.innerHTML = `
    ${savedRoundsListHtml}
    <div class="card" style="padding:12px 14px;">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
        <span style="font-size:13px; font-weight:700; color:var(--text-sub);">
          ${escapeHtml(round.round_date)} · ${stats.playedHoles}/${holeCards.length}홀
        </span>
        <button type="button" id="btn-toggle-round-status"
          style="border:1px solid ${
            Number(round.status) === 1 && Boolean(round.completed_at)
              ? '#93c5fd'
              : 'var(--border)'
          }; background:${
            Number(round.status) === 1
              ? (Boolean(round.completed_at) ? '#dbeafe' : '#fef3c7')
              : '#e5e7eb'
          }; color:${
            Number(round.status) === 1
              ? (Boolean(round.completed_at) ? '#1d4ed8' : '#b45309')
              : '#374151'
          }; font-size:12px; font-weight:700; padding:4px 10px; border-radius:999px; cursor:pointer; flex-shrink:0;">
          ${
            Number(round.status) === 1
              ? (Boolean(round.completed_at) ? '수정 완료' : '진행 중 (완료 처리)')
              : '완료됨 (재개)'
          }
        </button>
      </div>

      <div style="display:grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap:6px; text-align:center; background:var(--bg); padding:8px; border-radius:10px;">
        <div>
          <div style="font-size:11px; color:var(--text-sub);">스코어</div>
          <strong style="font-size:16px;">${stats.totalScore} (${
            stats.toPar >= 0 ? '+' + stats.toPar : stats.toPar
          })</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">퍼팅</div>
          <strong style="font-size:16px;">${stats.totalPutts}</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">FIR</div>
          <strong style="font-size:15px;">${stats.fir.rate ?? '-'}%</strong>
        </div>
        <div>
          <div style="font-size:11px; color:var(--text-sub);">GIR</div>
          <strong style="font-size:15px;">${stats.gir.rate ?? '-'}%</strong>
        </div>
      </div>
    </div>

    <div class="card" style="padding:8px; margin-bottom:10px;">
      <div style="display:grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap:4px; margin-bottom:${backNineHoles.length > 0 ? '4px' : '0'};">
        ${frontNineHoles.map(renderHolePill).join('')}
      </div>
      ${
        backNineHoles.length > 0
          ? `<div style="display:grid; grid-template-columns: repeat(9, minmax(0, 1fr)); gap:4px;">
              ${backNineHoles.map(renderHolePill).join('')}
            </div>`
          : ''
      }
    </div>

    <div class="card">
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:12px; flex-wrap:wrap;">
        <div style="min-width:0;">
          <div style="font-size:20px; font-weight:800; color:var(--primary);">
            Hole ${currentCard.hole_no} · Par ${currentCard.par}${
              currentCard.is_custom_override
                ? ` <span style="font-size:11px; background:#fef3c7; color:#92400e; padding:2px 6px; border-radius:999px; vertical-align:middle;">수동수정</span>`
                : ''
            }
          </div>
          <div style="font-size:12px; color:var(--text-sub); font-weight:600;">
            ${currentCard.distance}m · HCP ${currentCard.handicap}
          </div>
        </div>
        <button type="button" class="btn btn-outline" id="btn-open-hole-edit-modal" style="min-height:36px; padding:6px 12px; font-size:12px; font-weight:700; color:var(--primary); border-color:var(--primary-light);">
          ✎ 홀 정보 수정
        </button>
      </div>

      <div style="display:grid; gap:8px; margin-bottom:14px;">
        ${(() => {
          const prevHoles = holeCards.filter((h) => Number(h.hole_no) < Number(currentCard.hole_no));
          return activePlayerRows
            .map((p) => {
              const displayScore = p.score != null ? p.score : '-';
              const missingPrevHoles = [];
              let prevTotalScore = 0;

              if (prevHoles.length > 0) {
                for (const h of prevHoles) {
                  const sVal = h[`${p.key}_score`];
                  if (sVal == null || sVal === '') {
                    missingPrevHoles.push(Number(h.hole_no));
                  } else {
                    prevTotalScore += Number(sVal);
                  }
                }
              }

              const hasPrevTotal = prevHoles.length > 0 && missingPrevHoles.length === 0;
              const prevTotalBadgeHtml = hasPrevTotal
                ? `<div style="display:flex; flex-direction:column; align-items:center; justify-content:center; padding:2px 8px; background:var(--bg); border:1px solid var(--border); border-radius:8px; min-width:44px; flex-shrink:0;">
                     <span style="font-size:10px; font-weight:600; color:var(--text-sub); line-height:1.1;">누적</span>
                     <strong style="font-size:15px; font-weight:800; color:var(--primary); line-height:1.2;">${prevTotalScore}</strong>
                   </div>`
                : '';

              const missingMsgHtml =
                prevHoles.length > 0 && missingPrevHoles.length > 0
                  ? `<div style="margin-top:6px; padding-top:6px; border-top:1px dashed var(--border); font-size:11.5px; font-weight:600; color:#b45309;">
                       ⚠️ ${missingPrevHoles.map((n) => `${n}H`).join(', ')} 점수가 비어 있습니다.
                     </div>`
                  : '';

              return `
                <div style="padding:8px 10px; border:1.5px solid ${
                  p.isPartner ? 'var(--primary)' : 'var(--border)'
                }; background:${p.isPartner ? 'var(--primary-soft)' : '#fff'}; border-radius:10px; min-width:0;">
                  <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0;">
                    <div style="min-width:0;">
                      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap; margin-bottom:4px;">
                        <span style="font-size:14px; font-weight:700;">${escapeHtml(p.name)}</span>
                        ${
                          p.compIdx !== null
                            ? `<button type="button" class="btn-toggle-partner" data-comp="${p.compIdx}"
                                style="font-size:11px; padding:2px 8px; border-radius:999px; border:1px solid ${
                                  p.isPartner ? 'var(--primary)' : 'var(--border)'
                                }; background:${p.isPartner ? 'var(--primary)' : '#f3f4f6'}; color:${
                                p.isPartner ? '#fff' : 'var(--text-sub)'
                              }; font-weight:700; cursor:pointer;">
                                ${p.isPartner ? '★ 내 파트너' : '파트너 선택'}
                              </button>`
                            : ''
                        }
                      </div>
                      <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <button type="button" class="btn-toggle-handi" data-field="${p.key}_game_handi"
                          style="font-size:11px; padding:2px 8px; border-radius:6px; border:1px solid ${
                            p.handi > 0 ? '#f59e0b' : 'var(--border)'
                          }; background:${p.handi > 0 ? '#fef3c7' : 'var(--bg)'}; color:${
                            p.handi > 0 ? '#b45309' : 'var(--text-sub)'
                          }; font-weight:700; cursor:pointer;">
                          홀 핸디: ${p.handi > 0 ? `+${p.handi}타 받음` : '0 (터치변경)'}
                        </button>
                        <select class="round-player-tee-select" data-field="${p.key}_tee" data-name="${escapeHtml(p.name)}"
                          style="font-size:11px; padding:2px 6px; border-radius:6px; border:1px solid var(--border); background:#fff; width:auto; min-width:68px;">
                          ${buildTeeSelectOptionsHtml(p.tee, p.tee === null)}
                        </select>
                      </div>
                    </div>

                    <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                      ${prevTotalBadgeHtml}
                      <button type="button" class="btn-score-step" data-field="${p.key}_score" data-delta="-1"
                        style="width:40px; height:40px; border-radius:10px; border:1px solid var(--border); background:var(--bg); font-size:20px; font-weight:700; cursor:pointer;">−</button>
                      <span style="min-width:26px; text-align:center; font-size:19px; font-weight:800;">${displayScore}</span>
                      <button type="button" class="btn-score-step" data-field="${p.key}_score" data-delta="1"
                        style="width:40px; height:40px; border-radius:10px; border:none; background:var(--primary); color:#fff; font-size:20px; font-weight:700; cursor:pointer;">+</button>
                    </div>
                  </div>
                  ${missingMsgHtml}
                </div>
              `;
            })
            .join('');
        })()}
      </div>

      <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px; padding-top:10px; border-top:1px solid var(--border);">
        <div style="background:var(--bg); padding:8px 10px; border-radius:10px; display:flex; align-items:center; justify-content:space-between; gap:4px; min-width:0;">
          <span style="font-size:13px; font-weight:700;">퍼팅</span>
          <div style="display:flex; align-items:center; gap:4px;">
            <button type="button" class="btn-putt-step" data-delta="-1"
              style="width:32px; height:32px; border-radius:8px; border:1px solid var(--border); background:#fff; font-weight:700;">−</button>
            <strong style="min-width:18px; text-align:center; font-size:16px;">${
              currentCard.putts ?? '-'
            }</strong>
            <button type="button" class="btn-putt-step" data-delta="1"
              style="width:32px; height:32px; border-radius:8px; border:1px solid var(--border); background:#fff; font-weight:700;">+</button>
          </div>
        </div>

        <div style="background:var(--bg); padding:8px 10px; border-radius:10px; display:flex; align-items:center; justify-content:space-between; gap:4px; min-width:0;">
          <span style="font-size:13px; font-weight:700;">벌타</span>
          <div style="display:flex; align-items:center; gap:4px;">
            <button type="button" class="btn-pen-step" data-delta="-1"
              style="width:32px; height:32px; border-radius:8px; border:1px solid var(--border); background:#fff; font-weight:700;">−</button>
            <strong style="min-width:18px; text-align:center; font-size:16px; color:${
              currentCard.penalty_strokes > 0 ? TROUBLE_TEXT_COLOR : 'inherit'
            };">${currentCard.penalty_strokes || 0}</strong>
            <button type="button" class="btn-pen-step" data-delta="1"
              style="width:32px; height:32px; border-radius:8px; border:1px solid var(--border); background:#fff; font-weight:700;">+</button>
          </div>
        </div>

        <button type="button" id="btn-toggle-fir" ${Number(currentCard.par) < 4 ? 'disabled' : ''}
          style="width:100%; min-width:0; min-height:42px; border-radius:10px; border:1.5px solid ${
            Number(currentCard.fir) === 1 ? 'var(--primary)' : 'var(--border)'
          }; background:${
            Number(currentCard.fir) === 1
              ? 'var(--primary-soft)'
              : Number(currentCard.fir) === 0
              ? '#fee2e2'
              : '#fff'
          }; font-size:13px; font-weight:700; cursor:pointer; opacity:${
            Number(currentCard.par) < 4 ? '0.45' : '1'
          };">
          ${
            Number(currentCard.par) < 4
              ? 'FIR: 해당없음(Par3)'
              : currentCard.fir === null || currentCard.fir === undefined
              ? 'FIR'
              : Number(currentCard.fir) === 1
              ? 'FIR 성공'
              : Number(currentCard.fir) === 0
              ? 'FIR 실패'
              : 'FIR'
          }
        </button>

        <button type="button" id="btn-toggle-gir"
          style="width:100%; min-width:0; min-height:42px; border-radius:10px; border:1.5px solid ${
            Number(currentCard.gir) === 1
              ? 'var(--primary)'
              : Number(currentCard.gir) === 2
              ? '#f59e0b'
              : 'var(--border)'
          }; background:${
            Number(currentCard.gir) === 1
              ? 'var(--primary-soft)'
              : Number(currentCard.gir) === 2
              ? '#fef3c7'
              : Number(currentCard.gir) === 0
              ? '#fee2e2'
              : '#fff'
          }; color:${
            Number(currentCard.gir) === 2 ? '#92400e' : 'inherit'
          }; font-size:12px; font-weight:700; cursor:pointer; padding:4px 6px;">
          ${
            currentCard.gir === null || currentCard.gir === undefined
              ? 'GIR'
              : Number(currentCard.gir) === 1
              ? 'GIR P -2 성공'
              : Number(currentCard.gir) === 2
              ? 'GIR P-1 성공'
              : Number(currentCard.gir) === 0
              ? 'GIR 실패'
              : 'GIR'
          }
        </button>
      </div>
    </div>

    ${
      isJwachong && jwachongData
        ? `
      <div class="card">
        <h2 class="card-title">
          <span>🎲 좌충우돌 (${
            currentCard.hole_no <= 6 ? '1~6H' : currentCard.hole_no <= 12 ? '7~12H' : '13~18H'
          } 구간)</span>
          <span style="font-size:13px; color:var(--primary);">${escapeHtml(
            jwachongData.ranking.result_label
          )}</span>
        </h2>

        <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px; margin-bottom:10px;">
          <div style="min-width:0;">
            <label style="display:block; font-size:11px; font-weight:600; color:var(--text-sub); margin-bottom:3px;">
              현재 홀 내 파트너
            </label>
            <select id="select-hole-partner" style="width:100%; min-width:0; padding:8px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:13px;">
              <option value="1" ${activePartnerIdx === 1 ? 'selected' : ''}>1: ${escapeHtml(
            playerNames.comp1
          )}</option>
              <option value="2" ${activePartnerIdx === 2 ? 'selected' : ''}>2: ${escapeHtml(
            playerNames.comp2
          )}</option>
              <option value="3" ${activePartnerIdx === 3 ? 'selected' : ''}>3: ${escapeHtml(
            playerNames.comp3
          )}</option>
            </select>
          </div>
          <div style="min-width:0;">
            <label style="display:block; font-size:11px; font-weight:600; color:var(--text-sub); margin-bottom:3px;">
              수동 보정 (내 점수)
            </label>
            <div style="display:flex; align-items:center; gap:6px;">
              <button type="button" class="btn-adj-step" data-delta="-1"
                style="width:36px; height:36px; border-radius:8px; border:1px solid var(--border); background:var(--bg); font-weight:700;">−</button>
              <strong style="flex:1; text-align:center; font-size:15px;">${
                currentCard.manual_adj || 0
              }</strong>
              <button type="button" class="btn-adj-step" data-delta="1"
                style="width:36px; height:36px; border-radius:8px; border:1px solid var(--border); background:var(--bg); font-weight:700;">+</button>
            </div>
          </div>
        </div>

        ${
          currentHoleJwachong?.played
            ? `<div style="font-size:12px; background:var(--primary-soft); color:var(--primary); padding:6px 10px; border-radius:8px; margin-bottom:10px; font-weight:600;">
                이번 홀 결과: ${
                  currentHoleJwachong.winner_team === 'MY_TEAM'
                    ? '우리 팀 승리!'
                    : currentHoleJwachong.winner_team === 'OPP_TEAM'
                    ? '상대 팀 승리'
                    : `무승부 (다음 홀 이월 누적: ${currentHoleJwachong.carry_over_next}점)`
                }
              </div>`
            : ''
        }

        <div style="overflow-x:auto;">
          <table style="width:100%; border-collapse:collapse; font-size:12px; text-align:center;">
            <thead>
              <tr style="background:var(--bg); border-bottom:1px solid var(--border);">
                <th style="padding:6px 4px; text-align:left;">플레이어</th>
                <th style="padding:6px 4px;">1-6H</th>
                <th style="padding:6px 4px;">7-12H</th>
                <th style="padding:6px 4px;">13-18H</th>
                <th style="padding:6px 4px;">합계</th>
                <th style="padding:6px 4px;">순위</th>
              </tr>
            </thead>
            <tbody>
              ${jwachongData.ranking.standings
                .map(
                  (st) => `
                <tr style="border-bottom:1px solid var(--border);">
                  <td style="padding:6px 4px; text-align:left; font-weight:700;">${escapeHtml(st.name)}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[1][st.key]}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[2][st.key]}</td>
                  <td style="padding:6px 4px;">${jwachongData.segments[3][st.key]}</td>
                  <td style="padding:6px 4px; font-weight:800; color:var(--primary);">${st.points}</td>
                  <td style="padding:6px 4px; font-weight:700; color:${
                    st.is_demoted ? 'var(--danger)' : 'inherit'
                  };">${st.rank}위${st.is_demoted ? '(강등)' : ''}</td>
                </tr>
              `
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
    `
        : ''
    }

    ${round.shot_input_mode === 'simple' ? '' : `
    <div class="card" id="shot-recorder-card">
      <h2 class="card-title">
        <span>🎯 Hole ${currentCard.hole_no} 상세 샷 기록 (${holeShots.length}타)</span>
        ${
          holeShots.length > 0
            ? `<button type="button" id="btn-sync-shots-to-card"
                style="border:none; background:var(--primary-soft); color:var(--primary); font-size:12px; font-weight:700; padding:5px 10px; border-radius:8px; cursor:pointer; flex-shrink:0;">
                타수·FIR·GIR 자동반영
              </button>`
            : ''
        }
      </h2>

      ${
        holeShots.length > 0
          ? `
        <div style="font-size:11px; color:var(--text-sub); margin-bottom:6px;">
          ${SHOT_FORMAT_GUIDE} · <span style="color:${TROUBLE_TEXT_COLOR}; font-weight:700;">붉은색 글자 = 트러블/마이너스</span>
        </div>
        <div style="display:grid; gap:6px; margin-bottom:${showShotForm ? '14px' : '8px'};">
          ${holeShots
            .map((s) => {
              const isEditingThis = editingShot && Number(editingShot.id) === Number(s.id);
              const rowBg = isEditingThis
                ? '#fef3c7'
                : Number(s.result_spot) === 99
                ? 'var(--primary-soft)'
                : 'var(--bg)';
              const rowBorder = isEditingThis
                ? '#f59e0b'
                : Number(s.result_spot) === 99
                ? 'var(--primary-light)'
                : 'transparent';

              return `
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; background:${rowBg}; border:1px solid ${rowBorder}; padding:8px 10px; border-radius:8px; font-size:12px; min-width:0;">
                  <div class="shot-line-wrap" style="flex:1; min-width:0;">
                    ${renderColoredShotLineHtml(s)}
                  </div>
                  <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
                    <button type="button" class="btn-edit-shot" data-id="${s.id}"
                      style="border:1px solid var(--border); background:#fff; color:var(--primary); font-weight:700; font-size:11px; padding:4px 7px; border-radius:6px; cursor:pointer;">
                      수정
                    </button>
                    <button type="button" class="btn-del-shot" data-id="${s.id}"
                      style="border:none; background:none; color:${TROUBLE_TEXT_COLOR}; font-weight:700; font-size:16px; padding:2px 4px; cursor:pointer;">×</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `
          : ''
      }

      ${
        !showShotForm
          ? `
        <div style="background:var(--primary-soft); color:var(--primary); border:1px solid var(--primary-light); padding:10px 12px; border-radius:10px; text-align:center; font-size:13px; font-weight:700;">
          ⛳ 홀인 완료! 내용을 바꾸려면 위 샷 목록의 '수정' 버튼을 누르세요.
        </div>
      `
          : `
        ${
          editingShot
            ? `<div style="display:flex; justify-content:space-between; align-items:center; background:#fef3c7; color:#92400e; padding:8px 10px; border-radius:8px; font-size:12px; font-weight:700; margin-bottom:10px;">
                <span>✎ #${editingShot.shot_no}번 샷 수정 중</span>
                <button type="button" id="btn-cancel-edit-shot"
                  style="border:1px solid #d97706; background:#fff; color:#92400e; border-radius:6px; padding:2px 8px; font-size:11px; font-weight:700; cursor:pointer;">
                  수정 취소
                </button>
              </div>`
            : ''
        }

        <form id="add-shot-form" style="display:grid; gap:8px; border-top:1px solid var(--border); padding-top:10px; min-width:0;">
          <input type="hidden" name="club" id="shot-club-input" value="${selectedClubCode != null ? selectedClubCode : ''}" />
          <input type="hidden" name="start_spot" id="shot-start-spot-input" value="${state.draftStartSpot != null ? state.draftStartSpot : ''}" />
          <input type="hidden" name="slope_code" id="shot-slope-code-input" value="${normalizeSlopeCode(state.draftSlopeCode)}" />
          <input type="hidden" name="aiming" id="shot-aiming-input" value="${editingShot?.aiming != null ? editingShot.aiming : ''}" />
          <input type="hidden" name="contact" id="shot-contact-input" value="${editingShot?.contact != null ? editingShot.contact : ''}" />
          <input type="hidden" name="target_dir" id="shot-dir-input" value="${editingShot?.target_dir != null ? editingShot.target_dir : ''}" />
          <input type="hidden" name="curve" id="shot-curve-input" value="${(editingShot?.curve ?? editingShot?.miss_shape) != null ? (editingShot.curve ?? editingShot.miss_shape) : ''}" />
          <input type="hidden" name="result_spot" id="shot-result-spot-input" value="${initialSpot}" />

          <div style="display:grid; grid-template-columns: minmax(0, 1.55fr) minmax(0, 1fr); gap:8px; align-items:stretch;">
            <button type="button" id="btn-open-club-start-spot-modal"
              style="width:100%; min-width:0; text-align:left; padding:9px 10px; border:1.5px solid var(--primary-light); border-radius:10px; background:#fff; cursor:pointer; display:flex; flex-direction:column; justify-content:center; gap:2px;">
              <span style="font-size:11px; font-weight:700; color:var(--text-sub);">#${editingShot ? editingShot.shot_no : holeShots.length + 1} 클럽 · 라이 · 경사 <span style="color:var(--danger);">*클럽필수</span></span>
              <strong id="summary-club-start-spot" style="font-size:13px; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                ${selectedClubCode != null ? (CLUB_CODES[selectedClubCode]?.short || selectedClubCode) : '클럽 미선택'} · ${state.draftStartSpot != null && START_SPOT_CODES[state.draftStartSpot] ? START_SPOT_CODES[state.draftStartSpot].split(' ')[0] : '라이 미선택'} · ${escapeHtml(getSlopeLabel(state.draftSlopeCode))}
              </strong>
            </button>
            <div style="min-width:0; display:flex; flex-direction:column; justify-content:center;">
              <label id="shot-distance-label" style="display:block; font-size:11px; font-weight:700; color:var(--text-sub); margin-bottom:3px;">
                ${isPutterSelected ? '남은거리(걸음)' : '남은거리(m)'}
              </label>
              <input type="number" name="remain_distance" id="shot-distance-input" value="${escapeHtml(editingRemainVal)}"
                placeholder="${isPutterSelected ? '걸음수' : '남은 m'}"
                style="width:100%; min-width:0; padding:8px 8px; border:1px solid var(--border); border-radius:8px; font-size:13px;" />
            </div>
          </div>

          <button type="button" id="btn-open-ballflight-modal"
            style="width:100%; min-width:0; text-align:left; padding:9px 10px; border:1px solid var(--border); border-radius:10px; background:#fff; cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <div style="min-width:0;">
              <div style="font-size:11px; font-weight:700; color:var(--text-sub);">에이밍 · 컨택 · 공방향(출발) · 구질(휘어짐) (선택)</div>
              <strong id="summary-ballflight" style="font-size:13px; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block;">
                ${[
                  editingShot?.aiming && AIMING_CODES[editingShot.aiming] ? AIMING_CODES[editingShot.aiming].split(' ')[0] : null,
                  editingShot?.contact && CONTACT_CODES[editingShot.contact] ? CONTACT_CODES[editingShot.contact] : null,
                  editingShot?.target_dir && DIRECTION_CODES[editingShot.target_dir] ? DIRECTION_CODES[editingShot.target_dir] : null,
                  (editingShot?.curve || editingShot?.miss_shape) && CURVE_CODES[editingShot.curve || editingShot.miss_shape] ? CURVE_CODES[editingShot.curve || editingShot.miss_shape] : null
                ].filter(Boolean).join(' · ') || '선택 안 함'}
              </strong>
            </div>
            <span style="font-size:12px; color:var(--primary); font-weight:700; flex-shrink:0;">선택 ▸</span>
          </button>

          <button type="button" id="btn-open-spot-modal"
            style="width:100%; min-width:0; text-align:left; padding:9px 10px; border:1.5px solid ${initialSpot ? 'var(--primary)' : 'var(--border)'}; border-radius:10px; background:${initialSpot ? 'var(--primary-soft)' : '#fff'}; cursor:pointer; display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <div style="min-width:0;">
              <div style="font-size:11px; font-weight:700; color:var(--text-sub);">낙하 위치 (일반 구역 / 그린 주변) <span style="color:var(--danger);">*필수</span></div>
              <strong id="shot-result-spot-preview" style="font-size:13px; color:${initialSpot ? ([40, 50, 55].includes(Number(initialSpot)) ? TROUBLE_TEXT_COLOR : 'var(--primary)') : 'var(--text-sub)'}; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:block;">
                ${initialSpot ? escapeHtml(getResultSpotLabel(initialSpot)) : '낙하 위치를 선택해 주세요'}
              </strong>
            </div>
            <span style="font-size:12px; color:var(--primary); font-weight:700; flex-shrink:0;">선택 ▸</span>
          </button>

          <div style="min-width:0;">
            <label style="display:block; font-size:11px; font-weight:700; margin-bottom:3px; color:var(--text-sub);">벌타 (선택 · 해저드/OB 아래)</label>
            <select name="penalty" style="width:100%; min-width:0; padding:8px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:13px;">
              ${Object.entries(PENALTY_CODES)
                .map(([k, v]) => {
                  const sel = editingShot && Number(editingShot.penalty || 0) === Number(k) ? 'selected' : '';
                  return `<option value="${k}" ${sel}>${escapeHtml(v)}</option>`;
                })
                .join('')}
            </select>
          </div>

          <button type="submit" class="btn btn-primary btn-block" style="min-height:44px;">
            ${
              editingShot
                ? `💾 #${editingShot.shot_no}번 샷 수정 저장`
                : `+ #${holeShots.length + 1}번 샷 저장`
            }
          </button>
        </form>

        <!-- 모달 1: 클럽 · 라이 · 경사 통합 모달 -->
        <div id="shot-club-start-spot-modal" style="display:none; position:fixed; inset:0; z-index:320; background:rgba(17,24,39,0.55); align-items:center; justify-content:center; padding:14px;">
          <div style="width:100%; max-width:420px; max-height:90vh; overflow-y:auto; background:#fff; border-radius:14px; padding:16px; box-shadow:0 12px 32px rgba(0,0,0,0.22); border:1px solid var(--border); display:grid; gap:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <h3 style="margin:0; font-size:16px; font-weight:800; color:var(--primary);">클럽 · 라이 · 경사 선택</h3>
              <button type="button" id="btn-close-club-start-spot-modal" style="background:none; border:none; font-size:20px; font-weight:700; color:var(--text-sub); cursor:pointer;">×</button>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">1) 사용 클럽 <span style="color:var(--danger);">*필수</span></label>
              <select id="shot-club-select" style="width:100%; padding:10px; border:1.5px solid var(--primary-light); border-radius:8px; background:#fff;">
                <option value="" ${!editingShot ? 'selected' : ''}>선택 안 함 (필수선택)</option>
                ${clubSelectHtml}
              </select>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">2) 현재 라이 (Start Spot) ${startSpotHintHtml}</label>
              <select id="shot-start-spot-select" style="width:100%; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="">선택 안 함</option>
                ${Object.entries(START_SPOT_CODES)
                  .map(([k, v]) => {
                    const sel = state.draftStartSpot != null && Number(state.draftStartSpot) === Number(k) ? 'selected' : '';
                    return `<option value="${k}" ${sel}>${escapeHtml(v)}</option>`;
                  })
                  .join('')}
              </select>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">3) 공 위치 경사 (Slope)</label>
              <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:6px;">
                <select id="shot-slope-d1" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:13px;">
                  ${Object.entries(SLOPE_DIR_BALL_FEET).map(([k, v]) => `<option value="${k}" ${parseSlopeCode(state.draftSlopeCode).d1 === Number(k) ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                </select>
                <select id="shot-slope-s1" ${parseSlopeCode(state.draftSlopeCode).d1 === 1 ? 'disabled' : ''} style="width:100%; padding:8px; border:1px solid var(--border); border-radius:8px; background:${parseSlopeCode(state.draftSlopeCode).d1 === 1 ? 'var(--bg)' : '#fff'}; font-size:13px;">
                  ${Object.entries(SLOPE_STRENGTH).map(([k, v]) => `<option value="${k}" ${parseSlopeCode(state.draftSlopeCode).s1 === Number(k) ? 'selected' : ''}>강도: ${escapeHtml(v)}</option>`).join('')}
                </select>
                <select id="shot-slope-d2" style="width:100%; padding:8px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:13px;">
                  ${Object.entries(SLOPE_DIR_LEFT_RIGHT).map(([k, v]) => `<option value="${k}" ${parseSlopeCode(state.draftSlopeCode).d2 === Number(k) ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('')}
                </select>
                <select id="shot-slope-s2" ${parseSlopeCode(state.draftSlopeCode).d2 === 1 ? 'disabled' : ''} style="width:100%; padding:8px; border:1px solid var(--border); border-radius:8px; background:${parseSlopeCode(state.draftSlopeCode).d2 === 1 ? 'var(--bg)' : '#fff'}; font-size:13px;">
                  ${Object.entries(SLOPE_STRENGTH).map(([k, v]) => `<option value="${k}" ${parseSlopeCode(state.draftSlopeCode).s2 === Number(k) ? 'selected' : ''}>강도: ${escapeHtml(v)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div style="display:flex; gap:8px; margin-top:4px;">
              <button type="button" id="btn-reset-club-start-spot-modal" class="btn btn-outline" style="flex:1; min-height:42px; font-size:13px;">초기화</button>
              <button type="button" id="btn-done-club-start-spot-modal" class="btn btn-primary" style="flex:2.5; min-height:42px; font-size:14px; font-weight:800;">완료</button>
            </div>
          </div>
        </div>

        <!-- 모달 2: 에이밍 · 컨택 · 공방향 · 구질 통합 모달 -->
        <div id="shot-ballflight-modal" style="display:none; position:fixed; inset:0; z-index:320; background:rgba(17,24,39,0.55); align-items:center; justify-content:center; padding:14px;">
          <div style="width:100%; max-width:420px; max-height:90vh; overflow-y:auto; background:#fff; border-radius:14px; padding:16px; box-shadow:0 12px 32px rgba(0,0,0,0.22); border:1px solid var(--border); display:grid; gap:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <h3 style="margin:0; font-size:16px; font-weight:800; color:var(--primary);">에이밍 · 컨택 · 공방향 · 구질 (선택)</h3>
              <button type="button" id="btn-close-ballflight-modal" style="background:none; border:none; font-size:20px; font-weight:700; color:var(--text-sub); cursor:pointer;">×</button>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">에이밍 방향 (Aiming)</label>
              <div id="shot-aiming-dots" style="display:flex; align-items:center; justify-content:space-around; gap:12px; padding:12px 16px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                ${[
                  { code: 1, label: '좌' },
                  { code: 2, label: '중' },
                  { code: 3, label: '우' }
                ]
                  .map(({ code, label }) => {
                    const isActive = editingShot && Number(editingShot.aiming) === code;
                    return `<button type="button" class="btn-aiming-dot" data-aiming="${code}" aria-label="${label}" style="display:flex; flex-direction:column; align-items:center; justify-content:center; gap:6px; background:none; border:none; padding:4px 12px; cursor:pointer; min-width:56px;">
                      <span class="aiming-dot-circle" style="display:inline-block; width:${isActive ? '26px' : '12px'}; height:${isActive ? '26px' : '12px'}; border-radius:50%; background:${isActive ? 'var(--primary)' : '#9ca3af'}; transition:all 0.15s ease;"></span>
                      <span class="aiming-dot-label" style="font-size:12px; font-weight:${isActive ? '800' : '600'}; color:${isActive ? 'var(--primary)' : 'var(--text-sub)'};">${label}</span>
                    </button>`;
                  })
                  .join('')}
              </div>
              <input type="hidden" id="shot-aiming-select" value="${editingShot?.aiming != null ? editingShot.aiming : ''}" />
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">컨택 (Contact)</label>
              <select id="shot-contact-select" style="width:100%; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="">선택 안 함</option>
                ${orderedContactOptions}
              </select>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">공방향 (출발)</label>
              <select id="shot-dir-select" style="width:100%; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="">선택 안 함</option>
                ${orderedDirectionOptions}
              </select>
            </div>
            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">구질 (휘어짐)</label>
              <select id="shot-curve-select" style="width:100%; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="">선택 안 함</option>
                ${orderedCurveOptions}
              </select>
            </div>
            <div style="display:flex; gap:8px; margin-top:4px;">
              <button type="button" id="btn-reset-ballflight-modal" class="btn btn-outline" style="flex:1; min-height:42px; font-size:13px;">초기화</button>
              <button type="button" id="btn-done-ballflight-modal" class="btn btn-primary" style="flex:2.5; min-height:42px; font-size:14px; font-weight:800;">완료</button>
            </div>
          </div>
        </div>

        <!-- 모달 3: 낙하 위치 통합 모달 (일반 구역 select + 그린/그린 주변 3x3) -->
        <div id="shot-spot-modal" style="display:none; position:fixed; inset:0; z-index:320; background:rgba(17,24,39,0.55); align-items:center; justify-content:center; padding:14px;">
          <div style="width:100%; max-width:420px; max-height:90vh; overflow-y:auto; background:#fff; border-radius:14px; padding:16px; box-shadow:0 12px 32px rgba(0,0,0,0.22); border:1px solid var(--border); display:grid; gap:12px;">
            <div style="display:flex; justify-content:space-between; align-items:center;">
              <h3 style="margin:0; font-size:16px; font-weight:800; color:var(--primary);">낙하 위치 선택 <span style="color:var(--danger); font-size:12px;">*필수</span></h3>
              <button type="button" id="btn-close-spot-modal" style="background:none; border:none; font-size:20px; font-weight:700; color:var(--text-sub); cursor:pointer;">×</button>
            </div>

            <div>
              <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">1) 일반 구역 낙하 위치</label>
              <select id="shot-spot-base-select" style="width:100%; padding:10px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="">선택 안 함</option>
                ${Object.entries(RESULT_SPOT_BASE)
                  .map(([code, label]) => {
                    const sel = initialSpot !== '' && Number(initialSpot) === Number(code) ? 'selected' : '';
                    return `<option value="${code}" ${sel}>${escapeHtml(label)}</option>`;
                  })
                  .join('')}
              </select>
            </div>

            <div style="border-top:1px solid var(--border); padding-top:10px;">
              <div style="font-size:12px; font-weight:700; margin-bottom:6px;">
                2) 그린 및 그린 주변 30m 이내 위치 (GS 벙커·GS 러프는 그린 주변 30m 내 위치)
              </div>
              <div style="display:grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap:4px; margin-bottom:8px;">
                ${Object.entries(RESULT_SPOT_ZONES)
                  .map(([zCode, zLabel]) => {
                    const isZoneActive = state.shotDraftZone != null && Number(state.shotDraftZone) === Number(zCode);
                    return `
                      <button type="button" class="btn-zone-tab" data-zone="${zCode}"
                        style="width:100%; min-width:0; padding:6px 2px; border-radius:6px; border:1.5px solid ${
                          isZoneActive ? 'var(--primary)' : 'var(--border)'
                        }; background:${isZoneActive ? 'var(--primary)' : '#fff'}; color:${
                      isZoneActive ? '#fff' : 'var(--text-main)'
                    }; font-size:11px; font-weight:700; cursor:pointer; line-height:1.25;">
                        ${escapeHtml(zLabel.replace(' (30m내)', '\n(30m내)').replace(' (핀 위치 중심)', '\n(핀 위치 중심)')).replace('\n', '<br>')}
                      </button>
                    `;
                  })
                  .join('')}
              </div>

              <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:5px; max-width:280px; margin:0 auto;">
                ${[1, 2, 3, 4, 5, 6, 7, 8, 9]
                  .map((pos) => {
                    const isActive = state.shotDraftGridPos != null && Number(state.shotDraftGridPos) === pos;
                    const posName = GRID_3X3_LABELS[pos].split(' ')[0];
                    return `
                      <button type="button" class="btn-grid-cell" data-pos="${pos}"
                        style="width:100%; min-width:0; height:42px; border-radius:8px; border:1.5px solid ${
                          isActive ? 'var(--primary)' : 'var(--border)'
                        }; background:${isActive ? 'var(--primary-soft)' : '#fff'}; color:${
                          isActive ? 'var(--primary)' : 'var(--text-main)'
                        }; font-size:12px; font-weight:700; cursor:pointer;">
                        ${pos === 5 ? '🎯 ' + posName : posName}
                      </button>
                    `;
                  })
                  .join('')}
              </div>
            </div>

            <div id="shot-spot-modal-preview" style="text-align:center; font-size:12px; font-weight:700; color:${initialSpot ? 'var(--primary)' : 'var(--text-sub)'};">
              ${initialSpot ? `선택됨: ${escapeHtml(getResultSpotLabel(initialSpot))}` : '일반 구역 또는 그린 주변 위치를 선택해 주세요.'}
            </div>

            <div style="display:flex; gap:8px; margin-top:4px;">
              <button type="button" id="btn-reset-spot-modal" class="btn btn-outline" style="flex:1; min-height:42px; font-size:13px;">초기화</button>
              <button type="button" id="btn-done-spot-modal" class="btn btn-primary" style="flex:2.5; min-height:42px; font-size:14px; font-weight:800;">완료</button>
            </div>
          </div>
        </div>
      `
      }
    </div>
    `}

    <div style="margin-top: 12px;">
      <button type="button" id="btn-delete-active-round" class="btn btn-outline btn-block"
        style="color:var(--danger); border-color:#fca5a5; background:#fef2f2; font-weight:700;">
        🗑️ 이 라운드 기록 삭제
      </button>
    </div>

    <div id="hole-info-edit-modal" style="display:none; position:fixed; inset:0; z-index:300; background:rgba(17,24,39,0.55); align-items:center; justify-content:center; padding:16px;">
      <div style="width:100%; max-width:420px; background:#fff; border-radius:14px; padding:16px; box-shadow:0 12px 32px rgba(0,0,0,0.22); border:1px solid var(--border);">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:10px;">
          <h3 style="margin:0; font-size:16px; font-weight:800; color:var(--primary);">
            Hole ${currentCard.hole_no} 정보 수정 (이 라운드만)
          </h3>
          <button type="button" id="btn-close-hole-edit-modal" style="background:none; border:none; font-size:20px; font-weight:700; color:var(--text-sub); cursor:pointer;">×</button>
        </div>
        <p style="font-size:12px; color:var(--text-sub); margin:0 0 12px 0;">
          마스터 구장 정보는 유지되며, 현재 라운드의 홀 정보만 변경됩니다. (기존 샷 기록 유지)
        </p>
        <form id="hole-info-edit-form" style="display:grid; gap:10px;">
          <div>
            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">Par</label>
            <select name="par" style="width:100%; padding:9px; border:1px solid var(--border); border-radius:8px; background:#fff;">
              <option value="3" ${Number(currentCard.par) === 3 ? 'selected' : ''}>3</option>
              <option value="4" ${Number(currentCard.par) === 4 ? 'selected' : ''}>4</option>
              <option value="5" ${Number(currentCard.par) === 5 ? 'selected' : ''}>5</option>
            </select>
          </div>
          <div>
            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">핸디캡 (HCP 1~18)</label>
            <input type="number" name="handicap" min="1" max="18" value="${Number(currentCard.handicap || currentCard.hole_no)}" required
              style="width:100%; padding:9px; border:1px solid var(--border); border-radius:8px;" />
          </div>
          <div>
            <label style="display:block; font-size:12px; font-weight:700; margin-bottom:4px;">거리 (m)</label>
            <input type="number" name="distance" min="30" max="800" value="${Number(currentCard.distance || 350)}" required
              style="width:100%; padding:9px; border:1px solid var(--border); border-radius:8px;" />
          </div>
          <div style="display:flex; gap:8px; margin-top:4px;">
            <button type="button" id="btn-cancel-hole-edit-modal" class="btn btn-outline" style="flex:1; min-height:40px;">취소</button>
            <button type="submit" class="btn btn-primary" style="flex:1; min-height:40px;">저장</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById('btn-back-to-round-list')?.addEventListener('click', async () => {
    state.roundViewMode = 'list';
    resetShotDraft();
    await renderCurrentTab();
  });

  document.getElementById('btn-delete-active-round')?.addEventListener('click', async () => {
    if (!confirm('이 라운딩과 모든 홀/샷 기록을 삭제하시겠습니까?')) return;
    recordRoundTombstone(ensureRoundUid(round));
    const cards = await getByIndex('hole_cards', 'round_id', round.id);
    for (const card of cards) {
      const shots = await getByIndex('shots', 'hole_card_id', card.id);
      for (const s of shots) await deleteRecord('shots', s.id);
      await deleteRecord('hole_cards', card.id);
    }
    await deleteRecord('rounds', round.id);
    if (state.activeRoundId === round.id) state.activeRoundId = null;
    state.roundViewMode = 'list';
    resetShotDraft();
    showToast('라운딩 기록이 삭제되었습니다.');
    await promptAndUpdateHandicapAfterDelete();
    await renderCurrentTab();
  });

  container.querySelectorAll('.hole-pill-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedHoleNo = Number(btn.dataset.hole);
      resetShotDraft();
      await renderCurrentTab();
    });
  });

  const holeEditModal = document.getElementById('hole-info-edit-modal');
  const closeHoleEditModal = () => {
    if (holeEditModal) holeEditModal.style.display = 'none';
  };
  document.getElementById('btn-open-hole-edit-modal')?.addEventListener('click', () => {
    if (holeEditModal) holeEditModal.style.display = 'flex';
  });
  document.getElementById('btn-close-hole-edit-modal')?.addEventListener('click', closeHoleEditModal);
  document.getElementById('btn-cancel-hole-edit-modal')?.addEventListener('click', closeHoleEditModal);
  holeEditModal?.addEventListener('click', (e) => {
    if (e.target === holeEditModal) closeHoleEditModal();
  });

  document.getElementById('hole-info-edit-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const nextPar = Number(fd.get('par'));
    const nextHcp = Number(fd.get('handicap'));
    const nextDist = Number(fd.get('distance'));
    if (![3, 4, 5].includes(nextPar)) {
      showToast('Par는 3, 4, 5 중 선택해 주세요.');
      return;
    }
    if (!Number.isFinite(nextHcp) || nextHcp < 1 || nextHcp > 18) {
      showToast('핸디캡(HCP)은 1~18 사이로 입력해 주세요.');
      return;
    }
    if (!Number.isFinite(nextDist) || nextDist < 30 || nextDist > 800) {
      showToast('거리(m)는 30~800 사이로 입력해 주세요.');
      return;
    }

    currentCard.par = nextPar;
    currentCard.handicap = nextHcp;
    currentCard.distance = nextDist;
    currentCard.is_custom_override = true;
    currentCard.manual_edited = true;
    await putRecord('hole_cards', currentCard);
    await touchRoundUpdatedAt(round);
    closeHoleEditModal();
    showToast(`Hole ${currentCard.hole_no} 정보가 이 라운드에만 반영되었습니다.`);
    await renderCurrentTab();
  });

  container.querySelectorAll('.round-player-tee-select').forEach((sel) => {
    sel.addEventListener('change', async (e) => {
      const field = e.target.dataset.field;
      const pName = e.target.dataset.name || '선수';
      const nextTee = normalizeTeeCode(e.target.value);
      if (nextTee === null) {
        showToast(`${pName}님의 티박스는 미설정(X)으로 변경할 수 없습니다.`);
        e.target.value = round[field] != null ? String(round[field]) : '';
        return;
      }
      round[field] = nextTee;
      await touchRoundUpdatedAt(round);
      showToast(`${pName}님의 출발 티박스가 ${TEE_CODES[nextTee]?.label || nextTee}로 변경되었습니다.`);
    });
  });

  document.getElementById('btn-toggle-round-status')?.addEventListener('click', async () => {
    const nextStatus = Number(round.status) === 1 ? 2 : 1;
    if (nextStatus === 2) {
      if (normalizeTeeCode(round.my_tee) === null) {
        showToast(`${playerNames.me}님의 티박스가 설정되지 않았습니다.`);
        return;
      }
      for (const idx of [1, 2, 3]) {
        if (round[`comp${idx}_id`] && normalizeTeeCode(round[`comp${idx}_tee`]) === null) {
          showToast(`${playerNames[`comp${idx}`]}님의 티박스가 설정되지 않았습니다.`);
          return;
        }
      }

      // 18홀(전체 홀) 점수 입력 검사
      const sortedHoles = [...holeCards].sort((a, b) => Number(a.hole_no) - Number(b.hole_no));
      const isScoreEmpty = (val) => val === null || val === undefined || val === '';

      const missingMyHoles = sortedHoles
        .filter((h) => isScoreEmpty(h.my_score))
        .map((h) => Number(h.hole_no));

      if (missingMyHoles.length > 0) {
        const holeListStr = missingMyHoles.map((n) => `${n}번 홀`).join(', ');
        alert(
          `${holeListStr} 점수가 입력되지 않았습니다.\n완료하려면 입력을 완료하세요.\n기록을 삭제하려면 화면 하단에 삭제 버튼이 있습니다.`
        );
        return;
      }

      const missingCompLines = [];
      for (const idx of [1, 2, 3]) {
        if (!round[`comp${idx}_id`]) continue;
        const scoreField = `comp${idx}_score`;
        const missingHoles = sortedHoles
          .filter((h) => isScoreEmpty(h[scoreField]))
          .map((h) => Number(h.hole_no));
        if (missingHoles.length > 0) {
          missingCompLines.push(
            `- ${playerNames[`comp${idx}`]}: ${missingHoles.map((n) => `${n}번 홀`).join(', ')}`
          );
        }
      }

      if (missingCompLines.length > 0) {
        const proceed = confirm(
          `동반자 기록이 입력되지 않은 홀이 있습니다.\n\n${missingCompLines.join('\n')}\n\n그래도 완료 처리하시겠습니까?`
        );
        if (!proceed) return;
      }

      // 완료 시간 기록 (ISO)
      const now = new Date();
      round.completed_at = now.toISOString();

      await finalizeRoundTeeSettings(round, players);
      await putRecord('rounds', round);
      await updateCompanionHandicapsOnRoundFinish(round, holeCards, players);

      const mePlayer = players.find((p) => Number(p.id) === 1);
      if (mePlayer && stats.playedHoles > 0) {
        const [allRoundsForHc, allCardsForHc] = await Promise.all([
          getAll('rounds'),
          getAll('hole_cards')
        ]);
        const suggestedHc = computeMyAvgHandicap(allRoundsForHc, allCardsForHc, mePlayer);
        const curHc = Number(mePlayer.handicap ?? 0);
        if (suggestedHc > 0 && suggestedHc !== curHc) {
          const applyHc = confirm(
            `현재 내 HC: ${curHc} → 평균 총타수 기준 HC: ${suggestedHc}\n\n내 HC를 ${suggestedHc}로 반영하시겠습니까?`
          );
          if (applyHc) {
            mePlayer.handicap = suggestedHc;
            await putRecord('player_info', mePlayer);
            showToast(`내 HC가 ${suggestedHc}로 업데이트되었습니다.`);
          }
        }
      }
    }

    round.status = nextStatus;
    round.round_uid = ensureRoundUid(round);
    stampUpdatedAt(round);
    await putRecord('rounds', round);

    if (nextStatus === 2) {
      showToast('라운딩 완료 처리됨 · 임시 패킷 병합 및 자동 저장 중...');
      const syncRes = await syncOnRoundFinished(round.id);
      if (syncRes.ok) {
        showToast(`라운딩 완료 및 드라이브 병합 저장 완료! (임시 ${syncRes.mergedPendingCount ?? 0}건 정리)`);
      } else {
        showToast(syncRes.message || '라운딩 완료 처리되었습니다.');
      }
    } else {
      showToast('라운딩을 다시 진행합니다.');
    }

    await renderCurrentTab();
  });

  container.querySelectorAll('.btn-toggle-partner').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const compIdx = Number(btn.dataset.comp);
      currentCard.my_partner = Number(currentCard.my_partner) === compIdx ? null : compIdx;
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      showToast(
        currentCard.my_partner
          ? `${playerNames[`comp${compIdx}`]}님이 현재 홀 파트너로 지정되었습니다.`
          : '현재 홀 파트너 지정이 해제되었습니다.'
      );
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.btn-toggle-handi').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const field = btn.dataset.field;
      const cur = Number(currentCard[field] || 0);
      currentCard[field] = cur === 0 ? 1 : 0;
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      showToast(`홀 핸디가 ${currentCard[field] > 0 ? '+1타' : '0타'}로 변경되었습니다.`);
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.btn-score-step').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const field = btn.dataset.field;
      const delta = Number(btn.dataset.delta);
      const currentVal = currentCard[field];
      const nextVal =
        currentVal == null ? Number(currentCard.par) : Math.max(1, Number(currentVal) + delta);
      currentCard[field] = nextVal;
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.btn-putt-step').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const delta = Number(btn.dataset.delta);
      const currentVal = currentCard.putts;
      currentCard.putts =
        currentVal == null ? 2 : Math.max(0, Number(currentVal) + delta);
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.btn-pen-step').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const delta = Number(btn.dataset.delta);
      currentCard.penalty_strokes = Math.max(0, Number(currentCard.penalty_strokes || 0) + delta);
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      await renderCurrentTab();
    });
  });

  document.getElementById('btn-toggle-fir')?.addEventListener('click', async () => {
    if (Number(currentCard.par) < 4) return;
    currentCard.fir =
      currentCard.fir === null || currentCard.fir === undefined
        ? 1
        : Number(currentCard.fir) === 1
        ? 0
        : null;
    await putRecord('hole_cards', currentCard);
    await touchRoundUpdatedAt(round);
    await renderCurrentTab();
  });

  document.getElementById('btn-toggle-gir')?.addEventListener('click', async () => {
    currentCard.gir =
      currentCard.gir === null || currentCard.gir === undefined
        ? 1
        : Number(currentCard.gir) === 1
        ? 2
        : Number(currentCard.gir) === 2
        ? 0
        : null;
    await putRecord('hole_cards', currentCard);
    await touchRoundUpdatedAt(round);
    await renderCurrentTab();
  });

  document.getElementById('select-hole-partner')?.addEventListener('change', async (e) => {
    currentCard.my_partner = Number(e.target.value);
    await putRecord('hole_cards', currentCard);
    await touchRoundUpdatedAt(round);
    showToast('현재 홀 파트너가 변경되었습니다.');
    await renderCurrentTab();
  });

  container.querySelectorAll('.btn-adj-step').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const delta = Number(btn.dataset.delta);
      currentCard.manual_adj = Number(currentCard.manual_adj || 0) + delta;
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      await renderCurrentTab();
    });
  });

  container.querySelectorAll('.btn-edit-shot').forEach((btn) => {
    btn.addEventListener('click', async () => {
      resetShotDraft();
      state.editingShotId = Number(btn.dataset.id);
      await renderCurrentTab();
      document.getElementById('add-shot-form')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  });

  document.getElementById('btn-cancel-edit-shot')?.addEventListener('click', async () => {
    resetShotDraft();
    await renderCurrentTab();
  });

  const autoDefaultStartSpot = isFirstNewShot
    ? 1
    : (prevShot && prevShot.result_spot != null && prevShot.result_spot !== '' ? spotToStartSpotCode(prevShot.result_spot) : null);

  const clubHidden = document.getElementById('shot-club-input');
  const startSpotHidden = document.getElementById('shot-start-spot-input');
  const slopeHidden = document.getElementById('shot-slope-code-input');
  const aimingHidden = document.getElementById('shot-aiming-input');
  const contactHidden = document.getElementById('shot-contact-input');
  const dirHidden = document.getElementById('shot-dir-input');
  const curveHidden = document.getElementById('shot-curve-input');
  const spotInput = document.getElementById('shot-result-spot-input');
  const spotPreview = document.getElementById('shot-result-spot-preview');
  const spotModalPreview = document.getElementById('shot-spot-modal-preview');
  const btnOpenSpotModal = document.getElementById('btn-open-spot-modal');

  const updateDistanceUnit = (clubVal) => {
    const isPt = Number(clubVal) === 90;
    const distLabel = document.getElementById('shot-distance-label');
    const distInput = document.getElementById('shot-distance-input');
    if (distLabel) distLabel.textContent = isPt ? '남은거리(걸음)' : '남은거리(m)';
    if (distInput) distInput.placeholder = isPt ? '걸음수' : '남은 m';
  };

  // --- 모달 1: 클럽 · 라이 · 에이밍 ---
  const clubStartSpotModal = document.getElementById('shot-club-start-spot-modal');
  const clubSel = document.getElementById('shot-club-select');
  const startSpotSel = document.getElementById('shot-start-spot-select');
  const slopeD1Sel = document.getElementById('shot-slope-d1');
  const slopeS1Sel = document.getElementById('shot-slope-s1');
  const slopeD2Sel = document.getElementById('shot-slope-d2');
  const slopeS2Sel = document.getElementById('shot-slope-s2');
  const aimingSel = document.getElementById('shot-aiming-select');
  const syncAimingDotsUI = (val) => {
    const selected = val ? Number(val) : null;
    container.querySelectorAll('.btn-aiming-dot').forEach((btn) => {
      const code = Number(btn.dataset.aiming);
      const isActive = selected === code;
      const circle = btn.querySelector('.aiming-dot-circle');
      const label = btn.querySelector('.aiming-dot-label');
      if (circle) {
        circle.style.width = isActive ? '26px' : '12px';
        circle.style.height = isActive ? '26px' : '12px';
        circle.style.background = isActive ? 'var(--primary)' : '#9ca3af';
      }
      if (label) {
        label.style.fontWeight = isActive ? '800' : '600';
        label.style.color = isActive ? 'var(--primary)' : 'var(--text-sub)';
      }
    });
  };
  container.querySelectorAll('.btn-aiming-dot').forEach((btn) => {
    btn.addEventListener('click', () => {
      const clicked = String(btn.dataset.aiming || '');
      const current = aimingSel?.value || '';
      const next = current === clicked ? '' : clicked;
      if (aimingSel) aimingSel.value = next;
      syncAimingDotsUI(next);
    });
  });
  const summaryClubStartSpot = document.getElementById('summary-club-start-spot');

  const applySlopeAxisUI = (dirEl, strEl, isUserChange = false) => {
    if (!dirEl || !strEl) return;
    const dVal = Number(dirEl.value || 1);
    if (dVal === 1) {
      strEl.value = '1';
      strEl.disabled = true;
      strEl.style.background = 'var(--bg)';
    } else {
      strEl.disabled = false;
      strEl.style.background = '#fff';
      if (isUserChange && Number(strEl.value || 1) === 1) {
        strEl.value = '2';
      }
    }
  };

  slopeD1Sel?.addEventListener('change', () => applySlopeAxisUI(slopeD1Sel, slopeS1Sel, true));
  slopeD2Sel?.addEventListener('change', () => applySlopeAxisUI(slopeD2Sel, slopeS2Sel, true));

  const syncClubStartSpotSummary = () => {
    const cVal = clubHidden?.value || '';
    const lVal = startSpotHidden?.value || '';
    const slVal = normalizeSlopeCode(slopeHidden?.value || '1111');
    const cTxt = cVal && CLUB_CODES[cVal] ? CLUB_CODES[cVal].short : '클럽 미선택';
    const lTxt = lVal && START_SPOT_CODES[lVal] ? START_SPOT_CODES[lVal].split(' ')[0] : '라이 미선택';
    const slTxt = getSlopeLabel(slVal);
    if (summaryClubStartSpot) summaryClubStartSpot.textContent = `${cTxt} · ${lTxt} · ${slTxt}`;
    updateDistanceUnit(cVal);
  };

  document.getElementById('btn-open-club-start-spot-modal')?.addEventListener('click', () => {
    if (clubSel) clubSel.value = clubHidden?.value || '';
    if (startSpotSel) startSpotSel.value = startSpotHidden?.value || (autoDefaultStartSpot != null ? String(autoDefaultStartSpot) : '');
    const curSlope = parseSlopeCode(slopeHidden?.value || state.draftSlopeCode || '1111');
    if (slopeD1Sel) slopeD1Sel.value = String(curSlope.d1);
    if (slopeS1Sel) slopeS1Sel.value = String(curSlope.s1);
    if (slopeD2Sel) slopeD2Sel.value = String(curSlope.d2);
    if (slopeS2Sel) slopeS2Sel.value = String(curSlope.s2);
    applySlopeAxisUI(slopeD1Sel, slopeS1Sel, false);
    applySlopeAxisUI(slopeD2Sel, slopeS2Sel, false);
    if (clubStartSpotModal) clubStartSpotModal.style.display = 'flex';
  });
  document.getElementById('btn-close-club-start-spot-modal')?.addEventListener('click', () => {
    if (clubStartSpotModal) clubStartSpotModal.style.display = 'none';
  });
  clubStartSpotModal?.addEventListener('click', (e) => {
    if (e.target === clubStartSpotModal) clubStartSpotModal.style.display = 'none';
  });
  document.getElementById('btn-reset-club-start-spot-modal')?.addEventListener('click', () => {
    if (clubSel) clubSel.value = '';
    if (startSpotSel) startSpotSel.value = autoDefaultStartSpot != null ? String(autoDefaultStartSpot) : '';
    if (slopeD1Sel) slopeD1Sel.value = '1';
    if (slopeS1Sel) slopeS1Sel.value = '1';
    if (slopeD2Sel) slopeD2Sel.value = '1';
    if (slopeS2Sel) slopeS2Sel.value = '1';
    applySlopeAxisUI(slopeD1Sel, slopeS1Sel, false);
    applySlopeAxisUI(slopeD2Sel, slopeS2Sel, false);
  });
  document.getElementById('btn-done-club-start-spot-modal')?.addEventListener('click', () => {
    if (!clubSel || !clubSel.value) {
      showToast('사용 클럽은 반드시 선택해야 합니다.');
      clubSel?.focus();
      return;
    }
    if (clubHidden) clubHidden.value = clubSel.value;
    if (startSpotHidden) startSpotHidden.value = startSpotSel?.value || '';
    state.draftStartSpot = startSpotSel?.value ? Number(startSpotSel.value) : null;
    const nextSlope = normalizeSlopeCode(`${slopeD1Sel?.value || 1}${slopeS1Sel?.value || 1}${slopeD2Sel?.value || 1}${slopeS2Sel?.value || 1}`);
    if (slopeHidden) slopeHidden.value = nextSlope;
    state.draftSlopeCode = nextSlope;
    syncClubStartSpotSummary();
    if (clubStartSpotModal) clubStartSpotModal.style.display = 'none';
  });

  // --- 모달 2: 컨택 · 공방향 · 구질 ---
  const bfModal = document.getElementById('shot-ballflight-modal');
  const contactSel = document.getElementById('shot-contact-select');
  const dirSel = document.getElementById('shot-dir-select');
  const curveSel = document.getElementById('shot-curve-select');
  const summaryBf = document.getElementById('summary-ballflight');

  const syncBfSummary = () => {
    const parts = [
      aimingHidden?.value && AIMING_CODES[aimingHidden.value] ? AIMING_CODES[aimingHidden.value].split(' ')[0] : null,
      contactHidden?.value && CONTACT_CODES[contactHidden.value] ? CONTACT_CODES[contactHidden.value] : null,
      dirHidden?.value && DIRECTION_CODES[dirHidden.value] ? DIRECTION_CODES[dirHidden.value] : null,
      curveHidden?.value && CURVE_CODES[curveHidden.value] ? CURVE_CODES[curveHidden.value] : null
    ].filter(Boolean);
    if (summaryBf) summaryBf.textContent = parts.length > 0 ? parts.join(' · ') : '선택 안 함';
  };

  document.getElementById('btn-open-ballflight-modal')?.addEventListener('click', () => {
    const initAiming = aimingHidden?.value || '';
    if (aimingSel) aimingSel.value = initAiming;
    syncAimingDotsUI(initAiming);
    if (contactSel) contactSel.value = contactHidden?.value || '';
    if (dirSel) dirSel.value = dirHidden?.value || '';
    if (curveSel) curveSel.value = curveHidden?.value || '';
    if (bfModal) bfModal.style.display = 'flex';
  });
  document.getElementById('btn-close-ballflight-modal')?.addEventListener('click', () => {
    if (bfModal) bfModal.style.display = 'none';
  });
  bfModal?.addEventListener('click', (e) => {
    if (e.target === bfModal) bfModal.style.display = 'none';
  });
  document.getElementById('btn-reset-ballflight-modal')?.addEventListener('click', () => {
    if (aimingSel) aimingSel.value = '';
    syncAimingDotsUI('');
    if (contactSel) contactSel.value = '';
    if (dirSel) dirSel.value = '';
    if (curveSel) curveSel.value = '';
  });
  document.getElementById('btn-done-ballflight-modal')?.addEventListener('click', () => {
    if (aimingHidden) aimingHidden.value = aimingSel?.value || '';
    if (contactHidden) contactHidden.value = contactSel?.value || '';
    if (dirHidden) dirHidden.value = dirSel?.value || '';
    if (curveHidden) curveHidden.value = curveSel?.value || '';
    syncBfSummary();
    if (bfModal) bfModal.style.display = 'none';
  });

  // --- 모달 3: 낙하 위치 통합 모달 ---
  const spotModal = document.getElementById('shot-spot-modal');
  const spotBaseSel = document.getElementById('shot-spot-base-select');

  const syncSpotHighlight = () => {
    container.querySelectorAll('.btn-zone-tab').forEach((b) => {
      const active = state.shotDraftZone != null && Number(b.dataset.zone) === Number(state.shotDraftZone);
      b.style.borderColor = active ? 'var(--primary)' : 'var(--border)';
      b.style.background = active ? 'var(--primary)' : '#fff';
      b.style.color = active ? '#fff' : 'var(--text-main)';
    });

    container.querySelectorAll('.btn-grid-cell').forEach((b) => {
      const active = state.shotDraftGridPos != null && Number(b.dataset.pos) === Number(state.shotDraftGridPos);
      b.style.borderColor = active ? 'var(--primary)' : 'var(--border)';
      b.style.background = active ? 'var(--primary-soft)' : '#fff';
      b.style.color = active ? 'var(--primary)' : 'var(--text-main)';
    });
  };

  const syncSpotSummary = (codeStr) => {
    const codeNum = codeStr !== '' ? Number(codeStr) : null;
    if (spotPreview) {
      if (codeNum != null) {
        spotPreview.style.color = [40, 50, 55].includes(codeNum) ? TROUBLE_TEXT_COLOR : 'var(--primary)';
        spotPreview.textContent = getResultSpotLabel(codeNum);
      } else {
        spotPreview.style.color = 'var(--text-sub)';
        spotPreview.textContent = '낙하 위치를 선택해 주세요';
      }
    }
    if (btnOpenSpotModal) {
      btnOpenSpotModal.style.borderColor = codeNum != null ? 'var(--primary)' : 'var(--border)';
      btnOpenSpotModal.style.background = codeNum != null ? 'var(--primary-soft)' : '#fff';
    }
  };

  document.getElementById('btn-open-spot-modal')?.addEventListener('click', () => {
    const curSpot = spotInput?.value || '';
    if (curSpot && RESULT_SPOT_BASE[Number(curSpot)]) {
      if (spotBaseSel) spotBaseSel.value = curSpot;
      state.shotDraftZone = null;
      state.shotDraftGridPos = null;
      if (spotModalPreview) {
        spotModalPreview.style.color = [40, 50, 55].includes(Number(curSpot)) ? TROUBLE_TEXT_COLOR : 'var(--primary)';
        spotModalPreview.textContent = `선택됨: ${getResultSpotLabel(curSpot)}`;
      }
    } else if (curSpot) {
      if (spotBaseSel) spotBaseSel.value = '';
      syncSpotDraftStateFromCode(curSpot);
      if (spotModalPreview) {
        spotModalPreview.style.color = 'var(--primary)';
        spotModalPreview.textContent = `선택됨: ${getResultSpotLabel(curSpot)}`;
      }
    } else {
      if (spotBaseSel) spotBaseSel.value = '';
      if (spotModalPreview) {
        spotModalPreview.style.color = 'var(--text-sub)';
        spotModalPreview.textContent = '일반 구역 또는 그린 주변 위치를 선택해 주세요.';
      }
    }
    syncSpotHighlight();
    if (spotModal) spotModal.style.display = 'flex';
  });

  document.getElementById('btn-close-spot-modal')?.addEventListener('click', () => {
    if (spotModal) spotModal.style.display = 'none';
  });
  spotModal?.addEventListener('click', (e) => {
    if (e.target === spotModal) spotModal.style.display = 'none';
  });

  spotBaseSel?.addEventListener('change', () => {
    const val = spotBaseSel.value;
    if (val) {
      state.shotDraftZone = null;
      state.shotDraftGridPos = null;
      state.draftSpot = Number(val);
      if (spotModalPreview) {
        spotModalPreview.style.color = [40, 50, 55].includes(Number(val)) ? TROUBLE_TEXT_COLOR : 'var(--primary)';
        spotModalPreview.textContent = `선택됨: ${getResultSpotLabel(val)}`;
      }
    } else {
      state.draftSpot = null;
      if (spotModalPreview) {
        spotModalPreview.style.color = 'var(--text-sub)';
        spotModalPreview.textContent = '일반 구역 또는 그린 주변 위치를 선택해 주세요.';
      }
    }
    syncSpotHighlight();
  });

  container.querySelectorAll('.btn-zone-tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const zCode = Number(btn.dataset.zone);
      if (spotBaseSel) spotBaseSel.value = '';
      state.shotDraftZone = state.shotDraftZone === zCode ? null : zCode;
      if (state.shotDraftZone != null && state.shotDraftGridPos != null) {
        const combined = state.shotDraftZone + state.shotDraftGridPos;
        state.draftSpot = combined;
        if (spotModalPreview) {
          spotModalPreview.style.color = 'var(--primary)';
          spotModalPreview.textContent = `선택됨: ${getResultSpotLabel(combined)}`;
        }
      } else if (state.shotDraftZone != null) {
        state.draftSpot = null;
        if (spotModalPreview) {
          spotModalPreview.style.color = '#d97706';
          spotModalPreview.textContent = `${RESULT_SPOT_ZONES[state.shotDraftZone]} 선택됨 → 아래 3x3 세부 위치를 눌러주세요`;
        }
      } else {
        state.draftSpot = null;
        if (spotModalPreview) {
          spotModalPreview.style.color = 'var(--text-sub)';
          spotModalPreview.textContent = '일반 구역 또는 그린 주변 위치를 선택해 주세요.';
        }
      }
      syncSpotHighlight();
    });
  });

  container.querySelectorAll('.btn-grid-cell').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pos = Number(btn.dataset.pos);
      if (spotBaseSel) spotBaseSel.value = '';
      state.shotDraftGridPos = state.shotDraftGridPos === pos ? null : pos;
      if (state.shotDraftZone != null && state.shotDraftGridPos != null) {
        const combined = state.shotDraftZone + state.shotDraftGridPos;
        state.draftSpot = combined;
        if (spotModalPreview) {
          spotModalPreview.style.color = 'var(--primary)';
          spotModalPreview.textContent = `선택됨: ${getResultSpotLabel(combined)}`;
        }
      } else if (state.shotDraftGridPos != null) {
        state.draftSpot = null;
        if (spotModalPreview) {
          spotModalPreview.style.color = TROUBLE_TEXT_COLOR;
          spotModalPreview.textContent = `${GRID_3X3_LABELS[state.shotDraftGridPos].split(' ')[0]} 선택됨 → GS 벙커·그린·프린지·GS 러프 중 구역을 선택해 주세요!`;
        }
      } else {
        state.draftSpot = null;
        if (spotModalPreview) {
          spotModalPreview.style.color = 'var(--text-sub)';
          spotModalPreview.textContent = '일반 구역 또는 그린 주변 위치를 선택해 주세요.';
        }
      }
      syncSpotHighlight();
    });
  });

  document.getElementById('btn-reset-spot-modal')?.addEventListener('click', () => {
    if (spotBaseSel) spotBaseSel.value = '';
    state.shotDraftZone = null;
    state.shotDraftGridPos = null;
    state.draftSpot = null;
    if (spotModalPreview) {
      spotModalPreview.style.color = 'var(--text-sub)';
      spotModalPreview.textContent = '일반 구역 또는 그린 주변 위치를 선택해 주세요.';
    }
    syncSpotHighlight();
  });

  document.getElementById('btn-done-spot-modal')?.addEventListener('click', () => {
    const baseVal = spotBaseSel?.value || '';
    if (baseVal) {
      state.draftSpot = Number(baseVal);
      if (spotInput) spotInput.value = baseVal;
      syncSpotSummary(baseVal);
      if (spotModal) spotModal.style.display = 'none';
      return;
    }
    if (state.shotDraftGridPos != null && state.shotDraftZone == null) {
      showToast('GS 벙커·그린·프린지·GS 러프 중 구역을 선택해 주세요.');
      return;
    }
    if (state.shotDraftZone != null && state.shotDraftGridPos == null) {
      showToast('아래 3x3 세부 위치를 선택해 주세요.');
      return;
    }
    if (state.shotDraftZone != null && state.shotDraftGridPos != null) {
      const combined = String(state.shotDraftZone + state.shotDraftGridPos);
      state.draftSpot = Number(combined);
      if (spotInput) spotInput.value = combined;
      syncSpotSummary(combined);
      if (spotModal) spotModal.style.display = 'none';
      return;
    }
    showToast('낙하 위치는 반드시 1개 이상 선택해야 합니다.');
  });

  const addShotForm = document.getElementById('add-shot-form');
  if (addShotForm) {
    let savingShot = false;
    addShotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (savingShot) return;
      const fd = new FormData(e.target);

      const clubVal = fd.get('club');
      if (!clubVal) {
        showToast('사용 클럽은 반드시 선택해야 저장됩니다.');
        document.getElementById('btn-open-club-start-spot-modal')?.click();
        return;
      }

      const spotRaw = fd.get('result_spot');
      if (!spotRaw) {
        showToast('낙하 위치는 반드시 1개 이상 선택해야 저장됩니다.');
        document.getElementById('btn-open-spot-modal')?.click();
        return;
      }

      if (state.shotDraftGridPos != null && state.shotDraftZone == null) {
        showToast('GS 벙커·그린·프린지·GS 러프 중 구역을 선택해 주세요.');
        return;
      }

      savingShot = true;
      try {
        const startSpotVal = fd.get('start_spot');
        const slopeCodeVal = normalizeSlopeCode(fd.get('slope_code') || '1111');
        const aimingVal = fd.get('aiming');
        const contactVal = fd.get('contact');
        const dirVal = fd.get('target_dir');
        const curveVal = fd.get('curve');
        const spotVal = Number(spotRaw);
        const remainVal = fd.get('remain_distance') ? Number(fd.get('remain_distance')) : null;

        const payload = {
          round_id: Number(round.id),
          hole_card_id: currentCard.id,
          hole_no: Number(currentCard.hole_no),
          shot_no: editingShot ? editingShot.shot_no : holeShots.length + 1,
          club: Number(clubVal),
          start_spot: startSpotVal ? Number(startSpotVal) : null,
          slope_code: slopeCodeVal,
          aiming: aimingVal ? Number(aimingVal) : null,
          remain_distance: remainVal,
          distance: remainVal,
          contact: contactVal ? Number(contactVal) : null,
          target_dir: dirVal ? Number(dirVal) : null,
          curve: curveVal ? Number(curveVal) : null,
          miss_shape: curveVal ? Number(curveVal) : null,
          result_spot: spotVal,
          penalty: Number(fd.get('penalty') || 0),
          memo: editingShot?.memo || ''
        };

        if (editingShot) {
          await putRecord('shots', { id: editingShot.id, ...payload });
          resetShotDraft();
          showToast(
            spotVal === 99
              ? `#${payload.shot_no}번 샷 홀인으로 수정되었습니다.`
              : `#${payload.shot_no}번 샷이 수정되었습니다.`
          );
        } else {
          await addRecord('shots', payload);
          resetShotDraft();
          showToast(
            spotVal === 99
              ? `⛳ 홀인! (#${holeShots.length + 1}타)`
              : `#${holeShots.length + 1}번 샷이 저장되었습니다.`
          );
        }

        const updatedShots = await getByIndex('shots', 'hole_card_id', currentCard.id);
        const derived = deriveHoleMetricsFromShots(currentCard.par, updatedShots);
        if (derived) {
          Object.assign(currentCard, derived);
        } else {
          currentCard.my_score = null;
          currentCard.putts = null;
          currentCard.penalty_strokes = 0;
          currentCard.fir = null;
          currentCard.gir = null;
        }
        await putRecord('hole_cards', currentCard);
        await touchRoundUpdatedAt(round);
        await renderCurrentTab();
      } finally {
        savingShot = false;
      }
    });
  }

  container.querySelectorAll('.btn-del-shot').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const delId = Number(btn.dataset.id);
      await deleteRecord('shots', delId);
      if (state.editingShotId === delId) resetShotDraft();

      const remaining = await getByIndex('shots', 'hole_card_id', currentCard.id);
      remaining.sort((a, b) => a.shot_no - b.shot_no);
      for (let i = 0; i < remaining.length; i++) {
        remaining[i].shot_no = i + 1;
        await putRecord('shots', remaining[i]);
      }

      const derived = deriveHoleMetricsFromShots(currentCard.par, remaining);
      if (derived) {
        Object.assign(currentCard, derived);
      } else {
        currentCard.my_score = null;
        currentCard.putts = null;
        currentCard.penalty_strokes = 0;
        currentCard.fir = null;
        currentCard.gir = null;
      }
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);

      showToast('샷 기록이 삭제되었습니다.');
      await renderCurrentTab();
    });
  });

  document.getElementById('btn-sync-shots-to-card')?.addEventListener('click', async () => {
    const derived = deriveHoleMetricsFromShots(currentCard.par, holeShots);
    if (derived) {
      Object.assign(currentCard, derived);
      await putRecord('hole_cards', currentCard);
      await touchRoundUpdatedAt(round);
      showToast('샷 기록 기준으로 타수·FIR·GIR이 갱신되었습니다.');
      await renderCurrentTab();
    }
  });
}

function buildHoleInputRowsHtml(holesData = [], useEmptyDefaults = false) {
  return Array.from({ length: 18 }, (_, i) => {
    const holeNo = i + 1;
    const existingHole = holesData.find((h) => Number(h.hole_no) === holeNo);
    const parVal = Number(existingHole?.par ?? 4);
    const hcpVal = existingHole?.handicap ?? (useEmptyDefaults ? '' : holeNo);
    const distVal = existingHole?.distance ?? (useEmptyDefaults ? '' : 350);

    return `
      <tr>
        <td style="text-align:center; font-weight:700; padding:6px 4px;">${holeNo}H</td>
        <td style="padding:4px;">
          <select name="par_${holeNo}" style="width:100%; min-width:0; padding:6px; border:1px solid var(--border); border-radius:6px; background:#fff;">
            <option value="3" ${parVal === 3 ? 'selected' : ''}>3</option>
            <option value="4" ${parVal === 4 ? 'selected' : ''}>4</option>
            <option value="5" ${parVal === 5 ? 'selected' : ''}>5</option>
          </select>
        </td>
        <td style="padding:4px;">
          <input type="number" name="hcp_${holeNo}" min="1" max="18" value="${hcpVal}" placeholder="${holeNo}" required
            style="width:100%; min-width:0; padding:6px; border:1px solid var(--border); border-radius:6px; text-align:center;" />
        </td>
        <td style="padding:4px;">
          <input type="number" name="dist_${holeNo}" min="50" max="700" value="${distVal}" placeholder="350" required
            style="width:100%; min-width:0; padding:6px; border:1px solid var(--border); border-radius:6px; text-align:center;" />
        </td>
      </tr>
    `;
  }).join('');
}

// 구장/동반자 탭: 내 프로필, 동반자 CRUD, 구장/18홀 마스터 등록·수정·삭제 및 Tombstone 기록
async function renderCoursesAndPlayersTab(container) {
  const [clubs, courses, tees, holes, players, rounds, allHoleCards] = await Promise.all([
    getAll('club_info'),
    getAll('course_info'),
    getAll('tee_info'),
    getAll('hole_info'),
    getAll('player_info'),
    getAll('rounds'),
    getAll('hole_cards')
  ]);

  const me = players.find((p) => Number(p.id) === 1);
  const companions = sortPlayersAlphabetically(players.filter((p) => Number(p.id) !== 1));

  const editingPlayer =
    state.editingPlayerId != null
      ? companions.find((p) => Number(p.id) === Number(state.editingPlayerId)) || null
      : null;

  if (state.editingPlayerId != null && !editingPlayer) {
    state.editingPlayerId = null;
  }

  const editingTee =
    state.editingTeeId != null
      ? tees.find((t) => Number(t.id) === Number(state.editingTeeId)) || null
      : null;

  if (state.editingTeeId != null && !editingTee) {
    state.editingTeeId = null;
  }

  const editingCourse = editingTee
    ? courses.find((c) => Number(c.id) === Number(editingTee.course_id)) || null
    : null;
  const editingClub = editingCourse
    ? clubs.find((cl) => Number(cl.id) === Number(editingCourse.club_id)) || null
    : null;

  const editingTeeHoles = editingTee
    ? holes.filter((h) => Number(h.tee_id) === Number(editingTee.id)).sort((a, b) => a.hole_no - b.hole_no)
    : [];
  const fallbackCourseHoles =
    editingTeeHoles.length === 0 && editingCourse
      ? holes
          .filter((h) => Number(h.course_id) === Number(editingCourse.id))
          .sort((a, b) => a.hole_no - b.hole_no)
      : [];
  const activeEditingHoles = editingTeeHoles.length > 0 ? editingTeeHoles : fallbackCourseHoles;

  const holeInputRows = buildHoleInputRowsHtml([], true);

  const coursesSwitcherHtml = `
    <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px; margin-bottom:12px;">
      <button type="button" id="btn-view-courses" class="btn ${state.coursesView === 'courses' ? 'btn-primary' : 'btn-outline'}" style="min-height:42px;">
        ⛳ 구장 관리
      </button>
      <button type="button" id="btn-view-players" class="btn ${state.coursesView === 'players' ? 'btn-primary' : 'btn-outline'}" style="min-height:42px;">
        🤝 동반자
      </button>
    </div>
  `;

  container.innerHTML = `
    ${coursesSwitcherHtml}
    ${state.coursesView === 'players' ? `
    <div class="card" id="companion-manager-card">
      <h2 class="card-title"><span>👥 동반자 등록 및 목록 (${companions.length}명)</span></h2>
      <form id="add-player-form" style="display:grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap:8px; margin-bottom:12px; min-width:0;">
        <input type="text" name="player_name" id="add-player-name-input" placeholder="동반자 이름 (최대 5자 권장)" required
          style="width:100%; min-width:0; padding:9px 10px; border:1px solid var(--border); border-radius:8px;" />
        <input type="number" step="1" name="handicap" placeholder="0"
          style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
        <select name="default_tee" aria-label="출발 티박스"
          style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
          <option value="" selected>출발티</option>
          ${TEE_ORDER.filter((k) => TEE_CODES[k])
            .map(
              (k) => `<option value="${k}">${escapeHtml(TEE_CODES[k].label)}</option>`
            )
            .join('')}
        </select>
        <select name="gender" aria-label="성별"
          style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
          <option value="" selected>성별</option>
          ${Object.entries(GENDER_CODES)
            .map(([k, v]) => `<option value="${k}">${escapeHtml(v)}</option>`)
            .join('')}
        </select>
        <button type="submit" id="btn-add-player" class="btn btn-primary" disabled
          style="grid-column: span 2; width:100%; min-width:0; min-height:42px; opacity:0.5; cursor:not-allowed;">
          + 동반자 추가
        </button>
      </form>

      ${
        editingPlayer
          ? `
        <form id="edit-player-form" style="display:grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap:8px; padding:10px; background:#fef3c7; border:1px solid #f59e0b; border-radius:10px; margin-bottom:12px; min-width:0;">
          <div style="grid-column: span 2; display:flex; justify-content:space-between; align-items:center; font-size:12px; font-weight:700; color:#92400e;">
            <span>✏️ 동반자 정보 수정 (${escapeHtml(formatPlayerName(editingPlayer))})</span>
            <button type="button" id="btn-cancel-edit-player"
              style="border:1px solid #d97706; background:#fff; color:#92400e; border-radius:6px; padding:2px 8px; font-size:11px; font-weight:700; cursor:pointer;">
              취소
            </button>
          </div>
          <input type="text" name="player_name" value="${escapeHtml(formatPlayerName(editingPlayer))}" placeholder="동반자 이름" required
            style="width:100%; min-width:0; padding:8px 10px; border:1px solid var(--border); border-radius:8px; background:#fff;" />
          <input type="number" step="1" name="handicap" value="${editingPlayer.handicap ?? 0}" placeholder="핸디캡" required
            style="width:100%; min-width:0; padding:8px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;" />
          <select name="default_tee" aria-label="출발 티박스"
            style="width:100%; min-width:0; padding:8px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
            <option value="" ${!editingPlayer.default_tee ? 'selected' : ''}>출발티</option>
            ${TEE_ORDER.filter((k) => TEE_CODES[k])
              .map(
                (k) =>
                  `<option value="${k}" ${Number(editingPlayer.default_tee || 0) === Number(k) ? 'selected' : ''}>${escapeHtml(TEE_CODES[k].label)}</option>`
              )
              .join('')}
          </select>
          <select name="gender" aria-label="성별"
            style="width:100%; min-width:0; padding:8px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
            <option value="" ${!editingPlayer.gender ? 'selected' : ''}>성별</option>
            ${Object.entries(GENDER_CODES)
              .map(
                ([k, v]) =>
                  `<option value="${k}" ${String(editingPlayer.gender || '') === k ? 'selected' : ''}>${escapeHtml(v)}</option>`
              )
              .join('')}
          </select>
          <div style="grid-column: span 2; display:flex; gap:8px; align-items:center; min-width:0;">
            <button type="submit" class="btn btn-primary" style="flex:1; min-width:0; min-height:38px;">
              💾 동반자 수정 저장
            </button>
            <button type="button" id="btn-delete-editing-player" class="btn btn-outline"
              style="min-height:38px; padding:0 12px; font-size:12px; font-weight:700; color:var(--danger); border-color:#fca5a5; background:#fff; flex-shrink:0;">
              삭제
            </button>
          </div>
        </form>
      `
          : ''
      }

      <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:6px;">
        ${
          companions.length === 0
            ? `<span style="font-size:13px; color:var(--text-sub); grid-column:span 2;">등록된 동반자가 없습니다.</span>`
            : companions
                .map((p) => {
                  const genderIcon =
                    p.gender === 'M'
                      ? `<span title="남성" style="color:#2563eb; font-weight:700; font-size:12px; flex-shrink:0;">♂</span>`
                      : p.gender === 'F'
                      ? `<span title="여성" style="color:#dc2626; font-weight:700; font-size:12px; flex-shrink:0;">♀</span>`
                      : '';
                  const teeInfo = p.default_tee && TEE_CODES[p.default_tee] ? TEE_CODES[p.default_tee] : null;
                  const teeBadge = teeInfo
                    ? `<span title="${escapeHtml(teeInfo.label)}" style="display:inline-block; width:14px; height:10px; border-radius:2px; background:${teeInfo.color}; border:1px solid #9ca3af; flex-shrink:0;"></span>`
                    : `<span title="티박스 미설정" style="color:var(--danger); font-weight:800; font-size:12px; line-height:1; flex-shrink:0;">✕</span>`;
                  const isEditing = editingPlayer && Number(editingPlayer.id) === Number(p.id);
                  return `
                <div role="button" tabindex="0" class="companion-card-item" data-id="${p.id}" title="${escapeHtml(formatPlayerName(p))} · 클릭하여 수정/삭제"
                  style="display:flex; align-items:center; justify-content:space-between; gap:4px; background:${
                    isEditing ? '#fef3c7' : 'var(--bg)'
                  }; border:1.5px solid ${
                    isEditing ? '#f59e0b' : 'var(--border)'
                  }; padding:7px 8px; border-radius:8px; font-size:12px; min-width:0; cursor:pointer;">
                  <strong style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap; min-width:0; flex:1; font-size:12.5px;">${escapeHtml(formatPlayerName(p))}</strong>
                  <div style="display:flex; align-items:center; gap:4px; flex-shrink:0;">
                    <span style="color:var(--text-sub); font-size:11px;">${escapeHtml(p.handicap ?? '-')}</span>
                    ${genderIcon}
                    ${teeBadge}
                  </div>
                </div>
              `;
                })
                .join('')
        }
      </div>
    </div>

    ` : `
    ${
      editingTee
        ? `
      <div class="card" id="edit-course-master-card" style="border-color:var(--primary-light);">
        <h2 class="card-title">
          <span>✏️ 등록 구장/코스/티박스 변경</span>
          <button type="button" id="btn-cancel-edit-tee" class="btn btn-outline" style="min-height:34px; padding:4px 10px; font-size:12px;">
            취소/이전화면
          </button>
        </h2>
        <form id="edit-course-master-form" style="display:grid; gap:10px; min-width:0;">
          <div style="min-width:0;">
            <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">골프장 이름</label>
            <input type="text" name="club_name" value="${escapeHtml(editingClub?.name || '')}" required
              style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
          </div>
          <div style="display:grid; grid-template-columns: minmax(0, 1.8fr) minmax(0, 0.9fr) minmax(0, 1fr); gap:6px; align-items:end;">
            <div style="min-width:0;">
              <label style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub);">코스 이름</label>
              <input type="text" name="course_name" value="${escapeHtml(editingCourse?.name || '')}" required
                style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub);">홀 수</label>
              <select name="hole_count" id="edit-course-hole-count" style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                <option value="18" ${Number(editingCourse?.hole_count || 18) !== 9 ? 'selected' : ''}>18홀</option>
                <option value="9" ${Number(editingCourse?.hole_count || 18) === 9 ? 'selected' : ''}>9홀</option>
              </select>
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub); white-space:nowrap;">
                코스파<span id="edit-course-par-mismatch" style="color:var(--danger); font-weight:800; display:none;"></span>
              </label>
              <input type="number" name="manual_par" id="edit-course-manual-par" value="${Number(editingCourse?.par || (Number(editingCourse?.hole_count || 18) === 9 ? 36 : 72))}" min="27" max="90" required
                style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
            </div>
          </div>

          <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:8px;">
            <div style="min-width:0;">
              <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">티박스 색상</label>
              <select name="tee_code" style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px; background:#fff;">
                ${TEE_ORDER.filter((k) => TEE_CODES[k])
                  .map(
                    (k) =>
                      `<option value="${k}" ${Number(editingTee.tee_code) === Number(k) ? 'selected' : ''}>${escapeHtml(TEE_CODES[k].label)}</option>`
                  )
                  .join('')}
              </select>
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">Course Rating</label>
              <input type="number" step="0.1" name="course_rating" value="${editingTee.course_rating ?? 72.0}" required
                style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
            </div>
            <div style="min-width:0;">
              <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">Slope Rating</label>
              <input type="number" name="slope_rating" value="${editingTee.slope_rating ?? 125}" required
                style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
            </div>
          </div>

          <div style="overflow-x:auto; border:1px solid var(--border); border-radius:8px; max-width:100%;">
            <table style="width:100%; border-collapse:collapse; font-size:13px;">
              <thead>
                <tr style="background:var(--bg); border-bottom:1px solid var(--border);">
                  <th style="padding:8px 4px; width:18%;">홀</th>
                  <th style="padding:8px 4px; width:24%;">Par</th>
                  <th style="padding:8px 4px; width:26%;">HCP (1~18)</th>
                  <th style="padding:8px 4px; width:32%;">거리 (m)</th>
                </tr>
              </thead>
              <tbody>
                ${buildHoleInputRowsHtml(activeEditingHoles, false)}
              </tbody>
            </table>
          </div>

          <div style="display:flex; gap:8px; align-items:center; min-width:0;">
            <button type="submit" class="btn btn-primary" style="flex:1; min-width:0;">
              💾 구장 및 18홀 수정 내용 저장
            </button>
            <button type="button" id="btn-delete-editing-tee" class="btn btn-outline"
              style="min-height:44px; padding:0 14px; font-size:13px; font-weight:700; color:var(--danger); border-color:#fca5a5; background:#fff; flex-shrink:0;">
              삭제
            </button>
          </div>
        </form>
      </div>
    `
        : `
    <div class="card">
      <h2 class="card-title"><span>⛳ 새 골프장 & 18홀 마스터 등록</span></h2>
      <form id="add-course-master-form" style="display:grid; gap:10px; min-width:0;">
        <div style="min-width:0;">
          <input type="text" name="club_name" id="add-club-name-input" placeholder="골프장 이름" required
            style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
        </div>
        <div style="display:grid; grid-template-columns: minmax(0, 1.8fr) minmax(0, 0.9fr) minmax(0, 1fr); gap:6px; align-items:end;">
          <div style="min-width:0;">
            <label for="add-course-name-input" style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub);">코스 이름 (미입력 가능)</label>
            <input type="text" name="course_name" id="add-course-name-input" placeholder="Main Course"
              style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
          </div>
          <div style="min-width:0;">
            <label style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub);">홀 수</label>
            <select name="hole_count" id="add-course-hole-count" style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px; background:#fff;">
              <option value="18" selected>18홀</option>
              <option value="9">9홀</option>
            </select>
          </div>
          <div style="min-width:0;">
            <label style="display:block; font-size:11px; font-weight:600; margin-bottom:3px; color:var(--text-sub); white-space:nowrap;">
              코스파<span id="add-course-par-mismatch" style="color:var(--danger); font-weight:800; display:none;"></span>
            </label>
            <input type="number" name="manual_par" id="add-course-manual-par" placeholder="72" min="27" max="90" required
              style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
          </div>
        </div>
        <div id="club-name-check-feedback" style="font-size:12px; padding:6px 10px; border-radius:8px; background:var(--bg); color:var(--text-sub); display:none;"></div>

        <div style="background:var(--bg); padding:10px; border-radius:8px;">
          <div style="font-size:12px; font-weight:700; margin-bottom:6px;">저장할 티박스 선택 (체크된 티박스 저장)</div>
          <div style="display:flex; flex-wrap:wrap; gap:10px;">
            ${TEE_ORDER.filter((k) => TEE_CODES[k])
              .map((k) => {
                const v = TEE_CODES[k];
                const defaultTeeCode = Number(me?.default_tee || 3);
                const checked = Number(k) === defaultTeeCode ? 'checked' : '';
                return `
                <label style="display:inline-flex; align-items:center; gap:5px; font-size:13px; font-weight:600; cursor:pointer;">
                  <input type="checkbox" name="selected_tees" value="${k}" ${checked} style="width:16px; height:16px;" />
                  ${escapeHtml(v.label)}
                </label>
              `;
              })
              .join('')}
          </div>
        </div>

        <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px;">
          <div style="min-width:0;">
            <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">Course Rating</label>
            <input type="number" step="0.1" name="course_rating" placeholder="72.0" required
              style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
          </div>
          <div style="min-width:0;">
            <label style="display:block; font-size:12px; font-weight:600; margin-bottom:4px;">Slope Rating</label>
            <input type="number" name="slope_rating" placeholder="125" required
              style="width:100%; min-width:0; padding:9px 6px; border:1px solid var(--border); border-radius:8px;" />
          </div>
        </div>

        <div style="overflow-x:auto; border:1px solid var(--border); border-radius:8px; max-width:100%;">
          <table style="width:100%; border-collapse:collapse; font-size:13px;">
            <thead>
              <tr style="background:var(--bg); border-bottom:1px solid var(--border);">
                <th style="padding:8px 4px; width:18%;">홀</th>
                <th style="padding:8px 4px; width:24%;">Par</th>
                <th style="padding:8px 4px; width:26%;">HCP (1~18)</th>
                <th style="padding:8px 4px; width:32%;">거리 (m)</th>
              </tr>
            </thead>
            <tbody>
              ${holeInputRows}
            </tbody>
          </table>
        </div>

        <button type="submit" class="btn btn-primary btn-block">
          💾 골프장 및 18홀 정보 저장
        </button>
      </form>
    </div>

    <div class="card">
      <h2 class="card-title"><span>🗂️ 등록된 골프장 목록 (${tees.length}개 티박스)</span></h2>
      ${
        tees.length === 0
          ? `<p style="color:var(--text-sub); margin:0; font-size:14px;">위 양식에서 첫 번째 골프장을 등록해 주세요.</p>`
          : sortTeesAlphabetically(tees, courses, clubs)
              .map((t) => {
                const course = courses.find((c) => Number(c.id) === Number(t.course_id));
                const club = course ? clubs.find((cl) => Number(cl.id) === Number(course.club_id)) : null;
                const isEditingTee = editingTee && Number(editingTee.id) === Number(t.id);
                return `
                  <div role="button" tabindex="0" class="course-tee-card-item" data-id="${t.id}" title="${escapeHtml(club?.name || '')} - ${escapeHtml(course?.name || '')} · 클릭하여 수정/삭제"
                    style="padding:10px; border:1.5px solid ${
                      isEditingTee ? '#f59e0b' : 'var(--border)'
                    }; background:${
                      isEditingTee ? '#fef3c7' : '#fff'
                    }; border-radius:8px; margin-bottom:8px; font-size:14px; min-width:0; cursor:pointer;">
                    <div style="min-width:0;">
                      <div style="font-weight:800; color:var(--primary); font-size:15px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                        ${escapeHtml(club?.name || '')}
                      </div>
                      <div style="color:var(--text-main); font-size:13px; font-weight:600; margin-top:2px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                        ${escapeHtml(course?.name || 'Main Course')} (${Number(course?.hole_count) || 18}H)
                      </div>
                      <div style="color:var(--text-sub); font-size:12px; margin-top:2px;">
                        티: ${TEE_CODES[t.tee_code]?.label || t.tee_code} · Par ${course?.par || 72} · CR ${
                  t.course_rating
                } / SR ${t.slope_rating}
                      </div>
                    </div>
                  </div>
                `;
              })
              .join('')
      }
    </div>
    `
    }

    ${(() => {
      const delLogs = getDeletedCoursesLog();
      if (delLogs.length === 0) return '';
      return `
        <div class="card" style="border-color:#fecaca;">
          <h2 class="card-title" style="color:var(--danger);">
            <span>🗑️ 최근 삭제된 구장 정보 (${delLogs.length}건)</span>
            <span style="font-size:11px; color:var(--text-sub); font-weight:600;">드라이브 동기화 후 자동 삭제됨</span>
          </h2>
          <div style="display:grid; gap:6px; font-size:12px;">
            ${delLogs.slice(0, 10).map((log) => {
              const dt = new Date(log.deleted_at).toLocaleString('ko-KR');
              const tLabel = TEE_CODES[log.tee_code]?.label || `Tee ${log.tee_code ?? '-'}`;
              const usedTxt = log.used_round_count > 0 ? ` · 기존 라운딩 ${log.used_round_count}건` : '';
              return `
                <div style="padding:8px 10px; background:#fef2f2; border:1px solid #fecaca; border-radius:8px; color:#991b1b;">
                  <strong>${escapeHtml(log.club_name)} - ${escapeHtml(log.course_name)} (${escapeHtml(tLabel)})</strong><br/>
                  <span>삭제 시각: ${escapeHtml(dt)}${usedTxt}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    })()}
    `}
  `;

  document.getElementById('btn-view-courses')?.addEventListener('click', async () => {
    state.coursesView = 'courses';
    state.editingPlayerId = null;
    await renderCurrentTab();
  });

  document.getElementById('btn-view-players')?.addEventListener('click', async () => {
    state.coursesView = 'players';
    state.editingTeeId = null;
    await renderCurrentTab();
  });

  const addPlayerNameInputEl = document.getElementById('add-player-name-input');
  const addPlayerBtn = document.getElementById('btn-add-player');
  const syncAddPlayerBtnState = () => {
    if (!addPlayerNameInputEl || !addPlayerBtn) return;
    const empty = !addPlayerNameInputEl.value.trim();
    addPlayerBtn.disabled = empty;
    addPlayerBtn.style.opacity = empty ? '0.5' : '1';
    addPlayerBtn.style.cursor = empty ? 'not-allowed' : 'pointer';
  };
  addPlayerNameInputEl?.addEventListener('input', syncAddPlayerBtnState);

  document.getElementById('add-player-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const fullName = String(fd.get('player_name') || '').trim();
    if (!fullName) return;

    const rawHc = String(fd.get('handicap') ?? '').trim();
    const parsedHc = rawHc === '' ? 0 : Number(rawHc);

    await addRecord('player_info', {
      player_name: fullName,
      handicap: Number.isFinite(parsedHc) ? parsedHc : 0,
      default_tee: fd.get('default_tee') ? Number(fd.get('default_tee')) : null,
      gender: String(fd.get('gender') || '')
    });
    showToast('동반자가 추가되었습니다.');
    await renderCurrentTab();
  });

  const openCompanionEditor = async (playerId) => {
    state.editingPlayerId = Number(playerId);
    await renderCurrentTab();
    document.getElementById('edit-player-form')?.scrollIntoView({
      behavior: 'smooth',
      block: 'center'
    });
  };

  container.querySelectorAll('.companion-card-item').forEach((card) => {
    card.addEventListener('click', () => openCompanionEditor(card.dataset.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openCompanionEditor(card.dataset.id);
      }
    });
  });

  document.getElementById('btn-cancel-edit-player')?.addEventListener('click', async () => {
    state.editingPlayerId = null;
    await renderCurrentTab();
  });

  document.getElementById('edit-player-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!editingPlayer) return;
    const fd = new FormData(e.target);
    const fullName = String(fd.get('player_name') || '').trim();
    if (!fullName) return;

    await putRecord('player_info', {
      ...editingPlayer,
      player_name: fullName,
      handicap: Number(fd.get('handicap')),
      default_tee: fd.get('default_tee') ? Number(fd.get('default_tee')) : null,
      gender: String(fd.get('gender') || '')
    });
    state.editingPlayerId = null;
    showToast('동반자 정보가 수정되었습니다.');
    await renderCurrentTab();
  });

  document.getElementById('btn-delete-editing-player')?.addEventListener('click', async () => {
    if (!editingPlayer) return;
    if (!confirm(`"${formatPlayerName(editingPlayer)}" 동반자를 목록에서 삭제하시겠습니까?`)) return;
    const targetId = Number(editingPlayer.id);
    const targetPlayer = await getById('player_info', targetId);
    if (targetPlayer) {
      const pKey = getMasterKey('player_info', targetPlayer);
      if (pKey) recordMasterTombstone('player_info', pKey, new Date().toISOString());
    }
    await deleteRecord('player_info', targetId);
    state.editingPlayerId = null;
    showToast('동반자가 삭제되었습니다.');
    await renderCurrentTab();
  });

  const clubNameInput = document.getElementById('add-club-name-input');
  const courseNameInput = document.getElementById('add-course-name-input');
  const clubFeedbackEl = document.getElementById('club-name-check-feedback');

  const updateClubNameCheckFeedback = () => {
    if (!clubFeedbackEl || !clubNameInput) return;
    const rawClub = clubNameInput.value.trim();
    const rawCourse = (courseNameInput?.value || '').trim();
    if (!rawClub) {
      clubFeedbackEl.style.display = 'none';
      clubFeedbackEl.innerHTML = '';
      return;
    }

    const matchedClubs = clubs.filter((cl) => isClubNameMatched(cl.name, rawClub));
    const deletedLogs = getDeletedCoursesLog().filter((log) =>
      isClubNameMatched(log.club_name, rawClub)
    );

    const msgs = [];
    if (matchedClubs.length > 0) {
      const names = matchedClubs.map((cl) => escapeHtml(cl.name)).join(', ');
      msgs.push(`⚠️ 유사/동일 등록 구장 있음: <strong>${names}</strong>`);
      if (rawCourse) {
        const matchedTees = tees.filter((t) => {
          const c = courses.find((cr) => Number(cr.id) === Number(t.course_id));
          if (!c) return false;
          const cl = matchedClubs.find((m) => Number(m.id) === Number(c.club_id));
          return Boolean(cl) && normalizeText(c.name) === normalizeText(rawCourse);
        });
        if (matchedTees.length > 0) {
          const teeLabels = matchedTees
            .map((t) => escapeHtml(TEE_CODES[t.tee_code]?.label || `Tee ${t.tee_code}`))
            .join(', ');
          msgs.push(`↳ 동일 코스(${escapeHtml(rawCourse)}) 등록 티: ${teeLabels}`);
        }
      }
    } else {
      msgs.push(`✅ 신규 구장 이름으로 등록 가능합니다.`);
    }

    if (deletedLogs.length > 0) {
      const latest = deletedLogs[0];
      const dt = new Date(latest.deleted_at).toLocaleString('ko-KR');
      const tLabel = TEE_CODES[latest.tee_code]?.label || `Tee ${latest.tee_code ?? '-'}`;
      msgs.push(
        `🗑️ 최근 삭제 이력: ${escapeHtml(latest.club_name)} - ${escapeHtml(latest.course_name)} (${escapeHtml(tLabel)}, ${escapeHtml(dt)})`
      );
    }

    clubFeedbackEl.style.display = 'block';
    clubFeedbackEl.style.background = matchedClubs.length > 0 ? '#fef3c7' : 'var(--primary-soft)';
    clubFeedbackEl.style.color = matchedClubs.length > 0 ? '#92400e' : 'var(--primary)';
    clubFeedbackEl.style.border = matchedClubs.length > 0 ? '1px solid #f59e0b' : '1px solid var(--primary-light)';
    clubFeedbackEl.innerHTML = msgs.join('<br/>');
  };

  clubNameInput?.addEventListener('input', updateClubNameCheckFeedback);
  courseNameInput?.addEventListener('input', updateClubNameCheckFeedback);

  const holeCountSel = document.getElementById('add-course-hole-count');
  const manualParInp = document.getElementById('add-course-manual-par');
  const parMismatchEl = document.getElementById('add-course-par-mismatch');
  const syncCourseParCheck = () => {
    const hc = Number(holeCountSel?.value || 18);
    let sum = 0;
    for (let i = 1; i <= hc; i++) {
      const sel = document.querySelector(`#add-course-master-form select[name="par_${i}"]`);
      sum += Number(sel?.value || 4);
    }
    const man = Number(manualParInp?.value || 0);
    if (parMismatchEl) {
      if (man > 0 && man !== sum) {
        parMismatchEl.style.display = 'inline';
        parMismatchEl.textContent = ` (합계 ${sum})`;
      } else {
        parMismatchEl.style.display = 'none';
        parMismatchEl.textContent = '';
      }
    }
  };
  holeCountSel?.addEventListener('change', () => {
    const hc = Number(holeCountSel.value || 18);
    if (manualParInp) manualParInp.placeholder = hc === 9 ? '36' : '72';
    document.querySelectorAll('#add-course-master-form tbody tr').forEach((tr, idx) => {
      tr.style.display = idx < hc ? '' : 'none';
    });
    syncCourseParCheck();
  });
  manualParInp?.addEventListener('input', syncCourseParCheck);
  document.querySelectorAll('#add-course-master-form select[name^="par_"]').forEach((s) => {
    s.addEventListener('change', syncCourseParCheck);
  });
  syncCourseParCheck();

  const addCourseForm = document.getElementById('add-course-master-form');
  if (addCourseForm) {
    let savingCourse = false;
    addCourseForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (savingCourse) return;
      const fd = new FormData(e.target);

      const clubName = String(fd.get('club_name') || '').trim();
      const courseName = String(fd.get('course_name') || '').trim();
      const selectedTees = fd.getAll('selected_tees').map((v) => Number(v));

      if (selectedTees.length === 0) {
        showToast('저장할 티박스를 최소 1개 이상 선택해 주세요.');
        return;
      }

      const duplicateTeeCodes = selectedTees.filter((teeCode) =>
        Boolean(
          findDuplicateCourseTee({
            clubName,
            courseName,
            teeCode,
            clubs,
            courses,
            tees
          })
        )
      );

      if (duplicateTeeCodes.length > 0) {
        const dupNames = duplicateTeeCodes
          .map((code) => TEE_CODES[code]?.label || `Tee ${code}`)
          .join(', ');
        const ok = confirm(
          `⚠️ 중복 등록 경고!\n이미 비슷한 구장("${clubName}")에 같은 코스("${courseName}")의 티박스(${dupNames})가 등록되어 있습니다.\n\n그래도 저장하시겠습니까?`
        );
        if (!ok) {
          showToast('⚠️ 중복 구장·코스·티박스가 있어 등록을 취소했습니다.', 3000);
          return;
        }
      }

      savingCourse = true;
      try {
        const holeCount = Number(fd.get('hole_count') || 18) === 9 ? 9 : 18;
        const courseNameFinal = courseName.trim() || 'Main Course';
        let totalPar = 0;
        const holesPayload = [];
        for (let i = 1; i <= holeCount; i++) {
          const parVal = Number(fd.get(`par_${i}`));
          totalPar += parVal;
          holesPayload.push({
            hole_no: i,
            par: parVal,
            handicap: Number(fd.get(`hcp_${i}`)),
            distance: Number(fd.get(`dist_${i}`))
          });
        }
        const manualPar = Number(fd.get('manual_par') || totalPar);

        const clubId = await addRecord('club_info', {
          name: clubName,
          address: '',
          tel: '',
          email: ''
        });

        const courseId = await addRecord('course_info', {
          club_id: clubId,
          name: courseNameFinal,
          hole_count: holeCount,
          par: manualPar
        });

        for (const teeCode of selectedTees) {
          const teeId = await addRecord('tee_info', {
            course_id: courseId,
            tee_code: teeCode,
            course_rating: Number(fd.get('course_rating')),
            slope_rating: Number(fd.get('slope_rating'))
          });

          for (const h of holesPayload) {
            await addRecord('hole_info', {
              tee_id: teeId,
              course_id: courseId,
              ...h
            });
          }
        }

        showToast(`${clubName} (${selectedTees.length}개 티박스 · Par ${totalPar}) 등록 완료!`);
        await renderCurrentTab();
      } finally {
        savingCourse = false;
      }
    });
  }

  const openTeeEditor = async (teeId) => {
    state.editingTeeId = Number(teeId);
    await renderCurrentTab();
    document.getElementById('edit-course-master-card')?.scrollIntoView({
      behavior: 'smooth',
      block: 'start'
    });
  };

  container.querySelectorAll('.course-tee-card-item').forEach((card) => {
    card.addEventListener('click', () => openTeeEditor(card.dataset.id));
    card.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        openTeeEditor(card.dataset.id);
      }
    });
  });

  document.getElementById('btn-cancel-edit-tee')?.addEventListener('click', async () => {
    state.editingTeeId = null;
    await renderCurrentTab();
  });

  const editHoleCountSel = document.getElementById('edit-course-hole-count');
  const editManualParInp = document.getElementById('edit-course-manual-par');
  const editParMismatchEl = document.getElementById('edit-course-par-mismatch');
  const syncEditCourseParCheck = () => {
    const hc = Number(editHoleCountSel?.value || 18);
    let sum = 0;
    for (let i = 1; i <= hc; i++) {
      const sel = document.querySelector(`#edit-course-master-form select[name="par_${i}"]`);
      sum += Number(sel?.value || 4);
    }
    const man = Number(editManualParInp?.value || 0);
    if (editParMismatchEl) {
      if (man > 0 && man !== sum) {
        editParMismatchEl.style.display = 'inline';
        editParMismatchEl.textContent = ` (합계 ${sum})`;
      } else {
        editParMismatchEl.style.display = 'none';
        editParMismatchEl.textContent = '';
      }
    }
  };
  const syncEditCourseRowsVisibility = () => {
    const hc = Number(editHoleCountSel?.value || 18);
    document.querySelectorAll('#edit-course-master-form tbody tr').forEach((tr, idx) => {
      tr.style.display = idx < hc ? '' : 'none';
    });
  };
  if (editHoleCountSel) {
    editHoleCountSel.addEventListener('change', () => {
      const hc = Number(editHoleCountSel.value || 18);
      if (editManualParInp) editManualParInp.value = hc === 9 ? '36' : '72';
      syncEditCourseRowsVisibility();
      syncEditCourseParCheck();
    });
    editManualParInp?.addEventListener('input', syncEditCourseParCheck);
    document.querySelectorAll('#edit-course-master-form select[name^="par_"]').forEach((s) => {
      s.addEventListener('change', syncEditCourseParCheck);
    });
    syncEditCourseRowsVisibility();
    syncEditCourseParCheck();
  }

  const editCourseForm = document.getElementById('edit-course-master-form');
  if (editCourseForm && editingTee) {
    let updatingCourse = false;
    editCourseForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (updatingCourse) return;

      const fd = new FormData(e.target);
      const clubName = String(fd.get('club_name') || '').trim();
      const courseName = String(fd.get('course_name') || '').trim();
      const teeCode = Number(fd.get('tee_code'));

      const dup = findDuplicateCourseTee({
        clubName,
        courseName,
        teeCode,
        clubs,
        courses,
        tees,
        excludeTeeId: editingTee.id
      });

      if (dup) {
        const teeLabel = TEE_CODES[teeCode]?.label || `Tee ${teeCode}`;
        const ok = confirm(
          `⚠️ 중복 등록 경고!\n이미 비슷한 구장("${dup.club.name}")에 같은 코스("${dup.course.name}"), 같은 티("${teeLabel}")가 등록되어 있습니다.\n\n그래도 변경 내용을 저장하시겠습니까?`
        );
        if (!ok) {
          showToast('⚠️ 중복 구장·코스·티박스가 있어 변경을 취소했습니다.', 3000);
          return;
        }
      }

      updatingCourse = true;
      try {
        const holeCount = Number(fd.get('hole_count') || 18) === 9 ? 9 : 18;
        let totalPar = 0;
        const holesPayload = [];
        for (let i = 1; i <= holeCount; i++) {
          const parVal = Number(fd.get(`par_${i}`));
          totalPar += parVal;
          holesPayload.push({
            hole_no: i,
            par: parVal,
            handicap: Number(fd.get(`hcp_${i}`)),
            distance: Number(fd.get(`dist_${i}`))
          });
        }
        const manualPar = Number(fd.get('manual_par') || totalPar);

        const nowEditIso = new Date().toISOString();
        const oldClubKey = editingClub ? getMasterKey('club_info', editingClub) : null;
        const oldCourseKey = editingCourse ? getMasterKey('course_info', editingCourse) : null;
        const oldTeeKey = getMasterKey('tee_info', editingTee);

        let targetClubId = editingClub ? editingClub.id : null;
        if (editingClub) {
          const isClubNameChanged = normalizeText(editingClub.name) !== normalizeText(clubName);
          const otherCoursesInClub = courses.filter(
            (c) => Number(c.club_id) === Number(editingClub.id) && (!editingCourse || Number(c.id) !== Number(editingCourse.id))
          );
          const otherTeesInEditingCourse = editingCourse
            ? tees.filter((t) => Number(t.course_id) === Number(editingCourse.id) && Number(t.id) !== Number(editingTee.id))
            : [];
          const isClubShared = otherCoursesInClub.length > 0 || otherTeesInEditingCourse.length > 0;

          if (isClubNameChanged) {
            const matchedExistingClub = clubs.find(
              (cl) => Number(cl.id) !== Number(editingClub.id) && normalizeText(cl.name) === normalizeText(clubName)
            );
            if (isClubShared) {
              if (matchedExistingClub) {
                targetClubId = matchedExistingClub.id;
              } else {
                targetClubId = await addRecord('club_info', {
                  name: clubName,
                  address: editingClub.address || '',
                  tel: editingClub.tel || '',
                  email: editingClub.email || ''
                });
              }
            } else {
              const updatedClub = { ...editingClub, name: clubName };
              const newClubKey = getMasterKey('club_info', updatedClub);
              if (oldClubKey && newClubKey && oldClubKey !== newClubKey) {
                recordMasterTombstone('club_info', oldClubKey, nowEditIso);
              }
              await putRecord('club_info', updatedClub);
            }
          }
        }

        let targetCourseId = editingCourse ? editingCourse.id : editingTee.course_id;
        if (editingCourse) {
          const otherTeesInCourse = tees.filter(
            (t) => Number(t.course_id) === Number(editingCourse.id) && Number(t.id) !== Number(editingTee.id)
          );
          const isCourseChanged =
            Number(targetClubId) !== Number(editingCourse.club_id) ||
            normalizeText(editingCourse.name) !== normalizeText(courseName) ||
            Number(editingCourse.hole_count || 18) !== holeCount ||
            Number(editingCourse.par || 0) !== manualPar;

          if (otherTeesInCourse.length > 0 && isCourseChanged) {
            const matchedExistingCourse = courses.find(
              (c) =>
                Number(c.id) !== Number(editingCourse.id) &&
                Number(c.club_id) === Number(targetClubId) &&
                normalizeText(c.name) === normalizeText(courseName) &&
                Number(c.hole_count || 18) === holeCount
            );
            if (matchedExistingCourse) {
              targetCourseId = matchedExistingCourse.id;
              await putRecord('course_info', {
                ...matchedExistingCourse,
                par: manualPar
              });
            } else {
              targetCourseId = await addRecord('course_info', {
                club_id: targetClubId,
                name: courseName,
                hole_count: holeCount,
                par: manualPar
              });
            }
          } else {
            const updatedCourse = {
              ...editingCourse,
              club_id: targetClubId,
              name: courseName,
              hole_count: holeCount,
              par: manualPar
            };
            const newCourseKey = getMasterKey('course_info', updatedCourse);
            if (oldCourseKey && newCourseKey && oldCourseKey !== newCourseKey) {
              recordMasterTombstone('course_info', oldCourseKey, nowEditIso);
            }
            await putRecord('course_info', updatedCourse);
          }
        }

        const updatedTee = {
          ...editingTee,
          course_id: targetCourseId,
          tee_code: teeCode,
          course_rating: Number(fd.get('course_rating')),
          slope_rating: Number(fd.get('slope_rating'))
        };
        const newTeeKey = getMasterKey('tee_info', updatedTee);
        if (oldTeeKey && newTeeKey && oldTeeKey !== newTeeKey) {
          recordMasterTombstone('tee_info', oldTeeKey, nowEditIso);
        }
        await putRecord('tee_info', updatedTee);

        const targetHoles = holes.filter((h) => Number(h.tee_id) === Number(editingTee.id));
        for (const h of targetHoles) {
          await deleteRecord('hole_info', h.id);
        }

        for (const h of holesPayload) {
          await addRecord('hole_info', {
            tee_id: editingTee.id,
            course_id: targetCourseId,
            ...h
          });
        }

        const nextCr = Number(fd.get('course_rating'));
        const nextSr = Number(fd.get('slope_rating'));
        const activeRounds = rounds.filter(
          (r) =>
            Number(r.status) === 1 &&
            (Number(r.tee_id) === Number(editingTee.id) ||
              (targetCourseId != null && Number(r.course_id) === Number(targetCourseId) && Number(r.tee_id) === Number(editingTee.id)))
        );

        if (activeRounds.length > 0) {
          const applyToActive = confirm(
            `진행 중인 라운드 ${activeRounds.length}건이 있습니다.\n변경된 구장 정보(CR ${nextCr} / SR ${nextSr}, 홀 정보)를 진행 중 라운드에도 반영하시겠습니까?\n(수동 수정한 홀은 보호되며, 기존 샷 기록은 유지됩니다.)`
          );
          if (applyToActive) {
            const holeMap = new Map(holesPayload.map((h) => [Number(h.hole_no), h]));
            const allCards = await getAll('hole_cards');
            for (const r of activeRounds) {
              r.course_rating = nextCr;
              r.slope_rating = nextSr;
              r.course_id = targetCourseId;
              await touchRoundUpdatedAt(r);

              const rCards = allCards.filter((hc) => Number(hc.round_id) === Number(r.id));
              for (const hc of rCards) {
                if (hc.is_custom_override || hc.manual_edited) continue;
                const mh = holeMap.get(Number(hc.hole_no));
                if (!mh) continue;
                hc.par = Number(mh.par);
                hc.handicap = Number(mh.handicap);
                hc.distance = Number(mh.distance);
                await putRecord('hole_cards', hc);
              }
            }
          }
        }

        state.editingTeeId = null;
        showToast(`${clubName} - ${courseName} 정보가 수정되었습니다.`);
        await renderCurrentTab();
      } finally {
        updatingCourse = false;
      }
    });
  }

  document.getElementById('btn-delete-editing-tee')?.addEventListener('click', async () => {
    if (!editingTee) return;
    const teeId = Number(editingTee.id);
      const targetTee = tees.find((t) => Number(t.id) === teeId);
      if (!targetTee) return;

      const targetCourse = courses.find((c) => Number(c.id) === Number(targetTee.course_id));
      const targetClub = targetCourse
        ? clubs.find((cl) => Number(cl.id) === Number(targetCourse.club_id))
        : null;

      const usedRoundCount = rounds.filter((r) => Number(r.tee_id) === teeId).length;
      const warnExtra =
        usedRoundCount > 0
          ? `\n※ 이 티박스로 기록된 라운딩 ${usedRoundCount}건이 있습니다.`
          : '';

      const ok = confirm(
        `"${targetClub?.name || '구장'} - ${targetCourse?.name || '코스'} (${
          TEE_CODES[targetTee.tee_code]?.label || targetTee.tee_code
        })" 등록 정보를 삭제하시겠습니까?${warnExtra}`
      );
      if (!ok) return;

      const targetHoles = holes.filter((h) => Number(h.tee_id) === teeId);
      for (const h of targetHoles) {
        await deleteRecord('hole_info', h.id);
      }
      const nowDelIso = new Date().toISOString();
      const teeKey = getMasterKey('tee_info', targetTee);
      if (teeKey) recordMasterTombstone('tee_info', teeKey, nowDelIso);
      await deleteRecord('tee_info', teeId);

      const remainingTeesInCourse = tees.filter(
        (t) => Number(t.id) !== teeId && Number(t.course_id) === Number(targetTee.course_id)
      );
      if (targetCourse && remainingTeesInCourse.length === 0) {
        const courseHoles = holes.filter((h) => Number(h.course_id) === Number(targetCourse.id));
        for (const ch of courseHoles) {
          await deleteRecord('hole_info', ch.id);
        }
        const courseKey = getMasterKey('course_info', targetCourse);
        if (courseKey) recordMasterTombstone('course_info', courseKey, nowDelIso);
        await deleteRecord('course_info', targetCourse.id);

        const remainingCoursesInClub = courses.filter(
          (c) => Number(c.id) !== Number(targetCourse.id) && Number(c.club_id) === Number(targetCourse.club_id)
        );
        if (targetClub && remainingCoursesInClub.length === 0) {
          const clubKey = getMasterKey('club_info', targetClub);
          if (clubKey) recordMasterTombstone('club_info', clubKey, nowDelIso);
          await deleteRecord('club_info', targetClub.id);
        }
      }

      if (state.editingTeeId === teeId) {
        state.editingTeeId = null;
      }

      recordDeletedCourseInfo({
        clubName: targetClub?.name || '구장',
        courseName: targetCourse?.name || '코스',
        teeCode: targetTee.tee_code,
        teeId,
        courseId: targetCourse?.id ?? null,
        clubId: targetClub?.id ?? null,
        usedRoundCount
      });

      showToast('등록된 골프장 정보가 삭제되고 삭제 이력이 기록되었습니다.');
      await renderCurrentTab();
  });
}

// 통계/골프백 탭: WHS 인덱스, 18홀 환산 평균, 스코어 분포, 트러블 컨택, 골프백 구성 관리
async function renderStatsTab(container) {
  const [rawRounds, rawCards, rawShots, myBag, players, tees] = await Promise.all([
    getAll('rounds'),
    getAll('hole_cards'),
    getAll('shots'),
    getAll('my_bag'),
    getAll('player_info'),
    getAll('tee_info')
  ]);

  const me = players.find((p) => Number(p.id) === 1) || null;
  const rounds = rawRounds.filter((r) => isRoundIncludedInStats(r, me));
  const includedRoundIds = new Set(rounds.map((r) => Number(r.id)));
  const allCards = rawCards.filter((hc) => includedRoundIds.has(Number(hc.round_id)));
  const includedCardIds = new Set(allCards.map((hc) => Number(hc.id)));
  const allShots = rawShots.filter((s) => includedCardIds.has(Number(s.hole_card_id)));

  const sortedRecentRounds = [...rounds]
    .sort((a, b) => {
      const dateCmp = String(b.round_date || '').localeCompare(String(a.round_date || ''));
      if (dateCmp !== 0) return dateCmp;
      return Number(b.id) - Number(a.id);
    })
    .slice(0, 10);

  const recentRoundIds = new Set(sortedRecentRounds.map((r) => Number(r.id)));
  const recentCardIds = new Set(
    allCards.filter((hc) => recentRoundIds.has(Number(hc.round_id))).map((hc) => Number(hc.id))
  );
  const recent10Shots = allShots.filter((s) => recentCardIds.has(Number(s.hole_card_id)));

  const recent5Rounds = sortedRecentRounds.slice(0, 5);
  const recent5RoundIds = new Set(recent5Rounds.map((r) => Number(r.id)));
  const recent5CardIds = new Set(
    allCards.filter((hc) => recent5RoundIds.has(Number(hc.round_id))).map((hc) => Number(hc.id))
  );
  const recent5Shots = allShots.filter((s) => recent5CardIds.has(Number(s.hole_card_id)));

  const overall = calculateRoundStats(allCards);
  const girP1Hits = allCards.filter((hc) => Number(hc.gir) === 2).length;
  const girP1Opportunities = Math.max(0, overall.gir.opportunities - overall.gir.hits);
  const girP1Rate =
    girP1Opportunities > 0
      ? ((girP1Hits / girP1Opportunities) * 100).toFixed(2)
      : '-';
  const shotStats = analyzeShotTendencies(allShots, recent10Shots, recent5Shots);

  const avg18Score =
    overall.playedHoles > 0
      ? Math.floor((overall.totalScore / overall.playedHoles) * 18)
      : null;

  const sortedAllStatsRounds = [...rounds].sort(compareRoundsDesc);
  const teeMap = new Map(tees.map((t) => [Number(t.id), t]));
  const cardsByRound = new Map();
  for (const hc of allCards) {
    const rid = Number(hc.round_id);
    if (!cardsByRound.has(rid)) cardsByRound.set(rid, []);
    cardsByRound.get(rid).push(hc);
  }

  const whsDifferentials = [];
  for (const r of sortedAllStatsRounds) {
    const rCards = cardsByRound.get(Number(r.id)) || [];
    const rStats = calculateRoundStats(rCards);
    if (rStats.playedHoles === 18 && rStats.totalScore > 0) {
      const rTee = teeMap.get(Number(r.tee_id));
      const diff = calcDifferential(rStats.totalScore, rTee);
      if (diff !== null) {
        whsDifferentials.push(diff);
      }
    }
  }
  const whsResult = calculateWHSHandicapIndex(whsDifferentials);


  // 트러블 컨택 코드 (뒷땅·탑핑·스카이·생크·약뒷땅·약탑핑·덜맞음)
  const TROUBLE_CONTACT_LABELS = ['뒷땅', '탑핑', '스카이', '생크', '약뒷땅', '약탑핑', '덜맞음'];
  const getTroubleContactType = (s) => {
    const label = s?.contact != null ? CONTACT_CODES[s.contact] : '';
    if (!label) return null;
    if (label.includes('뒷땅')) return 'fat';
    if (label.includes('탑핑')) return 'top';
    if (TROUBLE_CONTACT_LABELS.some((k) => label.includes(k))) return 'other';
    return null;
  };

  // 라이(경사)별 컨택 품질 집계: 강도 약함(2) 제외 -> 중간(3), 강함(4)만 포함
  const calcSlopeTroubleStats = (shotsArr) => {
    const buckets = {
      d1_2: { key: 'd1_2', label: SLOPE_DIR_BALL_FEET[2] || '발낮음', total: 0, trouble: 0, fat: 0, top: 0, other: 0 },
      d1_3: { key: 'd1_3', label: SLOPE_DIR_BALL_FEET[3] || '발높음', total: 0, trouble: 0, fat: 0, top: 0, other: 0 },
      d2_2: { key: 'd2_2', label: SLOPE_DIR_LEFT_RIGHT[2] || '좌높음', total: 0, trouble: 0, fat: 0, top: 0, other: 0 },
      d2_3: { key: 'd2_3', label: SLOPE_DIR_LEFT_RIGHT[3] || '우높음', total: 0, trouble: 0, fat: 0, top: 0, other: 0 }
    };

    for (const s of shotsArr || []) {
      const { d1, s1, d2, s2 } = parseSlopeCode(s.slope_code);
      const tType = getTroubleContactType(s);

      if ((d1 === 2 || d1 === 3) && (s1 === 3 || s1 === 4)) {
        const b = buckets[`d1_${d1}`];
        if (b) {
          b.total += 1;
          if (tType) {
            b.trouble += 1;
            b[tType] += 1;
          }
        }
      }
      if ((d2 === 2 || d2 === 3) && (s2 === 3 || s2 === 4)) {
        const b = buckets[`d2_${d2}`];
        if (b) {
          b.total += 1;
          if (tType) {
            b.trouble += 1;
            b[tType] += 1;
          }
        }
      }
    }
    return buckets;
  };

  const slopeAll = calcSlopeTroubleStats(allShots);
  const slopeRecent10 = calcSlopeTroubleStats(recent10Shots);
  const slopeRecent5 = calcSlopeTroubleStats(recent5Shots);
  const slopeOrder = ['d1_2', 'd1_3', 'd2_2', 'd2_3'];
  const fmtSlopePct = (b) => (b && b.total > 0 ? `${((b.trouble / b.total) * 100).toFixed(1)}%` : '-');
  const fmtSubPct = (count, total) => (total > 0 ? `${((count / total) * 100).toFixed(1)}%` : '-');

  const distItems = [
    { label: '이글 이상', count: overall.distribution.eagleOrBetter, color: '#eab308' },
    { label: '버디', count: overall.distribution.birdie, color: '#dc2626' },
    { label: '파 (Par)', count: overall.distribution.par, color: '#16a34a' },
    { label: '보기', count: overall.distribution.bogey, color: '#2563eb' },
    { label: '더블보기', count: overall.distribution.doubleBogey, color: '#6b7280' },
    { label: '트리플 이상', count: overall.distribution.tripleOrWorse, color: '#1f2937' }
  ];

  const renderFreqList = (items, emptyMsg) => {
    if (!items || items.length === 0) {
      return `<p style="font-size:13px; color:var(--text-sub); margin:0;">${emptyMsg}</p>`;
    }
    const total = items.reduce((acc, cur) => acc + cur.count, 0);
    return `
      <div style="display:grid; gap:6px;">
        ${items
          .map((it) => {
            const pct = total > 0 ? Math.round((it.count / total) * 1000) / 10 : 0;
            return `
              <div style="display:flex; justify-content:space-between; align-items:center; padding:7px 10px; background:var(--bg); border-radius:8px; font-size:13px;">
                <span style="font-weight:600;">${escapeHtml(it.label)}</span>
                <span style="font-weight:700; color:var(--primary);">${it.count}회 (${pct}%)</span>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
  };

  container.innerHTML = `
      <div class="card">
        <h2 class="card-title"><span>📊 통산 핵심 지표 (${rounds.length} 라운딩 · ${overall.playedHoles}홀${
          rawRounds.length > rounds.length
            ? ` <span style="font-size:11px; color:#991b1b; background:#fee2e2; padding:2px 6px; border-radius:999px;">제외 ${rawRounds.length - rounds.length}건</span>`
            : ''
        })</span></h2>
        <div style="background:var(--primary-soft); border:1px solid var(--primary-light); padding:12px; border-radius:10px; text-align:center; margin-bottom:10px;">
          <div style="font-size:12px; font-weight:700; color:var(--primary);">공식 WHS 핸디캡 인덱스</div>
          <strong style="font-size:24px; color:var(--primary);">${whsResult.index !== null ? whsResult.index.toFixed(1) : '-'}</strong>
          <div style="font-size:11px; color:var(--text-sub); margin-top:2px;">
            ${
              whsResult.totalCount < 3
                ? `최소 3라운드 필요 (현재 유효 18홀 ${whsResult.totalCount}R)`
                : `최근 ${whsResult.totalCount}R 중 상위 ${whsResult.usedCount}개 반영${whsResult.adjustment !== 0 ? ` (조정 ${whsResult.adjustment > 0 ? '+' : ''}${whsResult.adjustment.toFixed(1)})` : ''}`
            }
          </div>
        </div>
        <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:10px; text-align:center;">
          <div style="background:var(--bg); padding:12px; border-radius:10px;">
            <div style="font-size:12px; color:var(--text-sub);">18홀 환산 평균 타수</div>
            <strong style="font-size:21px; color:var(--primary);">${avg18Score ?? '-'} 타</strong>
          </div>
          <div style="background:var(--bg); padding:12px; border-radius:10px;">
            <div style="font-size:12px; color:var(--text-sub);">홀당 평균 퍼팅</div>
            <strong style="font-size:21px;">${overall.avgPuttsPerHole ?? '-'} 개</strong>
          </div>
          <div style="background:var(--bg); padding:12px; border-radius:10px;">
            <div style="font-size:12px; color:var(--text-sub);">페어웨이 안착률 (FIR)</div>
            <strong style="font-size:20px;">${overall.fir.rate ?? '-'}%</strong>
            <div style="font-size:11px; color:var(--text-sub);">(${overall.fir.hits}/${overall.fir.opportunities})</div>
          </div>
          <div style="background:var(--bg); padding:12px; border-radius:10px;">
            <div style="font-size:12px; color:var(--text-sub);">그린 적중률 (GIR)</div>
            <div style="display:flex; flex-direction:column; align-items:center; gap:2px; margin-top:2px;">
              <div style="font-size:18px; font-weight:800; line-height:1.2; white-space:nowrap;">${overall.gir.rate ?? '-'}% <span style="font-size:13px; font-weight:600; color:var(--text-sub);">(${overall.gir.hits}/${overall.gir.opportunities})</span></div>
              <div style="font-size:12px; font-weight:400; color:var(--text-sub); line-height:1.2; white-space:nowrap;">(P-1 ${girP1Rate}% ${girP1Hits}/${girP1Opportunities})</div>
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title">
          <span>💥 컨택 품질 분포</span>
          <span style="font-size:11px; color:var(--text-sub); font-weight:600;">전체 ${shotStats.totalShotsRecorded}샷 · 최근 ${sortedRecentRounds.length}R · 최근 ${recent5Rounds.length}R</span>
        </h2>
        <div style="display:grid; gap:6px;">
          ${shotStats.keyContactMetrics
            .map(
              (m) => `
            <div style="display:flex; flex-direction:column; gap:4px; padding:10px; background:var(--bg); border-radius:8px; font-size:13px;">
              <div style="display:flex; justify-content:space-between; align-items:center;">
                <span style="font-weight:800; color:${TROUBLE_TEXT_COLOR};">${escapeHtml(m.label)}</span>
                <span style="font-size:11px; color:var(--text-sub);">뒷땅·탑핑·스카이·생크·약뒷땅·약탑핑·덜맞음 통합</span>
              </div>
              <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:6px; text-align:center; margin-top:2px;">
                <div style="background:#fff; padding:6px; border-radius:6px; border:1px solid var(--border);">
                  <div style="font-size:11px; color:var(--text-sub);">전체</div>
                  <strong style="color:var(--primary);">${m.allPct}%</strong>
                  <div style="font-size:10px; color:var(--text-sub);">(${m.allCount}샷)</div>
                </div>
                <div style="background:#fff; padding:6px; border-radius:6px; border:1px solid var(--border);">
                  <div style="font-size:11px; color:var(--text-sub);">최근 10R</div>
                  <strong style="color:var(--primary);">${m.recent10Pct}%</strong>
                  <div style="font-size:10px; color:var(--text-sub);">(${m.recent10Count}샷)</div>
                </div>
                <div style="background:#fff; padding:6px; border-radius:6px; border:1px solid var(--border);">
                  <div style="font-size:11px; color:var(--text-sub);">최근 5R</div>
                  <strong style="color:var(--primary);">${m.recent5Pct}%</strong>
                  <div style="font-size:10px; color:var(--text-sub);">(${m.recent5Count}샷)</div>
                </div>
              </div>
            </div>
          `
            )
            .join('')}

          <div style="display:flex; flex-direction:column; gap:6px; padding:10px; background:var(--bg); border-radius:8px; font-size:13px; margin-top:4px;">
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
              <span style="font-weight:800; color:var(--text-main);">⛰️ 라이별 컨택 (트러블 샷)</span>
              <span style="font-size:11px; color:var(--text-sub);">약함 제외</span>
            </div>
            <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:6px; text-align:center; margin-top:2px;">
              ${slopeOrder
                .map((key) => {
                  const a = slopeAll[key];
                  return `
                  <div style="background:#fff; padding:8px 6px; border-radius:6px; border:1px solid var(--border); display:flex; flex-direction:column; gap:5px; min-width:0;">
                    <div>
                      <div style="font-size:12px; font-weight:700; color:var(--text-main);">${escapeHtml(a.label)}</div>
                      <div style="margin-top:2px; white-space:nowrap;">
                        <strong style="font-size:13px; color:${a.trouble > 0 ? TROUBLE_TEXT_COLOR : 'var(--primary)'};">${fmtSlopePct(a)}</strong>
                        <span style="font-size:11px; color:var(--text-sub);">(${a.trouble}/${a.total})</span>
                      </div>
                    </div>
                    <div style="display:grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap:2px; border-top:1px solid var(--border); padding-top:4px; font-size:10px; line-height:1.3;">
                      <div style="min-width:0;">
                        <div style="color:var(--text-sub); white-space:nowrap;">뒷땅</div>
                        <strong style="color:${a.fat > 0 ? TROUBLE_TEXT_COLOR : 'var(--text-main)'};">${fmtSubPct(a.fat, a.total)}</strong>
                      </div>
                      <div style="min-width:0; border-left:1px solid var(--border); border-right:1px solid var(--border);">
                        <div style="color:var(--text-sub); white-space:nowrap;">탑핑</div>
                        <strong style="color:${a.top > 0 ? TROUBLE_TEXT_COLOR : 'var(--text-main)'};">${fmtSubPct(a.top, a.total)}</strong>
                      </div>
                      <div style="min-width:0;">
                        <div style="color:var(--text-sub); white-space:nowrap;">그외</div>
                        <strong style="color:${a.other > 0 ? TROUBLE_TEXT_COLOR : 'var(--text-main)'};">${fmtSubPct(a.other, a.total)}</strong>
                      </div>
                    </div>
                  </div>
                `;
                })
                .join('')}
            </div>
          </div>
        </div>
      </div>

      <div class="card">
        <h2 class="card-title"><span>🎯 홀별 스코어 분포</span></h2>
        ${
          overall.playedHoles === 0
            ? `<p style="font-size:13px; color:var(--text-sub); margin:0;">아직 기록된 홀 스코어가 없습니다.</p>`
            : `
          <div style="display:grid; gap:8px;">
            ${distItems
              .map((item) => {
                const pct = Math.round((item.count / overall.playedHoles) * 1000) / 10;
                return `
                  <div>
                    <div style="display:flex; justify-content:space-between; font-size:13px; margin-bottom:3px;">
                      <span style="font-weight:600;">${item.label}</span>
                      <span><strong>${item.count}홀</strong> (${pct}%)</span>
                    </div>
                    <div style="width:100%; height:10px; background:var(--bg); border-radius:999px; overflow:hidden;">
                      <div style="width:${pct}%; height:100%; background:${item.color}; border-radius:999px;"></div>
                    </div>
                  </div>
                `;
              })
              .join('')}
          </div>
        `
        }
      </div>

      <div class="card">
        <h2 class="card-title"><span>🎯 에이밍 방향 분포</span></h2>
        ${renderFreqList(shotStats.topAimings, '기록된 에이밍 데이터가 없습니다.')}
      </div>

      <div class="card">
        <h2 class="card-title"><span>🌀 구질(휘어짐) 분포</span></h2>
        ${renderFreqList(shotStats.topCurves, '기록된 구질 데이터가 없습니다.')}
      </div>

      <div class="card">
        <h2 class="card-title"><span>🧭 초기 공방향 분포</span></h2>
        ${renderFreqList(shotStats.topDirections, '기록된 공방향 데이터가 없습니다.')}
      </div>
    `;
}

// 설정(구 드라이브) 탭: 드라이브 동기화 + 내 정보(내 프로필 & 기본 핸디캡 + 내 가방 설정)
async function renderDriveSyncTab(container) {
  const syncSwitcherHtml = `
    <div style="display:grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap:8px; margin-bottom:12px;">
      <button type="button" id="btn-view-sync-drive" class="btn ${state.syncView === 'drive' ? 'btn-primary' : 'btn-outline'}" style="min-height:42px;">
        ☁️ 드라이브
      </button>
      <button type="button" id="btn-view-sync-profile" class="btn ${state.syncView === 'profile' ? 'btn-primary' : 'btn-outline'}" style="min-height:42px;">
        👤 내 정보
      </button>
    </div>
  `;

  if (state.syncView === 'profile') {
    const [players, rounds, allHoleCards, myBag] = await Promise.all([
      getAll('player_info'),
      getAll('rounds'),
      getAll('hole_cards'),
      getAll('my_bag')
    ]);
    const me = players.find((p) => Number(p.id) === 1);
    const myAvgHandicap = computeMyAvgHandicap(rounds, allHoleCards, me);
    const sortedBag = [...myBag].sort((a, b) => a.club_code - b.club_code);
    const totalOwnedCount = sortedBag.length;
    const activeSelectedCount = sortedBag.filter((item) => Number(item.is_active) === 1).length;

    container.innerHTML = `
      ${syncSwitcherHtml}
      <div class="card">
        <h2 class="card-title"><span>👤 내 프로필 & 기본 핸디캡</span></h2>
        <form id="my-profile-form" style="display:grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap:8px; min-width:0;">
          <input type="text" name="player_name" id="my-player-name-input" value="${escapeHtml(getPlayerRawName(me))}" placeholder="내 이름" required
            style="width:100%; min-width:0; padding:9px 10px; border:1px solid var(--border); border-radius:8px;" />
          <input type="number" step="0.1" name="handicap" value="${me?.handicap !== null && me?.handicap !== undefined && me?.handicap !== '' && Number(me?.handicap) !== 0 ? escapeHtml(me.handicap) : ''}" placeholder="핸디캡"
            style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px;" />
          <select name="default_tee" id="my-default-tee-select" aria-label="출발 티박스" required
            style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
            <option value="" ${!me?.default_tee ? 'selected' : ''}>출발티</option>
            ${TEE_ORDER.filter((k) => TEE_CODES[k])
              .map(
                (k) =>
                  `<option value="${k}" ${Number(me?.default_tee || 0) === Number(k) ? 'selected' : ''}>${escapeHtml(TEE_CODES[k].label)}</option>`
              )
              .join('')}
          </select>
          <select name="gender" id="my-gender-select" aria-label="성별" required
            style="width:100%; min-width:0; padding:9px 8px; border:1px solid var(--border); border-radius:8px; background:#fff;">
            <option value="" ${!me?.gender ? 'selected' : ''}>성별</option>
            ${Object.entries(GENDER_CODES)
              .map(
                ([k, v]) =>
                  `<option value="${k}" ${String(me?.gender || '') === k ? 'selected' : ''}>${escapeHtml(v)}</option>`
              )
              .join('')}
          </select>
          <button type="submit" id="btn-save-my-profile" class="btn btn-secondary" ${
            (!getPlayerRawName(me) || !me?.default_tee || !me?.gender) ? 'disabled' : ''
          } style="grid-column: span 2; width:100%; min-width:0; min-height:42px; ${
            (!getPlayerRawName(me) || !me?.default_tee || !me?.gender) ? 'opacity:0.5; cursor:not-allowed;' : ''
          }">
            내 정보 저장
          </button>
        </form>
      </div>

      <div class="card">
        <h2 class="card-title">
          <span>🎒 내 가방 설정</span>
          <span id="bag-count-summary" style="font-size:13px; font-weight:700; background:var(--primary-soft); color:var(--primary); padding:3px 10px; border-radius:999px; flex-shrink:0;">
            보유 ${totalOwnedCount}개 / 선택 ${activeSelectedCount}개
          </span>
        </h2>
        <p style="font-size:12px; color:var(--text-sub); margin-top:0;">
          체크된 클럽만 스코어카드 샷 입력 목록에 표시됩니다. 모델명이나 캐리 거리를 수정한 뒤 저장하세요.
        </p>

        <div style="display:grid; gap:8px; margin-bottom:12px;">
          ${sortedBag
            .map((item) => {
              const codeInfo = CLUB_CODES[item.club_code];
              return `
                <div style="display:grid; grid-template-columns: 28px 48px minmax(0, 1fr) 84px 28px; gap:6px; align-items:center; padding:6px 8px; border:1px solid var(--border); border-radius:8px; background:${
                  Number(item.is_active) === 1 ? '#fff' : 'var(--bg)'
                }; min-width:0;">
                  <input type="checkbox" class="bag-active-chk" data-id="${item.id}" ${
                Number(item.is_active) === 1 ? 'checked' : ''
              } style="width:18px; height:18px;" />
                  <strong style="font-size:13px;">${escapeHtml(codeInfo?.short || item.club_code)}</strong>
                  <input type="text" class="bag-model-inp" data-id="${item.id}" value="${escapeHtml(
                item.brand_model || ''
              )}" placeholder="모델명" style="width:100%; min-width:0; padding:6px; border:1px solid var(--border); border-radius:6px; font-size:13px;" />
                  <input type="number" class="bag-dist-inp" data-id="${item.id}" value="${
                item.carry_distance ?? 0
              }" placeholder="m" style="width:100%; min-width:0; padding:6px; border:1px solid var(--border); border-radius:6px; font-size:13px; text-align:center;" />
                  <button type="button" class="btn-del-bag" data-id="${item.id}"
                    style="border:none; background:none; color:var(--danger); font-weight:700; font-size:16px; cursor:pointer;">×</button>
                </div>
              `;
            })
            .join('')}
        </div>

        <button type="button" class="btn btn-primary btn-block" id="btn-save-bag" style="margin-bottom:12px;">
          💾 골프백 변경사항 저장
        </button>

        <form id="add-bag-club-form" style="display:grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 0.8fr); gap:6px; border-top:1px solid var(--border); padding-top:10px; min-width:0;">
          <select name="club_code" style="width:100%; min-width:0; padding:8px; border:1px solid var(--border); border-radius:8px; background:#fff; font-size:13px;">
            ${Object.entries(CLUB_CODES)
              .map(([k, v]) => `<option value="${k}">${v.short} (${v.name})</option>`)
              .join('')}
          </select>
          <input type="text" name="brand_model" placeholder="모델명"
            style="width:100%; min-width:0; padding:8px; border:1px solid var(--border); border-radius:8px; font-size:13px;" />
          <input type="number" name="carry_distance" placeholder="거리(m)"
            style="width:100%; min-width:0; padding:8px; border:1px solid var(--border); border-radius:8px; font-size:13px;" />
          <button type="submit" class="btn btn-secondary" style="grid-column: span 3; width:100%; min-width:0; min-height:40px;">
            + 내 골프백에 클럽 추가
          </button>
        </form>
      </div>
    `;

    document.getElementById('btn-view-sync-drive')?.addEventListener('click', async () => {
      state.syncView = 'drive';
      await renderCurrentTab();
    });
    document.getElementById('btn-view-sync-profile')?.addEventListener('click', async () => {
      state.syncView = 'profile';
      await renderCurrentTab();
    });

    const myNameInputEl = document.getElementById('my-player-name-input');
    const myTeeSelectEl = document.getElementById('my-default-tee-select');
    const myGenderSelectEl = document.getElementById('my-gender-select');
    const saveMyProfileBtn = document.getElementById('btn-save-my-profile');
    const syncMyProfileBtnState = () => {
      if (!myNameInputEl || !saveMyProfileBtn) return;
      const invalid = !myNameInputEl.value.trim() || !myTeeSelectEl?.value || !myGenderSelectEl?.value;
      saveMyProfileBtn.disabled = invalid;
      saveMyProfileBtn.style.opacity = invalid ? '0.5' : '1';
      saveMyProfileBtn.style.cursor = invalid ? 'not-allowed' : 'pointer';
    };
    myNameInputEl?.addEventListener('input', syncMyProfileBtnState);
    myTeeSelectEl?.addEventListener('change', syncMyProfileBtnState);
    myGenderSelectEl?.addEventListener('change', syncMyProfileBtnState);

    document.getElementById('my-profile-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const fullName = String(fd.get('player_name') || '').trim();
      const defaultTee = fd.get('default_tee') ? Number(fd.get('default_tee')) : null;
      const gender = String(fd.get('gender') || '').trim();
      if (!fullName || !defaultTee || !gender) {
        showToast('내 이름, 출발티, 성별은 필수 입력 항목입니다.');
        return;
      }
      const rawHc = String(fd.get('handicap') ?? '').trim();
      await putRecord('player_info', {
        id: 1,
        player_name: fullName,
        handicap: rawHc === '' ? null : Number(rawHc),
        default_tee: defaultTee,
        gender
      });
      showToast('내 프로필 정보가 저장되었습니다.');
      await renderCurrentTab();
    });

    container.querySelectorAll('.bag-active-chk').forEach((chk) => {
      chk.addEventListener('change', () => {
        const checkedCount = container.querySelectorAll('.bag-active-chk:checked').length;
        const summaryEl = document.getElementById('bag-count-summary');
        if (summaryEl) {
          summaryEl.textContent = `보유 ${totalOwnedCount}개 / 선택 ${checkedCount}개`;
        }
        const rowEl = chk.closest('div');
        if (rowEl) {
          rowEl.style.background = chk.checked ? '#fff' : 'var(--bg)';
        }
      });
    });

    document.getElementById('btn-save-bag')?.addEventListener('click', async () => {
      const saveBtn = document.getElementById('btn-save-bag');
      if (saveBtn) saveBtn.disabled = true;
      try {
        const nowIso = new Date().toISOString();
        for (const item of sortedBag) {
          const chk = container.querySelector(`.bag-active-chk[data-id="${item.id}"]`);
          const modelInp = container.querySelector(`.bag-model-inp[data-id="${item.id}"]`);
          const distInp = container.querySelector(`.bag-dist-inp[data-id="${item.id}"]`);
          const nextModel = modelInp ? modelInp.value.trim() : item.brand_model;
          const nextItem = {
            ...item,
            is_active: chk?.checked ? 1 : 0,
            brand_model: nextModel,
            carry_distance: distInp ? Number(distInp.value || 0) : item.carry_distance
          };

          const oldKey = getMasterKey('my_bag', item);
          const newKey = getMasterKey('my_bag', nextItem);
          if (oldKey && newKey && oldKey !== newKey) {
            recordMasterTombstone('my_bag', oldKey, nowIso);
          }

          await putRecord('my_bag', nextItem);
        }
        showToast('내 골프백 구성이 저장되었습니다.');
        await renderCurrentTab();
      } finally {
        if (saveBtn) saveBtn.disabled = false;
      }
    });

    document.getElementById('add-bag-club-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await addRecord('my_bag', {
        club_code: Number(fd.get('club_code')),
        brand_model: String(fd.get('brand_model') || '').trim(),
        carry_distance: Number(fd.get('carry_distance') || 0),
        is_active: 1
      });
      showToast('골프백에 새 클럽이 추가되었습니다.');
      await renderCurrentTab();
    });

    container.querySelectorAll('.btn-del-bag').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!confirm('이 클럽을 골프백에서 삭제하시겠습니까?')) return;
        const targetId = Number(btn.dataset.id);
        const targetBag = await getById('my_bag', targetId);
        if (targetBag) {
          const bKey = getMasterKey('my_bag', targetBag);
          if (bKey) recordMasterTombstone('my_bag', bKey, new Date().toISOString());
        }
        await deleteRecord('my_bag', targetId);
        showToast('클럽이 삭제되었습니다.');
        await renderCurrentTab();
      });
    });

    return;
  }

  const isLoggedIn = isGoogleDriveLoggedIn();
  const syncMeta = getLocalSyncMeta();
  const dirtyUids = getDirtyRoundUids();

  const lastSyncStr = syncMeta?.syncedAt
    ? new Date(syncMeta.syncedAt).toLocaleString('ko-KR')
    : '기록 없음';
  const remoteModStr = syncMeta?.remoteModifiedTime
    ? new Date(syncMeta.remoteModifiedTime).toLocaleString('ko-KR')
    : '기록 없음';

  const syncedMs = syncMeta?.syncedAt ? new Date(syncMeta.syncedAt).getTime() : 0;
  const remoteMs = syncMeta?.remoteModifiedTime
    ? new Date(syncMeta.remoteModifiedTime).getTime()
    : 0;
  const isTimeMismatch =
    syncedMs > 0 && remoteMs > 0 && Math.abs(syncedMs - remoteMs) > 300000;

  container.innerHTML = `
    ${syncSwitcherHtml}
    <div class="card">
      <h2 class="card-title">
        <span>☁️ Google Drive 동기화</span>
        <span style="font-size:12px;padding:3px 10px;border-radius:999px;font-weight:700;background:${
          isLoggedIn ? 'var(--primary-soft)' : '#fef3c7'
        };color:${isLoggedIn ? 'var(--primary)' : '#b45309'}; flex-shrink:0;">
          ${isLoggedIn ? '연결됨' : '미로그인'}
        </span>
      </h2>
      <p style="font-size:14px; color:var(--text-sub); margin-top:0;">
        하루 첫 시작 시 1회 불러오고, 라운딩 종료 시 라운딩 임시 파일을 <code>MyGolfTracker_Backup/golf_db_backup.json</code>에 병합한 뒤 임시 파일을 삭제합니다.
      </p>

      ${
        dirtyUids.length > 0
          ? `<div style="background:#fef3c7; border:1px solid #f59e0b; color:#92400e; padding:10px 12px; border-radius:8px; font-size:12px; margin-bottom:10px; line-height:1.45;">
              <strong>⏳ 미전송 대기 큐 ${dirtyUids.length}건 있음</strong><br/>
              오프라인 또는 인증 만료로 아직 드라이브에 올라가지 못한 라운딩이 있습니다. 온라인 상태에서 <strong>지금 수동 동기화</strong>를 누르면 최우선으로 병합·저장됩니다.
            </div>`
          : ''
      }

      ${
        isTimeMismatch
          ? `<div style="background:#fef2f2; border:1px solid #fca5a5; color:#991b1b; padding:10px 12px; border-radius:8px; font-size:12px; margin-bottom:10px; line-height:1.45;">
              <strong>⚠️ 원격 기준 시각 불일치</strong><br/>
              로컬 마지막 동기화 시각과 드라이브 파일 수정 시각 차이가 큽니다. 수동 동기화로 최신 상태를 다시 병합해 주세요.
            </div>`
          : ''
      }

      <div style="background:var(--bg); padding:10px 12px; border-radius:8px; font-size:13px; margin-bottom:14px; word-break:break-all; line-height:1.55;">
        <strong>버전:</strong> v${escapeHtml(APP_VERSION)}<br/>
        <strong>로컬 동기화 시각:</strong> ${escapeHtml(lastSyncStr)}<br/>
        <strong>원격 파일 수정 시각:</strong> ${escapeHtml(remoteModStr)}<br/>
        <span style="font-size:12px; color:var(--text-sub);">승인 원본: <code>${escapeHtml(AUTHORIZED_JS_ORIGIN)}</code></span>
      </div>

      <div style="display:grid; gap:10px;">
        ${
          isLoggedIn
            ? `
          <button type="button" class="btn btn-primary btn-block" id="btn-drive-manual-sync">
            🔄 지금 수동 동기화 ${dirtyUids.length > 0 ? `(대기 ${dirtyUids.length}건 포함)` : ''}
          </button>
          <button type="button" class="btn btn-outline btn-block" id="btn-drive-disconnect" style="color:var(--danger); border-color:#fca5a5;">
            🔌 구글 드라이브 연결 끊기 및 연결 데이터 삭제
          </button>
        `
            : `
          <button type="button" class="btn btn-primary btn-block" id="btn-drive-login">
            🔐 구글 드라이브 로그인
          </button>
        `
        }
      </div>
    </div>

    <div class="card">
      <h2 class="card-title"><span>📁 오프라인 로컬 JSON 파일 백업</span></h2>
      <p style="font-size:13px; color:var(--text-sub); margin-top:0;">
        백업 시점의 날짜와 시간(<code>golf_backup_YYYYMMDD_HHMMSS.json</code>)이 파일명에 포함됩니다.
      </p>
      <div style="display:grid; gap:10px;">
        <button type="button" class="btn btn-outline btn-block" id="btn-local-export">
          💾 날짜·시간 포함 JSON 백업 저장
        </button>
        <label class="btn btn-outline btn-block" style="margin:0;">
          📂 JSON 백업 파일 선택하여 복원
          <input type="file" id="input-local-import" accept=".json,application/json" style="display:none;" />
        </label>
      </div>
    </div>

    <div class="card" style="border-color:#fecaca;">
      <h2 class="card-title" style="color:var(--danger);"><span>⚠️ 선택형 / 전체 로컬 데이터 초기화</span></h2>
      <div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:10px 12px; border-radius:8px; font-size:12px; margin-bottom:12px; line-height:1.5;">
        <strong>데이터 삭제 주의:</strong> 로컬 초기화(특히 전체 초기화)를 실행하면 브라우저에 저장된 라운딩, 홀/샷 기록, 구장·동반자·골프백 데이터가 즉시 삭제되며 되돌릴 수 없습니다. 필요하면 먼저 위에서 <strong>JSON 백업 파일</strong>을 저장한 뒤 진행하세요.
      </div>
      <div style="display:grid; gap:8px;">
        <button type="button" class="btn btn-outline btn-block" id="btn-reset-indexeddb" style="color:var(--danger); border-color:#fca5a5;">
          🗄️ MyGolfTrackerDB (IndexedDB)만 삭제 후 기본 복구
        </button>
        <button type="button" class="btn btn-outline btn-block" id="btn-reset-localstorage" style="color:#b45309; border-color:#fcd34d;">
          🧹 localStorage만 초기화 (드라이브 연결 상태도 함께 해제)
        </button>
        <button type="button" class="btn btn-block" id="btn-reset-all" style="background:var(--danger); color:#fff;">
          🗑️ 전체 초기화 (IndexedDB + localStorage 삭제 후 기본 복구)
        </button>
      </div>
    </div>
  `;

  document.getElementById('btn-view-sync-drive')?.addEventListener('click', async () => {
    state.syncView = 'drive';
    await renderCurrentTab();
  });
  document.getElementById('btn-view-sync-profile')?.addEventListener('click', async () => {
    state.syncView = 'profile';
    await renderCurrentTab();
  });

  document.getElementById('btn-drive-login')?.addEventListener('click', async () => {
    try {
      showToast('구글 드라이브 로그인 창을 여는 중...');
      await loginGoogleDrive();
      showToast('구글 드라이브 로그인이 완료되었습니다.');
      await renderCurrentTab();
    } catch (err) {
      alert(`구글 드라이브 로그인 오류: ${err.message}`);
    }
  });

  document.getElementById('btn-drive-manual-sync')?.addEventListener('click', async () => {
    try {
      showToast('임시 라운딩 병합 및 동기화 중...');
      const res = await mergePendingAndSyncBackup(state.activeRoundId || null, '');
      if (res.ok) {
        showToast(
          `수동 동기화 완료 (임시 ${res.mergedPendingCount ?? 0}건 정리 · 대기큐 ${res.flushedDirtyCount ?? 0}건 반영)`
        );
        await renderCurrentTab();
      }
    } catch (err) {
      alert(`드라이브 동기화 오류: ${err.message}`);
    }
  });

  document.getElementById('btn-drive-disconnect')?.addEventListener('click', async () => {
    if (
      !confirm(
        '구글 드라이브 연결을 끊고 OAuth 토큰 취소 및 로컬 동기화 연결 데이터를 삭제하시겠습니까?'
      )
    ) {
      return;
    }
    await disconnectGoogleDrive();
    showToast('구글 드라이브 연결이 해제되고 연결 데이터가 삭제되었습니다.');
    await renderCurrentTab();
  });

  document.getElementById('btn-local-export')?.addEventListener('click', async () => {
    const filename = await downloadLocalBackupFile();
    showToast(`${filename} 파일로 저장되었습니다.`);
  });

  document.getElementById('input-local-import')?.addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    const resetInput = () => {
      try {
        input.value = '';
      } catch (_) {}
    };
    if (!file) {
      resetInput();
      return;
    }
    if (!confirm('복원을 하면 클라우드 데이터도 복원 상태로 변경 됩니다. 백업된 시점 이후 저장된 데이터는 사라집니다. 그래도 하시겠습니까?')) {
      resetInput();
      return;
    }
    try {
      const restoreRes = await restoreFromLocalFile(file);
      state.activeRoundId = null;
      state.selectedHoleNo = 1;
      resetShotDraft();
      if (restoreRes.cloudSynced) {
        showToast('로컬 및 클라우드 백업 복원이 완료되었습니다.');
      } else if (restoreRes.cloudError) {
        alert(`로컬 복원은 완료되었으나 클라우드 반영에 실패했습니다.\n오류: ${restoreRes.cloudError.message || restoreRes.cloudError}\n\n온라인 상태에서 수동 동기화를 실행해 주세요.`);
        showToast('로컬 복원 완료 (클라우드 미반영)', 3500);
      } else {
        showToast('로컬 복원 완료 (오프라인/미로그인: 클라우드 미반영)', 3500);
      }
      await renderCurrentTab();
    } catch (err) {
      alert(`파일 복원 오류: ${err.message}\n\n기존 데이터는 그대로 유지되었습니다.`);
    } finally {
      resetInput();
    }
  });

  document.getElementById('btn-reset-indexeddb')?.addEventListener('click', async () => {
    if (
      !confirm(
        '[주의] MyGolfTrackerDB (IndexedDB)의 모든 라운딩·홀·샷·구장·동반자·골프백 데이터가 즉시 삭제되며 되돌릴 수 없습니다. 계속하시겠습니까?'
      )
    ) {
      return;
    }
    try {
      await resetIndexedDBOnly();
      state.activeRoundId = null;
      state.selectedHoleNo = 1;
      resetShotDraft();
      showToast('MyGolfTrackerDB가 삭제되고 기본 상태로 복구되었습니다.');
      await renderCurrentTab();
    } catch (err) {
      alert(`IndexedDB 초기화 오류: ${err.message}`);
    }
  });

  document.getElementById('btn-reset-localstorage')?.addEventListener('click', async () => {
    if (
      !confirm(
        '[주의] localStorage가 초기화되며 드라이브 연결 메타(mygolf_last_sync_meta, mygolf_daily_pull_date)가 지워져 드라이브 연결 상태도 함께 해제됩니다. 계속하시겠습니까?'
      )
    ) {
      return;
    }
    try {
      await disconnectGoogleDrive();
      resetLocalStorageOnly();
      showToast('localStorage가 초기화되고 드라이브 연결 상태가 해제되었습니다.');
      await renderCurrentTab();
    } catch (err) {
      alert(`localStorage 초기화 오류: ${err.message}`);
    }
  });

  document.getElementById('btn-reset-all')?.addEventListener('click', async () => {
    if (
      !confirm(
        '[경고] 전체 초기화를 실행하면 MyGolfTrackerDB와 localStorage의 모든 데이터가 즉시 삭제되며 되돌릴 수 없습니다. 백업 없이 진행하시겠습니까?'
      )
    ) {
      return;
    }
    try {
      await disconnectGoogleDrive();
      await resetAllLocalData();
      state.activeRoundId = null;
      state.selectedHoleNo = 1;
      resetShotDraft();
      showToast('전체 초기화 완료 · 기본 상태로 복구되었습니다.');
      await renderCurrentTab();
    } catch (err) {
      alert(`전체 초기화 오류: ${err.message}`);
    }
  });
}
