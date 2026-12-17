/**
 * drive.js (v1.001)
 * Google Drive API v3 임시 라운딩 패킷 병합·삭제, 토큰 취소/연결 해제 및 로컬 JSON 백업 모듈
 * Google Cloud Console OAuth 승인된 자바스크립트 원본: https://antoniohoonjae.github.io
 */

import {
  APP_VERSION,
  getDeviceId,
  buildRoundPacket,
  mergePayloadIntoLocalDB,
  exportFullDatabaseJSON,
  importFullDatabaseJSON
} from './db.js';

export { APP_VERSION };

export const GOOGLE_CLIENT_ID =
  '894328998070-106rjsttom16m5b68ngqag39u9jkdibd.apps.googleusercontent.com';
export const AUTHORIZED_JS_ORIGIN = 'https://antoniohoonjae.github.io';

const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
const BACKUP_FOLDER_NAME = 'MyGolfTracker_Backup';
const BACKUP_FILE_NAME = 'golf_db_backup.json';
const PENDING_PREFIX = 'pending_round_';
const SYNC_META_KEY = 'mygolf_last_sync_meta';
const DAILY_PULL_DATE_KEY = 'mygolf_daily_pull_date';

let tokenClient = null;
let accessToken = null;
let tokenExpiresAt = 0;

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

export function clearDriveSessionState() {
  accessToken = null;
  tokenExpiresAt = 0;
  localStorage.removeItem(SYNC_META_KEY);
  localStorage.removeItem(DAILY_PULL_DATE_KEY);
}

export function initGoogleDriveAuth(clientId = GOOGLE_CLIENT_ID) {
  if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
    throw new Error('Google Identity Services 스크립트가 아직 로드되지 않았습니다.');
  }

  tokenClient = window.google.accounts.oauth2.initTokenClient({
    client_id: clientId,
    scope: DRIVE_SCOPE,
    callback: () => {}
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

export function ensureAccessToken(promptMode = '') {
  if (hasValidAccessToken()) {
    return Promise.resolve(accessToken);
  }

  if (!tokenClient) {
    initGoogleDriveAuth();
  }

  return new Promise((resolve, reject) => {
    tokenClient.callback = (response) => {
      if (response.error) {
        reject(new Error(`구글 인증 실패: ${response.error}`));
        return;
      }
      accessToken = response.access_token;
      tokenExpiresAt = Date.now() + Number(response.expires_in || 3600) * 1000;
      resolve(accessToken);
    };

    try {
      tokenClient.requestAccessToken({ prompt: promptMode });
    } catch (err) {
      reject(err);
    }
  });
}

/**
 * 구글 드라이브 연결 끊기 및 연결 데이터 삭제
 * - OAuth 토큰 취소(google.accounts.oauth2.revoke)
 * - localStorage의 mygolf_last_sync_meta, mygolf_daily_pull_date 삭제
 * - 메모리의 액세스 토큰 및 만료 시각 초기화
 */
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

async function driveFetch(url, options = {}, promptMode = '') {
  const token = await ensureAccessToken(promptMode);
  const headers = new Headers(options.headers || {});
  headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Google Drive API 오류 (${res.status}): ${errText}`);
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
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,modifiedTime)&orderBy=modifiedTime asc`,
    {},
    promptMode
  );
  const data = await res.json();
  return data.files || [];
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

export async function mergePendingAndSyncBackup(targetRoundId = null, promptMode = '') {
  const folderId = await getOrCreateBackupFolderId(promptMode);

  if (targetRoundId) {
    await uploadTempRoundPacket(targetRoundId, promptMode);
  }

  const pendingFiles = await listPendingFiles(folderId, promptMode);
  for (const pf of pendingFiles) {
    const packet = await downloadJsonByFileId(pf.id, promptMode);
    await mergePayloadIntoLocalDB(packet);
  }

  const existingBackup = await findFileInFolder(folderId, BACKUP_FILE_NAME, promptMode);
  if (existingBackup) {
    const remoteJson = await downloadJsonByFileId(existingBackup.id, promptMode);
    await mergePayloadIntoLocalDB(remoteJson);
  }

  const fullPayload = await exportFullDatabaseJSON();
  fullPayload.app_version = APP_VERSION;
  const savedBackup = await uploadJsonFile(
    folderId,
    BACKUP_FILE_NAME,
    fullPayload,
    existingBackup,
    promptMode
  );

  for (const pf of pendingFiles) {
    await deleteDriveFile(pf.id, promptMode);
  }

  saveLocalSyncMeta(savedBackup, { mergedPendingCount: pendingFiles.length });

  return {
    ok: true,
    file: savedBackup,
    mergedPendingCount: pendingFiles.length,
    version: APP_VERSION
  };
}

export async function runDailyInitialPullIfNeeded() {
  if (!navigator.onLine) return { pulled: false, reason: 'offline' };
  if (!isGoogleDriveLoggedIn()) return { pulled: false, reason: 'not_logged_in' };

  const today = getLocalDateISO();
  const lastPullDate = localStorage.getItem(DAILY_PULL_DATE_KEY);
  if (lastPullDate === today) {
    return { pulled: false, reason: 'already_pulled_today' };
  }

  try {
    const folderId = await getOrCreateBackupFolderId('none');
    const pendingFiles = await listPendingFiles(folderId, 'none');
    for (const pf of pendingFiles) {
      const packet = await downloadJsonByFileId(pf.id, 'none');
      await mergePayloadIntoLocalDB(packet);
    }

    const backupFile = await findFileInFolder(folderId, BACKUP_FILE_NAME, 'none');
    if (backupFile) {
      const remoteJson = await downloadJsonByFileId(backupFile.id, 'none');
      await mergePayloadIntoLocalDB(remoteJson);
      saveLocalSyncMeta(backupFile);
    }

    localStorage.setItem(DAILY_PULL_DATE_KEY, today);
    return { pulled: true, version: APP_VERSION };
  } catch (err) {
    return { pulled: false, reason: 'auth_or_network', error: err };
  }
}

export async function syncOnRoundFinished(roundId) {
  if (!navigator.onLine) {
    return { ok: false, reason: 'offline', message: '오프라인 상태라 드라이브 동기화를 건너뛰었습니다.' };
  }
  if (!isGoogleDriveLoggedIn()) {
    return { ok: false, reason: 'not_logged_in', message: '구글 드라이브 미연결 상태입니다.' };
  }

  try {
    const res = await mergePendingAndSyncBackup(roundId, 'none');
    return { ...res, reason: 'synced' };
  } catch (err) {
    return { ok: false, reason: 'auth_required', error: err, message: err.message };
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

export async function restoreFromLocalFile(fileObj) {
  const text = await fileObj.text();
  const jsonPayload = JSON.parse(text);
  await importFullDatabaseJSON(jsonPayload);
  return jsonPayload;
}