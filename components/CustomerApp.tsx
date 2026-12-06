"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CUSTOMER_STATUS_HINT,
  STORE,
  amountText,
  formatPrice,
} from "@/lib/catalog";
import { CUSTOMER_STATUS_SHORT } from "@/lib/orders";
import { compareArrivalDesc, dateHeadLabel, isFutureArrival, isStaleArrival, todayISO } from "@/lib/dates";
import { formatPhoneInput, normalizePhone } from "@/lib/phone";
import type { PickupStatus } from "@/lib/types";

interface LookupItem {
  id: string;
  itemId: string;
  name: string;
  price: number;
  qty: number;
  amount: number;
  arrivalDate: string;
  nickname: string;
  prepaid: boolean;
  status: PickupStatus;
  orderedAt: string;
}

interface LookupSummary {
  total: number;
  ready: number;
  upcoming: number;
  picked: number;
  readyAmount: number;
  pickableAmount: number;
  nicknames: string[];
}

interface NicknameGroup {
  /** 닉네임 (빈 값이면 '이름 없이 주문한 건') */
  nickname: string;
  count: number;
  active: number;
}

interface LookupResponse {
  items?: LookupItem[];
  summary?: LookupSummary;
  registered?: boolean;
  needsNickname?: boolean;
  nicknameGroups?: NicknameGroup[];
  selectedNickname?: string;
  error?: string;
}

/**
 * 예전에 주문조회 뒷 4자리를 담아 두던 열쇠. 지금은 저장하지 않고,
 * 예전에 남은 값이 있으면 화면에 들어올 때 지우기만 합니다.
 */
const LEGACY_STORAGE_PHONE4 = "hoam.v2.phone4";
const STORAGE_NICK = "hoam.v2.nick.";

function readSavedNickname(phone4: string): string {
  try {
    return localStorage.getItem(STORAGE_NICK + phone4) ?? "";
  } catch {
    return "";
  }
}

type PushState = "idle" | "on" | "denied" | "unsupported" | "error";

const STATUS_RANK: Record<PickupStatus, number> = {
  ready: 0,
  confirmed: 1,
  waiting: 2,
  noshow: 3,
  picked: 4,
  cancelled: 5,
};

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  const buffer = new ArrayBuffer(raw.length);
  const output = new Uint8Array(buffer);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

/** 기존 구독을 만들 때 쓴 VAPID 공개키 바이트. 브라우저가 알려 주지 않으면 null. */
function subscriptionKeyBytes(subscription: PushSubscription): Uint8Array | null {
  let raw: unknown;
  try {
    raw = (subscription.options as { applicationServerKey?: unknown } | undefined)?.applicationServerKey;
  } catch {
    return null;
  }
  if (!raw) return null;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    const view = raw as ArrayBufferView;
    return new Uint8Array(view.buffer as ArrayBuffer, view.byteOffset, view.byteLength);
  }
  return null;
}

function sameKeyBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * 브라우저에 남아 있는 푸시 구독을 서버의 VAPID 공개키와 맞춥니다.
 *
 * 예전(임시·자동 생성) 키로 만든 구독이 그대로 남아 있으면,
 * `/api/push/subscribe`에 그 구독을 다시 보내고 구글 푸시가
 *   403 "the VAPID credentials in the authorization header do not correspond to
 *        the credentials used to create the subscriptions."
 * 로 거절해 입고 알림이 한 통도 가지 않습니다.
 * 그래서 키가 다르면 기존 구독을 버리고 지금 키로 새로 구독합니다.
 */
async function ensurePushSubscription(
  registration: ServiceWorkerRegistration,
  publicKey: string,
): Promise<PushSubscription> {
  const desiredKey = urlBase64ToUint8Array(publicKey);
  const subscribe = () =>
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: desiredKey as BufferSource,
    });

  let existing = await registration.pushManager.getSubscription();
  if (existing) {
    const currentKey = subscriptionKeyBytes(existing);
    if (!currentKey || !sameKeyBytes(currentKey, desiredKey)) {
      try {
        await existing.unsubscribe();
      } catch {
        /* 아래에서 남아 있는지 다시 확인합니다 */
      }
      existing = await registration.pushManager.getSubscription();
      if (existing) throw new Error("old subscription could not be removed");
    }
  }
  if (existing) return existing;

  try {
    return await subscribe();
  } catch (firstError) {
    try {
      const leftover = await registration.pushManager.getSubscription();
      if (leftover) await leftover.unsubscribe();
      return await subscribe();
    } catch {
      throw firstError;
    }
  }
}

interface DayGroup {
  date: string;
  items: LookupItem[];
  total: number;
  ready: number;
}

export default function CustomerApp() {
  const [phone, setPhone] = useState("");
  const [consent, setConsent] = useState(false);
  const [registering, setRegistering] = useState(false);
  const [registerError, setRegisterError] = useState<string | null>(null);
  const [registered, setRegistered] = useState<{
    phone4: string;
    maskedPhone: string;
    phone: string;
    nickname?: string;
  } | null>(null);
  const [registerOpen, setRegisterOpen] = useState(false);
  const [pushState, setPushState] = useState<PushState>("idle");
  const [pushBusy, setPushBusy] = useState(false);

  const [lookup4, setLookup4] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [result, setResult] = useState<{
    phone4: string;
    items: LookupItem[];
    summary: LookupSummary;
    registered: boolean;
  } | null>(null);
  /** 같은 뒷번호가 여럿이라 닉네임을 골라야 하는 상태 */
  const [needsNickname, setNeedsNickname] = useState(false);
  const [nickGroups, setNickGroups] = useState<NicknameGroup[]>([]);
  const [nickFilter, setNickFilter] = useState<string | null>(null);
  const [regNickname, setRegNickname] = useState("");
  const [regNickOptions, setRegNickOptions] = useState<NicknameGroup[]>([]);
  const [nickCustom, setNickCustom] = useState(false);
  const [nickBusy, setNickBusy] = useState(false);
  const [selected, setSelected] = useState<Record<string, true>>({});
  /** 90일 넘게 지난 지난 주문도 펼쳐 볼지 (기본은 접어 둠) */
  const [showOld, setShowOld] = useState(false);

  const resultRef = useRef<HTMLDivElement | null>(null);
  const registerRef = useRef<HTMLDivElement | null>(null);

  const runLookup = useCallback(async (phone4: string, nickname?: string) => {
    if (!/^\d{4}$/.test(phone4)) {
      setLookupError("연락처 뒤 4자리 숫자를 적어 주세요.");
      return;
    }
    setLookupBusy(true);
    setLookupError(null);
    try {
      const res = await fetch("/api/orders/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone4, nickname }),
      });
      const data = (await res.json()) as LookupResponse;
      if (!res.ok || !data.items || !data.summary) {
        setLookupError(data.error ?? "조회하지 못했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }

      const groups = data.nicknameGroups ?? [];
      setNickGroups(groups);
      setNeedsNickname(Boolean(data.needsNickname));

      if (data.needsNickname) {
        // 같은 뒷번호를 쓰는 분이 여럿 — 닉네임을 골라야 내 물건만 보입니다.
        setNickFilter(null);
        setResult({
          phone4,
          items: [],
          summary: data.summary,
          registered: Boolean(data.registered),
        });
      } else {
        const chosen = data.selectedNickname ?? "";
        setNickFilter(chosen || null);
        setResult({
          phone4,
          items: data.items,
          summary: data.summary,
          registered: Boolean(data.registered),
        });
        if (chosen) setRegNickname((prev) => prev || chosen);
        if (chosen || groups.length <= 1) {
          try {
            if (chosen) localStorage.setItem(STORAGE_NICK + phone4, chosen);
            else localStorage.removeItem(STORAGE_NICK + phone4);
          } catch {
            /* 무시 */
          }
        }
      }

      setSelected({});
      setShowOld(false);
      requestAnimationFrame(() => {
        resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    } catch {
      setLookupError("인터넷 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setLookupBusy(false);
    }
  }, []);

  // 주문조회 뒷 4자리 칸은 화면에 들어올 때마다 빈칸으로 시작합니다.
  // 예전에는 마지막으로 조회한 번호를 localStorage에 담아 두고 다음 방문에
  // 그 번호로 자동 조회했는데, 새로 열어도 이전 손님 번호가 남아 보였습니다.
  // 지금은 저장해 둔 번호를 읽지 않고(남아 있으면 지우고) 빈칸으로 시작하며,
  // 알림을 눌러 들어온 링크(?p=1234)만 그 한 번 조회한 뒤 주소에서 값을 지웁니다.
  // 그래서 새로고침하면 다시 빈칸입니다. (웹 푸시 구독은 건드리지 않습니다)
  useEffect(() => {
    try {
      localStorage.removeItem(LEGACY_STORAGE_PHONE4);
    } catch {
      /* 무시 */
    }

    let fromLink = "";
    try {
      const url = new URL(window.location.href);
      fromLink = url.searchParams.get("p") ?? "";
      if (url.searchParams.has("p")) {
        url.searchParams.delete("p");
        window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
      }
    } catch {
      /* 무시 */
    }

    if (!/^\d{4}$/.test(fromLink)) return;
    const phone4 = fromLink;
    setLookup4(phone4);
    const savedNick = readSavedNickname(phone4);
    void runLookup(phone4, savedNick || undefined);
  }, [runLookup]);

  // 번호를 다 적으면, 그 뒷번호로 주문한 닉네임을 확인해
  // 같은 뒷번호가 여럿인 경우 내 닉네임을 고르게 합니다 (알림이 내 것만 가도록).
  useEffect(() => {
    const digits = phone.replace(/\D/g, "");
    if (digits.length < 10) {
      setRegNickOptions([]);
      setNickBusy(false);
      return;
    }
    const phone4 = digits.slice(-4);
    let alive = true;
    setNickBusy(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch("/api/customers/nicknames", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone4 }),
        });
        const data = (await res.json()) as { nicknames?: NicknameGroup[] };
        if (!alive) return;
        const list = Array.isArray(data.nicknames) ? data.nicknames : [];
        setRegNickOptions(list);
        setRegNickname((prev) => {
          if (list.length === 1) return list[0].nickname;
          if (list.length === 0) return prev;
          return list.some((option) => option.nickname === prev) ? prev : "";
        });
      } catch {
        if (alive) setRegNickOptions([]);
      } finally {
        if (alive) setNickBusy(false);
      }
    }, 350);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [phone]);

  async function enablePush(withPhone: string): Promise<void> {
    if (typeof window === "undefined") return;
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
      setPushState("unsupported");
      return;
    }
    setPushBusy(true);
    try {
      const registration = await navigator.serviceWorker.register("/sw.js");
      const permission =
        Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
      if (permission !== "granted") {
        setPushState("denied");
        return;
      }
      const keyRes = await fetch("/api/push/public-key", { cache: "no-store" });
      const keyData = (await keyRes.json()) as { publicKey?: string };
      if (!keyRes.ok || !keyData.publicKey) {
        setPushState("error");
        return;
      }
      const subscription = await ensurePushSubscription(registration, keyData.publicKey);

      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: withPhone, subscription: subscription.toJSON() }),
      });
      setPushState(res.ok ? "on" : "error");
    } catch {
      setPushState("error");
    } finally {
      setPushBusy(false);
    }
  }

  async function register(thenPush = true) {
    setRegisterError(null);
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setRegisterError("휴대폰 번호를 010-0000-0000 형식으로 적어 주세요.");
      return;
    }
    if (!consent) {
      setRegisterError("개인정보 수집·알림 수신에 동의해 주세요.");
      return;
    }
    if (regNickOptions.length >= 2 && !regNickname.trim()) {
      setRegisterError("같은 뒷번호를 쓰는 분이 여럿이에요. 내 닉네임을 골라 주세요.");
      return;
    }

    setRegistering(true);
    try {
      const res = await fetch("/api/customers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: normalized, consent: true }),
      });
      const data = (await res.json()) as {
        phone4?: string;
        maskedPhone?: string;
        nickname?: string;
        error?: string;
      };
      if (!res.ok || !data.phone4) {
        setRegisterError(data.error ?? "등록하지 못했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }

      setRegistered({
        phone4: data.phone4,
        maskedPhone: data.maskedPhone ?? normalized,
        phone: normalized,
        nickname: data.nickname || regNickname.trim() || undefined,
      });
      setLookup4(data.phone4);
      // 번호 등록이 끝났으니 바로 알림을 시도하고, 내 내역도 보여 줍니다.
      if (thenPush) await enablePush(normalized);
      void runLookup(data.phone4, data.nickname || regNickname.trim() || undefined);
    } catch {
      setRegisterError("인터넷 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setRegistering(false);
    }
  }

  const today = todayISO();

  /** 입고일별 카드 — **최신 입고일이 먼저**(12/14 → 12/9 → 11/26 …) */
  const dayGroups = useMemo<DayGroup[]>(() => {
    const map = new Map<string, LookupItem[]>();
    for (const item of result?.items ?? []) {
      const key = item.arrivalDate || "";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([date, items]) => {
        const sorted = [...items].sort(
          (a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.name.localeCompare(b.name, "ko"),
        );
        return {
          date,
          items: sorted,
          total: sorted
            .filter((item) => item.status !== "cancelled")
            .reduce((sum, item) => sum + item.amount, 0),
          ready: sorted.filter((item) => item.status === "ready").length,
        };
      })
      .sort((a, b) => compareArrivalDesc(a.date, b.date));
  }, [result]);

  /** 90일 넘게 지난 지난 주문 (장부에서 옛날 예약까지 들어와 쌓입니다) */
  const oldGroups = useMemo(
    () => dayGroups.filter((group) => isStaleArrival(group.date, today)),
    [dayGroups, today],
  );
  const groups = useMemo(
    () => (showOld ? dayGroups : dayGroups.filter((group) => !isStaleArrival(group.date, today))),
    [dayGroups, showOld, today],
  );
  const oldCount = oldGroups.reduce((sum, group) => sum + group.items.length, 0);

  const selectedItems = useMemo(
    () => (result?.items ?? []).filter((item) => selected[item.id]),
    [result, selected],
  );
  const selectedAmount = selectedItems.reduce((sum, item) => sum + item.amount, 0);
  const selectedCount = selectedItems.length;
  const selectedPrepaid = selectedItems.filter((item) => item.prepaid).length;

  function toggleSelected(id: string) {
    setSelected((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });
  }

  const pushLine =
    pushState === "on"
      ? "알림을 켰어요! 입고되면 폰으로 알려 드릴게요."
      : pushState === "denied"
        ? "알림이 꺼져 있어요. 폰 설정에서 알림을 허용해 주세요."
        : pushState === "unsupported"
          ? "이 브라우저는 알림을 지원하지 않아요. 내역 조회는 그대로 쓰실 수 있어요."
          : pushState === "error"
            ? "알림을 켜지 못했어요. 한 번 더 눌러 주세요."
            : pushState === "idle"
              ? "물건이 들어오면 폰으로 무료 알림을 보내 드려요."
              : "알림을 준비하고 있어요…";

  return (
    <div className={`shell${selectedCount > 0 ? " has-bar" : ""}`}>
      <header className="hero">
        <div className="hero-top">
          <span className="addr">📍 {STORE.address}</span>
        </div>
        <h1>{STORE.name}</h1>
        <p>
          {STORE.hours} · {STORE.closed}
        </p>
        <div className="hero-pickup" aria-label="픽업 안내">
          <div className="hero-pickup-row">
            <span className="hero-pickup-ico" aria-hidden>
              🥗
            </span>
            <span>
              <b>신선식품</b>(냉장·야채·과일 등) <b>당일 픽업</b>
            </span>
          </div>
          <div className="hero-pickup-row">
            <span className="hero-pickup-ico" aria-hidden>
              📦
            </span>
            <span>
              <b>실온·냉동 입고일 포함 3일 픽업</b>
              <span className="hero-pickup-note">
                이후 현장판매 전환 · <strong>노쇼 금지</strong>
              </span>
            </span>
          </div>
        </div>
      </header>

      <div className="tab-pair" role="tablist" aria-label="메뉴">
        <span className="tab-pair-btn" data-active="true" role="tab" aria-selected="true">
          주문 조회
        </span>
        <button className="tab-pair-btn" onClick={() => setRegisterOpen(true)} role="tab" aria-selected="false">
          알림 받기
        </button>
      </div>

      <section className="lookup-card" id="lookup" ref={resultRef}>
        <h2 className="lookup-title">주문 조회</h2>
        <div className="lookup-bar">
          <span className="store-badge">충주호암점</span>
          <input
            value={lookup4}
            onChange={(event) => setLookup4(event.target.value.replace(/\D/g, "").slice(0, 4))}
            onKeyDown={(event) => {
              if (event.key === "Enter") void runLookup(lookup4);
            }}
            placeholder="0000"
            name="hoam-lookup-phone4"
            type="text"
            inputMode="numeric"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={4}
            aria-label="연락처 뒤 4자리"
            className="phone4-input"
          />
          <button className="search-btn" onClick={() => void runLookup(lookup4)} disabled={lookupBusy}>
            {lookupBusy ? "조회 중…" : "조회"}
          </button>
        </div>
        <p className="lookup-hint">연락처 뒤 4자리만 넣으면 지금 찾아갈 물건이 보여요.</p>

        {lookupError ? <p className="error">{lookupError}</p> : null}
      </section>

      {/* 무료 알림 상태 */}
      <section className="push-strip" data-state={pushState}>
        <span className="push-icon" aria-hidden>
          🔔
        </span>
        <div className="push-copy">
          <b>{registered ? `${registered.maskedPhone} 등록됨` : result?.registered ? "번호 등록됨" : "무료 픽업 알림"}</b>
          <span>{pushLine}</span>
        </div>
        {registered || result?.registered ? (
          <button
            className="push-action"
            onClick={() => {
              if (registered) void enablePush(registered.phone);
              else setRegisterOpen(true);
            }}
            disabled={pushBusy}
          >
            {pushBusy ? "켜는 중…" : pushState === "on" ? "다시 확인" : "알림 켜기"}
          </button>
        ) : (
          <button className="push-action" onClick={() => setRegisterOpen(true)}>
            번호 등록
          </button>
        )}
      </section>

      {registerOpen || registered || !result ? (
        <section className="card register-card" id="register" ref={registerRef}>
          <div className="card-head">
            <div>
              <h2>번호 등록하고 무료 픽업 알림 받기</h2>
              <p className="lead">처음 한 번만 적어 주세요. 물건이 들어오면 폰으로 무료 알림을 보내 드려요.</p>
            </div>
            {registered || result ? (
              <button className="link-btn" onClick={() => setRegisterOpen(false)}>
                접기
              </button>
            ) : null}
          </div>

          {registered ? (
            <div className="done-box">
              <div className="done-badge">✅</div>
              <b>{registered.maskedPhone} 등록 완료</b>
              <p className="hint">{pushLine}</p>
              <button className="ghost small" onClick={() => void enablePush(registered.phone)} disabled={pushBusy}>
                {pushBusy ? "켜는 중…" : pushState === "on" ? "알림 다시 확인" : "무료 알림 켜기"}
              </button>
              <button
                className="link-btn"
                onClick={() => {
                  setRegistered(null);
                  setPushState("idle");
                  setPhone("");
                  setConsent(false);
                }}
              >
                다른 번호로 등록
              </button>
            </div>
          ) : (
            <>
              <div className="field">
                <label htmlFor="phone">휴대폰 번호</label>
                <input
                  id="phone"
                  value={phone}
                  onChange={(event) => setPhone(formatPhoneInput(event.target.value))}
                  placeholder="010-0000-0000"
                  inputMode="numeric"
                  autoComplete="tel"
                />
              </div>

              <p className="hint" style={{ marginTop: -4 }}>
                이미 등록하셨어도 같은 번호를 다시 넣어도 돼요. (중복으로 쌓이지 않고 알림만 다시 켜집니다)
              </p>

              {regNickOptions.length >= 2 ? (
                <div className="field">
                  <label>
                    내 닉네임 <b>· 같은 뒷번호 {regNickOptions.length}명</b>
                  </label>
                  <p className="hint" style={{ marginTop: -2 }}>
                    같은 뒷번호를 쓰는 분이 여럿이에요. 카톡·당근에서 쓴 닉네임을 골라 주세요.
                    <b> 알림이 내 것만</b> 갑니다.
                  </p>
                  <div className="nick-chips" role="group" aria-label="내 닉네임 선택">
                    {regNickOptions.map((option) => (
                      <button
                        key={option.nickname}
                        type="button"
                        className="nick-chip"
                        data-active={!nickCustom && regNickname === option.nickname}
                        onClick={() => {
                          setNickCustom(false);
                          setRegNickname(option.nickname);
                        }}
                      >
                        {option.nickname}
                      </button>
                    ))}
                    <button
                      type="button"
                      className="nick-chip"
                      data-active={nickCustom}
                      onClick={() => {
                        setNickCustom(true);
                        setRegNickname("");
                      }}
                    >
                      목록에 없어요
                    </button>
                  </div>
                  {nickCustom ? (
                    <input
                      value={regNickname}
                      onChange={(event) => setRegNickname(event.target.value.slice(0, 20))}
                      placeholder="카톡·당근 닉네임"
                      aria-label="내 닉네임"
                      maxLength={20}
                    />
                  ) : null}
                </div>
              ) : (
                <div className="field">
                  <label htmlFor="nickname">
                    닉네임 {regNickOptions.length === 1 ? "· 확인해 주세요" : "(선택)"}
                  </label>
                  <input
                    id="nickname"
                    value={regNickname}
                    onChange={(event) => setRegNickname(event.target.value.slice(0, 20))}
                    placeholder="카톡·당근에서 쓴 닉네임"
                    maxLength={20}
                  />
                  <p className="hint" style={{ marginTop: 6 }}>
                    {nickBusy
                      ? "이 뒷번호로 주문한 닉네임을 확인하고 있어요…"
                      : regNickOptions.length === 1
                        ? `이 뒷번호로 주문한 닉네임은 ${regNickOptions[0].nickname} 님이에요.`
                        : "같은 뒷번호를 쓰는 분이 여럿이면 닉네임까지 맞아야 알림이 내 것만 갑니다."}
                  </p>
                </div>
              )}

              <label className="check" htmlFor="consent">
                <input
                  id="consent"
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                />
                <span>
                  <b>[필수]</b> 개인정보 수집 및 입고·픽업 알림 수신에 동의합니다.
                </span>
              </label>

              <details className="policy">
                <summary>수집하는 정보와 쓰임새 보기</summary>
                <ul>
                  <li>수집 항목: 휴대폰 번호, 닉네임(같은 뒷번호를 쓰는 분과 구분용)</li>
                  <li>이용 목적: 입고·픽업 알림 발송, 픽업 확인</li>
                  <li>보유 기간: 등록 해지 또는 삭제 요청 시까지</li>
                  <li>동의를 거부하셔도 픽업은 가능하지만, 무료 알림은 받으실 수 없어요.</li>
                  <li>전체 번호는 매장에서만 보고, 조회 화면에는 뒷 4자리만 표시됩니다.</li>
                </ul>
              </details>

              {registerError ? <p className="error">{registerError}</p> : null}

              <button className="primary" onClick={() => void register()} disabled={registering}>
                {registering ? "등록하는 중…" : "등록하고 무료 알림 받기"}
              </button>

              <p className="hint">
                📱 아이폰은 <b>공유 → &lsquo;홈 화면에 추가&rsquo;</b> 후 그 아이콘으로 열면 알림이 와요.
              </p>
            </>
          )}
        </section>
      ) : null}

      {result ? (
        <div className="results">
          {needsNickname ? (
            <section className="nick-pick">
              <b>같은 뒷번호를 쓰는 분이 {nickGroups.length}명이에요</b>
              <p>
                내 닉네임을 고르면 <b>내 물건만</b> 보여 드려요.
                <br />
                다른 분 내역은 보이지 않아요.
              </p>
              <div className="nick-chips" role="group" aria-label="닉네임 선택">
                {nickGroups.map((group) => (
                  <button
                    key={group.nickname || "none"}
                    className="nick-chip"
                    onClick={() => void runLookup(result.phone4, group.nickname)}
                    disabled={lookupBusy}
                  >
                    {group.nickname || "이름 없이 주문"} <small>{group.count}</small>
                  </button>
                ))}
              </div>
              <p className="hint">내 닉네임이 없으면 매장에 말씀해 주세요.</p>
            </section>
          ) : null}

          {!needsNickname && result.summary.ready > 0 ? (
            <div className="ready-strip">
              <b>지금 픽업 가능 {result.summary.ready}건</b>
              <span>{result.summary.readyAmount > 0 ? formatPrice(result.summary.readyAmount) : "매장에서 결제"}</span>
            </div>
          ) : null}

          {needsNickname ? null : result.items.length === 0 ? (
            <div className="empty">
              <span className="big">🧺</span>
              이 뒷번호로 예약된 물건이 없어요.
              <br />
              카톡방 댓글로 예약하셨다면 잠시 뒤 다시 확인해 주세요.
            </div>
          ) : (
            <>
              <div className="nick-bar">
                {nickFilter || "이름 없이 주문"} 님
                {nickGroups.length > 1 ? (
                  <button className="nick-change" onClick={() => void runLookup(result.phone4)} disabled={lookupBusy}>
                    닉네임 바꾸기
                  </button>
                ) : null}
              </div>

              {groups.map((group) => (
                <section className="ord-card" key={group.date || "none"}>
                  <div className="ord-head">
                    <span className="ord-date">{dateHeadLabel(group.date)}</span>
                    <span className="ord-sum">금액 합계: {amountText(group.total)}원</span>
                    {group.date && isFutureArrival(group.date, today) ? (
                      <span className="ord-tag">예정</span>
                    ) : null}
                    {group.ready ? <span className="ord-ready">픽업가능 {group.ready}</span> : null}
                  </div>

                  <div className="ord-table-wrap">
                    <table className="ord-table">
                      <thead>
                        <tr>
                          <th className="c-name">상품</th>
                          <th className="c-qty">수량</th>
                          <th className="c-amt">금액</th>
                          <th className="c-status">상태</th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((item) => {
                          const selectable =
                            item.status !== "picked" &&
                            item.status !== "cancelled" &&
                            item.status !== "noshow";
                          const checked = Boolean(selected[item.id]);
                          return (
                            <tr key={item.id} data-status={item.status} data-checked={checked}>
                              <td className="c-name">
                                <label className="ord-pick">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={!selectable}
                                    onChange={() => toggleSelected(item.id)}
                                    aria-label={`${item.name} 선택`}
                                  />
                                  <span>
                                    {item.name}
                                    {item.prepaid ? <em className="ord-prepaid">선결제</em> : null}
                                    {item.status === "ready" || item.status === "confirmed" ? (
                                      <small className="ord-note">{CUSTOMER_STATUS_HINT[item.status]}</small>
                                    ) : null}
                                  </span>
                                </label>
                              </td>
                              <td className="c-qty">{item.qty}</td>
                              <td className="c-amt">{amountText(item.amount)}</td>
                              <td className="c-status">{CUSTOMER_STATUS_SHORT[item.status]}</td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </section>
              ))}

              {groups.length === 0 && oldGroups.length ? (
                <div className="empty">
                  <span className="big">🗓️</span>
                  최근 90일 안에 찾아갈 물건은 없어요.
                  <br />
                  그보다 오래된 지난 주문은 아래에서 펼쳐 볼 수 있어요.
                </div>
              ) : null}

              {oldGroups.length ? (
                <button className="old-toggle" onClick={() => setShowOld((prev) => !prev)}>
                  {showOld ? `지난 주문 접기 (${oldCount}건)` : `90일 이전 지난 주문 ${oldCount}건 보기`}
                </button>
              ) : null}

              <div className="result-foot">
                <span className="select-hint">가져갈 물건을 체크하면 아래에 합계가 나와요.</span>
                <button className="ghost small" onClick={() => void runLookup(result.phone4)} disabled={lookupBusy}>
                  {lookupBusy ? "확인 중…" : "새로고침"}
                </button>
              </div>
            </>
          )}
        </div>
      ) : null}

      <footer className="footer">
        {STORE.name} · {STORE.address}
        <br />
        {STORE.hours} / {STORE.closed}
        <br />
        번호는 입고·픽업 알림과 픽업 확인에만 씁니다. 등록 해지·삭제는 매장에 말씀해 주세요.
      </footer>

      {selectedCount > 0 ? (
        <div className="pick-bar" role="status">
          <div className="pick-bar-inner">
            <div className="pick-bar-copy">
              <b>총 {formatPrice(selectedAmount) || "0원"}</b>
              <span>
                {selectedCount}건 선택
                {selectedPrepaid ? ` · 선결제 ${selectedPrepaid}건 포함` : ""}
              </span>
            </div>
            <button className="pick-bar-clear" onClick={() => setSelected({})}>
              선택 해제
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
