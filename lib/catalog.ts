import type { OrderStatus, ProductCategory } from "./types";

export const STORE = {
  name: "소도몰 충주호암점",
  tagline: "오늘의 공구 & 바로 픽업 주문",
  address: "충주시 호암수청1로 29",
  hours: "평일 13:00 ~ 20:00",
  closed: "토·일 휴무",
};

export const CATEGORIES: ProductCategory[] = ["식품", "생활", "선물"];

export const CATEGORY_LABEL: Record<ProductCategory, string> = {
  식품: "먹거리",
  생활: "생활·뷰티",
  선물: "선물·주류",
};

export function formatPrice(value: number): string {
  return `${value.toLocaleString("ko-KR")}원`;
}

const EMOJI_RULES: Array<[RegExp, string]> = [
  [/김치/, "🥬"],
  [/오징어|낙지|골뱅이|꼬막|바지락|연포탕|명란|꿔바로우/, "🦑"],
  [/떡|꼬치/, "🍡"],
  [/우동|칼국수|짜장|짬뽕|찜닭/, "🍜"],
  [/치즈|오리|삼겹|갈비|돈까스|닭|만두/, "🍖"],
  [/마늘|고추가루|감자|밤|김$|김서방/, "🌾"],
  [/주스|쥬스|과일|사과|한라봉|패션후르츠/, "🍹"],
  [/홍삼|비타민|마그네슘|콜라겐|유산균|프로바이오|밀크씨슬|베르베린|이노시톨|마카|다이어트|푸룬|글루타치온|셀레늄|아연|오메가/, "💊"],
  [/생리대/, "🌸"],
  [/샴푸|세정제|크림|앰플|마스크팩|패드|스킨|밤|겔|클렌징|토너|로션/, "🧴"],
  [/청소|코팅|클리너|김치통|보관용기|우산|청소포|퀴지|보온팩|물받이/, "🧽"],
  [/드라이기|피지|각질|견인기|무릎베개|쿨패치|돋보기|전동/, "🔌"],
  [/젤리|캔디|초콜릿|과자|롤리/, "🍬"],
  [/모히토|와인|위스키|알리제|데이트립|버니니/, "🍷"],
  [/정과|선물|세트/, "🎁"],
];

export function emojiFor(name: string, category: ProductCategory): string {
  for (const [pattern, emoji] of EMOJI_RULES) {
    if (pattern.test(name)) return emoji;
  }
  if (category === "식품") return "🧺";
  if (category === "생활") return "🧴";
  return "🎁";
}

export const STATUS_LABEL: Record<OrderStatus, string> = {
  received: "접수",
  ready: "준비완료",
  done: "픽업완료",
  canceled: "취소",
};

const WEEKDAYS = ["일", "월", "화", "수", "목", "금", "토"];

export interface PickupSlot {
  value: string;
  label: string;
}

/** 오늘(영업일·영업시간 안)부터 순서대로 픽업 시간 후보를 만듭니다. */
export function pickupSlots(now = new Date()): PickupSlot[] {
  const slots: PickupSlot[] = [];
  const cursor = new Date(now.getTime());
  cursor.setMinutes(0, 0, 0);

  for (let day = 0; day < 7 && slots.length < 8; day += 1) {
    const date = new Date(cursor.getTime() + day * 24 * 60 * 60 * 1000);
    const weekday = date.getDay();
    if (weekday === 0 || weekday === 6) continue; // 토·일 휴무

    for (let hour = 13; hour <= 19 && slots.length < 8; hour += 1) {
      const at = new Date(date.getTime());
      at.setHours(hour, 0, 0, 0);
      // 최소 1시간 뒤부터
      if (at.getTime() < now.getTime() + 60 * 60 * 1000) continue;

      const label =
        day === 0
          ? `오늘 ${String(hour).padStart(2, "0")}:00`
          : `${date.getMonth() + 1}/${date.getDate()}(${WEEKDAYS[weekday]}) ${String(hour).padStart(2, "0")}:00`;
      slots.push({ value: label, label });
    }
  }

  return slots;
}

export function timeAgo(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "방금";
  if (minutes < 60) return `${minutes}분 전`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}시간 전`;
  const days = Math.floor(hours / 24);
  return `${days}일 전`;
}
