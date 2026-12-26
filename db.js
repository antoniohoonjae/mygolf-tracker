/**
 * db.js (v1.1.1.0-261224)
 * IndexedDB 관리, 선택형/전체 초기화, 임시 라운딩 패킷 생성, 충돌 없는 병합 및 JSON 내보내기/가져오기 모듈
 * - app_meta 스토어 추가 (DB_VERSION = 5): restore_epoch 및 tee_code_scheme 영구 보존
 * - Tombstone 자동 정리 (180일 경과 / 최대 500건) 추가
 */

import { TEE_CODE_SCHEME_VERSION, migrateLegacyTeeCode, normalizeTeeCode } from './codes.js';

export const APP_VERSION = '1.1.1.0-261224';
export const openDB = initDB;

const DB_NAME = 'MyGolfTrackerDB';
const DB_VERSION = 5;
const DEVICE_ID_KEY = 'mygolf_device_id';
const DEVICE_SOURCES_KEY = 'mygolf_device_sources';
const TOMBSTONES_KEY = 'mygolf_tombstones';
const RESTORE_EPOCH_KEY = 'mygolf_restore_epoch';
const TEE_SCHEME_STORAGE_KEY = 'mygolf_tee_code_scheme';
const MAX_TOMBSTONES = 500;
const TOMBSTONE_MAX_AGE_MS = 180 * 24 * 60 * 60 * 1000;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function sanitizePlainObject(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (DANGEROUS_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

export function normalizePlayerInfoRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  return {
    ...rec,
    auto_save_hc: typeof rec.auto_save_hc === 'boolean' ? rec.auto_save_hc : false
  };
}

export function normalizeRoundRecord(rec) {
  if (!rec || typeof rec !== 'object') return rec;
  const isEdited = typeof rec.is_edited === 'boolean' ? rec.is_edited : false;
  const editedAt = rec.edited_at ?? rec.last_edited_at ?? null;
  return {
    ...rec,
    completed_at: rec.completed_at ?? null,
    edited_at: editedAt,
    last_edited_at: rec.last_edited_at ?? editedAt,
    is_edited: isEdited
  };
}

export function safeParseJSON(raw, fallback = null) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw, (key, value) => {
      if (DANGEROUS_KEYS.has(key)) return undefined;
      return value;
    });
  } catch {
    return fallback;
  }
}

const STORE_NAMES = [
  'player_info',
  'club_info',
  'course_info',
  'tee_info',
  'hole_info',
  'my_bag',
  'rounds',
  'hole_cards',
  'shots'
];

// app_meta 메모리 캐시 (동기 접근 폴백용)
let cachedAppMeta = {
  tee_code_scheme: null,
  restore_epoch: null
};

export async function getAppMeta(key) {
  try {
    const db = await initDB();
    return new Promise((resolve) => {
      const tx = db.transaction('app_meta', 'readonly');
      const store = tx.objectStore('app_meta');
      const req = store.get(String(key));
      req.onsuccess = () => resolve(req.result ? req.result.value : null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function setAppMeta(key, value) {
  try {
    const db = await initDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('app_meta', 'readwrite');
      const store = tx.objectStore('app_meta');
      store.put({ key: String(key), value });
      tx.oncomplete = () => {
        if (key === 'tee_code_scheme') cachedAppMeta.tee_code_scheme = value;
        if (key === 'restore_epoch') cachedAppMeta.restore_epoch = value;
        resolve(true);
      };
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    return false;
  }
}

export function getLocalTeeCodeScheme() {
  const lsRaw = Number(localStorage.getItem(TEE_SCHEME_STORAGE_KEY) || 0);
  const metaRaw = Number(cachedAppMeta.tee_code_scheme || 0);
  const maxVal = Math.max(Number.isFinite(lsRaw) ? lsRaw : 0, Number.isFinite(metaRaw) ? metaRaw : 0);
  return maxVal;
}

export function setLocalTeeCodeScheme(scheme = TEE_CODE_SCHEME_VERSION) {
  const val = Number(scheme);
  cachedAppMeta.tee_code_scheme = val;
  try {
    localStorage.setItem(TEE_SCHEME_STORAGE_KEY, String(val));
  } catch (_) {}
  setAppMeta('tee_code_scheme', val).catch(() => {});
}

export function getLocalRestoreEpoch() {
  const lsRaw = localStorage.getItem(RESTORE_EPOCH_KEY);
  if (lsRaw) return String(lsRaw);
  if (cachedAppMeta.restore_epoch) return String(cachedAppMeta.restore_epoch);
  return '';
}

export function setLocalRestoreEpoch(epoch) {
  const val = epoch !== null && epoch !== undefined && String(epoch).trim() !== '' ? String(epoch) : '';
  cachedAppMeta.restore_epoch = val || null;
  try {
    if (val) {
      localStorage.setItem(RESTORE_EPOCH_KEY, val);
    } else {
      localStorage.removeItem(RESTORE_EPOCH_KEY);
    }
  } catch (_) {}
  setAppMeta('restore_epoch', val || null).catch(() => {});
}

export function parseRestoreEpochMs(epoch) {
  if (epoch === null || epoch === undefined || epoch === '') return 0;
  const num = Number(epoch);
  if (Number.isFinite(num) && num > 0) return num;
  const parsed = new Date(epoch).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function shouldMigrateLegacyTeeCodes(payload = null) {
  if (payload && typeof payload === 'object') {
    const rawScheme = payload.tee_code_scheme ?? payload.teeCodeScheme;
    if (rawScheme !== undefined && rawScheme !== null && rawScheme !== '') {
      return Number(rawScheme) < TEE_CODE_SCHEME_VERSION;
    }
    return true;
  }
  return getLocalTeeCodeScheme() < TEE_CODE_SCHEME_VERSION;
}

export function migrateTeeCodesInTables(tables, payload = null) {
  if (!tables || typeof tables !== 'object') return tables;
  if (!shouldMigrateLegacyTeeCodes(payload)) return tables;

  if (Array.isArray(tables.tee_info)) {
    tables.tee_info = tables.tee_info.map((t) => {
      if (!t || typeof t !== 'object') return t;
      return { ...t, tee_code: migrateLegacyTeeCode(t.tee_code) };
    });
  }

  if (Array.isArray(tables.player_info)) {
    tables.player_info = tables.player_info.map((p) => {
      if (!p || typeof p !== 'object') return p;
      if (p.default_tee === null || p.default_tee === undefined || p.default_tee === '') return p;
      return { ...p, default_tee: migrateLegacyTeeCode(p.default_tee) };
    });
  }

  if (Array.isArray(tables.rounds)) {
    tables.rounds = tables.rounds.map((r) => {
      if (!r || typeof r !== 'object') return r;
      const copy = { ...r };
      for (const field of ['my_tee', 'comp1_tee', 'comp2_tee', 'comp3_tee', 'base_tee']) {
        if (copy[field] !== null && copy[field] !== undefined && copy[field] !== '') {
          copy[field] = migrateLegacyTeeCode(copy[field]);
        }
      }
      return copy;
    });
  }

  return tables;
}

export async function migrateLocalTeeCodesIfNeeded() {
  await initDB();
  const metaScheme = await getAppMeta('tee_code_scheme');
  const metaEpoch = await getAppMeta('restore_epoch');
  if (metaScheme != null) cachedAppMeta.tee_code_scheme = Number(metaScheme);
  if (metaEpoch != null) cachedAppMeta.restore_epoch = String(metaEpoch);

  if (getLocalTeeCodeScheme() >= TEE_CODE_SCHEME_VERSION) return false;

  const [tees, players, rounds] = await Promise.all([
    getAll('tee_info'),
    getAll('player_info'),
    getAll('rounds')
  ]);

  let changed = false;

  for (const t of tees) {
    const nextCode = migrateLegacyTeeCode(t.tee_code);
    if (nextCode !== t.tee_code) {
      await putRecordRaw('tee_info', { ...t, tee_code: nextCode });
      changed = true;
    }
  }

  for (const p of players) {
    if (p.default_tee !== null && p.default_tee !== undefined && p.default_tee !== '') {
      const nextTee = migrateLegacyTeeCode(p.default_tee);
      if (nextTee !== p.default_tee) {
        await putRecordRaw('player_info', { ...p, default_tee: nextTee });
        changed = true;
      }
    }
  }

  for (const r of rounds) {
    let rChanged = false;
    const copy = { ...r };
    for (const field of ['my_tee', 'comp1_tee', 'comp2_tee', 'comp3_tee', 'base_tee']) {
      if (copy[field] !== null && copy[field] !== undefined && copy[field] !== '') {
        const nextVal = migrateLegacyTeeCode(copy[field]);
        if (nextVal !== copy[field]) {
          copy[field] = nextVal;
          rChanged = true;
        }
      }
    }
    if (rChanged) {
      await putRecordRaw('rounds', copy);
      changed = true;
    }
  }

  setLocalTeeCodeScheme(TEE_CODE_SCHEME_VERSION);
  return changed;
}

let dbInstance = null;
let dbOpening = null;

export function getDeviceId() {
  let id = localStorage.getItem(DEVICE_ID_KEY);
  if (!id) {
    const rand = Math.random().toString(36).slice(2, 8);
    id = `dev_${Date.now().toString(36)}_${rand}`;
    localStorage.setItem(DEVICE_ID_KEY, id);
  }
  return id;
}

export function getDeviceSourcesMap() {
  const parsed = safeParseJSON(localStorage.getItem(DEVICE_SOURCES_KEY), {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? sanitizePlainObject(parsed) : {};
}

export function saveDeviceSourcesMap(mapObj) {
  if (!mapObj || typeof mapObj !== 'object') return;
  localStorage.setItem(DEVICE_SOURCES_KEY, JSON.stringify(mapObj));
}

export function updateDeviceSource(roundUid, deviceId = getDeviceId(), updatedAt = new Date().toISOString()) {
  if (!roundUid) return;
  const map = getDeviceSourcesMap();
  const prev = map[roundUid];
  const prevMs = parseTimeMs(prev?.updated_at);
  const nextMs = parseTimeMs(updatedAt);
  if (!prev || nextMs >= prevMs) {
    map[roundUid] = { device_id: deviceId, updated_at: updatedAt };
    saveDeviceSourcesMap(map);
  }
}

export function pruneTombstones(mapObj) {
  if (!mapObj || typeof mapObj !== 'object') return {};
  const now = Date.now();
  const entries = Object.entries(mapObj).filter(([, val]) => {
    const ts = parseTimeMs(val?.deleted_at ?? val);
    return ts === 0 || now - ts <= TOMBSTONE_MAX_AGE_MS;
  });
  if (entries.length > MAX_TOMBSTONES) {
    entries.sort((a, b) => parseTimeMs(b[1]?.deleted_at ?? b[1]) - parseTimeMs(a[1]?.deleted_at ?? a[1]));
    entries.length = MAX_TOMBSTONES;
  }
  return Object.fromEntries(entries);
}

export function getTombstones() {
  const parsed = safeParseJSON(localStorage.getItem(TOMBSTONES_KEY), {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? sanitizePlainObject(parsed) : {};
}

function saveTombstones(mapObj) {
  try {
    const pruned = pruneTombstones(mapObj);
    localStorage.setItem(TOMBSTONES_KEY, JSON.stringify(pruned));
  } catch (_) {}
}

export function recordRoundTombstone(roundUid, deletedAt = new Date().toISOString()) {
  if (!roundUid) return;
  const map = getTombstones();
  map[`round:${roundUid}`] = { deleted_at: deletedAt, device_id: getDeviceId() };
  saveTombstones(map);
}

export function recordMasterTombstone(storeName, masterKey, deletedAt = new Date().toISOString()) {
  if (!storeName || !masterKey) return;
  const map = getTombstones();
  map[`master:${storeName}:${masterKey}`] = { deleted_at: deletedAt, device_id: getDeviceId() };
  saveTombstones(map);
}

export function recordShotTombstone(roundUid, holeNo, shotNo, deletedAt = new Date().toISOString()) {
  if (!roundUid || holeNo == null || shotNo == null) return;
  const map = getTombstones();
  map[`shot:${roundUid}:${Number(holeNo)}:${Number(shotNo)}`] = {
    deleted_at: deletedAt,
    device_id: getDeviceId()
  };
  saveTombstones(map);
}

export function clearDeletedCoursesLog() {
  try {
    localStorage.removeItem('mygolf_deleted_courses_log');
  } catch (_) {}
}

export function ensureRoundUid(round) {
  if (round && round.round_uid) return round.round_uid;
  const datePart = String(round?.round_date || 'nodate').replace(/[^0-9a-zA-Z_-]/g, '');
  const teePart = String(round?.tee_id ?? '0');
  const modePart = String(round?.game_mode ?? '0');
  const createdRaw = String(round?.created_at || round?.updated_at || '');
  const createdPart = createdRaw
    ? createdRaw.replace(/[^0-9a-zA-Z_-]/g, '')
    : `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  return `rnd_${datePart}_${teePart}_${modePart}_${createdPart}`;
}

export function stampUpdatedAt(record, ts = new Date().toISOString()) {
  if (!record || typeof record !== 'object') return record;
  if (!record.created_at) record.created_at = ts;
  record.updated_at = ts;
  return record;
}

export function initDB() {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (dbOpening) return dbOpening;

  dbOpening = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      const upgradeTx = event.target.transaction;

      const ensureStore = (name, indexes = [], keyPath = 'id', autoIncrement = true) => {
        const store = db.objectStoreNames.contains(name)
          ? upgradeTx.objectStore(name)
          : db.createObjectStore(name, { keyPath, autoIncrement });
        for (const [idxName, idxPath] of indexes) {
          if (!store.indexNames.contains(idxName)) {
            store.createIndex(idxName, idxPath, { unique: false });
          }
        }
        return store;
      };

      ensureStore('player_info');
      ensureStore('club_info');
      ensureStore('course_info');
      ensureStore('tee_info', [['course_id', 'course_id']]);
      ensureStore('hole_info', [
        ['course_id', 'course_id'],
        ['tee_id', 'tee_id'],
        ['hole_no', 'hole_no']
      ]);
      ensureStore('my_bag');
      ensureStore('rounds', [
        ['round_date', 'round_date'],
        ['status', 'status'],
        ['round_uid', 'round_uid']
      ]);
      ensureStore('hole_cards', [['round_id', 'round_id']]);
      ensureStore('shots', [
        ['round_id', 'round_id'],
        ['hole_card_id', 'hole_card_id']
      ]);
      ensureStore('app_meta', [], 'key', false);
    };

    request.onsuccess = (event) => {
      dbInstance = event.target.result;
      dbInstance.onversionchange = () => {
        dbInstance.close();
        dbInstance = null;
        dbOpening = null;
      };
      dbOpening = null;
      resolve(dbInstance);
    };

    request.onblocked = () => {
      console.warn('[DB] 다른 탭이 이전 버전 DB를 사용 중입니다. 해당 탭을 닫아 주세요.');
    };

    request.onerror = (event) => {
      dbOpening = null;
      reject(event.target.error || new Error('IndexedDB 초기화 실패'));
    };
  });

  return dbOpening;
}

export function closeDBInstance() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
  dbOpening = null;
}

export function deleteIndexedDBDatabase() {
  closeDBInstance();
  return new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error || new Error('MyGolfTrackerDB 삭제 실패'));
    req.onblocked = () => resolve(true);
  });
}

export async function resetIndexedDBOnly() {
  await deleteIndexedDBDatabase();
  cachedAppMeta = { tee_code_scheme: null, restore_epoch: null };
  await initDB();
  await seedInitialData();
  setLocalTeeCodeScheme(TEE_CODE_SCHEME_VERSION);
  return { ok: true, mode: 'indexeddb_only' };
}

export function resetLocalStorageOnly() {
  const savedDeviceId = localStorage.getItem(DEVICE_ID_KEY);
  const savedTeeScheme = localStorage.getItem(TEE_SCHEME_STORAGE_KEY) || cachedAppMeta.tee_code_scheme;
  const savedRestoreEpoch = localStorage.getItem(RESTORE_EPOCH_KEY) || cachedAppMeta.restore_epoch;
  localStorage.clear();
  if (savedDeviceId) {
    try { localStorage.setItem(DEVICE_ID_KEY, savedDeviceId); } catch (_) {}
  }
  if (savedTeeScheme) {
    try { localStorage.setItem(TEE_SCHEME_STORAGE_KEY, String(savedTeeScheme)); } catch (_) {}
  }
  if (savedRestoreEpoch) {
    try { localStorage.setItem(RESTORE_EPOCH_KEY, String(savedRestoreEpoch)); } catch (_) {}
  }
  return { ok: true, mode: 'localstorage_only' };
}

export async function resetAllLocalData() {
  await deleteIndexedDBDatabase();
  cachedAppMeta = { tee_code_scheme: null, restore_epoch: null };
  localStorage.clear();
  await initDB();
  await seedInitialData();
  setLocalTeeCodeScheme(TEE_CODE_SCHEME_VERSION);
  return { ok: true, mode: 'all' };
}

export async function getAll(storeName) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function getById(storeName, id) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.get(Number(id));
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });
}

export async function getByIndex(storeName, indexName, key) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const index = store.index(indexName);
    const req = index.getAll(key);
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

export async function addRecord(storeName, record) {
  const db = await initDB();
  const copy = { ...record };
  delete copy.id;
  stampUpdatedAt(copy);

  return new Promise((resolve, reject) => {
    let resultKey;
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.add(copy);
    req.onsuccess = () => { resultKey = req.result; };
    tx.oncomplete = () => resolve(resultKey);
    tx.onerror = () => reject(tx.error || req.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
  });
}

export async function putRecord(storeName, record) {
  const db = await initDB();
  const copy = { ...record };
  stampUpdatedAt(copy);

  return new Promise((resolve, reject) => {
    let resultKey;
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(copy);
    req.onsuccess = () => { resultKey = req.result; };
    tx.oncomplete = () => resolve(resultKey);
    tx.onerror = () => reject(tx.error || req.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
  });
}

export async function putRecordRaw(storeName, record) {
  const db = await initDB();
  const cleanRecord = sanitizePlainObject(record);
  return new Promise((resolve, reject) => {
    let resultKey;
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(cleanRecord);
    req.onsuccess = () => { resultKey = req.result; };
    tx.oncomplete = () => resolve(resultKey);
    tx.onerror = () => reject(tx.error || req.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
  });
}

export async function deleteRecord(storeName, id) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(Number(id));
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
  });
}

export async function clearStore(storeName) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('트랜잭션이 중단되었습니다.'));
  });
}

export async function seedInitialData() {
  const db = await initDB();
  const metaScheme = await getAppMeta('tee_code_scheme');
  const metaEpoch = await getAppMeta('restore_epoch');
  if (metaScheme != null) cachedAppMeta.tee_code_scheme = Number(metaScheme);
  if (metaEpoch != null) cachedAppMeta.restore_epoch = String(metaEpoch);

  const existingPlayers = await getAll('player_info');
  if (!existingPlayers || existingPlayers.length === 0) {
    await putRecord('player_info', {
      id: 1,
      player_name: '',
      handicap: 0,
      default_tee: null,
      gender: '',
      auto_save_hc: false
    });
  }
  return db;
}

export async function createNewRound(roundInput) {
  await initDB();
  const nowIso = new Date().toISOString();

  const allTees = await getAll('tee_info');
  const tee = allTees.find((t) => Number(t.id) === Number(roundInput.tee_id));
  const courseId = tee ? tee.course_id : null;

  const allHoles = await getAll('hole_info');
  let courseHoles = allHoles.filter(
    (h) => h.tee_id != null && Number(h.tee_id) === Number(roundInput.tee_id)
  );
  if (courseHoles.length === 0 && courseId != null) {
    courseHoles = allHoles.filter(
      (h) => h.course_id != null && Number(h.course_id) === Number(courseId)
    );
  }
  courseHoles.sort((a, b) => Number(a.hole_no) - Number(b.hole_no));

  if (courseHoles.length === 0) {
    courseHoles = Array.from({ length: 18 }, (_, idx) => ({
      hole_no: idx + 1,
      par: 4,
      handicap: idx + 1,
      distance: 350
    }));
  }

  const startTimeRaw = String(roundInput.start_time || '').trim();
  const normalizedStartTime = /^\d{2}:\d{2}$/.test(startTimeRaw) ? startTimeRaw : '08:00';

  const roundRecord = {
    tee_id: Number(roundInput.tee_id),
    course_id: courseId != null ? Number(courseId) : null,
    round_date: roundInput.round_date,
    start_time: normalizedStartTime,
    game_mode: Number(roundInput.game_mode ?? 1),
    my_handi: Number(roundInput.my_handi ?? 0),
    my_tee: normalizeTeeCode(roundInput.my_tee),
    comp1_id: roundInput.comp1_id ?? null,
    comp1_handi: roundInput.comp1_handi ?? null,
    comp1_tee: roundInput.comp1_id ? normalizeTeeCode(roundInput.comp1_tee) : null,
    comp2_id: roundInput.comp2_id ?? null,
    comp2_handi: roundInput.comp2_handi ?? null,
    comp2_tee: roundInput.comp2_id ? normalizeTeeCode(roundInput.comp2_tee) : null,
    comp3_id: roundInput.comp3_id ?? null,
    comp3_handi: roundInput.comp3_handi ?? null,
    comp3_tee: roundInput.comp3_id ? normalizeTeeCode(roundInput.comp3_tee) : null,
    include_in_stats:
      typeof roundInput.include_in_stats === 'boolean' ? roundInput.include_in_stats : true,
    weather: Number(roundInput.weather ?? 1),
    memo: roundInput.memo || '',
    status: 1,
    completed_at: null,
    edited_at: null,
    last_edited_at: null,
    is_edited: false,
    created_at: nowIso,
    updated_at: nowIso
  };
  roundRecord.round_uid = ensureRoundUid(roundRecord);

  const roundId = await addRecord('rounds', roundRecord);
  updateDeviceSource(roundRecord.round_uid, getDeviceId(), nowIso);

  for (const h of courseHoles) {
    const holeNo = Number(h.hole_no);
    await addRecord('hole_cards', {
      round_id: Number(roundId),
      hole_no: holeNo,
      par: Number(h.par ?? 4),
      handicap: Number(h.handicap ?? holeNo),
      distance: Number(h.distance ?? 350),
      my_score: null,
      comp1_score: null,
      comp2_score: null,
      comp3_score: null,
      my_game_handi: 0,
      comp1_game_handi: 0,
      comp2_game_handi: 0,
      comp3_game_handi: 0,
      my_partner: null,
      manual_adj: 0,
      putts: null,
      penalty_strokes: 0,
      fir: null,
      gir: null,
      created_at: nowIso,
      updated_at: nowIso
    });
  }

  return roundId;
}

export async function buildRoundPacket(roundId) {
  await initDB();
  const round = await getById('rounds', roundId);
  if (!round) return null;

  const nowIso = new Date().toISOString();
  if (!round.round_uid) {
    round.round_uid = ensureRoundUid(round);
    await putRecordRaw('rounds', round);
  }
  if (!round.updated_at) round.updated_at = round.created_at || nowIso;

  const allHoleCards = await getAll('hole_cards');
  const roundHoleCards = allHoleCards
    .filter((hc) => Number(hc.round_id) === Number(round.id))
    .map((hc) => ({
      ...hc,
      _round_uid: round.round_uid,
      updated_at: hc.updated_at || round.updated_at
    }));

  const hcIdSet = new Set(roundHoleCards.map((hc) => Number(hc.id)));
  const allShots = await getAll('shots');
  const roundShots = allShots
    .filter((s) => Number(s.round_id) === Number(round.id) || hcIdSet.has(Number(s.hole_card_id)))
    .map((s) => ({
      ...s,
      round_id: Number(round.id),
      _round_uid: round.round_uid,
      updated_at: s.updated_at || round.updated_at
    }));

  const [players, clubs, courses, tees, holes, myBag] = await Promise.all([
    getAll('player_info'),
    getAll('club_info'),
    getAll('course_info'),
    getAll('tee_info'),
    getAll('hole_info'),
    getAll('my_bag')
  ]);

  const devId = getDeviceId();
  const deviceSources = {
    [round.round_uid]: {
      device_id: devId,
      updated_at: round.updated_at
    }
  };

  return {
    app_version: APP_VERSION,
    device_id: devId,
    exported_at: nowIso,
    round_uid: round.round_uid,
    tee_code_scheme: TEE_CODE_SCHEME_VERSION,
    restore_epoch: getLocalRestoreEpoch() || null,
    device_sources: deviceSources,
    tombstones: getTombstones(),
    tables: {
      rounds: [{ ...round }],
      hole_cards: roundHoleCards,
      shots: roundShots,
      player_info: players,
      club_info: clubs,
      course_info: courses,
      tee_info: tees,
      hole_info: holes,
      my_bag: myBag
    }
  };
}

function parseTimeMs(val) {
  if (!val) return 0;
  const n = Number(val);
  if (!Number.isNaN(n) && n > 0) return n;
  const t = new Date(val).getTime();
  return Number.isNaN(t) ? 0 : t;
}

function extractPlayerName(rec) {
  if (!rec || typeof rec !== 'object') return '';
  const unified = String(rec.player_name || '').trim();
  if (unified) return unified;
  const legacy = `${rec.second_name || ''}${rec.first_name || ''}`.trim();
  if (legacy) return legacy;
  return String(rec.name || '').trim();
}

function computeRoundCompleteness(cards = [], shots = []) {
  let scoredHoles = 0;
  let scoreSum = 0;
  let maxCardMs = 0;
  for (const hc of cards) {
    if (hc.my_score !== null && hc.my_score !== undefined && hc.my_score !== '') {
      scoredHoles += 1;
      scoreSum += Number(hc.my_score) || 0;
    }
    const ms = parseTimeMs(hc.updated_at || hc.created_at);
    if (ms > maxCardMs) maxCardMs = ms;
  }
  let maxShotMs = 0;
  for (const s of shots) {
    const ms = parseTimeMs(s.updated_at || s.created_at);
    if (ms > maxShotMs) maxShotMs = ms;
  }
  return {
    scoredHoles,
    scoreSum,
    shotCount: shots.length,
    latestActivityMs: Math.max(maxCardMs, maxShotMs)
  };
}

function pickNewerRecord(localRec, incomingRec, isRound = false, roundMeta = null) {
  const localMs = parseTimeMs(localRec.updated_at || localRec.created_at);
  const incMs = parseTimeMs(incomingRec.updated_at || incomingRec.created_at);

  if (isRound && roundMeta) {
    const locStatus = Number(localRec.status || 1);
    const incStatus = Number(incomingRec.status || 1);
    const locComp = roundMeta.local;
    const incComp = roundMeta.incoming;

    const locHasData = locComp.scoredHoles > 0 || locComp.shotCount > 0;
    const incHasData = incComp.scoredHoles > 0 || incComp.shotCount > 0;
    if (locStatus === 2 && locHasData && !incHasData) return { ...localRec };
    if (incStatus === 2 && incHasData && !locHasData) return { ...incomingRec, id: localRec.id };

    if (Math.abs(incMs - localMs) <= 1000 || (locStatus === 2 && incStatus === 2)) {
      if (incComp.scoredHoles !== locComp.scoredHoles) {
        return incComp.scoredHoles > locComp.scoredHoles
          ? { ...incomingRec, id: localRec.id }
          : { ...localRec };
      }
      if (incComp.shotCount !== locComp.shotCount) {
        return incComp.shotCount > locComp.shotCount
          ? { ...incomingRec, id: localRec.id }
          : { ...localRec };
      }
      if (incComp.latestActivityMs !== locComp.latestActivityMs) {
        return incComp.latestActivityMs > locComp.latestActivityMs
          ? { ...incomingRec, id: localRec.id }
          : { ...localRec };
      }
      if (incStatus === 2 && locStatus !== 2) return { ...incomingRec, id: localRec.id };
    }
  }

  if (!isRound && 'hole_no' in localRec && 'my_score' in localRec) {
    const locEmpty = localRec.my_score === null || localRec.my_score === undefined || localRec.my_score === '';
    const incEmpty = incomingRec.my_score === null || incomingRec.my_score === undefined || incomingRec.my_score === '';
    if (locEmpty && !incEmpty && incMs >= localMs - 1000) return { ...incomingRec, id: localRec.id };
    if (!locEmpty && incEmpty && localMs >= incMs - 1000) return { ...localRec };
  }

  if ('default_tee' in localRec || 'default_tee' in incomingRec) {
    const locTee = normalizeTeeCode(localRec.default_tee);
    const incTee = normalizeTeeCode(incomingRec.default_tee);
    if (locTee !== null && incTee === null) {
      const locName = extractPlayerName(localRec);
      const incName = extractPlayerName(incomingRec);
      return Number(localRec.id) === 1 && !locName && incName
        ? { ...incomingRec, id: localRec.id, player_name: incName, default_tee: locTee }
        : incMs > localMs + 1000
        ? { ...incomingRec, id: localRec.id, player_name: incName || locName, default_tee: locTee }
        : { ...localRec, player_name: locName || incName, default_tee: locTee };
    }
  }

  if (
    Number(localRec.id) === 1 &&
    ('player_name' in localRec || 'player_name' in incomingRec || 'second_name' in localRec || 'second_name' in incomingRec || 'name' in localRec || 'name' in incomingRec)
  ) {
    const locName = extractPlayerName(localRec);
    const incName = extractPlayerName(incomingRec);
    if (locName && !incName) return { ...localRec, player_name: locName };
    if (!locName && incName) return { ...incomingRec, id: localRec.id, player_name: incName };
  }

  if (incMs > localMs + 1000) return { ...incomingRec, id: localRec.id };
  if (localMs > incMs + 1000) return { ...localRec };

  if (isRound) {
    const locStatus = Number(localRec.status || 1);
    const incStatus = Number(incomingRec.status || 1);
    if (incStatus === 2 && locStatus !== 2) return { ...incomingRec, id: localRec.id };
  }

  const merged = { ...localRec };
  for (const [k, v] of Object.entries(incomingRec)) {
    if (k === 'id') continue;
    if ((merged[k] === null || merged[k] === undefined || merged[k] === '') && v !== null && v !== undefined && v !== '') {
      merged[k] = v;
    }
  }
  return merged;
}

function normalizeMasterName(val) {
  return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function getMasterKey(storeName, rec) {
  if (!rec) return null;
  switch (storeName) {
    case 'player_info': {
      if (Number(rec.id) === 1) return 'player_self_1';
      const fullName = normalizeMasterName(extractPlayerName(rec));
      if (!fullName) return rec.id != null ? `player_empty_${rec.id}` : null;
      const phone = normalizeMasterName(rec.phone || '');
      return `player_${fullName}_${phone}`;
    }
    case 'club_info': {
      const code = normalizeMasterName(rec.club_code || '');
      const name = normalizeMasterName(rec.club_name || rec.name || '');
      return `club_${code || name}`;
    }
    case 'course_info': {
      const clubId = rec.club_id ?? '';
      const courseName = normalizeMasterName(rec.course_name || rec.name || '');
      const holeCount = Number(rec.hole_count || 18);
      return `course_club${clubId}_${courseName}_h${holeCount}`;
    }
    case 'tee_info': {
      const courseId = rec.course_id ?? '';
      const teeKey = normalizeMasterName(rec.tee_code ?? rec.tee_name ?? rec.tee_color ?? '');
      return `tee_course${courseId}_${teeKey}`;
    }
    case 'hole_info': {
      const teeId = rec.tee_id ?? '';
      const courseId = rec.course_id ?? '';
      const holeNo = Number(rec.hole_no || '');
      return `hole_tee${teeId}_course${courseId}_h${holeNo}`;
    }
    case 'my_bag': {
      const clubCode = normalizeMasterName(rec.club_code || rec.club_info_id || '');
      const model = normalizeMasterName(rec.brand_model || rec.club_alias || '');
      return `bag_${clubCode}_${model}`;
    }
    default:
      return null;
  }
}

export async function deduplicateMasterData() {
  const order = ['club_info', 'course_info', 'tee_info', 'hole_info', 'player_info', 'my_bag'];
  const idMaps = {
    club_info: new Map(),
    course_info: new Map(),
    tee_info: new Map(),
    hole_info: new Map(),
    player_info: new Map(),
    my_bag: new Map()
  };
  let removedCount = 0;

  for (const store of order) {
    const rows = await getAll(store);
    rows.sort((a, b) => Number(a.id || 0) - Number(b.id || 0));
    const keyToKeeper = new Map();

    for (const row of rows) {
      const copy = { ...row };
      if (store === 'course_info' && copy.club_id != null && idMaps.club_info.has(Number(copy.club_id))) {
        copy.club_id = idMaps.club_info.get(Number(copy.club_id));
      }
      if (store === 'tee_info' && copy.course_id != null && idMaps.course_info.has(Number(copy.course_id))) {
        copy.course_id = idMaps.course_info.get(Number(copy.course_id));
      }
      if (store === 'hole_info') {
        if (copy.course_id != null && idMaps.course_info.has(Number(copy.course_id))) {
          copy.course_id = idMaps.course_info.get(Number(copy.course_id));
        }
        if (copy.tee_id != null && idMaps.tee_info.has(Number(copy.tee_id))) {
          copy.tee_id = idMaps.tee_info.get(Number(copy.tee_id));
        }
      }
      if (store === 'my_bag' && copy.club_info_id != null && idMaps.club_info.has(Number(copy.club_info_id))) {
        copy.club_info_id = idMaps.club_info.get(Number(copy.club_info_id));
      }

      const key = getMasterKey(store, copy);
      if (!key) continue;

      if (!keyToKeeper.has(key)) {
        keyToKeeper.set(key, copy);
        idMaps[store].set(Number(row.id), copy.id);
        if (
          copy.club_id !== row.club_id ||
          copy.course_id !== row.course_id ||
          copy.tee_id !== row.tee_id ||
          copy.club_info_id !== row.club_info_id
        ) {
          await putRecordRaw(store, copy);
        }
      } else {
        const keeper = keyToKeeper.get(key);
        const merged = pickNewerRecord(keeper, copy, false);
        merged.id = keeper.id;
        await putRecordRaw(store, merged);
        keyToKeeper.set(key, merged);
        idMaps[store].set(Number(row.id), keeper.id);
        await deleteRecord(store, row.id);
        removedCount += 1;
      }
    }
  }

  const rounds = await getAll('rounds');
  for (const r of rounds) {
    let changed = false;
    const copy = { ...r };
    if (copy.tee_id != null && idMaps.tee_info.has(Number(copy.tee_id))) {
      const mapped = idMaps.tee_info.get(Number(copy.tee_id));
      if (mapped !== copy.tee_id) { copy.tee_id = mapped; changed = true; }
    }
    if (copy.course_id != null && idMaps.course_info.has(Number(copy.course_id))) {
      const mapped = idMaps.course_info.get(Number(copy.course_id));
      if (mapped !== copy.course_id) { copy.course_id = mapped; changed = true; }
    }
    if (changed) await putRecordRaw('rounds', copy);
  }
  return removedCount;
}

export async function mergePayloadIntoLocalDB(payload) {
  if (!payload || !payload.tables) {
    throw new Error('병합할 데이터 형식이 올바르지 않습니다.');
  }

  const localTombstones = getTombstones();
  const incTombstones = payload.tombstones && typeof payload.tombstones === 'object' ? payload.tombstones : {};
  for (const [tk, tv] of Object.entries(incTombstones)) {
    const prev = localTombstones[tk];
    if (!prev || parseTimeMs(tv?.deleted_at) > parseTimeMs(prev?.deleted_at)) {
      localTombstones[tk] = tv;
    }
  }
  saveTombstones(localTombstones);

  const localSources = getDeviceSourcesMap();
  const incSources = payload.device_sources && typeof payload.device_sources === 'object' ? payload.device_sources : {};
  for (const [rUid, info] of Object.entries(incSources)) {
    const prev = localSources[rUid];
    if (!prev || parseTimeMs(info?.updated_at) >= parseTimeMs(prev?.updated_at)) {
      localSources[rUid] = info;
    }
  }
  saveDeviceSourcesMap(localSources);

  const clonedTables = {};
  for (const [k, v] of Object.entries(payload.tables)) {
    clonedTables[k] = Array.isArray(v) ? v.map((row) => (row && typeof row === 'object' ? { ...row } : row)) : v;
  }
  const incTables = migrateTeeCodesInTables(clonedTables, payload);
  const masterStores = ['club_info', 'course_info', 'tee_info', 'hole_info', 'player_info', 'my_bag'];

  const idMaps = {};
  for (const store of masterStores) {
    idMaps[store] = new Map();
    const existing = await getAll(store);
    const keyToExisting = new Map();
    for (const item of existing) {
      const mk = getMasterKey(store, item);
      if (mk && !keyToExisting.has(mk)) keyToExisting.set(mk, item);
    }

    for (const incItem of incTables[store] || []) {
      const oldId = incItem.id;
      const copy = { ...incItem };
      if (store === 'course_info' && copy.club_id && idMaps.club_info?.has(Number(copy.club_id))) {
        copy.club_id = idMaps.club_info.get(Number(copy.club_id));
      }
      if (store === 'tee_info' && copy.course_id && idMaps.course_info?.has(Number(copy.course_id))) {
        copy.course_id = idMaps.course_info.get(Number(copy.course_id));
      }
      if (store === 'hole_info') {
        if (copy.course_id && idMaps.course_info?.has(Number(copy.course_id))) {
          copy.course_id = idMaps.course_info.get(Number(copy.course_id));
        }
        if (copy.tee_id && idMaps.tee_info?.has(Number(copy.tee_id))) {
          copy.tee_id = idMaps.tee_info.get(Number(copy.tee_id));
        }
      }
      if (store === 'my_bag' && copy.club_info_id && idMaps.club_info?.has(Number(copy.club_info_id))) {
        copy.club_info_id = idMaps.club_info.get(Number(copy.club_info_id));
      }

      if (store === 'player_info') {
        const extractedName = extractPlayerName(copy);
        if (!String(copy.player_name || '').trim() && extractedName) copy.player_name = extractedName;
        delete copy.second_name;
        delete copy.first_name;
        if (typeof copy.auto_save_hc !== 'boolean') copy.auto_save_hc = false;
        if (Number(copy.id) !== 1 && !normalizeMasterName(extractedName)) continue;
      }

      const mk = getMasterKey(store, copy);
      const tomb = mk ? localTombstones[`master:${store}:${mk}`] : null;
      const incTs = parseTimeMs(copy.updated_at || copy.created_at);
      if (tomb && parseTimeMs(tomb.deleted_at) >= incTs) {
        const matchedExisting = mk ? keyToExisting.get(mk) : null;
        if (matchedExisting && parseTimeMs(tomb.deleted_at) >= parseTimeMs(matchedExisting.updated_at || matchedExisting.created_at)) {
          await deleteRecord(store, matchedExisting.id);
          keyToExisting.delete(mk);
        }
        continue;
      }

      const matched = mk ? keyToExisting.get(mk) : null;
      if (matched) {
        const updated = pickNewerRecord(matched, copy, false);
        updated.id = matched.id;
        await putRecordRaw(store, updated);
        keyToExisting.set(mk, updated);
        if (oldId !== undefined) idMaps[store].set(Number(oldId), matched.id);
      } else {
        delete copy.id;
        const newId = await putRecordRaw(store, copy);
        copy.id = newId;
        if (mk) keyToExisting.set(mk, copy);
        if (oldId !== undefined) idMaps[store].set(Number(oldId), newId);
      }
    }
  }

  const [existingRounds, existingCards, existingShots] = await Promise.all([
    getAll('rounds'),
    getAll('hole_cards'),
    getAll('shots')
  ]);

  const uidToLocalRound = new Map();
  const oldRoundIdToUid = new Map();

  for (const r of existingRounds) {
    const uid = ensureRoundUid(r);
    if (!r.round_uid) {
      r.round_uid = uid;
      await putRecordRaw('rounds', r);
    }
    uidToLocalRound.set(uid, r);
  }

  const incRoundIdToUidPre = new Map();
  for (const incRound of incTables.rounds || []) {
    const uid = ensureRoundUid(incRound);
    if (incRound.id !== undefined) incRoundIdToUidPre.set(Number(incRound.id), uid);
  }

  const incCardsByUid = new Map();
  for (const ic of incTables.hole_cards || []) {
    const rUid = ic._round_uid || incRoundIdToUidPre.get(Number(ic.round_id)) || `round_${ic.round_id}`;
    if (!incCardsByUid.has(rUid)) incCardsByUid.set(rUid, []);
    incCardsByUid.get(rUid).push(ic);
  }

  const incShotsByUid = new Map();
  for (const is of incTables.shots || []) {
    const rUid = is._round_uid || incRoundIdToUidPre.get(Number(is.round_id)) || `round_${is.round_id}`;
    if (!incShotsByUid.has(rUid)) incShotsByUid.set(rUid, []);
    incShotsByUid.get(rUid).push(is);
  }

  const localCardsByRoundId = new Map();
  for (const hc of existingCards) {
    const rid = Number(hc.round_id);
    if (!localCardsByRoundId.has(rid)) localCardsByRoundId.set(rid, []);
    localCardsByRoundId.get(rid).push(hc);
  }
  const localCardIdToObj = new Map(existingCards.map((hc) => [Number(hc.id), hc]));

  const localShotsByRoundId = new Map();
  for (const s of existingShots) {
    const linked = localCardIdToObj.get(Number(s.hole_card_id));
    const rawRid = s.round_id ?? linked?.round_id;
    if (rawRid === null || rawRid === undefined || rawRid === '') continue;
    const rid = Number(rawRid);
    if (!Number.isFinite(rid)) continue;
    if (!localShotsByRoundId.has(rid)) localShotsByRoundId.set(rid, []);
    localShotsByRoundId.get(rid).push(s);
  }

  for (const incRound of incTables.rounds || []) {
    const uid = ensureRoundUid(incRound);
    if (incRound.id !== undefined) oldRoundIdToUid.set(Number(incRound.id), uid);

    const tomb = localTombstones[`round:${uid}`];
    if (tomb && parseTimeMs(tomb.deleted_at) >= parseTimeMs(incRound.updated_at || incRound.created_at)) {
      continue;
    }

    const remapped = normalizeRoundRecord({ ...incRound, round_uid: uid });
    if (remapped.tee_id && idMaps.tee_info?.has(Number(remapped.tee_id))) {
      remapped.tee_id = idMaps.tee_info.get(Number(remapped.tee_id));
    }
    if (remapped.course_id && idMaps.course_info?.has(Number(remapped.course_id))) {
      remapped.course_id = idMaps.course_info.get(Number(remapped.course_id));
    }
    for (const cKey of ['comp1_id', 'comp2_id', 'comp3_id']) {
      if (remapped[cKey] && idMaps.player_info?.has(Number(remapped[cKey]))) {
        remapped[cKey] = idMaps.player_info.get(Number(remapped[cKey]));
      }
    }

    const existing = uidToLocalRound.get(uid);
    if (existing) {
      const roundMeta = {
        local: computeRoundCompleteness(
          localCardsByRoundId.get(Number(existing.id)) || [],
          localShotsByRoundId.get(Number(existing.id)) || []
        ),
        incoming: computeRoundCompleteness(
          incCardsByUid.get(uid) || [],
          incShotsByUid.get(uid) || []
        )
      };
      const winner = pickNewerRecord(existing, remapped, true, roundMeta);
      await putRecordRaw('rounds', winner);
      uidToLocalRound.set(uid, winner);
      const srcDev = winner === existing ? getDeviceId() : incSources[uid]?.device_id || payload.device_id || getDeviceId();
      updateDeviceSource(uid, srcDev, winner.updated_at || new Date().toISOString());
    } else {
      delete remapped.id;
      const newId = await putRecordRaw('rounds', remapped);
      const createdRound = { ...remapped, id: newId };
      uidToLocalRound.set(uid, createdRound);
      updateDeviceSource(uid, incSources[uid]?.device_id || payload.device_id || getDeviceId(), createdRound.updated_at || new Date().toISOString());
    }
  }

  for (const [uid, localRoundToDel] of Array.from(uidToLocalRound.entries())) {
    const tomb = localTombstones[`round:${uid}`];
    if (tomb && parseTimeMs(tomb.deleted_at) >= parseTimeMs(localRoundToDel.updated_at || localRoundToDel.created_at)) {
      const delRoundId = Number(localRoundToDel.id);
      const delCards = localCardsByRoundId.get(delRoundId) || [];
      const delShots = localShotsByRoundId.get(delRoundId) || [];
      for (const ds of delShots) await deleteRecord('shots', ds.id);
      for (const dc of delCards) await deleteRecord('hole_cards', dc.id);
      await deleteRecord('rounds', delRoundId);
      uidToLocalRound.delete(uid);
    }
  }

  const cardKeyToLocal = new Map();
  const oldCardIdToKey = new Map();

  for (const hc of existingCards) {
    const parentRound = existingRounds.find((r) => Number(r.id) === Number(hc.round_id));
    const rUid = parentRound ? ensureRoundUid(parentRound) : `round_${hc.round_id}`;
    cardKeyToLocal.set(`${rUid}__h${hc.hole_no}`, hc);
  }

  const allRoundsAfter = await getAll('rounds');
  const uidToNewRoundId = new Map(allRoundsAfter.map((r) => [ensureRoundUid(r), r.id]));
  const uidToRoundAfter = new Map(allRoundsAfter.map((r) => [ensureRoundUid(r), r]));

  for (const incCard of incTables.hole_cards || []) {
    const rUid = incCard._round_uid || oldRoundIdToUid.get(Number(incCard.round_id)) || `round_${incCard.round_id}`;
    const cKey = `${rUid}__h${incCard.hole_no}`;
    if (incCard.id !== undefined) oldCardIdToKey.set(Number(incCard.id), cKey);

    const targetRoundId = uidToNewRoundId.get(rUid);
    if (!targetRoundId) continue;
    const roundTomb = localTombstones[`round:${rUid}`];
    if (roundTomb && parseTimeMs(roundTomb.deleted_at) >= parseTimeMs(incCard.updated_at || incCard.created_at)) continue;

    const parentAfter = uidToRoundAfter.get(rUid);
    const copy = { ...incCard, round_id: targetRoundId };
    if (!copy.updated_at && parentAfter?.updated_at) copy.updated_at = parentAfter.updated_at;
    delete copy._round_uid;

    const existing = cardKeyToLocal.get(cKey);
    if (existing) {
      const winner = pickNewerRecord(existing, copy, false);
      await putRecordRaw('hole_cards', winner);
      cardKeyToLocal.set(cKey, winner);
      localCardIdToObj.set(Number(existing.id), winner);
    } else {
      delete copy.id;
      const newId = await putRecordRaw('hole_cards', copy);
      const createdObj = { ...copy, id: newId };
      cardKeyToLocal.set(cKey, createdObj);
      localCardIdToObj.set(Number(newId), createdObj);
    }
  }

  const incShotsByCardKey = new Map();
  for (const incShot of incTables.shots || []) {
    const cKey = oldCardIdToKey.get(Number(incShot.hole_card_id));
    const rUid = incShot._round_uid || oldRoundIdToUid.get(Number(incShot.round_id)) || (cKey ? cKey.split('__h')[0] : `round_${incShot.round_id}`);
    const matchedCard = cKey ? cardKeyToLocal.get(cKey) : null;
    const rawHolePart = incShot.hole_no ?? matchedCard?.hole_no ?? '';
    const hasValidHole = rawHolePart !== '' && rawHolePart !== null && rawHolePart !== undefined;
    if (!cKey && !hasValidHole) continue;
    const effectiveCardKey = cKey || `${rUid}__h${rawHolePart}`;
    if (!incShotsByCardKey.has(effectiveCardKey)) incShotsByCardKey.set(effectiveCardKey, []);
    incShotsByCardKey.get(effectiveCardKey).push({ incShot, rUid, matchedCard, holePart: rawHolePart });
  }

  const localShotsByCardKey = new Map();
  for (const s of existingShots) {
    const linkedCard = localCardIdToObj.get(Number(s.hole_card_id));
    const effectiveRoundId = s.round_id ?? linkedCard?.round_id;
    const parentRound = existingRounds.find((r) => Number(r.id) === Number(effectiveRoundId));
    const rUid = parentRound ? ensureRoundUid(parentRound) : `round_${effectiveRoundId}`;
    const rawHolePart = s.hole_no ?? linkedCard?.hole_no ?? '';
    if (rawHolePart === '' || rawHolePart === null || rawHolePart === undefined) continue;
    const cKey = `${rUid}__h${rawHolePart}`;
    if (!localShotsByCardKey.has(cKey)) localShotsByCardKey.set(cKey, []);
    localShotsByCardKey.get(cKey).push(s);
  }

  for (const [cKey, incEntries] of incShotsByCardKey.entries()) {
    const matchedCard = cardKeyToLocal.get(cKey);
    const rUid = incEntries[0]?.rUid || cKey.split('__h')[0];
    const targetRoundId = uidToNewRoundId.get(rUid);
    if (!targetRoundId || !matchedCard) continue;

    const parentAfter = uidToRoundAfter.get(rUid);
    const localList = localShotsByCardKey.get(cKey) || [];
    const incList = incEntries.map((e) => e.incShot);

    const localMaxMs = localList.reduce((m, s) => Math.max(m, parseTimeMs(s.updated_at || s.created_at)), 0);
    const incMaxMs = incList.reduce((m, s) => Math.max(m, parseTimeMs(s.updated_at || s.created_at)), 0);
    const cardMs = parseTimeMs(matchedCard.updated_at || matchedCard.created_at);
    const incCardRaw = (incTables.hole_cards || []).find(
      (ic) => (ic._round_uid || oldRoundIdToUid.get(Number(ic.round_id))) === rUid && Number(ic.hole_no) === Number(matchedCard.hole_no)
    );
    const incCardMs = parseTimeMs(incCardRaw?.updated_at || incCardRaw?.created_at);

    const effectiveLocalMs = Math.max(localMaxMs, cardMs);
    const effectiveIncMs = Math.max(incMaxMs, incCardMs);

    const legacyShotTombstones = localTombstones?.shots && typeof localTombstones.shots === 'object' ? localTombstones.shots : {};
    const isShotTombstoned = (incShot) => {
      const hasShotNo = incShot.shot_no !== null && incShot.shot_no !== undefined && incShot.shot_no !== '';
      if (!hasShotNo) return false;
      const shotCoord = `${rUid}:${matchedCard.hole_no}:${Number(incShot.shot_no)}`;
      const flatTombEntry = localTombstones[`shot:${shotCoord}`] ?? null;
      const legacyTombEntry = legacyShotTombstones[shotCoord] ?? null;
      const tombDeletedAt = flatTombEntry?.deleted_at ?? flatTombEntry ?? legacyTombEntry?.deleted_at ?? legacyTombEntry ?? null;
      const incShotMs = parseTimeMs(incShot.updated_at || incShot.created_at);
      return Boolean(tombDeletedAt && parseTimeMs(tombDeletedAt) >= incShotMs);
    };

    if (localList.length > 0 && effectiveIncMs > effectiveLocalMs + 1000) {
      for (const ls of localList) await deleteRecord('shots', ls.id);
      for (const incShot of incList) {
        if (isShotTombstoned(incShot)) continue;
        const copy = {
          ...incShot,
          round_id: targetRoundId,
          hole_card_id: matchedCard.id,
          updated_at: incShot.updated_at || parentAfter?.updated_at || new Date().toISOString()
        };
        delete copy._round_uid;
        delete copy.id;
        if (copy.club_info_id && idMaps.club_info?.has(Number(copy.club_info_id))) {
          copy.club_info_id = idMaps.club_info.get(Number(copy.club_info_id));
        }
        await putRecordRaw('shots', copy);
      }
      continue;
    }

    if (effectiveLocalMs > effectiveIncMs + 1000) continue;

    const localByNo = new Map();
    for (const s of localList) {
      if (s.shot_no !== null && s.shot_no !== undefined && s.shot_no !== '') {
        localByNo.set(Number(s.shot_no), s);
      }
    }
    for (const incShot of incList) {
      const hasShotNo = incShot.shot_no !== null && incShot.shot_no !== undefined && incShot.shot_no !== '';
      const shotNoKey = hasShotNo ? Number(incShot.shot_no) : null;
      if (isShotTombstoned(incShot)) continue;
      const copy = { ...incShot, round_id: targetRoundId, hole_card_id: matchedCard.id };
      if (!copy.updated_at && parentAfter?.updated_at) copy.updated_at = parentAfter.updated_at;
      delete copy._round_uid;
      if (copy.club_info_id && idMaps.club_info?.has(Number(copy.club_info_id))) {
        copy.club_info_id = idMaps.club_info.get(Number(copy.club_info_id));
      }

      const existing = shotNoKey !== null ? localByNo.get(shotNoKey) : null;
      if (existing) {
        const winner = pickNewerRecord(existing, copy, false);
        await putRecordRaw('shots', winner);
      } else {
        delete copy.id;
        await putRecordRaw('shots', copy);
      }
    }
  }

  return { ok: true, version: APP_VERSION };
}

export async function exportFullDatabaseJSON() {
  await initDB();
  const tables = {};
  for (const store of STORE_NAMES) {
    tables[store] = await getAll(store);
  }
  const devId = getDeviceId();
  const deviceSources = getDeviceSourcesMap();
  for (const r of tables.rounds || []) {
    const uid = ensureRoundUid(r);
    if (!r.round_uid) r.round_uid = uid;
    if (!deviceSources[uid]) {
      deviceSources[uid] = { device_id: devId, updated_at: r.updated_at || r.created_at || new Date().toISOString() };
    }
  }
  saveDeviceSourcesMap(deviceSources);

  return {
    app_version: APP_VERSION,
    device_id: devId,
    exported_at: new Date().toISOString(),
    tee_code_scheme: TEE_CODE_SCHEME_VERSION,
    restore_epoch: getLocalRestoreEpoch() || null,
    device_sources: deviceSources,
    tombstones: getTombstones(),
    tables
  };
}

function validateBackupPayload(jsonPayload) {
  if (!jsonPayload || typeof jsonPayload !== 'object' || Array.isArray(jsonPayload)) {
    throw new Error('유효하지 않은 백업 JSON 파일 형식입니다.');
  }
  const tables = jsonPayload.tables;
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) {
    throw new Error('유효하지 않은 백업 JSON 파일 형식입니다. (tables 없음)');
  }
  for (const k of Object.keys(tables)) {
    if (DANGEROUS_KEYS.has(k)) throw new Error('백업 데이터에 허용되지 않은 키가 포함되어 있습니다.');
  }

  let knownStoreCount = 0;
  for (const store of STORE_NAMES) {
    if (!(store in tables)) continue;
    knownStoreCount += 1;
    const rows = tables[store];
    if (!Array.isArray(rows)) throw new Error(`백업 데이터 오류: ${store} 항목이 배열이 아닙니다.`);
    rows.forEach((row, idx) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`백업 데이터 오류: ${store}[${idx}] 행 형식이 올바르지 않습니다.`);
      }
      if (row.id !== undefined && row.id !== null && !Number.isFinite(Number(row.id))) {
        throw new Error(`백업 데이터 오류: ${store}[${idx}].id 값이 올바르지 않습니다.`);
      }
    });
  }
  if (knownStoreCount === 0) throw new Error('백업 파일에 이 앱의 데이터 테이블이 없습니다.');
}

export async function importFullDatabaseJSON(jsonPayload, options = {}) {
  validateBackupPayload(jsonPayload);
  const migratedTables = migrateTeeCodesInTables({ ...jsonPayload.tables }, jsonPayload);
  const nextEpoch = options.restoreEpoch ?? jsonPayload.restore_epoch ?? null;

  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAMES, 'readwrite');
    let failed = false;

    const fail = (err) => {
      if (failed) return;
      failed = true;
      try { tx.abort(); } catch (_) {}
      reject(err instanceof Error ? err : new Error(String(err?.message || err || '복원 중 오류')));
    };

    tx.oncomplete = () => {
      if (!failed) {
        if (jsonPayload.device_sources && typeof jsonPayload.device_sources === 'object' && !Array.isArray(jsonPayload.device_sources)) {
          saveDeviceSourcesMap(sanitizePlainObject(jsonPayload.device_sources));
        } else {
          saveDeviceSourcesMap({});
        }
        if (jsonPayload.tombstones && typeof jsonPayload.tombstones === 'object' && !Array.isArray(jsonPayload.tombstones)) {
          saveTombstones(sanitizePlainObject(jsonPayload.tombstones));
        } else {
          saveTombstones({});
        }
        if (nextEpoch !== null && nextEpoch !== undefined && String(nextEpoch).trim() !== '') {
          setLocalRestoreEpoch(nextEpoch);
        }
        setLocalTeeCodeScheme(TEE_CODE_SCHEME_VERSION);
        resolve(true);
      }
    };
    tx.onabort = () => {
      if (!failed) {
        failed = true;
        reject(tx.error || new Error('복원이 취소되어 기존 데이터를 유지했습니다.'));
      }
    };
    tx.onerror = () => fail(tx.error);

    try {
      for (const store of STORE_NAMES) {
        if (!(store in migratedTables) || !Array.isArray(migratedTables[store])) continue;
        const os = tx.objectStore(store);
        os.clear();
        for (const row of migratedTables[store]) {
          const clean = sanitizePlainObject(row);
          if (clean.id !== undefined && clean.id !== null && Number.isFinite(Number(clean.id))) {
            clean.id = Number(clean.id);
          }
          if (store === 'player_info') {
            const extractedName = extractPlayerName(clean);
            if (!String(clean.player_name || '').trim() && extractedName) clean.player_name = extractedName;
            if (typeof clean.auto_save_hc !== 'boolean') clean.auto_save_hc = false;
          } else if (store === 'rounds') {
            Object.assign(clean, normalizeRoundRecord(clean));
          }
          const req = os.put(clean);
          req.onerror = (e) => { e.preventDefault(); fail(req.error); };
        }
      }
    } catch (err) {
      fail(err);
    }
  });
}

function enqueueDirtyRoundUid(roundUid) {
  if (!roundUid) return;
  try {
    const key = 'mygolf_dirty_round_uids';
    const raw = localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    const set = new Set(Array.isArray(parsed) ? parsed.map(String) : []);
    set.add(String(roundUid));
    localStorage.setItem(key, JSON.stringify(Array.from(set)));
  } catch (_) {}
}

export async function updateHoleCardInfo(holeCardId, updates = {}) {
  await initDB();
  const card = await getById('hole_cards', Number(holeCardId));
  if (!card) return null;
  const nowIso = new Date().toISOString();
  const nextCard = {
    ...card,
    par: updates.par != null ? Number(updates.par) : Number(card.par),
    handicap: updates.handicap != null ? Number(updates.handicap) : Number(card.handicap),
    distance: updates.distance != null ? Number(updates.distance) : Number(card.distance),
    fir: updates.fir !== undefined ? updates.fir : card.fir,
    gir: updates.gir !== undefined ? updates.gir : card.gir,
    updated_at: nowIso
  };
  await putRecord('hole_cards', nextCard);
  const round = await getById('rounds', Number(card.round_id));
  if (round) {
    round.round_uid = ensureRoundUid(round);
    stampUpdatedAt(round, nowIso);
    await putRecord('rounds', round);
    updateDeviceSource(round.round_uid, getDeviceId(), nowIso);
    enqueueDirtyRoundUid(round.round_uid);
  }
  return nextCard;
}

export async function updateMasterHoleInfo({ teeId, courseId = null, holeNo, par, handicap, distance }) {
  await initDB();
  const targetHoleNo = Number(holeNo);
  const nextPar = Number(par);
  const nextHcp = Number(handicap);
  const nextDist = Number(distance);
  const nowIso = new Date().toISOString();

  const allHoles = await getAll('hole_info');
  let targetMasterHoles = allHoles.filter(
    (h) => h.tee_id != null && Number(h.tee_id) === Number(teeId) && Number(h.hole_no) === targetHoleNo
  );
  if (targetMasterHoles.length === 0 && courseId != null) {
    targetMasterHoles = allHoles.filter(
      (h) => Number(h.course_id) === Number(courseId) && Number(h.hole_no) === targetHoleNo
    );
  }

  for (const mh of targetMasterHoles) {
    await putRecord('hole_info', { ...mh, par: nextPar, handicap: nextHcp, distance: nextDist, updated_at: nowIso });
  }

  const [allRounds, allCards] = await Promise.all([getAll('rounds'), getAll('hole_cards')]);
  const activeMatchingRoundIds = new Set();
  const activeMatchingRounds = [];

  for (const r of allRounds) {
    if (Number(r.status) !== 1) continue;
    const sameTee = teeId != null && Number(r.tee_id) === Number(teeId);
    const sameCourse = !sameTee && courseId != null && Number(r.course_id) === Number(courseId);
    if (sameTee || sameCourse) {
      activeMatchingRoundIds.add(Number(r.id));
      activeMatchingRounds.push(r);
    }
  }

  let syncedCardsCount = 0;
  for (const hc of allCards) {
    if (activeMatchingRoundIds.has(Number(hc.round_id)) && Number(hc.hole_no) === targetHoleNo) {
      await putRecord('hole_cards', { ...hc, par: nextPar, handicap: nextHcp, distance: nextDist, updated_at: nowIso });
      syncedCardsCount += 1;
    }
  }

  for (const r of activeMatchingRounds) {
    r.round_uid = ensureRoundUid(r);
    stampUpdatedAt(r, nowIso);
    await putRecord('rounds', r);
    updateDeviceSource(r.round_uid, getDeviceId(), nowIso);
    enqueueDirtyRoundUid(r.round_uid);
  }

  return {
    updatedMasterCount: targetMasterHoles.length,
    syncedActiveRoundsCount: activeMatchingRounds.length,
    syncedCardsCount
  };
}
