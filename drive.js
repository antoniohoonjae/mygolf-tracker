/**
 * drive.js (v1.1.1.0-261224)
 * Google Drive 백업·복원 및 멀티 기기 병합 동기화 모듈
 * - uploadRestoreSnapshotToDrive: 업로드 성공 이후에만 restoreEpochMs 이전 pending 파일 정리
 * - runMergePendingAndSyncBackup: 로컬 미전송 데이터(dirtyUids/targetRoundId) 보호 가드 추가
 * - activeSyncPromise mutex: 동기화 중 들어온 targetRoundId 요청 큐잉 및 자동 재실행
 */

import {
  APP_VERSION,
  initDB,
  getAll,
  getById,
  buildRoundPacket,
  mergePayloadIntoLocalDB,
  exportFullDatabaseJSON,
  importFullDatabaseJSON,
  getLocalRestoreEpoch,
  setLocalRestoreEpoch,
  parseRestoreEpochMs,
  ensureRoundUid,
  getDeviceId,
  safeParseJSON
} from './db.js';

export { APP_VERSION };

const DIRTY_ROUND_UIDS_KEY = 'mygolf_dirty_round_uids';
const DRIVE_FOLDER_NAME = 'MyGolfTracker_Backup';
const BACKUP_FILE_NAME = 'mygolf_backup_latest.json';
const PENDING_PREFIX = 'mygolf_pending_';

let activeSyncPromise = null;
let queuedTargetRoundIds = new Set();

export function getDirtyRoundUids() {
  const parsed = safeParseJSON(localStorage.getItem(DIRTY_ROUND_UIDS_KEY), []);
  return new Set(Array.isArray(parsed) ? parsed.map(String) : []);
}

export function saveDirtyRoundUids(uidSet) {
  try {
    localStorage.setItem(DIRTY_ROUND_UIDS_KEY, JSON.stringify(Array.from(uidSet)));
  } catch (_) {}
}

export function markRoundDirty(roundUid) {
  if (!roundUid) return;
  const set = getDirtyRoundUids();
  set.add(String(roundUid));
  saveDirtyRoundUids(set);
}

export function clearDirtyRoundUids(uidsToRemove = null) {
  if (!uidsToRemove) {
    saveDirtyRoundUids(new Set());
    return;
  }
  const set = getDirtyRoundUids();
  for (const uid of uidsToRemove) set.delete(String(uid));
  saveDirtyRoundUids(set);
}

async function driveFetch(url, accessToken, options = {}) {
  const headers = {
    ...(options.headers || {}),
    Authorization: `Bearer ${accessToken}`
  };
  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Google Drive API 오류 (${res.status}): ${errText || res.statusText}`);
  }
  return res;
}

export async function findOrCreateBackupFolder(accessToken) {
  const q = encodeURIComponent(
    `name='${DRIVE_FOLDER_NAME}' and mimeType='application/vnd.google-apps.folder' and trashed=false`
  );
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name)&pageSize=5`,
    accessToken
  );
  const data = await res.json();
  if (data.files && data.files.length > 0) {
    return data.files[0].id;
  }
  const createRes = await driveFetch('https://www.googleapis.com/drive/v3/files', accessToken, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: DRIVE_FOLDER_NAME,
      mimeType: 'application/vnd.google-apps.folder'
    })
  });
  const created = await createRes.json();
  return created.id;
}

export async function listDriveBackupFiles(accessToken, folderId) {
  const q = encodeURIComponent(`'${folderId}' in parents and trashed=false`);
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id,name,modifiedTime,createdTime,size)&pageSize=100`,
    accessToken
  );
  const data = await res.json();
  return Array.isArray(data.files) ? data.files : [];
}

async function downloadDriveFileJson(accessToken, fileId) {
  const res = await driveFetch(
    `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`,
    accessToken
  );
  const text = await res.text();
  return safeParseJSON(text, null);
}

async function uploadJsonFileToDrive(accessToken, folderId, fileName, jsonObj, existingFileId = null) {
  const metadata = existingFileId
    ? { name: fileName, mimeType: 'application/json' }
    : { name: fileName, mimeType: 'application/json', parents: [folderId] };

  const boundary = `mygolf_boundary_${Date.now()}`;
  const bodyParts = [
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`,
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(jsonObj)}\r\n`,
    `--${boundary}--`
  ];
  const body = bodyParts.join('');

  const url = existingFileId
    ? `https://www.googleapis.com/upload/drive/v3/files/${existingFileId}?uploadType=multipart&fields=id,name,modifiedTime`
    : 'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,modifiedTime';

  const method = existingFileId ? 'PATCH' : 'POST';
  const res = await driveFetch(url, accessToken, {
    method,
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body
  });
  return res.json();
}

async function deleteDriveFile(accessToken, fileId) {
  try {
    await driveFetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, accessToken, {
      method: 'DELETE'
    });
    return true;
  } catch (err) {
    console.warn('[Drive] 파일 삭제 실패:', fileId, err);
    return false;
  }
}

/**
 * 전체 복원 스냅샷 업로드
 * - 반드시 백업 업로드가 성공한 이후에만 pending 파일을 삭제합니다.
 * - 복원 기준 시각(restoreEpochMs)보다 오래된 pending 파일만 정리합니다.
 */
export async function uploadRestoreSnapshotToDrive(accessToken, restoreEpoch = null) {
  const folderId = await findOrCreateBackupFolder(accessToken);
  const files = await listDriveBackupFiles(accessToken, folderId);
  const existingBackup = files.find((f) => f.name === BACKUP_FILE_NAME) || null;
  const pendingFiles = files.filter((f) => f.name.startsWith(PENDING_PREFIX));

  const epochStr = restoreEpoch ? String(restoreEpoch) : new Date().toISOString();
  const epochMs = parseRestoreEpochMs(epochStr);
  setLocalRestoreEpoch(epochStr);

  const payload = await exportFullDatabaseJSON();
  payload.restore_epoch = epochStr;

  // 1. 백업 파일 먼저 업로드 (실패 시 기존 pending 파일 보존)
  const uploaded = await uploadJsonFileToDrive(
    accessToken,
    folderId,
    BACKUP_FILE_NAME,
    payload,
    existingBackup ? existingBackup.id : null
  );

  // 2. 업로드 성공 이후에만 restoreEpochMs 이전의 오래된 pending 파일 삭제
  let deletedPendingCount = 0;
  for (const pf of pendingFiles) {
    const fileMs = new Date(pf.modifiedTime || pf.createdTime || 0).getTime();
    if (!Number.isFinite(fileMs) || fileMs === 0 || (epochMs > 0 && fileMs <= epochMs)) {
      const ok = await deleteDriveFile(accessToken, pf.id);
      if (ok) deletedPendingCount += 1;
    }
  }

  clearDirtyRoundUids();
  return {
    ok: true,
    fileId: uploaded.id,
    restoreEpoch: epochStr,
    deletedPendingCount
  };
}

/**
 * 병합 및 백업 동기화 (mutex + targetRoundId 큐잉 + 복원 덮어쓰기 보호 가드)
 */
export async function runMergePendingAndSyncBackup(accessToken, options = {}) {
  const targetRoundId = options.targetRoundId ?? null;

  if (activeSyncPromise) {
    if (targetRoundId != null) {
      queuedTargetRoundIds.add(Number(targetRoundId));
      const r = await getById('rounds', Number(targetRoundId)).catch(() => null);
      if (r) markRoundDirty(ensureRoundUid(r));
    }
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    let lastResult = null;
    try {
      let currentTargetId = targetRoundId;
      do {
        lastResult = await executeSingleSyncPass(accessToken, {
          ...options,
          targetRoundId: currentTargetId
        });

        if (queuedTargetRoundIds.size > 0) {
          const nextIter = queuedTargetRoundIds.values().next().value;
          queuedTargetRoundIds.delete(nextIter);
          currentTargetId = nextIter;
        } else {
          currentTargetId = null;
        }
      } while (currentTargetId !== null);

      return lastResult;
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

async function executeSingleSyncPass(accessToken, options = {}) {
  await initDB();
  const targetRoundId = options.targetRoundId ?? null;
  const onConfirmOverwrite =
    typeof options.onConfirmOverwrite === 'function'
      ? options.onConfirmOverwrite
      : (msg) => (typeof window !== 'undefined' && typeof window.confirm === 'function' ? window.confirm(msg) : false);

  const folderId = await findOrCreateBackupFolder(accessToken);
  const files = await listDriveBackupFiles(accessToken, folderId);
  const backupFile = files.find((f) => f.name === BACKUP_FILE_NAME) || null;
  const pendingFiles = files.filter((f) => f.name.startsWith(PENDING_PREFIX));

  const localEpoch = getLocalRestoreEpoch();
  const localEpochMs = parseRestoreEpochMs(localEpoch);
  const dirtyUids = getDirtyRoundUids();

  if (targetRoundId != null) {
    const targetRound = await getById('rounds', Number(targetRoundId));
    if (targetRound) {
      dirtyUids.add(ensureRoundUid(targetRound));
      markRoundDirty(ensureRoundUid(targetRound));
    }
  }

  // 원격 백업 파일 확인
  let remoteBackup = null;
  if (backupFile) {
    remoteBackup = await downloadDriveFileJson(accessToken, backupFile.id);
  }

  const remoteEpoch = remoteBackup?.restore_epoch || '';
  const remoteEpochMs = parseRestoreEpochMs(remoteEpoch);

  // 원격 복원 시점이 로컬보다 최신인 경우 덮어쓰기 보호 가드
  if (remoteBackup && remoteEpochMs > localEpochMs && remoteEpochMs > 0) {
    const hasUnsyncedLocal = dirtyUids.size > 0 || targetRoundId != null;
    if (hasUnsyncedLocal) {
      const confirmed = onConfirmOverwrite(
        '다른 기기에서 전체 복원이 실행되었습니다.\n지금 덮어쓰면 이 기기에 아직 전송되지 않은 라운드 변경 사항이 사라질 수 있습니다.\n원격 백업으로 덮어쓰시겠습니까? (취소 시 로컬 데이터 유지)'
      );
      if (!confirmed) {
        return {
          ok: false,
          abortedByUser: true,
          reason: 'local_unsynced_preserved',
          localDirtyCount: dirtyUids.size
        };
      }
    }

    await importFullDatabaseJSON(remoteBackup, { restoreEpoch: remoteEpoch });
    clearDirtyRoundUids();
    return {
      ok: true,
      mode: 'restored_from_remote_epoch',
      restoreEpoch: remoteEpoch
    };
  }

  // 1. pending 파일 병합
  let mergedPendingCount = 0;
  for (const pf of pendingFiles) {
    const pfData = await downloadDriveFileJson(accessToken, pf.id);
    if (pfData && pfData.tables) {
      await mergePayloadIntoLocalDB(pfData);
      mergedPendingCount += 1;
    }
  }

  // 2. 원격 백업 병합
  if (remoteBackup && remoteBackup.tables) {
    await mergePayloadIntoLocalDB(remoteBackup);
  }

  // 3. 병합된 전체 DB를 다시 백업 업로드
  const fullPayload = await exportFullDatabaseJSON();
  const uploaded = await uploadJsonFileToDrive(
    accessToken,
    folderId,
    BACKUP_FILE_NAME,
    fullPayload,
    backupFile ? backupFile.id : null
  );

  // 4. pending 파일 정리
  for (const pf of pendingFiles) {
    await deleteDriveFile(accessToken, pf.id);
  }

  // 5. 동기화 완료된 dirty 큐 정리
  clearDirtyRoundUids(dirtyUids);

  return {
    ok: true,
    mode: 'merged_and_synced',
    fileId: uploaded.id,
    mergedPendingCount,
    syncedAt: new Date().toISOString()
  };
}

export async function uploadPendingRoundPacket(accessToken, roundId) {
  const packet = await buildRoundPacket(roundId);
  if (!packet) throw new Error('업로드할 라운드 패킷을 생성하지 못했습니다.');
  const folderId = await findOrCreateBackupFolder(accessToken);
  const fileName = `${PENDING_PREFIX}${packet.round_uid}_${getDeviceId()}.json`;
  const uploaded = await uploadJsonFileToDrive(accessToken, folderId, fileName, packet, null);
  return { ok: true, fileId: uploaded.id, roundUid: packet.round_uid };
}

export async function syncOnRoundFinished(accessToken, roundId) {
  if (!accessToken) return { ok: false, skipped: true, reason: 'no_token' };
  const round = await getById('rounds', Number(roundId));
  if (round) {
    markRoundDirty(ensureRoundUid(round));
  }
  return runMergePendingAndSyncBackup(accessToken, { targetRoundId: Number(roundId) });
}
