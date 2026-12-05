/**
 * 2026-12 웹앱 개편판 데이터 모델
 *
 * 예약·주문은 카카오톡 오픈채팅방 댓글로 받고, 이 앱은
 *  1) 단골 손님 휴대폰 번호 수집(최초 1회)
 *  2) 뒷 4자리로 내 픽업 내역 조회
 *  3) 입고 시 무료 웹 푸시(Web Push) 알림
 * 을 담당합니다.
 */

/** 예약 한 줄의 진행 상태 */
export type PickupStatus = "waiting" | "confirmed" | "ready" | "picked";
// waiting    = 예약대기  (카톡 예약 접수, 수량 확정 전)
// confirmed  = 입고대기  (수량 확정, 물건 들어오길 기다리는 중)
// ready      = 픽업가능  (입고 완료 · 알림 발송)
// picked     = 픽업완료

/**
 * 알림 전송 실패 한 건의 원인.
 * 개인정보 보호를 위해 구독 endpoint 전체 URL·토큰은 담지 않고
 * 호스트명 · HTTP 상태 코드 · 푸시 서비스가 돌려준 짧은 메시지만 남깁니다.
 */
export interface PushLogError {
  /** 푸시 서비스가 돌려준 HTTP 상태 코드 (예: 400, 401, 403, 410, 413). 없으면 설정 오류 */
  statusCode?: number;
  /** 구독 endpoint의 호스트만 (예: fcm.googleapis.com) — 경로·토큰 제외 */
  host?: string;
  /** 푸시 서비스 응답 본문 또는 에러 메시지 (URL·긴 토큰은 가림) */
  message: string;
}

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  createdAt: string;
  userAgent?: string;
}

export interface Customer {
  id: string;
  /** 전체 휴대폰 번호, 010-1234-5678 형식. 사장님 화면에서만 보입니다. */
  phone: string;
  /** 숫자만 4자리 */
  phone4: string;
  /** 개인정보 수집·알림 수신 동의 시각 (ISO) */
  consentAt: string;
  createdAt: string;
  updatedAt: string;
  pushSubscriptions: PushSubscriptionRecord[];
}

/** 카톡 주문표의 품목 하나 (입고 예정일 단위) */
export interface PickupItem {
  id: string;
  name: string;
  /** 판매가(원). 모르면 0 */
  price: number;
  /** 입고 예정일 표기. 예) "12/9", "2026-12-09" */
  arrivalDate: string;
  /** 사장님이 [입고 완료 · 알림 보내기]를 누른 시각 */
  readyAt?: string;
  createdAt: string;
  updatedAt: string;
}

/** 품목 × 손님(뒷 4자리) 예약 한 줄 */
export interface Reservation {
  id: string;
  itemId: string;
  phone4: string;
  qty: number;
  status: PickupStatus;
  createdAt: string;
  updatedAt: string;
}

export interface PushLog {
  id: string;
  itemId: string;
  itemName: string;
  /** 알림을 받은 손님 수 */
  sent: number;
  /** 알림을 켜지 않은 손님 수 (번호는 등록했는데 알림 꺼짐) */
  noSub: number;
  /** 번호를 아직 등록하지 않은 예약자 수 */
  unregistered: number;
  /** 구독이 만료된 손님 수 */
  expired: number;
  /** 알림 키가 바뀌어 다시 연결해야 하는 손님 수 (구독은 정리해 둡니다) */
  stale?: number;
  /** 전송에 실패한 손님 수 */
  failed: number;
  /** 실패가 난 경우 마지막 실패 원인 (성공만 한 로그에는 없습니다) */
  lastError?: PushLogError;
  /** 실패 원인 최대 5건 (위와 같은 내용의 목록) */
  errors?: PushLogError[];
  at: string;
}

export interface StoreState {
  version: 2;
  customers: Customer[];
  items: PickupItem[];
  reservations: Reservation[];
  pushLogs: PushLog[];
  seq: number;
  /** 환경변수 VAPID 키가 없을 때 자동 생성해 보관하는 키 */
  vapid?: { publicKey: string; privateKey: string };
  /** 예전(v1) 주문형 앱 데이터 — 지우지 않고 보관만 합니다. */
  legacy?: { products?: unknown[]; orders?: unknown[] };
}
