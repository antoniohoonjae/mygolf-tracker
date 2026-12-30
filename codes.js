/**
 * codes.js (v1.3.2.10.261230)
 * 골프 스코어카드 앱 공통 코드 정의 및 한 줄 요약 단축 맵
 */

// 티박스 색상 코드 맵 (프랑스 표준: 블랙=1, 화이트=2, 옐로우=3, 블루=4, 레드=5)
export const TEE_CODES = {
  1: { label: '블랙', color: '#1f2937' },
  2: { label: '화이트', color: '#f3f4f6' },
  3: { label: '옐로우', color: '#eab308' },
  4: { label: '블루', color: '#2563eb' },
  5: { label: '레드', color: '#dc2626' }
};

export const TEE_ORDER = [1, 2, 3, 4, 5];

export const TEE_CODE_SCHEME_VERSION = 2;

// 구 티박스 코드(블루=2, 옐로우=4) -> 프랑스 표준(화이트=2, 옐로우=3, 블루=4)
// 구버전 티박스 코드(블루=2, 옐로우=4) -> 현행 프랑스 표준 변환 맵
export const LEGACY_TEE_CODE_MAP = {
  1: 1,
  2: 4,
  3: 2,
  4: 3,
  5: 5
};

// 유효한 티박스 코드인지 검증·정규화 (미설정/무효 시 null)
export function normalizeTeeCode(code) {
  if (code === null || code === undefined || code === '') return null;
  const num = Number(code);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Object.prototype.hasOwnProperty.call(TEE_CODES, num) ? num : null;
}

// 구버전 백업·DB 데이터를 현행 티박스 코드로 마이그레이션
export function migrateLegacyTeeCode(code) {
  if (code === null || code === undefined || code === '') return null;
  const num = Number(code);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Object.prototype.hasOwnProperty.call(LEGACY_TEE_CODE_MAP, num)
    ? LEGACY_TEE_CODE_MAP[num]
    : num;
}

export const GAME_MODES = {
  1: '일반 스트로크',
  2: '좌충우돌 (6홀 로테이션)'
};

export const GENDER_CODES = {
  M: '남성',
  F: '여성'
};

export const WEATHER_CODES = {
  1: '맑음 ☀️',
  2: '구름/흐림 ⛅',
  3: '바람 강함 💨',
  4: '비/소나기 🌧️'
};

// 클럽 코드 맵 (10=DR, 21~23=우드, 31~36=유틸, 43~50=아이언/PW, 51~60=웨지, 90=퍼터)
export const CLUB_CODES = {
  10: { short: 'DR', name: '드라이버' },
  21: { short: '3W', name: '3번 우드' },
  22: { short: '5W', name: '5번 우드' },
  23: { short: '7W', name: '7번 우드' },
  31: { short: '2U', name: '2번 유틸' },
  32: { short: '3U', name: '3번 유틸' },
  33: { short: '4U', name: '4번 유틸' },
  34: { short: '5U', name: '5번 유틸' },
  35: { short: '6U', name: '6번 유틸' },
  36: { short: '7U', name: '7번 유틸' },
  43: { short: '3I', name: '3번 아이언' },
  44: { short: '4I', name: '4번 아이언' },
  45: { short: '5I', name: '5번 아이언' },
  46: { short: '6I', name: '6번 아이언' },
  47: { short: '7I', name: '7번 아이언' },
  48: { short: '8I', name: '8번 아이언' },
  49: { short: '9I', name: '9번 아이언' },
  50: { short: 'PW', name: '피칭 웨지' },
  51: { short: 'AW', name: '어프로치(48~50°)' },
  52: { short: '52°', name: '갭 웨지(52°)' },
  54: { short: '54°', name: '샌드 웨지(54°)' },
  56: { short: '56°', name: '샌드 웨지(56°)' },
  58: { short: '58°', name: '로브 웨지(58°)' },
  60: { short: '60°', name: '로브 웨지(60°)' },
  90: { short: 'PT', name: '퍼터' }
};

// 샷 출발 라이(Start Spot) 코드 맵 (8=트러블/경사/디봇)
export const START_SPOT_CODES = {
  1: '티박스 (Tee)',
  2: '페어웨이 (Fairway)',
  3: '러프 (Rough)',
  4: '페어웨이 벙커',
  5: '그린사이드 벙커',
  6: '프린지 / 에이프런',
  7: '그린 (Green)',
  8: '트러블 / 경사 / 디봇'
};

export const SHORT_START_SPOT_CODES = {
  1: 'TEE',
  2: 'FW',
  3: 'RF',
  4: 'FWBK',
  5: 'GSBK',
  6: 'EG',
  7: 'GR',
  8: '트러블'
};

export const AIMING_CODES = {
  1: '좌측 에이밍 (Left)',
  2: '정중앙 / 핀 에이밍 (Center)',
  3: '우측 에이밍 (Right)'
};

export const SHORT_AIMING_CODES = {
  1: '좌',
  2: '중',
  3: '우'
};

// 볼 컨택 품질 코드 (3,4,7,8,10,11,12는 트러블 컨택으로 분류됨)
export const CONTACT_CODES = {
  1: '정타',
  2: '어프러치',
  9: '레이업',
  3: '뒷땅',
  4: '탑핑',
  7: '생크',
  8: '스카이',
  10: '약뒷땅',
  11: '약탑핑',
  12: '덜맞음'
};

export const CONTACT_ORDER = [1, 2, 9, 3, 4, 7, 8, 10, 11, 12];

export const SHORT_CONTACT_CODES = {
  1: '정타',
  2: '어프',
  9: '레이업',
  3: '뒷땅',
  4: '탑핑',
  7: '생크',
  8: '스카이',
  10: '약뒷땅',
  11: '약탑핑',
  12: '덜맞음'
};

export const DIRECTION_CODES = {
  1: '정면',
  2: '푸쉬',
  3: '풀',
  4: '약한푸쉬',
  5: '약한풀'
};

export const DIRECTION_ORDER = [1, 2, 3, 4, 5];

export const SHORT_DIRECTION_CODES = {
  1: '정면',
  2: '푸쉬',
  3: '풀',
  4: '약푸쉬',
  5: '약풀'
};

// 구질(휘어짐) 코드 (4=악성훅, 7=악성슬라이스, 9=뱀샷은 트러블 구질)
export const CURVE_CODES = {
  1: '스트레이트',
  5: '페이드',
  2: '드로우',
  8: '번치샷',
  6: '슬라이스',
  3: '훅',
  9: '뱀샷',
  7: '악성슬라이스',
  4: '악성 훅'
};

export const CURVE_ORDER = [1, 5, 2, 8, 6, 3, 9, 7, 4];

export const SHORT_CURVE_CODES = {
  1: '직진',
  5: '페이드',
  2: '드로우',
  8: '번치',
  6: '슬라이스',
  3: '훅',
  9: '뱀샷',
  7: '악슬',
  4: '악훅'
};

export const PENALTY_CODES = {
  0: '없음 (0타)',
  1: '+1 벌타 (해저드/언플레이어블)',
  2: '+2 벌타 (OB/분실구)'
};

export const SHORT_PENALTY_CODES = {
  0: '-',
  1: '1',
  2: '2'
};

export const RESULT_SPOT_BASE = {
  10: '페어웨이',
  20: '러프',
  30: '페어웨이 벙커',
  40: '나무/숲 트러블',
  50: '해저드/페널티구역',
  55: 'OB (아웃오브바운즈)',
  99: '홀인 (Cup In)'
};

export const SHORT_RESULT_SPOT_BASE = {
  10: 'FW',
  20: 'RF',
  30: 'FWBK',
  40: '나무',
  50: '해저드',
  55: 'OB',
  99: '홀인'
};

// GS 러프(90) + 우앞(9) = 99로 홀인(99)과 충돌하던 버그 수정: 홀인은 99 유지, GS 러프 존 코드를 100으로 분리
// 그린 주변 3x3 존 코드 (GS 러프는 99 홀인 충돌 방지를 위해 100번대 사용)
export const RESULT_SPOT_ZONES = {
  70: 'On Green (핀 위치 중심)',
  80: '프린지 (Fringe)',
  100: 'GS 러프 (30m내)',
  60: 'GS 벙커 (30m내)'
};

export const SHORT_RESULT_SPOT_ZONES = {
  60: 'GSBK',
  70: '그린',
  80: 'EG',
  100: 'GSRF'
};

export const GRID_3X3_LABELS = {
  1: '좌뒤 (핀 뒤 좌측)',
  2: '중뒤 (핀 뒤 중앙)',
  3: '우뒤 (핀 뒤 우측)',
  4: '좌중 (핀 좌측)',
  5: '정중앙 (핀 주변)',
  6: '우중 (핀 우측)',
  7: '좌앞 (핀 앞 좌측)',
  8: '중앞 (핀 앞 중앙)',
  9: '우앞 (핀 앞 우측)'
};

export const SHORT_GRID_3X3_LABELS = {
  1: '좌뒤',
  2: '중뒤',
  3: '우뒤',
  4: '좌중',
  5: '중앙',
  6: '우중',
  7: '좌앞',
  8: '중앞',
  9: '우앞'
};

// 낙하지점 코드 -> 전체 한글 라벨 변환 (구 90~98 GS 러프 하위호환 포함)
export function getResultSpotLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  if (Number.isNaN(num)) return '-';
  if (RESULT_SPOT_BASE[num]) return RESULT_SPOT_BASE[num];

  // 기존 저장 데이터(90~98: 구 GS 러프 코드) 하위호환 처리
  if (num >= 90 && num <= 98) {
    const pos = num % 10;
    const posLabel = GRID_3X3_LABELS[pos];
    if (pos === 0) return RESULT_SPOT_ZONES[100];
    if (posLabel) return `${RESULT_SPOT_ZONES[100]} - ${posLabel}`;
  }

  const zone = Math.floor(num / 10) * 10;
  const pos = num % 10;
  const zoneLabel = RESULT_SPOT_ZONES[zone];
  const posLabel = GRID_3X3_LABELS[pos];

  if (zoneLabel && posLabel) {
    return `${zoneLabel} - ${posLabel}`;
  }
  if (zoneLabel && pos === 0) {
    return zoneLabel;
  }
  return `위치 코드 #${num}`;
}

export function getShortResultSpotLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  if (SHORT_RESULT_SPOT_BASE[num]) return SHORT_RESULT_SPOT_BASE[num];

  if (num >= 90 && num <= 98) {
    const pos = num % 10;
    const posShort = SHORT_GRID_3X3_LABELS[pos];
    if (pos === 0) return SHORT_RESULT_SPOT_ZONES[100];
    if (posShort) return `${SHORT_RESULT_SPOT_ZONES[100]}·${posShort}`;
  }

  const zone = Math.floor(num / 10) * 10;
  const pos = num % 10;
  const zoneShort = SHORT_RESULT_SPOT_ZONES[zone];
  const posShort = SHORT_GRID_3X3_LABELS[pos];

  if (zoneShort && posShort) {
    return `${zoneShort}·${posShort}`;
  }
  return SHORT_RESULT_SPOT_ZONES[num] || `#${num}`;
}

// 직전 샷의 낙하지점(result_spot) -> 다음 샷의 출발 라이(start_spot) 자동 연동
export function spotToStartSpotCode(spotCode) {
  if (spotCode === null || spotCode === undefined || spotCode === '') return null;
  const num = Number(spotCode);
  if (Number.isNaN(num)) return null;
  if (num === 99) return 7; // 홀인 = 그린
  if (num === 10) return 2;
  if (num === 20 || (num >= 90 && num <= 98) || (num >= 100 && num <= 109)) return 3;
  if (num === 30) return 4;
  if (num === 60 || (num >= 61 && num <= 69)) return 5;
  if (num === 80 || (num >= 81 && num <= 89)) return 6;
  if (num === 70 || (num >= 71 && num <= 79)) return 7;
  if (num === 40 || num === 50 || num === 55) return 8;
  return null;
}

export function startSpotToResultSpotCode(startSpotCode) {
  if (startSpotCode === null || startSpotCode === undefined || startSpotCode === '') return null;
  const num = Number(startSpotCode);
  switch (num) {
    case 1:
      return 10;
    case 2:
      return 10;
    case 3:
      return 20;
    case 4:
      return 30;
    case 5:
      return 65;
    case 6:
      return 85;
    case 7:
      return 75;
    case 8:
      return 40;
    default:
      return null;
  }
}

export const SLOPE_DIR_BALL_FEET = {
  1: '앞뒤없음',
  2: '발낮음',
  3: '발높음'
};

export const SLOPE_DIR_LEFT_RIGHT = {
  1: '좌우없음',
  2: '좌높음',
  3: '우높음'
};

export const SLOPE_STRENGTH = {
  1: '없음',
  2: '약한',
  3: '중간',
  4: '강한'
};

// 4자리 경사 코드(d1,s1,d2,s2) 정규화: 평지(방향=1)면 강도도 1로 고정
export function normalizeSlopeCode(code) {
  const s = String(code ?? '').trim();
  if (!/^[1-3][1-4][1-3][1-4]$/.test(s)) return '1111';
  let d1 = Number(s[0]);
  let s1 = Number(s[1]);
  let d2 = Number(s[2]);
  let s2 = Number(s[3]);

  if (d1 === 1) s1 = 1;
  else if (s1 === 1) s1 = 2;

  if (d2 === 1) s2 = 1;
  else if (s2 === 1) s2 = 2;

  return `${d1}${s1}${d2}${s2}`;
}

export function parseSlopeCode(code) {
  const norm = normalizeSlopeCode(code);
  return {
    d1: Number(norm[0]),
    s1: Number(norm[1]),
    d2: Number(norm[2]),
    s2: Number(norm[3]),
    code: norm
  };
}

export function getSlopeLabel(code) {
  const { d1, s1, d2, s2 } = parseSlopeCode(code);
  if (d1 === 1 && d2 === 1) return '평지';
  const parts = [];
  if (d1 !== 1) parts.push(`${SLOPE_STRENGTH[s1]} ${SLOPE_DIR_BALL_FEET[d1]}`);
  if (d2 !== 1) parts.push(`${SLOPE_STRENGTH[s2]} ${SLOPE_DIR_LEFT_RIGHT[d2]}`);
  return parts.join(' & ');
}

export function getShortSlopeLabel(code) {
  const norm = normalizeSlopeCode(code);
  if (norm === '1111') return '-';
  return getSlopeLabel(norm);
}
