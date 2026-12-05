/** 휴대폰 번호 다루기 — 전체 번호는 010-1234-5678 형식으로 저장합니다. */

export function digitsOnly(value: string): string {
  return String(value ?? "").replace(/\D/g, "");
}

/** 입력 중 자동 하이픈: 01012345678 → 010-1234-5678 */
export function formatPhoneInput(value: string): string {
  const d = digitsOnly(value).slice(0, 11);
  if (d.length <= 3) return d;
  if (d.length <= 7) return `${d.slice(0, 3)}-${d.slice(3)}`;
  return `${d.slice(0, 3)}-${d.slice(3, d.length - 4)}-${d.slice(d.length - 4)}`;
}

/** 01012345678 / 010 1234 5678 / 010-1234-5678 → 010-1234-5678 (형식이 틀리면 null) */
export function normalizePhone(value: string): string | null {
  const d = digitsOnly(value);
  if (!/^01[0-9]{8,9}$/.test(d)) return null;
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  return `${d.slice(0, 3)}-${d.slice(3, 7)}-${d.slice(7)}`;
}

/** 010-****-1234 처럼 가운데를 가린 표기 */
export function maskPhone(phone: string): string {
  const d = digitsOnly(phone);
  if (d.length < 7) return phone;
  return `${d.slice(0, 3)}-****-${d.slice(-4)}`;
}

export function last4(phone: string): string {
  return digitsOnly(phone).slice(-4);
}
