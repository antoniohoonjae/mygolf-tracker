/**
 * db.js (v1.001)
 * IndexedDB 관리, 선택형/전체 초기화, 임시 라운딩 패킷 생성, 충돌 없는 병합 및 JSON 내보내기/가져오기 모듈
 */

export const APP_VERSION = '1.001';
export const openDB = initDB;

const DB_NAME = 'MyGolfTrackerDB';
const DB_VERSION = 4; // 이전 빌드(v1~v3)가 설치된 기기에서도 VersionError 없이 열리도록 4로 상향
const DEVICE_ID_KEY = 'mygolf_device_id';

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

export function ensureRoundUid(round) {
  if (round && round.round_uid) return round.round_uid;
  const datePart = String(round?.round_date || 'nodate').replace(/[^0-9a-zA-Z_-]/g, '');
  const teePart = String(round?.tee_id ?? '0');
  const modePart = String(round?.game_mode ?? '0');
  const createdPart = String(round?.created_at || round?.id || Date.now());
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

      // 스토어가 없으면 만들고, 이미 있으면(이전 버전) 필요한 인덱스만 보충
      const ensureStore = (name, indexes = []) => {
        const store = db.objectStoreNames.contains(name)
          ? upgradeTx.objectStore(name)
          : db.createObjectStore(name, { keyPath: 'id', autoIncrement: true });
        for (const [idxName, keyPath] of indexes) {
          if (!store.indexNames.contains(idxName)) {
            store.createIndex(idxName, keyPath, { unique: false });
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
    };

    request.onsuccess = (event) => {
      dbInstance = event.target.result;
      // 다른 탭에서 업그레이드/삭제 요청이 오면 연결을 닫아 막힘 방지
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
  await initDB();
  await seedInitialData();
  return { ok: true, mode: 'indexeddb_only' };
}

export function resetLocalStorageOnly() {
  localStorage.clear();
  return { ok: true, mode: 'localstorage_only' };
}

export async function resetAllLocalData() {
  await deleteIndexedDBDatabase();
  localStorage.clear();
  await initDB();
  await seedInitialData();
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
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.add(copy);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putRecord(storeName, record) {
  const db = await initDB();
  const copy = { ...record };
  stampUpdatedAt(copy);

  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put(copy);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * 타임스탬프를 건드리지 않는 저장 함수 (병합/복원 전용)
 * - addRecord/putRecord는 updated_at을 '지금'으로 덮어써서
 *   병합 시 "더 최신 데이터 선택" 로직이 무력화되므로 별도로 둠
 */
export async function putRecordRaw(storeName, record) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.put({ ...record });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function deleteRecord(storeName, id) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.delete(Number(id));
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export async function clearStore(storeName) {
  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = store.clear();
    req.onsuccess = () => resolve(true);
    req.onerror = () => reject(req.error);
  });
}

export async function seedInitialData() {
  const db = await initDB();

  const existingPlayers = await getAll('player_info');
  if (!existingPlayers || existingPlayers.length === 0) {
    await putRecord('player_info', {
      id: 1,
      second_name: '이',
      first_name: '훈제',
      handicap: 18.0,
      default_tee: 3
    });
  }

  const existingBag = await getAll('my_bag');
  if (!existingBag || existingBag.length === 0) {
    const defaultClubs = [
      { club_code: 10, brand_model: 'Ping G430', carry_distance: 210, is_active: 1 },
      { club_code: 21, brand_model: 'Ping G430 3W', carry_distance: 190, is_active: 1 },
      { club_code: 32, brand_model: '3U', carry_distance: 175, is_active: 1 },
      { club_code: 34, brand_model: '5U', carry_distance: 160, is_active: 1 },
      { club_code: 45, brand_model: '5I', carry_distance: 150, is_active: 1 },
      { club_code: 46, brand_model: '6I', carry_distance: 140, is_active: 1 },
      { club_code: 47, brand_model: '7I', carry_distance: 130, is_active: 1 },
      { club_code: 48, brand_model: '8I', carry_distance: 120, is_active: 1 },
      { club_code: 49, brand_model: '9I', carry_distance: 110, is_active: 1 },
      { club_code: 50, brand_model: 'PW', carry_distance: 100, is_active: 1 },
      { club_code: 52, brand_model: 'Vokey 2025 52°', carry_distance: 85, is_active: 1 },
      { club_code: 56, brand_model: 'Vokey 2024 56°', carry_distance: 70, is_active: 1 },
      { club_code: 60, brand_model: 'Vokey 2025 60°', carry_distance: 55, is_active: 1 },
      { club_code: 90, brand_model: 'L.A.B DF3', carry_distance: 0, is_active: 1 }
    ];

    for (const club of defaultClubs) {
      await addRecord('my_bag', club);
    }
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

  const roundRecord = {
    tee_id: Number(roundInput.tee_id),
    course_id: courseId != null ? Number(courseId) : null,
    round_date: roundInput.round_date,
    game_mode: Number(roundInput.game_mode ?? 1),
    my_handi: Number(roundInput.my_handi ?? 18),
    comp1_id: roundInput.comp1_id ?? null,
    comp1_handi: roundInput.comp1_handi ?? null,
    comp2_id: roundInput.comp2_id ?? null,
    comp2_handi: roundInput.comp2_handi ?? null,
    comp3_id: roundInput.comp3_id ?? null,
    comp3_handi: roundInput.comp3_handi ?? null,
    weather: Number(roundInput.weather ?? 1),
    memo: roundInput.memo || '',
    status: 1,
    created_at: nowIso,
    updated_at: nowIso
  };
  roundRecord.round_uid = ensureRoundUid(roundRecord);

  const roundId = await addRecord('rounds', roundRecord);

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
    // round_uid가 없는 과거 데이터만 보정 저장 (updated_at은 유지)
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

  return {
    app_version: APP_VERSION,
    device_id: getDeviceId(),
    exported_at: nowIso,
    round_uid: round.round_uid,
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

function pickNewerRecord(localRec, incomingRec, isRound = false) {
  const localMs = parseTimeMs(localRec.updated_at || localRec.created_at);
  const incMs = parseTimeMs(incomingRec.updated_at || incomingRec.created_at);

  if (incMs > localMs + 1000) return { ...incomingRec, id: localRec.id };
  if (localMs > incMs + 1000) return { ...localRec };

  if (isRound) {
    const locStatus = Number(localRec.status || 1);
    const incStatus = Number(incomingRec.status || 1);
    if (incStatus === 2 && locStatus !== 2) {
      return { ...incomingRec, id: localRec.id };
    }
  }

  const merged = { ...localRec };
  for (const [k, v] of Object.entries(incomingRec)) {
    if (k === 'id') continue;
    if (
      (merged[k] === null || merged[k] === undefined || merged[k] === '') &&
      v !== null &&
      v !== undefined &&
      v !== ''
    ) {
      merged[k] = v;
    }
  }
  return merged;
}

function getMasterKey(storeName, rec) {
  switch (storeName) {
    case 'player_info': {
      const fullName =
        `${rec.second_name || ''}${rec.first_name || ''}` || rec.player_name || rec.name || '';
      return `player_${fullName}_${rec.phone || ''}`;
    }
    case 'club_info':
      return `club_${rec.club_code || rec.club_name || rec.name || ''}`;
    case 'course_info':
      return `course_${rec.course_name || rec.name || ''}`;
    case 'tee_info':
      return `tee_${rec.course_id || ''}_${rec.tee_code || rec.tee_name || rec.tee_color || ''}`;
    case 'hole_info':
      return `hole_${rec.tee_id || rec.course_id || ''}_${rec.hole_no || ''}`;
    case 'my_bag':
      return `bag_${rec.club_code || rec.club_info_id || ''}_${rec.brand_model || rec.club_alias || ''}`;
    default:
      return null;
  }
}

export async function mergePayloadIntoLocalDB(payload) {
  if (!payload || !payload.tables) {
    throw new Error('병합할 데이터 형식이 올바르지 않습니다.');
  }

  const incTables = payload.tables;
  const masterStores = [
    'course_info',
    'tee_info',
    'hole_info',
    'player_info',
    'club_info',
    'my_bag'
  ];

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

      const mk = getMasterKey(store, copy);
      const matched = mk ? keyToExisting.get(mk) : null;
      if (matched) {
        const updated = pickNewerRecord(matched, copy, false);
        await putRecordRaw(store, updated);
        if (oldId !== undefined) idMaps[store].set(Number(oldId), matched.id);
      } else {
        delete copy.id;
        const newId = await putRecordRaw(store, copy);
        if (oldId !== undefined) idMaps[store].set(Number(oldId), newId);
      }
    }
  }

  const existingRounds = await getAll('rounds');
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

  for (const incRound of incTables.rounds || []) {
    const uid = ensureRoundUid(incRound);
    if (incRound.id !== undefined) oldRoundIdToUid.set(Number(incRound.id), uid);

    const remapped = { ...incRound, round_uid: uid };
    if (remapped.tee_id && idMaps.tee_info?.has(Number(remapped.tee_id))) {
      remapped.tee_id = idMaps.tee_info.get(Number(remapped.tee_id));
    }
    for (const cKey of ['comp1_id', 'comp2_id', 'comp3_id']) {
      if (remapped[cKey] && idMaps.player_info?.has(Number(remapped[cKey]))) {
        remapped[cKey] = idMaps.player_info.get(Number(remapped[cKey]));
      }
    }

    const existing = uidToLocalRound.get(uid);
    if (existing) {
      const winner = pickNewerRecord(existing, remapped, true);
      await putRecordRaw('rounds', winner);
      uidToLocalRound.set(uid, winner);
    } else {
      delete remapped.id;
      const newId = await putRecordRaw('rounds', remapped);
      uidToLocalRound.set(uid, { ...remapped, id: newId });
    }
  }

  const existingCards = await getAll('hole_cards');
  const cardKeyToLocal = new Map();
  const oldCardIdToKey = new Map();
  const localCardIdToObj = new Map(existingCards.map((hc) => [Number(hc.id), hc]));

  for (const hc of existingCards) {
    const parentRound = existingRounds.find((r) => Number(r.id) === Number(hc.round_id));
    const rUid = parentRound ? ensureRoundUid(parentRound) : `round_${hc.round_id}`;
    const cKey = `${rUid}__h${hc.hole_no}`;
    cardKeyToLocal.set(cKey, hc);
  }

  const allRoundsAfter = await getAll('rounds');
  const uidToNewRoundId = new Map(allRoundsAfter.map((r) => [ensureRoundUid(r), r.id]));

  for (const incCard of incTables.hole_cards || []) {
    const rUid =
      incCard._round_uid ||
      oldRoundIdToUid.get(Number(incCard.round_id)) ||
      `round_${incCard.round_id}`;
    const cKey = `${rUid}__h${incCard.hole_no}`;
    if (incCard.id !== undefined) oldCardIdToKey.set(Number(incCard.id), cKey);

    const targetRoundId = uidToNewRoundId.get(rUid);
    if (!targetRoundId) continue;

    const copy = { ...incCard, round_id: targetRoundId };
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

  const existingShots = await getAll('shots');
  const shotKeyToLocal = new Map();
  for (const s of existingShots) {
    const linkedCard = localCardIdToObj.get(Number(s.hole_card_id));
    const effectiveRoundId = s.round_id ?? linkedCard?.round_id;
    const parentRound = existingRounds.find((r) => Number(r.id) === Number(effectiveRoundId));
    const rUid = parentRound ? ensureRoundUid(parentRound) : `round_${effectiveRoundId}`;
    const holePart = s.hole_no ?? linkedCard?.hole_no ?? '';
    const sKey = `${rUid}__h${holePart}__s${s.shot_no ?? s.id}`;
    shotKeyToLocal.set(sKey, s);
  }

  for (const incShot of incTables.shots || []) {
    const cKey = oldCardIdToKey.get(Number(incShot.hole_card_id));
    const matchedCard = cKey ? cardKeyToLocal.get(cKey) : null;
    const rUid =
      incShot._round_uid ||
      oldRoundIdToUid.get(Number(incShot.round_id)) ||
      (cKey ? cKey.split('__h')[0] : `round_${incShot.round_id}`);

    const targetRoundId = uidToNewRoundId.get(rUid);
    if (!targetRoundId) continue;

    const holePart = incShot.hole_no ?? matchedCard?.hole_no ?? '';
    const sKey = `${rUid}__h${holePart}__s${incShot.shot_no ?? incShot.id}`;

    const copy = {
      ...incShot,
      round_id: targetRoundId,
      hole_card_id: matchedCard ? matchedCard.id : incShot.hole_card_id
    };
    delete copy._round_uid;

    if (copy.club_info_id && idMaps.club_info?.has(Number(copy.club_info_id))) {
      copy.club_info_id = idMaps.club_info.get(Number(copy.club_info_id));
    }

    const existing = shotKeyToLocal.get(sKey);
    if (existing) {
      const winner = pickNewerRecord(existing, copy, false);
      await putRecordRaw('shots', winner);
      shotKeyToLocal.set(sKey, winner);
    } else {
      delete copy.id;
      const newShotId = await putRecordRaw('shots', copy);
      shotKeyToLocal.set(sKey, { ...copy, id: newShotId });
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
  return {
    app_version: APP_VERSION,
    device_id: getDeviceId(),
    exported_at: new Date().toISOString(),
    tables
  };
}

/**
 * 백업 JSON 구조 검증 (복원 전에 먼저 호출 — 기존 데이터를 지우기 전에 걸러냄)
 */
function validateBackupPayload(jsonPayload) {
  if (!jsonPayload || typeof jsonPayload !== 'object' || Array.isArray(jsonPayload)) {
    throw new Error('유효하지 않은 백업 JSON 파일 형식입니다.');
  }
  const tables = jsonPayload.tables;
  if (!tables || typeof tables !== 'object' || Array.isArray(tables)) {
    throw new Error('유효하지 않은 백업 JSON 파일 형식입니다. (tables 없음)');
  }

  let knownStoreCount = 0;
  for (const store of STORE_NAMES) {
    if (!(store in tables)) continue;
    knownStoreCount += 1;
    const rows = tables[store];
    if (!Array.isArray(rows)) {
      throw new Error(`백업 데이터 오류: ${store} 항목이 배열이 아닙니다.`);
    }
    rows.forEach((row, idx) => {
      if (!row || typeof row !== 'object' || Array.isArray(row)) {
        throw new Error(`백업 데이터 오류: ${store}[${idx}] 행 형식이 올바르지 않습니다.`);
      }
      if (row.id !== undefined && row.id !== null && !Number.isFinite(Number(row.id))) {
        throw new Error(`백업 데이터 오류: ${store}[${idx}].id 값이 올바르지 않습니다.`);
      }
    });
  }
  if (knownStoreCount === 0) {
    throw new Error('백업 파일에 이 앱의 데이터 테이블이 없습니다.');
  }
}

/**
 * 로컬 백업 복원 — 전부 성공하거나, 실패하면 기존 데이터를 그대로 유지(원자적)
 * - 먼저 구조를 검증한 뒤
 * - 단일 트랜잭션 안에서 비우기+저장을 수행하므로 중간 오류 시 자동 롤백됨
 */
export async function importFullDatabaseJSON(jsonPayload) {
  validateBackupPayload(jsonPayload);

  const db = await initDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAMES, 'readwrite');
    let failed = false;

    const fail = (err) => {
      if (failed) return;
      failed = true;
      try {
        tx.abort();
      } catch (_) {
        /* 이미 종료된 트랜잭션 */
      }
      reject(err instanceof Error ? err : new Error(String(err?.message || err || '복원 중 오류')));
    };

    tx.oncomplete = () => {
      if (!failed) resolve(true);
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
        const os = tx.objectStore(store);
        os.clear();
        const rows = Array.isArray(jsonPayload.tables[store]) ? jsonPayload.tables[store] : [];
        for (const row of rows) {
          const req = os.put({ ...row }); // 타임스탬프 보존
          req.onerror = (e) => {
            e.preventDefault(); // 개별 오류를 아래 fail()로 일원화
            fail(req.error);
          };
        }
      }
    } catch (err) {
      fail(err);
    }
  });
}
