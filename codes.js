/**
 * codes.js
 * 골프 스코어카드 앱 공통 코드 정의 및 한 줄 요약 단축 맵
 */

export const TEE_CODES = {
  1: { label: '블랙 (Championship)', color: '#1f2937' },
  2: { label: '블루 (Back)', color: '#2563eb' },
  3: { label: '화이트 (Regular)', color: '#f3f4f6' },
  4: { label: '옐로우 (Senior)', color: '#eab308' },
  5: { label: '레드 (Ladies)', color: '#dc2626' }
};

export const GAME_MODES = {
  1: '일반 스트로크',
  2: '좌충우돌 (6홀 로테이션)'
};

export const WEATHER_CODES = {
  1: '맑음 ☀️',
  2: '구름/흐림 ⛅',
  3: '바람 강함 💨',
  4: '비/소나기 🌧️'
};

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
  1: '정타 (Solid)',
  9: '레이업 (Layup)',
  2: '어프러치 (Approach)',
  3: '뒷땅 (Fat / Chunk)',
  4: '탑핑 (Thin / Top)',
  7: '생크 (Shank)',
  8: '스카이 / 뽕샷'
};

export const SHORT_CONTACT_CODES = {
  1: '정타',
  9: '레이업',
  2: '어프',
  3: '뒷땅',
  4: '탑핑',
  7: '생크',
  8: '스카이'
};

export const DIRECTION_CODES = {
  1: '스트레이트 (Straight - 정면)',
  2: '푸시 (Push - 우측 출발)',
  3: '풀 (Pull - 좌측 출발)'
};

export const SHORT_DIRECTION_CODES = {
  1: '직진',
  2: '푸시',
  3: '당김'
};

export const CURVE_CODES = {
  1: '스트레이트 (직진)',
  2: '드로우 (Draw)',
  3: '훅 (Hook)',
  4: '악성 훅 (Severe Hook)',
  5: '페이드 (Fade)',
  6: '슬라이스 (Slice)',
  7: '악성 슬라이스 (Severe Slice)'
};

export const SHORT_CURVE_CODES = {
  1: '직진',
  2: '드로우',
  3: '훅',
  4: '악훅',
  5: '페이드',
  6: '슬라이스',
  7: '악슬'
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

export const RESULT_SPOT_ZONES = {
  60: 'GS 벙커 (30m내)',
  70: '그린 (On Green)',
  80: '프린지 (Fringe)',
  90: 'GS 러프 (30m내)'
};

export const SHORT_RESULT_SPOT_ZONES = {
  60: 'GSBK',
  70: '그린',
  80: 'EG',
  90: 'GSRF'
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

export function getResultSpotLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  if (Number.isNaN(num)) return '-';
  if (RESULT_SPOT_BASE[num]) return RESULT_SPOT_BASE[num];

  const zone = Math.floor(num / 10) * 10;
  const pos = num % 10;
  const zoneLabel = RESULT_SPOT_ZONES[zone];
  const posLabel = GRID_3X3_LABELS[pos];

  if (zoneLabel && posLabel) {
    return `${zoneLabel} - ${posLabel}`;
  }
  // 세부 위치 없이 구역 코드만 저장된 경우 (60/70/80/90)
  if (zoneLabel && pos === 0) {
    return zoneLabel;
  }
  return `위치 코드 #${num}`;
}

export function getShortResultSpotLabel(code) {
  if (code === null || code === undefined || code === '') return '-';
  const num = Number(code);
  if (SHORT_RESULT_SPOT_BASE[num]) return SHORT_RESULT_SPOT_BASE[num];

  const zone = Math.floor(num / 10) * 10;
  const pos = num % 10;
  const zoneShort = SHORT_RESULT_SPOT_ZONES[zone];
  const posShort = SHORT_GRID_3X3_LABELS[pos];

  if (zoneShort && posShort) {
    return `${zoneShort}·${posShort}`;
  }
  return SHORT_RESULT_SPOT_ZONES[num] || `#${num}`;
}

export function spotToLieCode(spotCode) {
  if (spotCode === null || spotCode === undefined || spotCode === '') return null;
  const num = Number(spotCode);
  if (Number.isNaN(num)) return null;
  if (num === 99) return 7; // 홀인 = 그린
  if (num === 10) return 2;
  if (num === 20 || (num >= 90 && num <= 98)) return 3;
  if (num === 30) return 4;
  if (num === 60 || (num >= 61 && num <= 69)) return 5;
  if (num === 80 || (num >= 81 && num <= 89)) return 6;
  if (num === 70 || (num >= 71 && num <= 79)) return 7;
  if (num === 40 || num === 50 || num === 55) return 8;
  return null;
}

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