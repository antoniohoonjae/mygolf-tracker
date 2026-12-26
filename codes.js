/**
 * codes.js (v1.1.1.0-261224)
 * 골프 스코어카드 앱 공통 코드 정의 및 한 줄 요약 단축 맵
 * - [중요] game_logic.js와 연동되는 getContactLabel, getDirectionLabel, getCurveLabel 헬퍼 함수 export 포함
 * - [중요] 프랑스 골프 표준 티박스 코드(화이트=2, 옐로우=3, 블루=4) 및 구버전 마이그레이션 맵 관리
 */

// 티박스 코드 맵 (프랑스 표준 기준)
export const TEE_CODES = {
  1: { label: '블랙', color: '#1f2937' },
  2: { label: '화이트', color: '#f3f4f6' },
  3: { label: '옐로우', color: '#eab308' },
  4: { label: '블루', color: '#2563eb' },
  5: { label: '레드', color: '#dc2626' }
};

export const TEE_ORDER = [1, 2, 3, 4, 5];

// DB 마이그레이션 기준 스키마 버전 (2 이상이면 프랑스 표준 적용 완료)
export const TEE_CODE_SCHEME_VERSION = 2;

// [마이그레이션] 구 티박스 코드(블루=2, 화이트=3, 옐로우=4) -> 프랑스 표준(화이트=2, 옐로우=3, 블루=4)
export const LEGACY_TEE_CODE_MAP = {
  1: 1,
  2: 4,
  3: 2,
  4: 3,
  5: 5
};

/**
 * 티박스 코드 유효성 검증 및 숫자 정규화
 * - 빈 값/0 이하/정의되지 않은 코드는 null 반환
 */
export function normalizeTeeCode(code) {
  if (code === null || code === undefined || code === '') return null;
  const num = Number(code);
  if (!Number.isFinite(num) || num <= 0) return null;
  return Object.prototype.hasOwnProperty.call(TEE_CODES, num) ? num : null;
}

/**
 * 구버전 티박스 코드를 신버전(프랑스 표준) 코드로 변환
 */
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
  2: '좌충우돌'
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

// 클럽 코드 (10: DR, 2x: Wood, 3x: Utility, 4x: Iron, 5x~60: Wedge, 90: Putter)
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

export const LIE_CODES = {
  1: '티박스 (Tee)',
  2: '페어웨이 (Fairway)',
  3: '러프 (Rough)',
  4: '페어웨이 벙커',
  5: '그린사이드 벙커',
  6: '프린지 / 에이프런',
  7: '그린 (Green)',
  8: '트러블 / 경사 / 디봇'
};

export const SHORT_LIE_CODES = {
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

/**
 * [수정 완료] 컨택 코드 -> 라벨 반환 헬퍼 함수
 * - game_logic.js 임포트 오류 해결용으로 추가
 */
export function getContactLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  return CONTACT_CODES[num] || `컨택 #${num}`;
}

/**
 * [수정 완료] 출발 방향 코드 -> 라벨 반환 헬퍼 함수
 * - game_logic.js 임포트 오류 해결용으로 추가
 */
export function getDirectionLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  return DIRECTION_CODES[num] || `방향 #${num}`;
}

/**
 * [수정 완료] 구질(커브) 코드 -> 라벨 반환 헬퍼 함수
 * - game_logic.js 임포트 오류 해결용으로 추가
 */
export function getCurveLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  return CURVE_CODES[num] || `구질 #${num}`;
}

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

// [중요] GS 러프(90) + 우앞(9) = 99로 홀인(99)과 충돌하던 버그 수정:
// 홀인은 99 유지, GS 러프 존 코드를 100으로 분리 (101~109 사용)
export const RESULT_SPOT_ZONES = {
  60: 'GS 벙커 (30m내)',
  70: 'On Green (핀중심)',
  80: '프린지 (Fringe)',
  100: 'GS 러프 (30m내)'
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

/**
 * 낙하지점 코드(result_spot)를 전체 라벨로 변환
 * - 기존 저장 데이터(90~98: 구 GS 러프 코드) 하위호환 처리 포함
 */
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

/**
 * 낙하지점 코드(result_spot)를 한 줄 요약용 단축 라벨로 변환
 */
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

/**
 * 이전 샷의 낙하지점(result_spot)을 다음 샷의 시작 라이(lie_code)로 자동 매핑
 */
export function spotToLieCode(spotCode) {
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

/**
 * 라이 코드(lie_code)를 기본 낙하지점(result_spot) 코드로 역매핑
 */
export function lieToSpotCode(lieCode) {
  if (lieCode === null || lieCode === undefined || lieCode === '') return null;
  const num = Number(lieCode);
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
