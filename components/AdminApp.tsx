"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  STATUS_LABEL,
  amountText,
  compactDateTime,
  formatPrice,
  pickupStamp,
  shortDate,
  shortDateTime,
  timeAgo,
} from "@/lib/catalog";
import { compareArrivalDesc, arrivalLabel, dateHeadLabel, isFutureArrival, isStaleArrival, todayISO } from "@/lib/dates";
import { decodeCsvBytes, describeCsvParse, parseOrderCsv, type CsvParseResult } from "@/lib/csvImport";
import { planBatchNotify, resolveBatchRecipients } from "@/lib/batchNotify";
import { describeParse, parseOrdersText, type ParseResult } from "@/lib/orderText";
import {
  ADMIN_STATUS_SHORT,
  STATUS_FILTERS,
  isHighQty,
  paymentOf,
  statusMatchesFilter,
  type StatusFilterKey,
} from "@/lib/orders";
import type { PaymentStatus, PickupItem, PickupStatus, PushLog, Reservation } from "@/lib/types";

type Tab = "pickup" | "lookup" | "orders" | "contacts" | "log";
type ArrivalFilter = "all" | string;

const PIN_KEY = "hoam.admin.pin.v2";
const LOOKUP_KEY = "hoam.admin.lookup4";

/** 뒷 4자리 픽업조회 결과 한 줄 (손님 화면 /api/orders/lookup 과 같은 모양) */
interface PickupLine {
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
  /** 픽업 완료를 누른 시각 (없으면 빈 값) */
  pickedUpAt?: string;
}

interface PickupLookup {
  phone4: string;
  lines: PickupLine[];
  total: number;
  ready: number;
  registered: boolean;
  needsNickname: boolean;
  nicknameGroups: { nickname: string; count: number; active: number }[];
  selectedNickname: string | null;
}

interface CustomerRow {
  id: string;
  phone: string;
  phone4: string;
  nickname?: string;
  pushDevices: number;
  consentAt: string;
  createdAt: string;
}

interface AdminData {
  items: PickupItem[];
  reservations: Reservation[];
  pushLogs: PushLog[];
  pushByPhone4: Record<string, number>;
  stats: {
    items: number;
    reservations: number;
    ready: number;
    picked: number;
    customers: number;
    subscribedCustomers: number;
  };
  mode: "upstash" | "temporary";
  vapid: "env" | "generated";
  /** 장부 자동 연동 상태 (10분 쿨타임) */
  autoSync?: AutoSyncInfo;
}

function itemStatus(item: PickupItem, lines: Reservation[]): PickupStatus {
  if (item.readyAt) return "ready";
  if (lines.some((line) => line.status === "confirmed")) return "confirmed";
  return "waiting";
}

function amountOf(reservation: Reservation, item?: PickupItem): number {
  if (typeof reservation.amount === "number") return reservation.amount;
  if (!item) return 0;
  return Math.max(0, item.price) * Math.max(0, reservation.qty);
}

function isClosed(status: PickupStatus): boolean {
  return status === "picked" || status === "cancelled" || status === "noshow";
}

interface AutoSyncInfo {
  /** 서버에 장부 계정이 있어 자동 연동이 켜져 있는지 */
  enabled: boolean;
  /** 쿨타임(초) — 기본 600초(10분) */
  cooldownSeconds: number;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastErrorAt: string | null;
  /** 다음 자동 연동까지 남은 초 (0이면 다음 손님 조회·화면 열기 때 바로) */
  dueInSeconds: number;
}

interface SyncStatus {
  lastSyncAt: string | null;
  lastMessage: string | null;
  mode?: "upstash" | "temporary";
  /** 서버에 소도몰 계정이 저장돼 있는지 */
  configured?: boolean;
  source?: "env" | "saved" | "none";
  /** 가려진 지점 아이디 (비밀번호는 오지 않습니다) */
  username?: string;
  /** 자동 연동 상태 — /admin 상단에 "자동 연동 중 · 마지막 동기화" 표시 */
  autoSync?: AutoSyncInfo;
}

interface SyncResult extends SyncStatus {
  ok?: boolean;
  error?: string;
  message?: string;
}

export default function AdminApp() {
  const [pin, setPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [checking, setChecking] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  const [tab, setTab] = useState<Tab>("pickup");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [data, setData] = useState<AdminData | null>(null);

  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteMode, setPasteMode] = useState<"replace" | "append">("replace");
  const [preview, setPreview] = useState<ParseResult | null>(null);
  const [importing, setImporting] = useState(false);
  const [importMessage, setImportMessage] = useState<string | null>(null);

  const [csvOpen, setCsvOpen] = useState(false);
  const [csvPreview, setCsvPreview] = useState<CsvParseResult | null>(null);
  const [csvFileName, setCsvFileName] = useState("");
  const [csvImporting, setCsvImporting] = useState(false);
  const [csvMessage, setCsvMessage] = useState<string | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  // 소도몰 장부(iwinv) 직접 불러오기
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [iwinvId, setIwinvId] = useState("");
  const [iwinvPw, setIwinvPw] = useState("");

  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [sendNotes, setSendNotes] = useState<Record<string, string>>({});
  const [includeWaiting, setIncludeWaiting] = useState(true);

  const [arrivalFilter, setArrivalFilter] = useState<ArrivalFilter>("all");
  const [showOldItems, setShowOldItems] = useState(false);
  const [showOldOrders, setShowOldOrders] = useState(false);
  const [selectedItemIds, setSelectedItemIds] = useState<Record<string, true>>({});
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchNote, setBatchNote] = useState<string | null>(null);

  const [statusFilters, setStatusFilters] = useState<StatusFilterKey[]>([]);
  const [prepayFilter, setPrepayFilter] = useState<"all" | "only" | "exclude">("all");
  const [qPhone, setQPhone] = useState("");
  const [qNick, setQNick] = useState("");
  const [qProduct, setQProduct] = useState("");
  const [pageSize, setPageSize] = useState(50);
  const [selectedReservations, setSelectedReservations] = useState<Record<string, true>>({});
  const [pickupBusy, setPickupBusy] = useState(false);
  const [memoDraft, setMemoDraft] = useState<Record<string, string>>({});
  const [memoBusy, setMemoBusy] = useState<string | null>(null);

  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [customerStats, setCustomerStats] = useState({ total: 0, subscribed: 0 });
  const [contactSearch, setContactSearch] = useState("");
  const [customerCsvBusy, setCustomerCsvBusy] = useState(false);

  const [openItemId, setOpenItemId] = useState<string | null>(null);

  // 사장님 화면 안의 뒷 4자리 픽업조회 — 손님 화면과 같은 저장소를 씁니다.
  const [plPhone4, setPlPhone4] = useState("");
  const [plBusy, setPlBusy] = useState(false);
  const [plError, setPlError] = useState<string | null>(null);
  const [plResult, setPlResult] = useState<PickupLookup | null>(null);
  const [plRowBusy, setPlRowBusy] = useState<string | null>(null);
  /** 픽업조회에서 픽업할 줄 하나하나 체크한 것 */
  const [plSelected, setPlSelected] = useState<Record<string, true>>({});

  const load = useCallback(async (currentPin: string) => {
    setLoading(true);
    try {
      const [ordersRes, customersRes] = await Promise.all([
        fetch("/api/admin/orders", { headers: { "x-admin-pin": currentPin }, cache: "no-store" }),
        fetch("/api/admin/customers", { headers: { "x-admin-pin": currentPin }, cache: "no-store" }),
      ]);
      if (ordersRes.status === 401 || customersRes.status === 401) {
        sessionStorage.removeItem(PIN_KEY);
        setPin(null);
        setLoginError("로그인이 풀렸어요. 비밀번호를 다시 넣어 주세요.");
        return;
      }
      const ordersData = (await ordersRes.json()) as AdminData;
      const customersData = (await customersRes.json()) as {
        customers?: CustomerRow[];
        stats?: { total: number; subscribed: number };
      };
      setData(ordersData);
      // 주문 조회 응답에 실려 오는 자동 연동 상태로 상단 표시를 계속 맞춥니다.
      if (ordersData.autoSync) {
        setSyncStatus((prev) => ({
          ...(prev ?? { lastSyncAt: null, lastMessage: null }),
          autoSync: ordersData.autoSync,
          configured: prev?.configured ?? ordersData.autoSync?.enabled,
          mode: ordersData.mode,
        }));
      }
      setCustomers(customersData.customers ?? []);
      setCustomerStats(customersData.stats ?? { total: 0, subscribed: 0 });
    } catch {
      setToast("불러오지 못했어요. 연결을 확인해 주세요.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const saved = sessionStorage.getItem(PIN_KEY);
    if (saved) {
      setPin(saved);
      void load(saved);
    }
  }, [load]);

  useEffect(() => {
    if (!pin) return;
    const timer = setInterval(() => void load(pin), 30000);
    return () => clearInterval(timer);
  }, [pin, load]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 3200);
    return () => clearTimeout(timer);
  }, [toast]);

  /**
   * 사장님 화면의 뒷 4자리 픽업조회.
   *
   * 손님 화면(`/`)과 **같은 API · 같은 저장소(Upstash)**를 쓰기 때문에, 여기서 픽업·결제를
   * 바꾸면 손님 화면 조회에도 그대로 나옵니다. (닉네임이 여럿이면 손님 화면처럼 닉네임부터)
   */
  const runPickupLookup = useCallback(async (phone4: string, nickname?: string, quiet = false) => {
    const digits = String(phone4 ?? "").replace(/\D/g, "").slice(0, 4);
    if (digits.length !== 4) {
      setPlError("연락처 뒤 4자리 숫자를 적어 주세요.");
      return;
    }
    if (!quiet) setPlBusy(true);
    setPlError(null);
    try {
      const res = await fetch("/api/orders/lookup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone4: digits, nickname }),
        cache: "no-store",
      });
      const data = (await res.json()) as {
        items?: PickupLine[];
        summary?: { total: number; ready: number; registered?: boolean };
        registered?: boolean;
        needsNickname?: boolean;
        nicknameGroups?: { nickname: string; count: number; active: number }[];
        selectedNickname?: string;
        error?: string;
      };
      if (!res.ok || !data.items || !data.summary) {
        setPlError(data.error ?? "조회하지 못했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }
      setPlResult({
        phone4: digits,
        lines: data.items,
        total: data.summary.total,
        ready: data.summary.ready,
        registered: Boolean(data.registered ?? data.summary.registered),
        needsNickname: Boolean(data.needsNickname),
        nicknameGroups: data.nicknameGroups ?? [],
        selectedNickname: data.selectedNickname ?? null,
      });
      setPlSelected({});
      try {
        sessionStorage.setItem(LOOKUP_KEY, digits);
      } catch {
        /* 무시 */
      }
    } catch {
      setPlError("연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setPlBusy(false);
    }
  }, []);

  // 사장님 화면을 다시 열면 마지막으로 찾은 뒷 4자리를 채워 둡니다. (저절로 조회하지는 않음)
  useEffect(() => {
    if (!pin) return;
    try {
      const saved = sessionStorage.getItem(LOOKUP_KEY) ?? "";
      if (/^\d{4}$/.test(saved)) setPlPhone4((prev) => prev || saved);
    } catch {
      /* 무시 */
    }
  }, [pin]);

  // /admin 을 홈 화면에 추가했을 때 앱처럼 설치되도록 서비스 워커를 한 번 등록해 둡니다.
  // (public/sw.js 는 화면 요청을 캐시하지 않고 그대로 넘깁니다 — 늘 최신 화면)
  useEffect(() => {
    if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/sw.js").catch(() => {
      /* 알림용 워커가 없어도 화면은 그대로 쓸 수 있습니다 */
    });
  }, []);

  /** 픽업조회에서 한 줄(또는 여러 줄) 상태·결제 바꾸기 — 손님 화면에도 바로 반영됩니다. */
  async function patchPickupLine(
    ids: string[],
    patch: { status?: PickupStatus; paymentStatus?: PaymentStatus },
    doneText: string,
  ) {
    if (!pin || !ids.length || plRowBusy) return;
    setPlRowBusy(ids[0]);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ reservationIds: ids, ...patch }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; updated?: number };
      if (!res.ok || !result.ok) {
        setToast(result.error ?? "바꾸지 못했어요.");
        return;
      }
      // 같은 저장소를 다시 읽어 와서 화면을 손님 화면과 맞춥니다.
      await runPickupLookup(plResult?.phone4 ?? plPhone4, plResult?.selectedNickname ?? undefined, true);
      setToast(ids.length > 1 ? `${doneText} ${result.updated ?? ids.length}건` : doneText);
      void load(pin);
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setPlRowBusy(null);
    }
  }

  const loadSyncStatus = useCallback(async (currentPin: string) => {
    try {
      const res = await fetch("/api/admin/sync-iwinv", {
        headers: { "x-admin-pin": currentPin },
        cache: "no-store",
      });
      if (!res.ok) return;
      setSyncStatus((await res.json()) as SyncStatus);
    } catch {
      /* 상태를 못 읽어도 나머지 화면은 그대로 씁니다 */
    }
  }, []);

  useEffect(() => {
    if (pin) void loadSyncStatus(pin);
  }, [pin, loadSyncStatus]);

  /**
   * 자동 연동 표시 문구.
   * `/admin` 상단에 "자동 연동 중 (마지막 동기화: 방금 전 / 12/6 13:05)"로 보입니다.
   */
  function autoSyncText(): { label: string; detail: string } {
    const info = syncStatus?.autoSync;
    const last = info?.lastSyncAt ?? syncStatus?.lastSyncAt ?? null;
    const enabled = info?.enabled ?? syncStatus?.configured !== false;
    if (!enabled) {
      return { label: "자동 연동 꺼짐", detail: "소도몰 지점 계정을 저장하면 10분마다 알아서 맞춰요." };
    }
    if (!last) {
      return { label: "자동 연동 준비됨", detail: "아직 장부를 한 번도 불러오지 않았어요." };
    }
    const ago = timeAgo(last);
    const agoText = ago === "방금" ? "방금 전" : ago;
    return { label: `자동 연동 중 · ${agoText}`, detail: `마지막 동기화: ${agoText} (${shortDateTime(last)})` };
  }

  /**
   * 소도몰 장부에서 불러오기 — **서버**(`/api/admin/sync-iwinv`)가 지점 관리자 장부에
   * 직접 로그인해 주문을 받아 앱 주문목록에 바로 반영합니다.
   *
   * - `save`  아이디·비밀번호를 서버에 저장하고 바로 한 번 불러옵니다.
   * - `sync`  저장된 계정으로 불러오기만 합니다.
   * - `clear` 저장한 계정을 지웁니다.
   *
   * 계정은 서버 저장소에만 두고, 화면에는 아이디를 가려서만 보여 줍니다.
   */
  async function syncFromServer(mode: "sync" | "save" | "clear") {
    if (!pin || syncBusy) return;
    setSyncError(null);
    setSyncMessage(null);

    if (mode === "save" && (!iwinvId.trim() || !iwinvPw)) {
      setSyncError("소도몰 지점 아이디와 비밀번호를 먼저 넣어 주세요.");
      return;
    }

    setSyncBusy(true);
    try {
      const res = await fetch("/api/admin/sync-iwinv", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify(
          mode === "save"
            ? { action: "save", id: iwinvId.trim(), pw: iwinvPw, closedDays: 30 }
            : { action: mode, closedDays: 30 },
        ),
      });
      const result = (await res.json()) as SyncResult;
      if (!res.ok || !result.ok) {
        setSyncError(result.error ?? "장부를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }

      if (mode === "save" || mode === "clear") {
        setIwinvPw("");
        if (mode === "clear") setIwinvId("");
      }
      setSyncStatus((prev) => ({
        lastSyncAt: result.lastSyncAt ?? new Date().toISOString(),
        lastMessage: result.lastMessage ?? result.message ?? "장부를 불러왔어요.",
        mode: result.mode ?? prev?.mode,
        configured: result.configured ?? prev?.configured,
        source: result.source ?? prev?.source,
        username: result.username ?? prev?.username,
        autoSync: result.autoSync ?? prev?.autoSync,
      }));
      setSyncMessage(result.message ?? "장부를 불러왔어요.");
      setToast(mode === "clear" ? "저장한 소도몰 계정을 지웠어요" : "소도몰 장부를 불러왔어요");
      void load(pin);
    } catch {
      setSyncError("장부를 불러오지 못했어요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setSyncBusy(false);
    }
  }

  async function login() {
    const candidate = pinInput.trim();
    if (!candidate) {
      setLoginError("사장님 비밀번호를 넣어 주세요.");
      return;
    }
    setLoginError(null);
    setChecking(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: candidate }),
      });
      if (!res.ok) {
        setLoginError("비밀번호가 맞지 않아요. 다시 확인해 주세요.");
        return;
      }
      sessionStorage.setItem(PIN_KEY, candidate);
      setPin(candidate);
      setPinInput("");
      setToast("사장님 화면에 들어왔어요");
      void load(candidate);
    } catch {
      setLoginError("연결이 안 돼요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setChecking(false);
    }
  }

  const reservationsByItem = useMemo(() => {
    const map = new Map<string, Reservation[]>();
    for (const reservation of data?.reservations ?? []) {
      const list = map.get(reservation.itemId) ?? [];
      list.push(reservation);
      map.set(reservation.itemId, list);
    }
    return map;
  }, [data]);

  const itemById = useMemo(() => new Map((data?.items ?? []).map((item) => [item.id, item])), [data]);

  const today = todayISO();

  const orderedItems = useMemo(() => {
    const items = [...(data?.items ?? [])];
    items.sort((a, b) => {
      const aReady = Boolean(a.readyAt);
      const bReady = Boolean(b.readyAt);
      if (aReady !== bReady) return aReady ? 1 : -1;
      return a.name.localeCompare(b.name, "ko");
    });
    return items;
  }, [data]);

  /** 입고일별 묶음 (사장님 화면 필터·전체 선택용) */
  const arrivalGroups = useMemo(() => {
    const map = new Map<string, PickupItem[]>();
    for (const item of orderedItems) {
      const key = item.arrivalDate || "";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([date, items]) => {
        const reservations = items.flatMap((item) => reservationsByItem.get(item.id) ?? []);
        const active = reservations.filter((line) => !isClosed(line.status));
        return {
          date,
          items,
          activeCount: active.length,
          people: new Set(active.map((line) => line.phone4)).size,
        };
      })
      .sort((a, b) => compareArrivalDesc(a.date, b.date));
  }, [orderedItems, reservationsByItem]);

  /** 90일 넘게 지난 옛 품목 — 장부에 예약만 하고 픽업하지 않은 옛 주문이 쌓여 있습니다. */
  const oldArrivalGroups = useMemo(
    () => arrivalGroups.filter((group) => isStaleArrival(group.date, today)),
    [arrivalGroups, today],
  );
  const oldItemCount = oldArrivalGroups.reduce((sum, group) => sum + group.items.length, 0);
  const recentItemCount = orderedItems.length - oldItemCount;

  /** 화면에 펼칠 입고일 묶음 — 기본은 최근 90일만 (옛날 품목은 버튼으로 펼쳐 보기) */
  const shownArrivalGroups = useMemo(
    () => (showOldItems ? arrivalGroups : arrivalGroups.filter((group) => !isStaleArrival(group.date, today))),
    [arrivalGroups, showOldItems, today],
  );

  const visibleItems = useMemo(() => {
    const pool = orderedItems.filter(
      (item) => showOldItems || !isStaleArrival(item.arrivalDate || "", today),
    );
    if (arrivalFilter === "all") return pool;
    return pool.filter((item) => (item.arrivalDate || "") === arrivalFilter);
  }, [orderedItems, arrivalFilter, showOldItems, today]);

  const visibleGroups = useMemo(() => {
    const map = new Map<string, PickupItem[]>();
    for (const item of visibleItems) {
      const key = item.arrivalDate || "";
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    return [...map.entries()].sort((a, b) => compareArrivalDesc(a[0], b[0]));
  }, [visibleItems]);

  /** 90일 이전 품목을 접으면 고른 입고일 필터도 같이 풀립니다. */
  function toggleOldItems() {
    setShowOldItems((prev) => {
      if (prev) setArrivalFilter("all");
      return !prev;
    });
  }

  const registeredPhones = useMemo(() => new Set(Object.keys(data?.pushByPhone4 ?? {})), [data]);
  const subscribedPhones = useMemo(
    () =>
      new Set(
        Object.entries(data?.pushByPhone4 ?? {})
          .filter(([, count]) => count > 0)
          .map(([phone4]) => phone4),
      ),
    [data],
  );

  const selectedItemList = useMemo(
    () => (data?.items ?? []).filter((item) => selectedItemIds[item.id]),
    [data, selectedItemIds],
  );

  const batchPlan = useMemo(
    () =>
      planBatchNotify(
        { items: data?.items ?? [], reservations: data?.reservations ?? [] },
        selectedItemList.map((item) => item.id),
        includeWaiting,
        { registered: registeredPhones, subscribed: subscribedPhones },
      ),
    [data, selectedItemList, includeWaiting, registeredPhones, subscribedPhones],
  );

  const batchAmount = useMemo(
    () => batchPlan.groups.reduce((sum, group) => sum + group.amount, 0),
    [batchPlan],
  );

  /** 같은 뒷번호가 여럿이면 닉네임까지 맞는 손님에게만 갑니다 — 미리보기도 같은 기준으로 */
  const batchRecipients = useMemo(
    () =>
      resolveBatchRecipients(
        customers.map((customer) => ({
          id: customer.id,
          phone: customer.phone,
          phone4: customer.phone4,
          nickname: customer.nickname,
          consentAt: customer.consentAt,
          createdAt: customer.createdAt,
          updatedAt: customer.createdAt,
          pushSubscriptions: [],
        })),
        batchPlan.groups,
      ),
    [customers, batchPlan],
  );

  function toggleItem(id: string) {
    setSelectedItemIds((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });
  }

  function toggleGroupSelection(items: PickupItem[]) {
    const ids = items.map((item) => item.id);
    const allSelected = ids.every((id) => selectedItemIds[id]);
    setSelectedItemIds((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        if (allSelected) delete next[id];
        else next[id] = true;
      }
      return next;
    });
  }

  async function sendBatch() {
    if (!pin || !batchPlan.itemIds.length) return;
    const targetCount = batchRecipients.targets.length;
    const message = `선택한 품목 ${batchPlan.itemIds.length}개를 입고 완료로 바꾸고, 예약 손님 ${targetCount}명에게 알림 ${targetCount}통을 보낼까요?`;
    if (!window.confirm(message)) return;
    setBatchBusy(true);
    setBatchNote(null);
    try {
      const res = await fetch("/api/admin/push/notify-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ itemIds: batchPlan.itemIds, includeWaiting }),
      });
      const result = (await res.json()) as {
        ok?: boolean;
        error?: string;
        message?: string;
        sent?: number;
        failed?: number;
        stale?: number;
        lastError?: { statusCode?: number; host?: string; message: string } | null;
      };
      if (!res.ok || !result.ok) {
        setBatchNote(result.error ?? "알림을 보내지 못했어요.");
        return;
      }
      const reason =
        (result.failed || result.stale) && result.lastError
          ? ` · 원인 ${result.lastError.statusCode ?? "-"}${result.lastError.host ? ` ${result.lastError.host}` : ""} ${result.lastError.message}`
          : "";
      setBatchNote(`${result.message ?? "알림을 보냈어요"}${reason}`);
      setToast(result.message ?? "알림을 보냈어요");
      setSelectedItemIds({});
      void load(pin);
    } catch {
      setBatchNote("연결을 확인해 주세요.");
    } finally {
      setBatchBusy(false);
    }
  }

  function runPreview() {
    const parsed = parseOrdersText(pasteText);
    setPreview(parsed);
    setImportMessage(null);
  }

  async function submitImport() {
    if (!pin || !preview || !preview.items.length) return;
    setImporting(true);
    setImportMessage(null);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ mode: pasteMode, items: preview.items }),
      });
      const result = (await res.json()) as {
        error?: string;
        createdItems?: number;
        updatedItems?: number;
        createdReservations?: number;
        updatedReservations?: number;
      };
      if (!res.ok) {
        setImportMessage(result.error ?? "등록하지 못했어요.");
        return;
      }
      setImportMessage(
        `반영 완료 · 품목 ${result.createdItems ?? 0}개 새로, ${result.updatedItems ?? 0}개 갱신 · 예약 ${
          (result.createdReservations ?? 0) + (result.updatedReservations ?? 0)
        }건`,
      );
      setToast("주문표를 반영했어요");
      setPasteOpen(false);
      setPasteText("");
      setPreview(null);
      void load(pin);
    } catch {
      setImportMessage("연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setImporting(false);
    }
  }

  async function pickCsvFile(file: File | null | undefined) {
    if (!file) return;
    setCsvMessage(null);
    try {
      const buffer = await file.arrayBuffer();
      const text = decodeCsvBytes(buffer);
      const parsed = parseOrderCsv(text);
      setCsvFileName(file.name);
      setCsvPreview(parsed);
      if (!parsed.rows.length) setCsvMessage(parsed.warnings[0] ?? "읽을 수 있는 주문 줄이 없어요.");
    } catch {
      setCsvMessage("파일을 읽지 못했어요. CSV 파일인지 확인해 주세요.");
    }
  }

  async function submitCsvImport() {
    if (!pin || !csvPreview || !csvPreview.rows.length) return;
    setCsvImporting(true);
    setCsvMessage(null);
    try {
      const res = await fetch("/api/admin/import-csv", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ rows: csvPreview.rows }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || !result.ok) {
        setCsvMessage(result.error ?? "CSV를 반영하지 못했어요.");
        return;
      }
      setCsvMessage(result.message ?? "CSV를 반영했어요.");
      setToast("주문 CSV를 반영했어요");
      setCsvPreview(null);
      setCsvFileName("");
      if (csvInputRef.current) csvInputRef.current.value = "";
      void load(pin);
    } catch {
      setCsvMessage("연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setCsvImporting(false);
    }
  }

  async function notifyItem(item: PickupItem) {
    if (!pin) return;
    setBusyItem(item.id);
    try {
      const res = await fetch("/api/admin/push/notify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ itemId: item.id, includeWaiting }),
      });
      const result = (await res.json()) as {
        ok?: boolean;
        error?: string;
        sent?: number;
        noSub?: number;
        expired?: number;
        stale?: number;
        failed?: number;
        targetCustomers?: number;
        waitingSkipped?: number;
        message?: string;
        lastError?: { statusCode?: number; host?: string; message: string } | null;
      };
      if (!res.ok || !result.ok) {
        setSendNotes((prev) => ({ ...prev, [item.id]: result.error ?? "알림을 보내지 못했어요." }));
        return;
      }
      // 실패·재연결 필요가 있으면 화면에서 바로 원인을 볼 수 있게 한 줄 덧붙임
      const reason =
        (result.failed || result.stale) && result.lastError
          ? ` · 원인 ${result.lastError.statusCode ?? "-"}${result.lastError.host ? ` ${result.lastError.host}` : ""} ${result.lastError.message}`
          : "";
      setSendNotes((prev) => ({ ...prev, [item.id]: `${result.message ?? "알림을 보냈어요"}${reason}` }));
      setToast(result.message ?? "알림을 보냈어요");
      void load(pin);
    } catch {
      setSendNotes((prev) => ({ ...prev, [item.id]: "연결을 확인해 주세요." }));
    } finally {
      setBusyItem(null);
    }
  }

  async function patchReservation(reservationId: string, status: PickupStatus) {
    if (!pin) return;
    const res = await fetch("/api/admin/orders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ reservationId, status }),
    });
    if (!res.ok) {
      setToast("바꾸지 못했어요. 새로고침 해 주세요.");
      return;
    }
    const result = (await res.json()) as { reservations?: Reservation[] };
    const updated = result.reservations?.[0];
    setData((prev) =>
      prev && updated
        ? {
            ...prev,
            reservations: prev.reservations.map((entry) => (entry.id === reservationId ? updated : entry)),
          }
        : prev,
    );
  }

  async function bulkStatus(status: PickupStatus, label: string) {
    if (!pin) return;
    const ids = Object.keys(selectedReservations);
    if (!ids.length) {
      setToast("바꿀 주문을 먼저 체크해 주세요.");
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건을 '${label}'로 바꿀까요?`)) return;
    setPickupBusy(true);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ reservationIds: ids, status }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; updated?: number };
      if (!res.ok || !result.ok) {
        setToast(result.error ?? "바꾸지 못했어요.");
        return;
      }
      setSelectedReservations({});
      setToast(`${label} ${result.updated ?? ids.length}건`);
      void load(pin);
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setPickupBusy(false);
    }
  }

  async function bulkPayment(paymentStatus: PaymentStatus) {
    if (!pin) return;
    const ids = Object.keys(selectedReservations);
    if (!ids.length) {
      setToast("바꿀 주문을 먼저 체크해 주세요.");
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건을 '${paymentStatus}'로 바꿀까요?`)) return;
    setPickupBusy(true);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ reservationIds: ids, paymentStatus }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; updated?: number };
      if (!res.ok || !result.ok) {
        setToast(result.error ?? "바꾸지 못했어요.");
        return;
      }
      setSelectedReservations({});
      setToast(`${paymentStatus} ${result.updated ?? ids.length}건`);
      void load(pin);
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setPickupBusy(false);
    }
  }

  async function deleteSelected() {
    if (!pin) return;
    const ids = Object.keys(selectedReservations);
    if (!ids.length) {
      setToast("지울 주문을 먼저 체크해 주세요.");
      return;
    }
    if (!window.confirm(`선택한 ${ids.length}건을 지울까요? 되돌릴 수 없어요.`)) return;
    setPickupBusy(true);
    let removed = 0;
    try {
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const res = await fetch(`/api/admin/orders?reservationIds=${encodeURIComponent(chunk.join(","))}`, {
          method: "DELETE",
          headers: { "x-admin-pin": pin },
        });
        const data = (await res.json()) as { ok?: boolean; removed?: number; error?: string };
        if (!res.ok || !data.ok) {
          setToast(data.error ?? "지우지 못했어요.");
          break;
        }
        removed += data.removed ?? 0;
      }
      setSelectedReservations({});
      if (removed) setToast(`${removed}건 지웠어요`);
      void load(pin);
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setPickupBusy(false);
    }
  }

  /** 체크한 주문의 품목을 입고 완료로 바꾸고 예약 손님에게 알림 */
  async function notifySelected() {
    if (!pin) return;
    const rows = (data?.reservations ?? []).filter((reservation) => selectedReservations[reservation.id]);
    const itemIds = [...new Set(rows.map((row) => row.itemId))];
    if (!itemIds.length) {
      setToast("알림 보낼 주문을 먼저 체크해 주세요.");
      return;
    }
    if (
      !window.confirm(
        `체크한 주문의 품목 ${itemIds.length}개를 입고 완료로 바꾸고, 예약 손님에게 알림을 보낼까요?`,
      )
    ) {
      return;
    }
    setPickupBusy(true);
    try {
      const res = await fetch("/api/admin/push/notify-batch", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ itemIds, includeWaiting }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; message?: string };
      if (!res.ok || !result.ok) {
        setToast(result.error ?? "알림을 보내지 못했어요.");
        return;
      }
      setToast(result.message ?? "알림을 보냈어요");
      void load(pin);
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setPickupBusy(false);
    }
  }

  /** 메모 한 줄 저장 (빈 값이면 지우기) */
  async function saveMemo(reservation: Reservation) {
    if (!pin) return;
    const value = memoDraft[reservation.id] ?? reservation.memo ?? "";
    setMemoBusy(reservation.id);
    try {
      const res = await fetch("/api/admin/orders", {
        method: "PATCH",
        headers: { "Content-Type": "application/json", "x-admin-pin": pin },
        body: JSON.stringify({ reservationId: reservation.id, memo: value }),
      });
      const result = (await res.json()) as { ok?: boolean; error?: string; reservations?: Reservation[] };
      if (!res.ok || !result.ok) {
        setToast(result.error ?? "메모를 저장하지 못했어요.");
        return;
      }
      const updated = result.reservations?.[0];
      if (updated) {
        setData((prev) =>
          prev
            ? {
                ...prev,
                reservations: prev.reservations.map((entry) => (entry.id === updated.id ? updated : entry)),
              }
            : prev,
        );
      }
      setMemoDraft((prev) => {
        const next = { ...prev };
        delete next[reservation.id];
        return next;
      });
      setToast(value.trim() ? "메모를 저장했어요" : "메모를 지웠어요");
    } catch {
      setToast("연결을 확인해 주세요.");
    } finally {
      setMemoBusy(null);
    }
  }

  function setSelection(ids: string[], on: boolean) {
    setSelectedReservations((prev) => {
      const next = { ...prev };
      for (const id of ids) {
        if (on) next[id] = true;
        else delete next[id];
      }
      return next;
    });
  }

  function downloadOrdersCsv() {
    if (!orderRows.length) {
      setToast("내려받을 주문이 없어요.");
      return;
    }
    const head = [
      "ID",
      "전화끝",
      "닉네임",
      "입고일",
      "상품",
      "수량",
      "금액",
      "상태",
      "선결제",
      "메모",
      "주문일시",
      "픽업일시",
    ];
    const esc = (value: string) => (/[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value);
    const lines = [head.join(",")];
    for (const { reservation, item, amount } of orderRows) {
      lines.push(
        [
          reservation.externalId ?? reservation.id,
          reservation.phone4,
          reservation.nickname ?? "",
          item?.arrivalDate ?? "",
          item?.name ?? "",
          String(reservation.qty),
          String(amount),
          ADMIN_STATUS_SHORT[reservation.status],
          paymentOf(reservation),
          reservation.memo ?? "",
          compactDateTime(reservation.orderedAt ?? reservation.createdAt),
          compactDateTime(reservation.pickedUpAt ?? reservation.pickupAt),
        ]
          .map((value) => esc(String(value)))
          .join(","),
      );
    }
    const blob = new Blob([`\uFEFF${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `주문목록-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setToast("주문목록 CSV를 내려받았어요");
  }

  async function deleteReservation(reservationId: string) {
    if (!pin) return;
    if (!window.confirm("이 예약을 지울까요?")) return;
    const res = await fetch(`/api/admin/orders?reservationId=${encodeURIComponent(reservationId)}`, {
      method: "DELETE",
      headers: { "x-admin-pin": pin },
    });
    if (!res.ok) {
      setToast("지우지 못했어요.");
      return;
    }
    setData((prev) =>
      prev ? { ...prev, reservations: prev.reservations.filter((entry) => entry.id !== reservationId) } : prev,
    );
    setToast("예약을 지웠어요");
  }

  async function deleteItem(item: PickupItem) {
    if (!pin) return;
    if (!window.confirm(`'${item.name}' 품목과 예약을 모두 지울까요?`)) return;
    const res = await fetch(`/api/admin/orders?itemId=${encodeURIComponent(item.id)}`, {
      method: "DELETE",
      headers: { "x-admin-pin": pin },
    });
    if (!res.ok) {
      setToast("지우지 못했어요.");
      return;
    }
    setData((prev) =>
      prev
        ? {
            ...prev,
            items: prev.items.filter((entry) => entry.id !== item.id),
            reservations: prev.reservations.filter((entry) => entry.itemId !== item.id),
          }
        : prev,
    );
    setOpenItemId(null);
    setToast("품목을 지웠어요");
  }

  async function testPush(phone4: string) {
    if (!pin) return;
    const res = await fetch("/api/admin/push/test", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ phone4 }),
    });
    const result = (await res.json()) as {
      ok?: boolean;
      error?: string;
      sent?: number;
      expired?: number;
      stale?: number;
    };
    const extra = result.stale ? ` · 다시 연결 필요 ${result.stale}대` : "";
    setToast(res.ok ? `테스트 알림 ${result.sent ?? 0}건 보냈어요${extra}` : `${result.error ?? "보내지 못했어요"}${extra}`);
  }

  async function downloadCustomersCsv() {
    if (!pin) return;
    setCustomerCsvBusy(true);
    try {
      const res = await fetch("/api/admin/customers?format=csv", {
        headers: { "x-admin-pin": pin },
        cache: "no-store",
      });
      if (!res.ok) {
        setToast("내려받지 못했어요.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `단골연락처-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setToast("CSV로 내려받았어요");
    } catch {
      setToast("내려받지 못했어요.");
    } finally {
      setCustomerCsvBusy(false);
    }
  }

  const filteredCustomers = useMemo(() => {
    const query = contactSearch.replace(/\D/g, "");
    if (!query) return customers;
    return customers.filter((customer) => customer.phone.replace(/\D/g, "").includes(query));
  }, [customers, contactSearch]);

  /** 주문목록 — 상태 체크 · 선결제 · 전화끝/닉네임/제품명 검색 (소도몰 관리자 사이트와 같은 방식) */
  const orderRows = useMemo(() => {
    const phoneQuery = qPhone.replace(/\D/g, "");
    const nickQuery = qNick.trim().toLowerCase();
    const productQuery = qProduct.trim().toLowerCase();
    // 번호·닉네임·제품명으로 찾을 때는 옛 주문까지 같이 찾습니다. (못 찾으면 답답하니까요)
    const searching = Boolean(phoneQuery || nickQuery || productQuery);
    const hideOld = !showOldOrders && !searching;

    const rows = (data?.reservations ?? []).map((reservation) => {
      const item = itemById.get(reservation.itemId);
      return { reservation, item, amount: amountOf(reservation, item) };
    });

    const filtered = rows.filter(({ reservation, item }) => {
      if (hideOld && isStaleArrival(item?.arrivalDate ?? "", today)) return false;
      if (!statusMatchesFilter(reservation.status, statusFilters)) return false;
      if (prepayFilter !== "all") {
        const paid = paymentOf(reservation) === "결제완료";
        if (prepayFilter === "only" && !paid) return false;
        if (prepayFilter === "exclude" && paid) return false;
      }
      if (phoneQuery && !reservation.phone4.includes(phoneQuery)) return false;
      if (nickQuery && !(reservation.nickname ?? "").toLowerCase().includes(nickQuery)) return false;
      if (productQuery && !(item?.name ?? "").toLowerCase().includes(productQuery)) return false;
      return true;
    });

    // 최신 입고일이 먼저 (12/14 → 12/9 → 11/26 …), 입고일 없는 건 맨 뒤
    return filtered.sort((a, b) => {
      return (
        compareArrivalDesc(a.item?.arrivalDate ?? "", b.item?.arrivalDate ?? "") ||
        (a.item?.name ?? "").localeCompare(b.item?.name ?? "", "ko") ||
        a.reservation.phone4.localeCompare(b.reservation.phone4)
      );
    });
  }, [data, itemById, statusFilters, prepayFilter, qPhone, qNick, qProduct, showOldOrders, today]);

  /** 90일 이전 옛 주문이 몇 건 접혀 있는지 (화면 안내용) */
  const staleOrderCount = useMemo(
    () =>
      (data?.reservations ?? []).filter((reservation) =>
        isStaleArrival(itemById.get(reservation.itemId)?.arrivalDate ?? "", today),
      ).length,
    [data, itemById, today],
  );

  /** 픽업조회 결과 — 입고일별로 묶어 **최신 입고일이 먼저** */
  const plGroups = useMemo(() => {
    const map = new Map<string, PickupLine[]>();
    for (const line of plResult?.lines ?? []) {
      const key = line.arrivalDate || "";
      const list = map.get(key) ?? [];
      list.push(line);
      map.set(key, list);
    }
    return [...map.entries()]
      .map(([date, lines]) => ({
        date,
        lines,
        total: lines.filter((line) => line.status !== "cancelled").reduce((sum, line) => sum + line.amount, 0),
        open: lines.filter((line) => line.status !== "picked" && line.status !== "cancelled" && line.status !== "noshow"),
      }))
      .sort((a, b) => compareArrivalDesc(a.date, b.date));
  }, [plResult]);

  const plOpenLines = useMemo(
    () =>
      (plResult?.lines ?? []).filter(
        (line) => line.status === "waiting" || line.status === "confirmed" || line.status === "ready",
      ),
    [plResult],
  );
  const plOpenAmount = plOpenLines.reduce((sum, line) => sum + line.amount, 0);
  const plUnpaidCount = (plResult?.lines ?? []).filter(
    (line) => !line.prepaid && line.status !== "cancelled",
  ).length;

  /** 픽업조회에서 체크한 줄 — 아직 픽업 전인 줄만 셉니다 */
  const plSelectedRows = useMemo(
    () => plOpenLines.filter((line) => plSelected[line.id]),
    [plOpenLines, plSelected],
  );
  const plSelectedAmount = useMemo(
    () => plSelectedRows.reduce((sum, line) => sum + line.amount, 0),
    [plSelectedRows],
  );

  function togglePickLine(id: string) {
    setPlSelected((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = true;
      return next;
    });
  }

  /** 체크한 줄들만 한 번에 픽업 완료 (누른 시각은 서버가 pickedUpAt에 남김) */
  function pickupCheckedLines() {
    const ids = plSelectedRows.map((line) => line.id);
    if (!ids.length) {
      setToast("픽업할 항목을 먼저 체크해 주세요.");
      return;
    }
    if (!window.confirm(`체크한 ${ids.length}건(${amountText(plSelectedAmount)}원)을 픽업 완료로 바꿀까요?`)) return;
    setPlSelected({});
    void patchPickupLine(ids, { status: "picked" }, "픽업 완료로 바꿨어요");
  }

  /** 입고일 하나의 픽업 전 주문을 한 번에 픽업 완료로 */
  function pickupGroup(lines: PickupLine[]) {
    const ids = lines
      .filter((line) => line.status !== "picked" && line.status !== "cancelled" && line.status !== "noshow")
      .map((line) => line.id);
    if (!ids.length) {
      setToast("픽업할 주문이 없어요.");
      return;
    }
    if (!window.confirm(`${ids.length}건을 픽업 완료로 바꿀까요?`)) return;
    void patchPickupLine(ids, { status: "picked" }, "픽업 완료로 바꿨어요");
  }

  const visibleOrderRows = useMemo(() => orderRows.slice(0, pageSize), [orderRows, pageSize]);

  const selectedOrderRows = useMemo(
    () => orderRows.filter(({ reservation }) => selectedReservations[reservation.id]),
    [orderRows, selectedReservations],
  );
  const selectedOrderAmount = selectedOrderRows.reduce((sum, row) => sum + row.amount, 0);

  const selectionCount = selectedItemList.length;

  if (!pin) {
    return (
      <div className="admin-shell">
        <div className="login-wrap">
          <h1>사장님 로그인</h1>
          <p>픽업 주문·알림 관리 화면이에요. 사장님 비밀번호를 넣어 주세요.</p>
          <input
            className="pin-input"
            type="password"
            value={pinInput}
            onChange={(event) => setPinInput(event.target.value.slice(0, 64))}
            onKeyDown={(event) => {
              if (event.key === "Enter") void login();
            }}
            placeholder="사장님 비밀번호"
            autoComplete="current-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-label="사장님 비밀번호"
          />
          {loginError ? <p className="error">{loginError}</p> : null}
          <button className="primary" onClick={login} disabled={checking}>
            {checking ? "확인 중…" : "들어가기"}
          </button>
          <a className="toplink" href="/" style={{ marginTop: 14 }}>
            ← 손님 화면으로
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className={`admin-shell${tab === "pickup" && selectionCount > 0 ? " has-bar" : ""}${tab === "lookup" && plSelectedRows.length > 0 ? " has-bar" : ""}${tab === "orders" && selectedOrderRows.length > 0 ? " has-bar" : ""}`}>
      <header className="admin-top">
        <div className="row">
          <div className="admin-title">
            <h1>지점 관리자 페이지</h1>
            <span>지점: 충주호암점 · 픽업 알림 + 주문 관리</span>
          </div>
          <button
            className="who"
            onClick={() => {
              sessionStorage.removeItem(PIN_KEY);
              setPin(null);
            }}
          >
            나가기
          </button>
        </div>
        <div className="admin-tabs">
          <button className="admin-tab" data-active={tab === "pickup"} onClick={() => setTab("pickup")}>
            픽업 주문
          </button>
          <button className="admin-tab" data-active={tab === "lookup"} onClick={() => setTab("lookup")}>
            🔍 픽업조회
          </button>
          <button className="admin-tab" data-active={tab === "orders"} onClick={() => setTab("orders")}>
            주문목록
          </button>
          <button className="admin-tab" data-active={tab === "contacts"} onClick={() => setTab("contacts")}>
            연락처
          </button>
          <button className="admin-tab" data-active={tab === "log"} onClick={() => setTab("log")}>
            알림
          </button>
        </div>
      </header>

      <div className={`mode-note ${data?.mode === "upstash" ? "live" : ""}`}>
        {data?.mode === "upstash" ? (
          <span>실시간 저장 중 — 번호·예약이 서버(Upstash)에 안전하게 쌓입니다.</span>
        ) : (
          <span>
            체험 모드예요. 지금은 서버 임시 공간에 저장돼서 앱이 다시 뜨면 사라질 수 있어요. 실제 운영 전에
            README의 &lsquo;Upstash 연결(3분)&rsquo;을 따라 해 주세요.
          </span>
        )}
      </div>

      {tab === "pickup" ? (
        <>
          <div className="stat-row">
            <div className="stat">
              <b>{data?.stats.items ?? 0}</b>
              <span>품목</span>
            </div>
            <div className="stat">
              <b>{data?.stats.reservations ?? 0}</b>
              <span>예약</span>
            </div>
            <div className="stat">
              <b>{data?.stats.ready ?? 0}</b>
              <span>픽업가능</span>
            </div>
            <div className="stat">
              <b>
                {data?.stats.subscribedCustomers ?? 0}
                <small>/{data?.stats.customers ?? 0}</small>
              </b>
              <span>알림 켠 손님</span>
            </div>
          </div>

          <label className="check small" htmlFor="include-waiting">
            <input
              id="include-waiting"
              type="checkbox"
              checked={includeWaiting}
              onChange={(event) => setIncludeWaiting(event.target.checked)}
            />
            <span>
              입고 알림에 <b>예약대기(대기자)</b>까지 포함하기
            </span>
          </label>

          <div className="panel">
            <button className="panel-toggle" onClick={() => setCsvOpen((prev) => !prev)}>
              <span>📄 주문목록 CSV로 한 번에 등록</span>
              <span>{csvOpen ? "접기" : "열기"}</span>
            </button>

            {csvOpen ? (
              <div className="paste-body">
                <p className="hint">
                  소도몰 지점 관리자(<b>주문 → CSV 다운로드</b>)로 받은 파일을 그대로 올리세요.
                  <br />
                  입고일·닉네임·수량·금액·상태(예약/픽업완료/노쇼/취소)·선결제가 한 번에 들어옵니다.
                  <br />
                  <b>같은 파일을 다시 올려도 중복되지 않아요.</b> (이미 보낸 입고 알림도 되돌리지 않습니다)
                </p>

                <input
                  ref={csvInputRef}
                  type="file"
                  accept=".csv,text/csv"
                  style={{ display: "none" }}
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    void pickCsvFile(file);
                  }}
                />
                <div className="row-buttons">
                  <button className="mini ghost" onClick={() => csvInputRef.current?.click()}>
                    CSV 파일 고르기
                  </button>
                  <button
                    className="mini"
                    onClick={() => void submitCsvImport()}
                    disabled={csvImporting || !csvPreview || !csvPreview.rows.length}
                  >
                    {csvImporting ? "등록 중…" : "이 주문 CSV 등록"}
                  </button>
                </div>

                {csvFileName ? (
                  <p className="hint">
                    📄 {csvFileName}
                    {csvPreview ? ` · ${describeCsvParse(csvPreview)}` : ""}
                  </p>
                ) : null}

                {csvMessage ? <p className="hint">{csvMessage}</p> : null}

                {csvPreview && csvPreview.rows.length ? (
                  <div className="preview">
                    {csvPreview.warnings.length ? (
                      <ul className="warn-list">
                        {csvPreview.warnings.slice(0, 5).map((warning, index) => (
                          <li key={index}>{warning}</li>
                        ))}
                        {csvPreview.warnings.length > 5 ? <li>… 외 {csvPreview.warnings.length - 5}줄</li> : null}
                      </ul>
                    ) : null}
                    <div className="csv-preview-wrap">
                      <table className="csv-preview">
                        <thead>
                          <tr>
                            <th>전화끝</th>
                            <th>닉네임</th>
                            <th>상품</th>
                            <th>입고일</th>
                            <th>수량</th>
                            <th>금액</th>
                            <th>상태</th>
                          </tr>
                        </thead>
                        <tbody>
                          {csvPreview.rows.slice(0, 8).map((row, index) => (
                            <tr key={`${row.externalId}-${index}`}>
                              <td>{row.phone4}</td>
                              <td>{row.nickname || "-"}</td>
                              <td className="wide">{row.product}</td>
                              <td>{row.arrivalDate ? arrivalLabel(row.arrivalDate) : "미정"}</td>
                              <td>{row.qty}</td>
                              <td>{row.amount === null ? "-" : row.amount.toLocaleString("ko-KR")}</td>
                              <td>{STATUS_LABEL[row.status]}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    {csvPreview.rows.length > 8 ? (
                      <p className="hint">… 외 {csvPreview.rows.length - 8}건 (등록하면 모두 반영돼요)</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="panel">
            <button className="panel-toggle" onClick={() => setPasteOpen((prev) => !prev)}>
              <span>📋 카톡 주문표 붙여넣어 등록</span>
              <span>{pasteOpen ? "접기" : "열기"}</span>
            </button>

            {pasteOpen ? (
              <div className="paste-body">
                <p className="hint">
                  카톡방 주문표나 사부작이 정리해 준 표를 그대로 복사해 붙여넣으세요.
                  <br />
                  <b>- **효성어묵 (12/9) · 확정** 0112(10) · 4871(5)</b> 같은 줄도, JSON도 읽어요.
                </p>
                <textarea
                  className="paste-box"
                  value={pasteText}
                  onChange={(event) => {
                    setPasteText(event.target.value);
                    setPreview(null);
                  }}
                  placeholder={
                    "- **효성어묵 (12/9) · 확정 (66개)** 0112(10) · 4871(5) · 9396(2)\n- **효성어묵 (12/9) · 대기 (23개)** 6815(2) · 4841(6)"
                  }
                  rows={8}
                />

                <div className="picker" style={{ marginTop: 10 }}>
                  <button data-active={pasteMode === "replace"} onClick={() => setPasteMode("replace")}>
                    주문표대로 맞추기
                  </button>
                  <button data-active={pasteMode === "append"} onClick={() => setPasteMode("append")}>
                    새 주문만 더하기
                  </button>
                </div>
                <p className="hint">
                  {pasteMode === "replace"
                    ? "같은 품목의 예약 수량을 이 표에 맞게 고칩니다. 이미 픽업 완료한 건은 그대로 둡니다."
                    : "이미 있는 예약은 그대로 두고, 표에 있는 뒷번호를 새로 더합니다."}
                </p>

                <div className="row-buttons">
                  <button className="mini ghost" onClick={runPreview} disabled={!pasteText.trim()}>
                    미리보기
                  </button>
                  <button
                    className="mini"
                    onClick={() => void submitImport()}
                    disabled={importing || !preview || !preview.items.length}
                  >
                    {importing ? "등록 중…" : "이 주문표 등록"}
                  </button>
                </div>

                {preview ? (
                  <div className="preview">
                    <b>{describeParse(preview)}</b>
                    {preview.warnings.length ? (
                      <ul className="warn-list">
                        {preview.warnings.slice(0, 6).map((warning, index) => (
                          <li key={index}>{warning}</li>
                        ))}
                        {preview.warnings.length > 6 ? <li>… 외 {preview.warnings.length - 6}줄</li> : null}
                      </ul>
                    ) : null}
                    <div className="preview-items">
                      {preview.items.map((item) => (
                        <div className="preview-item" key={`${item.name}-${item.arrivalDate}`}>
                          <span className="n">{item.name}</span>
                          <span className="d">
                            {item.arrivalDate ? `${item.arrivalDate} 입고 · ` : ""}
                            {item.lines.length}건
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {importMessage ? <p className="hint">{importMessage}</p> : null}
              </div>
            ) : null}
          </div>

          {orderedItems.length === 0 ? (
            <div className="empty">
              <span className="big">🧺</span>
              아직 등록된 품목이 없어요.
              <br />
              위에서 주문목록 CSV를 올리거나 카톡 주문표를 붙여넣어 주세요.
            </div>
          ) : (
            <>
              <div className="arrival-filter" role="group" aria-label="입고일 선택">
                <button data-active={arrivalFilter === "all"} onClick={() => setArrivalFilter("all")}>
                  전체 {showOldItems ? orderedItems.length : recentItemCount}
                </button>
                {shownArrivalGroups.map((group) => (
                  <button
                    key={group.date || "none"}
                    data-active={arrivalFilter === group.date}
                    onClick={() => setArrivalFilter(group.date)}
                  >
                    {group.date ? `${arrivalLabel(group.date)} 입고` : "입고일 미정"} {group.items.length}
                  </button>
                ))}
              </div>

              {oldArrivalGroups.length ? (
                <button className="old-toggle admin" data-active={showOldItems} onClick={toggleOldItems}>
                  {showOldItems
                    ? `90일 이전 지난 품목 ${oldItemCount}개 접기`
                    : `90일 이전 지난 품목 ${oldItemCount}개 보기`}
                </button>
              ) : null}

              <div className="select-row">
                <span className="select-count">
                  {selectionCount ? (
                    <>
                      <b>{selectionCount}개 품목</b> 선택 · 예약 {batchPlan.targetReservationIds.length}건
                    </>
                  ) : (
                    "보낼 품목을 체크하세요"
                  )}
                </span>
                <div className="select-actions">
                  <button
                    className="mini ghost"
                    onClick={() => toggleGroupSelection(visibleItems)}
                    disabled={!visibleItems.length}
                  >
                    {visibleItems.every((item) => selectedItemIds[item.id]) ? "이 목록 해제" : "이 목록 전체 선택"}
                  </button>
                  {selectionCount ? (
                    <button className="mini ghost" onClick={() => setSelectedItemIds({})}>
                      선택 해제
                    </button>
                  ) : null}
                </div>
              </div>

              {batchNote ? <p className="send-note">{batchNote}</p> : null}

              {visibleGroups.map(([date, items]) => (
                <section className="arrival-block" key={date || "none"}>
                  <div className="arrival-head">
                    <b>
                      {date ? `${arrivalLabel(date)} 입고` : "입고일 미정"}
                      {date && isFutureArrival(date, today) ? <span className="day-sub">예정</span> : null}
                    </b>
                    <button className="mini ghost" onClick={() => toggleGroupSelection(items)}>
                      {items.every((item) => selectedItemIds[item.id]) ? "이 입고일 해제" : "이 입고일 전체 선택"}
                    </button>
                  </div>

                  {items.map((item) => {
                    const lines = reservationsByItem.get(item.id) ?? [];
                    const active = lines.filter((line) => !isClosed(line.status));
                    const picked = lines.filter((line) => line.status === "picked");
                    const status = itemStatus(item, lines);
                    const totalQty = active.reduce((sum, line) => sum + line.qty, 0);
                    const totalAmount = active.reduce((sum, line) => sum + amountOf(line, item), 0);
                    const people = new Set(active.map((line) => line.phone4)).size;
                    const waitingCount = new Set(
                      active.filter((line) => line.status === "waiting").map((line) => line.phone4),
                    ).size;
                    const subscribed = new Set(
                      active.filter((line) => (data?.pushByPhone4[line.phone4] ?? 0) > 0).map((line) => line.phone4),
                    ).size;
                    const isOpen = openItemId === item.id;
                    const checked = Boolean(selectedItemIds[item.id]);
                    const sortedLines = [...lines].sort((a, b) => {
                      const aClosed = isClosed(a.status);
                      const bClosed = isClosed(b.status);
                      if (aClosed !== bClosed) return aClosed ? 1 : -1;
                      return (a.nickname ?? "").localeCompare(b.nickname ?? "", "ko") || a.phone4.localeCompare(b.phone4);
                    });

                    return (
                      <article className="item-card" data-status={status} data-selected={checked} key={item.id}>
                        <div className="item-head">
                          <label className="item-pick">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleItem(item.id)}
                              aria-label={`${item.name} 알림 대상으로 선택`}
                            />
                            <div className="item-title">
                              <b>{item.name}</b>
                              <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>
                            </div>
                          </label>
                          <button className="item-more" onClick={() => setOpenItemId(isOpen ? null : item.id)}>
                            {isOpen ? "접기" : "자세히"}
                          </button>
                        </div>

                        <div className="item-meta">
                          <span>{item.arrivalDate ? `입고 ${arrivalLabel(item.arrivalDate)}` : "입고일 미정"}</span>
                          {item.price ? <span>{formatPrice(item.price)}</span> : null}
                          <span>
                            예약 {people}명 · {totalQty}개 · {formatPrice(totalAmount) || "0원"}
                            {waitingCount ? ` (대기 ${waitingCount}명)` : ""}
                          </span>
                          {picked.length ? <span>픽업완료 {picked.length}</span> : null}
                          {subscribed ? <span className="push-on">🔔 알림 {subscribed}명</span> : null}
                        </div>

                        {isOpen ? (
                          <div className="lines">
                            {sortedLines.length === 0 ? <p className="hint">예약이 없어요.</p> : null}
                            {sortedLines.map((line) => (
                              <div className="line" key={line.id} data-picked={line.status === "picked"}>
                                <div className="line-main">
                                  <span className="who">
                                    {line.nickname ? <b>{line.nickname}</b> : <b>닉네임 없음</b>}
                                    <span className="p4">{line.phone4}</span>
                                  </span>
                                  <span className="qty">{line.qty}개</span>
                                  <span className="amt">{formatPrice(amountOf(line, item)) || "0원"}</span>
                                  {line.prepaid ? <span className="prepaid">선결제</span> : null}
                                  <span className={`pill ${line.status}`}>{STATUS_LABEL[line.status]}</span>
                                </div>
                                <div className="line-sub">
                                  <span>
                                    {line.orderedAt ? `주문 ${shortDateTime(line.orderedAt)}` : "주문일 모름"}
                                    {line.memo ? ` · ${line.memo}` : ""}
                                    {line.status === "picked" && pickupStamp(line.pickedUpAt ?? line.pickupAt) ? (
                                      <b className="line-picked-at">
                                        {" "}
                                        픽업완료 ({pickupStamp(line.pickedUpAt ?? line.pickupAt)})
                                      </b>
                                    ) : null}
                                  </span>
                                  <span className="line-actions">
                                    {line.status === "picked" ? (
                                      <button className="tiny" onClick={() => void patchReservation(line.id, "ready")}>
                                        되돌리기
                                      </button>
                                    ) : (
                                      <button className="tiny ok" onClick={() => void patchReservation(line.id, "picked")}>
                                        픽업 완료
                                      </button>
                                    )}
                                    <button
                                      className="tiny ghost"
                                      onClick={() => void deleteReservation(line.id)}
                                      aria-label="예약 지우기"
                                    >
                                      ✕
                                    </button>
                                  </span>
                                </div>
                              </div>
                            ))}
                            <button className="item-delete" onClick={() => void deleteItem(item)}>
                              이 품목 지우기
                            </button>
                          </div>
                        ) : null}

                        <button
                          className={`notify-btn ${item.readyAt ? "again" : ""}`}
                          onClick={() => void notifyItem(item)}
                          disabled={busyItem === item.id}
                        >
                          {busyItem === item.id
                            ? "보내는 중…"
                            : item.readyAt
                              ? "🔔 이 품목만 알림 다시 보내기"
                              : "✅ 이 품목만 입고 · 무료 알림 보내기"}
                        </button>

                        {sendNotes[item.id] ? <p className="send-note">{sendNotes[item.id]}</p> : null}
                        {item.readyAt && !sendNotes[item.id] ? (
                          <p className="send-note muted">입고 알림 보냄 · {shortDateTime(item.readyAt)}</p>
                        ) : null}
                      </article>
                    );
                  })}
                </section>
              ))}
            </>
          )}
        </>
      ) : null}

      {tab === "lookup" ? (
        <>
          <section className="lookup-card pl-card">
            <h2 className="lookup-title">🔍 뒷4자리 픽업조회</h2>
            <div className="lookup-bar">
              <span className="store-badge">충주호암점</span>
              <input
                value={plPhone4}
                onChange={(event) => setPlPhone4(event.target.value.replace(/\D/g, "").slice(0, 4))}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void runPickupLookup(plPhone4);
                }}
                placeholder="0000"
                inputMode="numeric"
                maxLength={4}
                aria-label="연락처 뒤 4자리"
                className="phone4-input"
              />
              <button className="search-btn" onClick={() => void runPickupLookup(plPhone4)} disabled={plBusy}>
                {plBusy ? "조회 중…" : "조회"}
              </button>
            </div>
            <p className="lookup-hint">
              손님 화면과 <b>같은 저장소</b>를 쓰기 때문에, 여기서 <b>픽업완료·결제완료·노쇼</b>를 바꾸면
              손님이 조회했을 때 바로 그대로 보여요.
            </p>
            {plError ? <p className="error">{plError}</p> : null}
          </section>

          {plResult ? (
            plResult.needsNickname ? (
              <section className="nick-pick">
                <b>같은 뒷번호를 쓰는 분이 {plResult.nicknameGroups.length}명이에요</b>
                <p>
                  닉네임을 고르면 <b>그 손님 주문만</b> 보여요. 손님 화면도 닉네임을 먼저 고르게 되어 있어요.
                </p>
                <div className="nick-chips" role="group" aria-label="닉네임 선택">
                  {plResult.nicknameGroups.map((group) => (
                    <button
                      key={group.nickname || "none"}
                      className="nick-chip"
                      onClick={() => void runPickupLookup(plResult.phone4, group.nickname)}
                      disabled={plBusy}
                    >
                      {group.nickname || "이름 없이 주문"} <small>{group.count}</small>
                    </button>
                  ))}
                </div>
              </section>
            ) : plResult.lines.length === 0 ? (
              <div className="empty">
                <span className="big">🧺</span>
                이 뒷번호로 예약된 물건이 없어요.
              </div>
            ) : (
              <>
                <div className="pl-summary">
                  <div className="pl-summary-top">
                    <b>{plResult.selectedNickname || "이름 없이 주문"} 님</b>
                    <button className="ghost small" onClick={() => void runPickupLookup(plResult.phone4)} disabled={plBusy}>
                      {plBusy ? "조회 중…" : "새로고침"}
                    </button>
                  </div>
                  <div className="pl-summary-nums">
                    <span>
                      픽업 전 <b>{plOpenLines.length}건</b>
                    </span>
                    <span>
                      금액 <b>{amountText(plOpenAmount)}원</b>
                    </span>
                    <span>
                      미결제 <b>{plUnpaidCount}건</b>
                    </span>
                    <span>{plResult.registered ? "🔔 알림 등록됨" : "번호 미등록"}</span>
                  </div>
                  {plResult.nicknameGroups.length > 1 ? (
                    <button className="nick-change" onClick={() => void runPickupLookup(plResult.phone4)} disabled={plBusy}>
                      닉네임 바꾸기
                    </button>
                  ) : null}
                </div>

                <div className="pl-pick-bar">
                  <span className="pl-pick-count">
                    {plSelectedRows.length ? (
                      <>
                        <b>선택 {plSelectedRows.length}건</b> · 합계 {amountText(plSelectedAmount)}원
                      </>
                    ) : (
                      "픽업할 항목을 하나씩 체크하세요"
                    )}
                  </span>
                  <div className="pl-pick-actions">
                    {plSelectedRows.length ? (
                      <button className="tiny ghost" onClick={() => setPlSelected({})}>
                        선택 해제
                      </button>
                    ) : null}
                    <button
                      className="tiny ok"
                      onClick={pickupCheckedLines}
                      disabled={!plSelectedRows.length || plRowBusy !== null}
                    >
                      선택 항목 픽업 완료
                    </button>
                  </div>
                </div>

                {plGroups.map((group) => (
                  <section className="ord-card" key={group.date || "none"}>
                    <div className="ord-head">
                      <span className="ord-date">{dateHeadLabel(group.date)}</span>
                      <span className="ord-sum">금액 합계: {amountText(group.total)}원</span>
                      {group.open.length ? (
                        <button
                          className="pl-group-btn"
                          onClick={() => pickupGroup(group.lines)}
                          disabled={plRowBusy !== null}
                        >
                          이 날짜 모두 픽업
                        </button>
                      ) : null}
                    </div>

                    <div className="pl-lines">
                      {group.lines.map((line) => (
                        <div className="pl-row" key={line.id} data-status={line.status} data-checked={Boolean(plSelected[line.id])}>
                          <div className="pl-row-top">
                            {line.status !== "picked" && line.status !== "cancelled" && line.status !== "noshow" ? (
                              <input
                                type="checkbox"
                                className="pl-check"
                                checked={Boolean(plSelected[line.id])}
                                onChange={() => togglePickLine(line.id)}
                                aria-label={`${line.name} 픽업 대상으로 체크`}
                              />
                            ) : (
                              <span className="pl-check-space" aria-hidden />
                            )}
                            <b>{line.name}</b>
                            <span className="pl-qty">{line.qty}개</span>
                            <span className="pl-amt">{amountText(line.amount)}원</span>
                          </div>
                          <div className="pl-row-mid">
                            <span className={`pill ${line.status}`}>
                              {line.status === "picked" && pickupStamp(line.pickedUpAt)
                                ? `픽업완료 (${pickupStamp(line.pickedUpAt)})`
                                : ADMIN_STATUS_SHORT[line.status]}
                            </span>
                            <span className="pl-pay" data-paid={line.prepaid}>
                              {line.prepaid ? "결제완료" : "미결제"}
                            </span>
                          </div>
                          <div className="pl-actions">
                            {line.status === "picked" ? (
                              <button
                                className="tiny ghost"
                                onClick={() => void patchPickupLine([line.id], { status: "ready" }, "픽업을 되돌렸어요")}
                                disabled={plRowBusy !== null}
                              >
                                픽업 되돌리기
                              </button>
                            ) : (
                              <button
                                className="tiny ok"
                                onClick={() => void patchPickupLine([line.id], { status: "picked" }, "픽업 완료로 바꿨어요")}
                                disabled={plRowBusy !== null}
                              >
                                픽업 완료
                              </button>
                            )}
                            {line.prepaid ? (
                              <button
                                className="tiny ghost"
                                onClick={() => void patchPickupLine([line.id], { paymentStatus: "미결제" }, "미결제로 바꿨어요")}
                                disabled={plRowBusy !== null}
                              >
                                미결제로
                              </button>
                            ) : (
                              <button
                                className="tiny"
                                onClick={() =>
                                  void patchPickupLine([line.id], { paymentStatus: "결제완료" }, "결제 완료로 바꿨어요")
                                }
                                disabled={plRowBusy !== null}
                              >
                                결제 완료
                              </button>
                            )}
                            {line.status === "noshow" ? (
                              <button
                                className="tiny ghost"
                                onClick={() => void patchPickupLine([line.id], { status: "confirmed" }, "노쇼를 풀었어요")}
                                disabled={plRowBusy !== null}
                              >
                                노쇼 풀기
                              </button>
                            ) : (
                              <button
                                className="tiny ghost"
                                onClick={() => void patchPickupLine([line.id], { status: "noshow" }, "노쇼로 바꿨어요")}
                                disabled={plRowBusy !== null}
                              >
                                노쇼
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  </section>
                ))}

                <p className="lookup-hint muted">
                  손님이 같은 뒷번호를 쓰는 분이 여럿이면 손님 화면에서도 닉네임을 먼저 고르게 되어 있어요.
                  손님 번호가 등록돼 있으면({plResult.registered ? "등록됨" : "아직 미등록"}) 입고 알림도 갈 수 있어요.
                </p>
              </>
            )
          ) : (
            <p className="lookup-hint" style={{ marginTop: 12 }}>
              손님이 말한 뒷 4자리를 넣고 <b>조회</b>를 누르면, 그 손님 주문이 입고일별로 나옵니다.
            </p>
          )}
        </>
      ) : null}

      {tab === "orders" ? (
        <>
          <div className="panel">
            <button className="panel-toggle" onClick={() => setSyncOpen((prev) => !prev)}>
              <span>🔄 소도몰 장부 자동 연동</span>
              <span>{syncOpen ? "접기" : autoSyncText().label}</span>
            </button>

            {syncOpen ? (
              <div className="paste-body">
                <p className="hint">
                  <b>🔄 {autoSyncText().label}</b> — {autoSyncText().detail}
                  <br />
                  마지막 동기화에서 10분이 지나면, 손님이 주문을 조회하거나 이 화면을 열 때 서버가 장부를
                  알아서 다시 맞춥니다. 버튼을 누르지 않아도 돼요.
                  {syncStatus?.autoSync?.lastError
                    ? ` 지난 자동 연동은 안 됐어요: ${syncStatus.autoSync.lastError}`
                    : ""}
                </p>
                <p className="hint">
                  소도몰 지점 관리자 장부에서 <b>예약(미픽업) 전체</b>와 <b>최근 30일 픽업·취소·노쇼</b>를
                  바로 가져옵니다. 서버가 소도몰 장부에 직접 연결해 주문을 받아 오니, 사장님 폰으로 따로 로그인하지 않아도 돼요.
                  CSV를 내려받아 올리지 않아도 최신 상태로 맞춰져요.
                  <br />
                  앱에서 적은 <b>메모·결제 상태·픽업 표시</b>는 그대로 두고, 같은 주문은 두 번 들어오지 않습니다.
                </p>

                {syncStatus?.mode === "temporary" ? (
                  <p className="hint">
                    ⚠️ 지금은 임시 저장소예요. 서버가 새로 뜨면 주문이 사라질 수 있으니, Upstash(Redis)를
                    연결해 두시는 게 좋아요.
                  </p>
                ) : null}

                {syncStatus?.configured ? (
                  <>
                    <p className="hint">
                      계정 <b>{syncStatus.username || "저장됨"}</b> · 서버에 저장됨
                    </p>
                    <div className="row-buttons">
                      <button
                        className="mini solid"
                        onClick={() => void syncFromServer("sync")}
                        disabled={syncBusy}
                      >
                        {syncBusy ? "불러오는 중…" : "🔄 지금 장부에서 불러오기"}
                      </button>
                      <button className="mini ghost" onClick={() => void syncFromServer("clear")} disabled={syncBusy}>
                        계정 지우기
                      </button>
                    </div>

                    <details className="policy">
                      <summary>아이디·비밀번호 다시 저장</summary>
                      <div className="field" style={{ marginTop: 10 }}>
                        <label htmlFor="iwinv-id-again">소도몰 지점 아이디</label>
                        <input
                          id="iwinv-id-again"
                          value={iwinvId}
                          onChange={(event) => setIwinvId(event.target.value)}
                          placeholder="예) 0011"
                          autoComplete="username"
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="iwinv-pw-again">비밀번호</label>
                        <input
                          id="iwinv-pw-again"
                          type="password"
                          value={iwinvPw}
                          onChange={(event) => setIwinvPw(event.target.value)}
                          autoComplete="current-password"
                        />
                      </div>
                      <button
                        className="mini"
                        onClick={() => void syncFromServer("save")}
                        disabled={syncBusy || !iwinvId.trim() || !iwinvPw}
                      >
                        {syncBusy ? "확인 중…" : "다시 저장하고 불러오기"}
                      </button>
                    </details>
                  </>
                ) : (
                  <>
                    <div className="field">
                      <label htmlFor="iwinv-id">소도몰 지점 아이디</label>
                      <input
                        id="iwinv-id"
                        value={iwinvId}
                        onChange={(event) => setIwinvId(event.target.value)}
                        placeholder="예) 0011"
                        autoComplete="username"
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="iwinv-pw">비밀번호</label>
                      <input
                        id="iwinv-pw"
                        type="password"
                        value={iwinvPw}
                        onChange={(event) => setIwinvPw(event.target.value)}
                        autoComplete="current-password"
                      />
                    </div>
                    <button
                      className="mini"
                      onClick={() => void syncFromServer("save")}
                      disabled={syncBusy || !iwinvId.trim() || !iwinvPw}
                    >
                      {syncBusy ? "불러오는 중…" : "저장하고 불러오기"}
                    </button>
                    <p className="hint">
                      한 번만 저장하면 다음부터는 [지금 장부에서 불러오기]만 누르면 돼요.
                      아이디·비밀번호는 <b>서버에만</b> 보관하고 화면에는 다시 보여 주지 않아요.
                    </p>
                  </>
                )}

                {syncBusy ? <p className="hint">⏳ 장부에서 주문을 받아 오는 중… (주문이 많으면 1분쯤 걸려요)</p> : null}

                {syncStatus?.lastSyncAt ? (
                  <p className="hint">
                    지난 불러오기 {shortDateTime(syncStatus.lastSyncAt)} · {syncStatus.lastMessage}
                  </p>
                ) : null}
                {syncError ? <p className="error">{syncError}</p> : null}
                {syncMessage ? <p className="hint">{syncMessage}</p> : null}
              </div>
            ) : null}
          </div>

          <div className="panel order-panel">
            <h3 className="order-panel-title">주문목록</h3>

            <div className="ofilter">
              <span className="ofilter-label">상태</span>
              {STATUS_FILTERS.map(({ key, label }) => (
                <label className="ofilter-check" key={key}>
                  <input
                    type="checkbox"
                    checked={statusFilters.includes(key)}
                    onChange={(event) =>
                      setStatusFilters((prev) =>
                        event.target.checked ? [...prev, key] : prev.filter((entry) => entry !== key),
                      )
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>

            <div className="ofilter">
              <label className="ofilter-check">
                <input
                  type="checkbox"
                  checked={prepayFilter === "only"}
                  onChange={(event) => setPrepayFilter(event.target.checked ? "only" : "all")}
                />
                <span>선결제만</span>
              </label>
              <label className="ofilter-check">
                <input
                  type="checkbox"
                  checked={prepayFilter === "exclude"}
                  onChange={(event) => setPrepayFilter(event.target.checked ? "exclude" : "all")}
                />
                <span>선결제 제외</span>
              </label>
              <label className="ofilter-check">
                <input
                  type="checkbox"
                  checked={showOldOrders}
                  onChange={(event) => setShowOldOrders(event.target.checked)}
                />
                <span>90일 이전 지난 주문 {staleOrderCount}건</span>
              </label>
            </div>

            <div className="ofilter">
              <input
                className="ofilter-input"
                value={qPhone}
                onChange={(event) => setQPhone(event.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="전화끝자리 검색"
                inputMode="numeric"
                aria-label="전화끝자리 검색"
              />
              <input
                className="ofilter-input"
                value={qNick}
                onChange={(event) => setQNick(event.target.value)}
                placeholder="닉네임 검색"
                aria-label="닉네임 검색"
              />
              <input
                className="ofilter-input"
                value={qProduct}
                onChange={(event) => setQProduct(event.target.value)}
                placeholder="제품명 검색"
                aria-label="제품명 검색"
              />
            </div>

            <div className="ofilter">
              <label className="ofilter-size">
                표시
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))}>
                  <option value={50}>50건</option>
                  <option value={100}>100건</option>
                  <option value={200}>200건</option>
                </select>
              </label>
              <button className="mini solid" onClick={() => pin && void load(pin)} disabled={loading}>
                {loading ? "불러오는 중…" : "조회"}
              </button>
              <button className="mini ghost" onClick={() => downloadOrdersCsv()}>
                CSV 다운로드
              </button>
            </div>

            <div className="orow-actions">
              <button className="act-btn notify" onClick={() => void notifySelected()} disabled={pickupBusy}>
                🔔 입고알림
              </button>
              <button
                className="act-btn"
                onClick={() => void bulkStatus("picked", "픽업완료")}
                disabled={pickupBusy}
              >
                픽업
              </button>
              <button
                className="act-btn"
                onClick={() => void bulkStatus("confirmed", "예약")}
                disabled={pickupBusy}
              >
                예약
              </button>
              <button
                className="act-btn"
                onClick={() => void bulkStatus("noshow", "노쇼")}
                disabled={pickupBusy}
              >
                노쇼
              </button>
              <button className="act-btn" onClick={() => void bulkPayment("결제완료")} disabled={pickupBusy}>
                결제완료
              </button>
              <button className="act-btn" onClick={() => void bulkPayment("미결제")} disabled={pickupBusy}>
                미결제
              </button>
              <button className="act-btn danger" onClick={() => void deleteSelected()} disabled={pickupBusy}>
                삭제
              </button>
            </div>

            <p className="otable-note">
              찾은 주문 <b>{orderRows.length}</b>건
              {selectedOrderRows.length ? (
                <>
                  {" · "}선택 <b>{selectedOrderRows.length}</b>건 {formatPrice(selectedOrderAmount) || "0원"}
                </>
              ) : null}
              {orderRows.length > visibleOrderRows.length ? ` · 앞 ${pageSize}건만 보여요` : ""}
            </p>
            <p className="otable-tip">
              제품명·닉네임은 <b>Enter</b> 없이 바로 좁혀집니다. 전화끝은 숫자로 입력하세요. 한 줄 수량{" "}
              <b>10개 이상</b>이면 <b>확인 필요</b>로 붉게 표시됩니다.
              <br />
              주문목록은 <b>최신 입고일이 먼저</b> 나오고, 90일 넘은 옛 주문은 기본으로 접혀 있어요. 찾는 번호를 넣으면 옛 주문까지 함께 찾아 줍니다.
            </p>
          </div>

          {orderRows.length === 0 ? (
            <div className="empty">
              <span className="big">🔎</span>
              찾은 주문이 없어요.
            </div>
          ) : (
            <div className="otable-wrap">
              <table className="otable">
                <thead>
                  <tr>
                    <th className="c-check">
                      <input
                        type="checkbox"
                        aria-label="보이는 주문 전체 선택"
                        checked={
                          visibleOrderRows.length > 0 &&
                          visibleOrderRows.every(({ reservation }) => selectedReservations[reservation.id])
                        }
                        onChange={(event) =>
                          setSelection(
                            visibleOrderRows.map(({ reservation }) => reservation.id),
                            event.target.checked,
                          )
                        }
                      />
                    </th>
                    <th>전화끝</th>
                    <th>닉네임</th>
                    <th>입고일</th>
                    <th className="c-name">상품</th>
                    <th>수량</th>
                    <th>금액</th>
                    <th>상태</th>
                    <th>선결제</th>
                    <th className="c-memo">메모</th>
                    <th>주문일시</th>
                    <th>픽업일시</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleOrderRows.map(({ reservation, item, amount }) => {
                    const checked = Boolean(selectedReservations[reservation.id]);
                    const memoValue = memoDraft[reservation.id] ?? reservation.memo ?? "";
                    const over = isHighQty(reservation.qty);
                    return (
                      <tr
                        key={reservation.id}
                        data-checked={checked}
                        data-status={reservation.status}
                        data-over={over}
                      >
                        <td className="c-check">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => setSelection([reservation.id], !checked)}
                            aria-label={`${item?.name ?? "상품"} ${reservation.phone4} 선택`}
                          />
                        </td>
                        <td className="c-phone">{reservation.phone4}</td>
                        <td className="c-nick">{reservation.nickname || "-"}</td>
                        <td className="c-arrival">{item?.arrivalDate || "-"}</td>
                        <td className="c-name">{item?.name ?? "지운 품목"}</td>
                        <td className="c-qty">
                          <span className="qty-pill" data-over={over}>
                            {reservation.qty}
                          </span>
                          {over ? <small className="qty-over">확인 필요</small> : null}
                        </td>
                        <td className="c-amt">{amountText(amount)}</td>
                        <td className="c-status" data-status={reservation.status}>
                          {ADMIN_STATUS_SHORT[reservation.status]}
                          {reservation.status === "picked" && pickupStamp(reservation.pickedUpAt ?? reservation.pickupAt) ? (
                            <small className="picked-at">
                              ({pickupStamp(reservation.pickedUpAt ?? reservation.pickupAt)})
                            </small>
                          ) : null}
                        </td>
                        <td className="c-pay" data-paid={paymentOf(reservation) === "결제완료"}>
                          {paymentOf(reservation)}
                        </td>
                        <td className="c-memo">
                          <div className="memo-cell">
                            <input
                              value={memoValue}
                              onChange={(event) =>
                                setMemoDraft((prev) => ({ ...prev, [reservation.id]: event.target.value }))
                              }
                              onKeyDown={(event) => {
                                if (event.key === "Enter") void saveMemo(reservation);
                              }}
                              placeholder="메모 입력"
                              aria-label={`${reservation.phone4} 메모`}
                              className="memo-input"
                            />
                            <button
                              className="memo-save"
                              onClick={() => void saveMemo(reservation)}
                              disabled={memoBusy === reservation.id}
                              aria-label="메모 저장"
                              title="메모 저장"
                            >
                              {memoBusy === reservation.id ? "…" : "✓"}
                            </button>
                          </div>
                        </td>
                        <td className="c-when">{compactDateTime(reservation.orderedAt ?? reservation.createdAt) || "-"}</td>
                        <td className="c-when">
                          {compactDateTime(reservation.pickedUpAt ?? reservation.pickupAt) || "-"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}

      {tab === "contacts" ? (
        <>
          <div className="stat-row two">
            <div className="stat">
              <b>{customerStats.total}</b>
              <span>등록된 단골</span>
            </div>
            <div className="stat">
              <b>{customerStats.subscribed}</b>
              <span>알림 켠 손님</span>
            </div>
          </div>

          <div className="panel">
            <div className="search" style={{ height: 42 }}>
              <span aria-hidden>🔍</span>
              <input
                value={contactSearch}
                onChange={(event) => setContactSearch(event.target.value)}
                placeholder="번호·뒷자리로 찾기"
                aria-label="연락처 찾기"
                inputMode="numeric"
              />
            </div>
            <div className="row-buttons" style={{ marginTop: 10 }}>
              <button className="mini ghost" onClick={() => void downloadCustomersCsv()} disabled={customerCsvBusy}>
                {customerCsvBusy ? "만드는 중…" : "CSV로 내려받기"}
              </button>
              <button className="mini ghost" onClick={() => pin && void load(pin)}>
                새로고침
              </button>
            </div>

            {filteredCustomers.length === 0 ? (
              <p className="hint">아직 등록한 손님이 없어요. 손님이 손님 화면에서 번호를 등록하면 여기에 쌓입니다.</p>
            ) : (
              <div className="contact-list">
                {filteredCustomers.map((customer) => (
                  <div className="contact" key={customer.id}>
                    <div className="c-main">
                      <b>{customer.phone}</b>
                      <span className="c-sub">
                        등록 {shortDate(customer.createdAt)} · {timeAgo(customer.createdAt)}
                      </span>
                    </div>
                    {customer.pushDevices > 0 ? (
                      <button className="tiny" onClick={() => void testPush(customer.phone4)}>
                        🔔 테스트
                      </button>
                    ) : (
                      <span className="pill waiting">미구독</span>
                    )}
                  </div>
                ))}
              </div>
            )}
            <p className="hint">
              번호는 입고·픽업 알림에만 쓰고, 다른 곳에 넘기지 마세요. 알림 키는{" "}
              {data?.vapid === "env" ? "환경변수 키" : "자동 생성 키"}를 쓰고 있어요.
            </p>
          </div>
        </>
      ) : null}

      {tab === "log" ? (
        <div className="panel">
          <h3>최근 알림 발송</h3>
          {data?.pushLogs.length ? (
            data.pushLogs.map((log) => (
              <div className="log-row" key={log.id}>
                <div>
                  <b>{log.itemName}</b>
                  <span className="c-sub">
                    {shortDateTime(log.at)}
                    {log.itemIds && log.itemIds.length > 1 ? ` · 품목 ${log.itemIds.length}개 묶음` : ""}
                    {log.customers ? ` · 손님 ${log.customers}명` : ""}
                  </span>
                  {log.lastError ? (
                    <span className="log-error">
                      실패 원인 {log.lastError.statusCode ?? "-"}
                      {log.lastError.host ? ` · ${log.lastError.host}` : ""} · {log.lastError.message}
                    </span>
                  ) : null}
                </div>
                <span className="log-nums">
                  받음 {log.sent} · 알림꺼짐 {log.noSub}
                  {log.unregistered ? ` · 번호 미등록 ${log.unregistered}` : ""}
                  {log.expired ? ` · 만료 ${log.expired}` : ""}
                  {log.stale ? ` · 재연결 필요 ${log.stale}` : ""}
                  {log.failed ? ` · 실패 ${log.failed}` : ""}
                </span>
              </div>
            ))
          ) : (
            <p className="hint">아직 보낸 알림이 없어요.</p>
          )}
        </div>
      ) : null}

      {loading ? <div className="loading-dot">불러오는 중…</div> : null}
      {toast ? <div className="toast">{toast}</div> : null}

      {tab === "lookup" && plSelectedRows.length > 0 ? (
        <div className="batch-bar">
          <div className="batch-bar-inner">
            <div className="batch-copy">
              <b>
                선택 {plSelectedRows.length}건 · 합계 {amountText(plSelectedAmount)}원
              </b>
              <span>누르면 지금 시각으로 픽업 완료가 기록돼요</span>
            </div>
            <div className="batch-actions">
              <button className="mini ghost" onClick={() => setPlSelected({})}>
                선택 해제
              </button>
              <button className="batch-go" onClick={pickupCheckedLines} disabled={plRowBusy !== null}>
                선택 항목 픽업 완료
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {tab === "pickup" && selectionCount > 0 ? (
        <div className="batch-bar">
          <div className="batch-bar-inner">
            <div className="batch-copy">
              <b>선택 {batchPlan.itemIds.length}개 품목</b>
              <span>
                예약 손님 {batchRecipients.targets.length}명에게 알림 {batchRecipients.targets.length}통
                {batchAmount ? ` · ${formatPrice(batchAmount)}` : ""}
              </span>
              {batchPlan.skippedCancelled || batchPlan.skippedNoShow || batchPlan.skippedWaiting ? (
                <span className="batch-skip">
                  {batchPlan.skippedWaiting ? `대기 ${batchPlan.skippedWaiting}건 ` : ""}
                  {batchPlan.skippedCancelled ? `취소 ${batchPlan.skippedCancelled}건 ` : ""}
                  {batchPlan.skippedNoShow ? `노쇼 ${batchPlan.skippedNoShow}건 ` : ""}
                  제외
                </span>
              ) : null}
            </div>
            <button className="batch-go" onClick={() => void sendBatch()} disabled={batchBusy}>
              {batchBusy ? "보내는 중…" : "선택 품목 입고 완료 · 알림 보내기"}
            </button>
          </div>
        </div>
      ) : null}

      {tab === "orders" && selectedOrderRows.length > 0 ? (
        <div className="batch-bar">
          <div className="batch-bar-inner">
            <div className="batch-copy">
              <b>{formatPrice(selectedOrderAmount) || "0원"}</b>
              <span>{selectedOrderRows.length}건 선택</span>
            </div>
            <div className="batch-actions">
              <button className="mini ghost" onClick={() => setSelectedReservations({})}>
                선택 해제
              </button>
              <button
                className="batch-go"
                onClick={() => void bulkStatus("picked", "픽업완료")}
                disabled={pickupBusy}
              >
                {pickupBusy ? "바꾸는 중…" : "선택 픽업"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
