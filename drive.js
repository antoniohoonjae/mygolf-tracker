/**
 * drive.js (v1.3.2.10.261230)
 * Google Drive API v3 임시 라운딩 패킷 병합·삭제, 실패 라운드 재시도 큐(mygolf_dirty_round_uids),
 * 원격 우선 Pull -> 병합 -> 업로드 순서 고정 및 충돌 감지 메타 관리
 * - 동시 동기화 방지 락(mutex) 추가
 * - listPendingFiles() 페이지네이션(nextPageToken) 지원
 * - 백업 복원 시 단조 증가 숫자형 restore_epoch 스냅샷 업로드 및 mygolf_pending_restore_push 강제 푸시(Force Push) 적용
 */

import {
  APP_VERSION,
  getDeviceId,
  getById,
  getAll,
  ensureRoundUid,
  buildRoundPacket,
  mergePayloadIntoLocalDB,
  exportFullDatabaseJSON,
  importFullDatabaseJSON,
  migrateLocalTeeCodesIfNeeded,
  clearDeletedCoursesLog,
  getLocalRestoreEpoch,
  setLocalRestoreEpoch,
  parseRestoreEpochMs,
  safeParseJSON
} from './db.js';

export { APP_VERSION };

export const GOOGLE_CLIENT_ID =
  '894328998070-106rjsttom16m5b68ngqag39u9jkdibd.apps.googleusercontent.com';
export const AUTHORIZED_JS_ORIGIN = 'https://antoniohoonjae.github.io';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
// Google Drive 백업 폴더/마스터 파일/임시 라운드 패킷 접두사 및 로컬 상태 키
const BACKUP_FOLDER_NAME = 'MyGolfTracker_Backup';
const BACKUP_FILE_NAME = 'golf_db_backup.json';
const PENDING_PREFIX = 'pending_round_';
const SYNC_META_KEY = 'mygolf_last_sync_meta';
const DAILY_PULL_DATE_KEY = 'mygolf_daily_pull_date';
const DIRTY_ROUNDS_KEY = 'mygolf_dirty_round_uids';
const PENDING_RESTORE_PUSH_KEY = 'mygolf_pending_restore_push';

let tokenClient = null;
let accessToken = null;
let tokenExpiresAt = 0;
let activeSyncPromise = null;

function getPendingRestorePushEpoch() {
  try {
    const raw = localStorage.getItem(PENDING_RESTORE_PUSH_KEY);
    return raw ? String(raw) : '';
  } catch {
    return '';
  }
}

function setPendingRestorePushEpoch(epoch) {
  try {
    if (epoch !== null && epoch !== undefined && String(epoch).trim() !== '') {
      localStorage.setItem(PENDING_RESTORE_PUSH_KEY, String(epoch));
    } else {
      localStorage.removeItem(PENDING_RESTORE_PUSH_KEY);
    }
  } catch (_) {}
}

function clearPendingRestorePushEpoch() {
  try {
    localStorage.removeItem(PENDING_RESTORE_PUSH_KEY);
  } catch (_) {}
}

function getLocalDateISO() {
  const d = new Date();
  const offset = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - offset).toISOString().slice(0, 10);
}

function formatBackupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const yyyy = date.getFullYear();
  const MM = pad(date.getMonth() + 1);
  const dd = pad(date.getDate());
  const HH = pad(date.getHours());
  const mm = pad(date.getMinutes());
  const ss = pad(date.getSeconds());
  return `${yyyy}${MM}${dd}_${HH}${mm}${ss}`;
}

// 오프라인/토큰만료로 실패한 라운드 재전송 대기 큐(mygolf_dirty_round_uids) 관리
export function getDirtyRoundUids() {
  try {
    const raw = localStorage.getItem(DIRTY_ROUNDS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export function addDirtyRoundUid(roundUid) {
  if (!roundUid) return;
  const set = new Set(getDirtyRoundUids());
  set.add(String(roundUid));
  localStorage.setItem(DIRTY_ROUNDS_KEY, JSON.stringify(Array.from(set)));
}

export function clearDirtyRoundUids(uidsToRemove = null) {
  if (!uidsToRemove) {
    localStorage.removeItem(DIRTY_ROUNDS_KEY);
    return;
  }
  const removeSet = new Set(uidsToRemove.map(String));
  const remaining = getDirtyRoundUids().filter((uid) => !removeSet.has(String(uid)));
  if (remaining.length === 0) localStorage.removeItem(DIRTY_ROUNDS_KEY);
  else localStorage.setItem(DIRTY_ROUNDS_KEY, JSON.stringify(remaining));
}

export function clearDriveSessionState() {
  accessToken = null;
  tokenExpiresAt = 0;
  settleToken(new Error('연결이 해제되었습니다.'));
  localStorage.removeItem(SYNC_META_KEY);
  localStorage.removeItem(DAILY_PULL_DATE_KEY);
  clearPendingRestorePushEpoch();
}

let tokenWaiter = null;

function settleToken(err, token) {
  if (!tokenWaiter) return;
  const waiter = tokenWaiter;
  tokenWaiter = null;
  clearTimeout(waiter.timer);
  if (err) waiter.reject(err);
  else waiter.resolve(token);
}

function waitForGisClient(timeoutMs = 5000) {
  if (window.google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        clearInterval(timer);
        resolve();
      } else if (Date.now() - start >= timeoutMs) {
        clearInterval(timer);
        reject(new Error('Google Identity Services 스크립트가 아직 로드되지 않았습니다.'));
      }
    }, 100);
  });
}

export function initGoogleDriveAuth(clientId = GOOGLE_CLIENT_ID) {
  if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
    throw new Error('Google Identity Services 스크립트가 아직 로드되지 않았습니다.');
  }

  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_SCOPE,
    callback: (response) => {
      if (!response || response.error) {
        settleToken(new Error(`구글 인증 실패: ${response?.error || 'unknown'}`));
        return;
      }
      accessToken = response.access_token;
      tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
      settleToken(null, accessToken);
    },
    error_callback: (err) => {
      settleToken(new Error(`구글 인증 창 오류: ${err?.type || err?.message || 'unknown'}`));
    }
  });
}

export function hasValidAccessToken() {
  return Boolean(accessToken && Date.now() < tokenExpiresAt - 60000);
}

export function isGoogleDriveLoggedIn() {
  if (hasValidAccessToken()) return true;
  const meta = getLocalSyncMeta();
  return Boolean(meta && meta.loggedIn);
}

// GIS 토큰 재사용 및 중복 요청 병합(tokenWaiter), 만료 60초 전 갱신 유도
export async function ensureAccessToken(promptMode = '') {
  if (hasValidAccessToken()) {
    return accessToken;
  }
  if (tokenWaiter && tokenWaiter.promise) {
    return tokenWaiter.promise;
  }

  if (!tokenClient) {
    await waitForGisClient(5000);
    initGoogleDriveAuth();
  }

  const promise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      settleToken(new Error('구글 인증 응답 시간이 초과되었습니다.'));
    }, 45000);
    tokenWaiter = { resolve, reject, timer, promise: null };

    try {
      tokenClient.requestAccessToken({ prompt: promptMode });
    } catch (err) {
      settleToken(err);
    }
  });
  if (tokenWaiter) tokenWaiter.promise = promise;
  return promise;
}

export function disconnectGoogleDrive() {
  const tokenToRevoke = accessToken;
  clearDriveSessionState();

  return new Promise((resolve) => {
    const finish = (revoked) => {
      resolve({ ok: true, revoked, loggedIn: false });
    };

    if (
      tokenToRevoke &&
      window.google &&
      window.google.accounts &&
      window.google.accounts.oauth2 &&
      typeof window.google.accounts.oauth2.revoke === 'function'
    ) {
      try {
        window.google.accounts.oauth2.revoke(tokenToRevoke, () => {
          finish(true);
        });
      } catch {
        finish(false);
      }
    } else {
      finish(false);
    }
  });
}

// Drive API 래퍼: 401 수신 시 토큰 초기화 후 1회 자동 재시도
async function driveFetch(url, options = {}, promptMode = '', retried = false) {
  const token = await ensureAccessToken(promptMode);
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(url, { ...options, headers });

  if (res.status === 401 && !retried) {
    accessToken = null;
    tokenExpiresAt = 0;
    return driveFetch(url, options, promptMode, true);
  }

  if (!res.ok) {
    const rawErr = await res.text().catch(() => '');
    const errText = rawErr.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
    throw new Error(`Google Drive API 오류 (${res.status})${errText ? `: ${errText}` : ''}`);
  }
  return res;
}

async function getOrCreateBackupFolderId(promptMode = '') {
  const query = encodeURIComponent(
    `name='${BACKUP_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const searchRes = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name)&spaces=drive`,
    {},
    promptMode
  );
  const searchData = await searchRes.json();

  if (searchData.files && searchData.files.length > 0) {
    return searchData.files[0].id;
  }

  const createRes = await driveFetch(
    'https://www.googleapis.com/drive/v3/files',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({
        name: BACKUP_FOLDER_NAME,
        mimeType: 'application/vnd.google-apps.folder'
      })
    },
    promptMode
  );
  const created = await createRes.json();
  return created.id;
}

async function findFileInFolder(folderId, fileName, promptMode = '') {
  const query = encodeURIComponent(
    `name='${fileName}' and '${folderId}' in parents and trashed=false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,modifiedTime,size)&orderBy=modifiedTime desc`,
    {},
    promptMode
  );
  const data = await res.json();
  return data.files && data.files.length > 0 ? data.files[0] : null;
}

async function listPendingFiles(folderId, promptMode = '') {
  const query = encodeURIComponent(
    `name contains '${PENDING_PREFIX}' and '${folderId}' in parents and mimeType='application/json' and trashed=false`
  );
  const allFiles = [];
  let pageToken = '';

  do {
    const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '';
    const res = await driveFetch(
      `https://www.googleapis.com/drive/v3/files?q=${query}&fields=nextPageToken,files(id,name,modifiedTime)&orderBy=modifiedTime asc&pageSize=100${tokenParam}`,
      {},
      promptMode
    );
    const data = await res.json();
    if (Array.isArray(data.files) && data.files.length > 0) {
      allFiles.push(...data.files);
    }
    pageToken = data.nextPageToken || '';
  } while (pageToken);

  return allFiles;
}

async function downloadJsonByFileId(fileId, promptMode = '') {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    {},
    promptMode
  );
  return await res.json();
}

async function uploadJsonFile(folderId, fileName, payloadObj, existingFile = null, promptMode = '') {
  const jsonString = JSON.stringify(payloadObj, null, 2);
  const boundary = 'mygolf_multipart_boundary_' + Date.now();

  const metadata = existingFile
    ? { name: fileName, mimeType: 'application/json' }
    : { name: fileName, mimeType: 'application/json', parents: [folderId] };

  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${jsonString}\r\n` +
    `--${boundary}--`;

  const uploadUrl = existingFile
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFile.id}?uploadType=multipart&fields=id,name,modifiedTime,size`
    : `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime,size`;

  const method = existingFile ? 'PATCH' : 'POST';

  const res = await driveFetch(
    uploadUrl,
    {
      method,
      headers: {
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body: multipartBody
    },
    promptMode
  );

  return await res.json();
}

async function deleteDriveFile(fileId, promptMode = '') {
  await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}`,
    { method: 'DELETE' },
    promptMode
  );
}

export function getLocalSyncMeta() {
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function saveLocalSyncMeta(fileMeta, extra = {}) {
  localStorage.setItem(
    SYNC_META_KEY,
    JSON.stringify({
      loggedIn: true,
      version: APP_VERSION,
      fileId: fileMeta?.id ?? null,
      remoteModifiedTime: fileMeta?.modifiedTime ?? null,
      syncedAt: new Date().toISOString(),
      ...extra
    })
  );
}

export async function loginGoogleDrive() {
  await ensureAccessToken('consent');
  const folderId = await getOrCreateBackupFolderId('');
  const backupFile = await findFileInFolder(folderId, BACKUP_FILE_NAME, '');
  saveLocalSyncMeta(backupFile);
  return { ok: true, file: backupFile, version: APP_VERSION };
}

export async function uploadTempRoundPacket(roundId, promptMode = '') {
  if (!roundId) return null;
  const packet = await buildRoundPacket(roundId);
  if (!packet) return null;

  const folderId = await getOrCreateBackupFolderId(promptMode);
  const tempFileName = `${PENDING_PREFIX}${getDeviceId()}_${packet.round_uid}.json`;
  const existingTemp = await findFileInFolder(folderId, tempFileName, promptMode);
  const savedTemp = await uploadJsonFile(folderId, tempFileName, packet, existingTemp, promptMode);
  return { file: savedTemp, packet };
}

// 동기화 파이프라인: 복원스냅샷 우선처리 -> 로컬 pending 업로드 -> 원격 Pull/병합 -> 최종 backup PATCH -> pending 삭제
async function runMergePendingAndSyncBackup(targetRoundId = null, promptMode = '') {
  // 0) 로컬 복원 직후 아직 클라우드에 강제 푸시되지 않은 플래그가 있으면 Pull/병합을 생략하고 즉시 덮어쓰기
  const pendingPushEpoch = getPendingRestorePushEpoch();
  if (pendingPushEpoch) {
    const snapRes = await uploadRestoreSnapshotToDrive(pendingPushEpoch, promptMode);
    return {
      ok: true,
      file: snapRes.file,
      mergedPendingCount: 0,
      flushedDirtyCount: 0,
      pushedRestoreSnapshot: true,
      version: APP_VERSION
    };
  }

  const folderId = await getOrCreateBackupFolderId(promptMode);
  const uploadedUids = [];

  const existingBackup = await findFileInFolder(folderId, BACKUP_FILE_NAME, promptMode);
  const remoteJson = existingBackup ? await downloadJsonByFileId(existingBackup.id, promptMode) : null;

  const localEpochMs = parseRestoreEpochMs(getLocalRestoreEpoch());
  const remoteEpochMs = parseRestoreEpochMs(remoteJson?.restore_epoch);

  // 원격이 더 최신 restore_epoch(복원 스냅샷)를 가지고 있으면 병합 대신 로컬 전체 덮어쓰기 적용 (Pull-only)
  if (remoteJson && remoteEpochMs > localEpochMs) {
    await importFullDatabaseJSON(remoteJson, { restoreEpoch: remoteJson.restore_epoch });
    clearDirtyRoundUids();
    clearDeletedCoursesLog();
    clearPendingRestorePushEpoch();
    saveLocalSyncMeta(existingBackup, { overwrittenByRestore: true, restoreEpoch: remoteJson.restore_epoch });
    return {
      ok: true,
      file: existingBackup,
      mergedPendingCount: 0,
      flushedDirtyCount: 0,
      overwrittenByRestore: true,
      version: APP_VERSION
    };
  }

  // 로컬이 더 최신 restore_epoch(복원 스냅샷)를 가지고 있으면 원격 병합을 건너뛰고 로컬로 덮어쓰기 (Push-only)
  if (localEpochMs > remoteEpochMs) {
    const snapRes = await uploadRestoreSnapshotToDrive(String(localEpochMs), promptMode);
    return {
      ok: true,
      file: snapRes.file,
      mergedPendingCount: 0,
      flushedDirtyCount: 0,
      pushedRestoreSnapshot: true,
      version: APP_VERSION
    };
  }

  // 1) targetRoundId 및 재시도 대기 큐(mygolf_dirty_round_uids)의 로컬 패킷 우선 업로드
  const dirtyUids = getDirtyRoundUids();
  const dirtyUidSet = new Set(dirtyUids.map(String));
  const targetRoundIdsToUpload = new Set();
  if (targetRoundId) targetRoundIdsToUpload.add(Number(targetRoundId));

  if (dirtyUids.length > 0) {
    const allLocalRounds = await getAll('rounds');
    for (const r of allLocalRounds) {
      const uid = ensureRoundUid(r);
      if (dirtyUidSet.has(String(uid))) {
        targetRoundIdsToUpload.add(Number(r.id));
      }
    }
  }

  for (const rid of targetRoundIdsToUpload) {
    const uploaded = await uploadTempRoundPacket(rid, promptMode);
    if (uploaded?.packet?.round_uid && dirtyUidSet.has(String(uploaded.packet.round_uid))) {
      uploadedUids.push(String(uploaded.packet.round_uid));
    }
  }

  // 2) 원격 pending 목록 및 golf_db_backup.json을 모두 내려받아 로컬 DB에 병합 (원격 우선 Pull)
  const pendingFiles = await listPendingFiles(folderId, promptMode);
  const mergedPendingFiles = [];
  for (const pf of pendingFiles) {
    const packet = await downloadJsonByFileId(pf.id, promptMode);
    await mergePayloadIntoLocalDB(packet);
    mergedPendingFiles.push(pf);
  }

  if (remoteJson) {
    await mergePayloadIntoLocalDB(remoteJson);
  }

  // 3) 병합 완료된 최종 로컬 DB를 golf_db_backup.json으로 PATCH 업로드 (device_sources, tombstones, restore_epoch 포함)
  await migrateLocalTeeCodesIfNeeded();
  const fullPayload = await exportFullDatabaseJSON();
  fullPayload.app_version = APP_VERSION;
  const savedBackup = await uploadJsonFile(
    folderId,
    BACKUP_FILE_NAME,
    fullPayload,
    existingBackup,
    promptMode
  );

  // 4) 백업 반영이 끝난 pending 파일만 정리
  for (const pf of mergedPendingFiles) {
    try {
      await deleteDriveFile(pf.id, promptMode);
    } catch (err) {
      console.warn('[Drive] 임시 파일 삭제 실패:', pf.name, err);
    }
  }

  const dirtyUidsToClear = uploadedUids.filter((uid) => dirtyUidSet.has(String(uid)));
  if (dirtyUidsToClear.length > 0) {
    clearDirtyRoundUids(dirtyUidsToClear);
  }

  clearDeletedCoursesLog();
  saveLocalSyncMeta(savedBackup, { mergedPendingCount: mergedPendingFiles.length });

  return {
    ok: true,
    file: savedBackup,
    mergedPendingCount: mergedPendingFiles.length,
    flushedDirtyCount: dirtyUidsToClear.length,
    version: APP_VERSION
  };
}

/**
 * 병합 전 '로컬 pending 업로드 -> 원격 pending & backup 우선 Pull/병합 -> 최종 backup PATCH' 순서 고정
 * - 동시 호출 시 기존 동기화 작업 완료를 대기해 충돌을 방지(mutex)
 */
// 동시 동기화 충돌 방지용 뮤텍스(activeSyncPromise) 진입점
export async function mergePendingAndSyncBackup(targetRoundId = null, promptMode = '') {
  if (activeSyncPromise) {
    return activeSyncPromise;
  }
  activeSyncPromise = runMergePendingAndSyncBackup(targetRoundId, promptMode).finally(() => {
    activeSyncPromise = null;
  });
  return activeSyncPromise;
}

/**
 * 백업 복원 직후 복원 스냅샷을 드라이브에 강제 업로드(병합 대신 덮어쓰기)하고 기존 pending 파일 정리
 */
// 복원 스냅샷 강제 업로드(Force Push): 이전 pending 삭제 후 restore_epoch로 원격 덮어쓰기
export async function uploadRestoreSnapshotToDrive(restoreEpoch, promptMode = '') {
  const folderId = await getOrCreateBackupFolderId(promptMode);
  const existingBackup = await findFileInFolder(folderId, BACKUP_FILE_NAME, promptMode);

  // 이전 pending 파일 정리 (복원 시점 이후 데이터가 다시 병합되지 않도록 방지)
  const pendingFiles = await listPendingFiles(folderId, promptMode);
  for (const pf of pendingFiles) {
    try {
      await deleteDriveFile(pf.id, promptMode);
    } catch (err) {
      console.warn('[Drive] 복원 중 임시 파일 삭제 실패:', pf.name, err);
    }
  }

  const normalizedEpoch = String(restoreEpoch || Date.now());
  const fullPayload = await exportFullDatabaseJSON();
  fullPayload.app_version = APP_VERSION;
  fullPayload.restore_epoch = normalizedEpoch;
  fullPayload.restored_from_backup = true;

  const savedBackup = await uploadJsonFile(
    folderId,
    BACKUP_FILE_NAME,
    fullPayload,
    existingBackup,
    promptMode
  );

  setLocalRestoreEpoch(normalizedEpoch);
  clearPendingRestorePushEpoch();
  clearDirtyRoundUids();
  clearDeletedCoursesLog();
  saveLocalSyncMeta(savedBackup, { restoreEpoch: normalizedEpoch, restoredSnapshotUploaded: true });
  return { ok: true, file: savedBackup, restoreEpoch: normalizedEpoch };
}

// 앱 시작 시 일 1회 원격 동기화 (대기 큐/복원 푸시 우선 처리)
export async function runDailyInitialPullIfNeeded() {
  if (!navigator.onLine) return { pulled: false, reason: 'offline' };
  if (!isGoogleDriveLoggedIn()) return { pulled: false, reason: 'not_logged_in' };

  const dirtyUids = getDirtyRoundUids();
  const pendingPushEpoch = getPendingRestorePushEpoch();
  const today = getLocalDateISO();
  const lastPullDate = localStorage.getItem(DAILY_PULL_DATE_KEY);

  if (pendingPushEpoch || dirtyUids.length > 0) {
    try {
      await mergePendingAndSyncBackup(null, 'none');
      localStorage.setItem(DAILY_PULL_DATE_KEY, today);
      return {
        pulled: true,
        flushedDirty: dirtyUids.length > 0,
        pushedRestoreSnapshot: Boolean(pendingPushEpoch),
        version: APP_VERSION
      };
    } catch (err) {
      return { pulled: false, reason: 'dirty_or_restore_push_failed', error: err };
    }
  }

  if (lastPullDate === today) {
    return { pulled: false, reason: 'already_pulled_today' };
  }

  try {
    const folderId = await getOrCreateBackupFolderId('none');
    const backupFile = await findFileInFolder(folderId, BACKUP_FILE_NAME, 'none');
    const remoteJson = backupFile ? await downloadJsonByFileId(backupFile.id, 'none') : null;

    const localEpochMs = parseRestoreEpochMs(getLocalRestoreEpoch());
    const remoteEpochMs = parseRestoreEpochMs(remoteJson?.restore_epoch);
    if (remoteJson && remoteEpochMs > localEpochMs) {
      await importFullDatabaseJSON(remoteJson, { restoreEpoch: remoteJson.restore_epoch });
      clearDirtyRoundUids();
      clearDeletedCoursesLog();
      clearPendingRestorePushEpoch();
      saveLocalSyncMeta(backupFile, { overwrittenByRestore: true, restoreEpoch: remoteJson.restore_epoch });
      localStorage.setItem(DAILY_PULL_DATE_KEY, today);
      return { pulled: true, overwrittenByRestore: true, version: APP_VERSION };
    }

    if (localEpochMs > remoteEpochMs) {
      await uploadRestoreSnapshotToDrive(String(localEpochMs), 'none');
      localStorage.setItem(DAILY_PULL_DATE_KEY, today);
      return { pulled: true, pushedRestoreSnapshot: true, version: APP_VERSION };
    }

    const pendingFiles = await listPendingFiles(folderId, 'none');
    for (const pf of pendingFiles) {
      const packet = await downloadJsonByFileId(pf.id, 'none');
      await mergePayloadIntoLocalDB(packet);
    }

    if (remoteJson) {
      await mergePayloadIntoLocalDB(remoteJson);
      saveLocalSyncMeta(backupFile);
    }

    localStorage.setItem(DAILY_PULL_DATE_KEY, today);
    return { pulled: true, version: APP_VERSION };
  } catch (err) {
    return { pulled: false, reason: 'auth_or_network', error: err };
  }
}

// 라운드 완료 시 즉시 동기화 시도, 실패/오프라인 시 dirty 큐에 적재
export async function syncOnRoundFinished(roundId) {
  let roundUid = null;
  try {
    const round = await getById('rounds', roundId);
    if (round) roundUid = ensureRoundUid(round);
  } catch (_) {}

  if (!navigator.onLine) {
    if (roundUid) addDirtyRoundUid(roundUid);
    return {
      ok: false,
      reason: 'offline',
      queued: Boolean(roundUid),
      message: '오프라인 상태라 드라이브 동기화를 대기 큐에 저장했습니다.'
    };
  }
  if (!isGoogleDriveLoggedIn()) {
    if (roundUid) addDirtyRoundUid(roundUid);
    return {
      ok: false,
      reason: 'not_logged_in',
      queued: Boolean(roundUid),
      message: '구글 드라이브 미연결 상태라 동기화를 대기 큐에 저장했습니다.'
    };
  }

  try {
    const res = await mergePendingAndSyncBackup(roundId, 'none');
    return { ...res, reason: 'synced' };
  } catch (err) {
    if (roundUid) addDirtyRoundUid(roundUid);
    const errMsg = String(err?.message || '');
    const isAuthExpired =
      !hasValidAccessToken() ||
      /인증|auth|token|401|consent|interaction_required|login_required/i.test(errMsg);
    return {
      ok: false,
      reason: isAuthExpired ? 'token_expired' : 'sync_error',
      queued: Boolean(roundUid),
      error: err,
      message: isAuthExpired
        ? '구글 로그인 토큰이 만료되어 대기 큐에 저장했습니다. 드라이브 탭에서 다시 로그인·동기화해 주세요.'
        : `드라이브 동기화 오류(대기 큐 저장됨): ${errMsg}`
    };
  }
}

export async function flushDirtyRoundsIfOnline() {
  const dirty = getDirtyRoundUids();
  const pendingPushEpoch = getPendingRestorePushEpoch();
  if (dirty.length === 0 && !pendingPushEpoch) return { ok: true, flushed: 0 };
  if (!navigator.onLine || !isGoogleDriveLoggedIn()) {
    return { ok: false, reason: 'offline_or_logged_out', pending: dirty.length };
  }
  try {
    const res = await mergePendingAndSyncBackup(null, 'none');
    return { ok: true, flushed: res.flushedDirtyCount ?? dirty.length, res };
  } catch (err) {
    return { ok: false, reason: 'sync_error', error: err };
  }
}

export async function downloadLocalBackupFile() {
  const dbPayload = await exportFullDatabaseJSON();
  dbPayload.app_version = APP_VERSION;

  const blob = new Blob([JSON.stringify(dbPayload, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);

  const filename = `golf_backup_${formatBackupTimestamp(new Date())}.json`;

  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);

  return filename;
}

const MAX_BACKUP_FILE_BYTES = 50 * 1024 * 1024;

// 로컬 JSON 복원: 50MB 제한·파싱 검증 -> 단조 증가 restore_epoch 부여 -> 로컬 복원 및 클라우드 반영 시도
export async function restoreFromLocalFile(fileObj) {
  if (!fileObj) throw new Error('복원할 파일이 선택되지 않았습니다.');
  if (typeof fileObj.size === 'number' && fileObj.size > MAX_BACKUP_FILE_BYTES) {
    throw new Error('백업 파일 크기가 허용 한도(50MB)를 초과했습니다.');
  }
  const text = await fileObj.text();
  const jsonPayload = safeParseJSON(text, null);
  if (!jsonPayload) {
    throw new Error('유효하지 않거나 손상된 JSON 백업 파일입니다.');
  }

  // 단조 증가 숫자형(ms) restore_epoch 생성 (기존 로컬 epoch보다 항상 크도록 보장)
  const prevLocalMs = parseRestoreEpochMs(getLocalRestoreEpoch());
  const restoreEpoch = String(Math.max(prevLocalMs + 1, Date.now()));

  await importFullDatabaseJSON(jsonPayload, { restoreEpoch });
  setLocalRestoreEpoch(restoreEpoch);
  setPendingRestorePushEpoch(restoreEpoch);
  clearDirtyRoundUids();

  let cloudSynced = false;
  let cloudError = null;
  if (navigator.onLine && isGoogleDriveLoggedIn()) {
    try {
      await uploadRestoreSnapshotToDrive(restoreEpoch, '');
      cloudSynced = true;
    } catch (err) {
      cloudError = err;
    }
  }

  return { jsonPayload, restoreEpoch, cloudSynced, cloudError };
}
