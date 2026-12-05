"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { STATUS_LABEL, formatPrice, prettyArrival, shortDate, shortDateTime, timeAgo } from "@/lib/catalog";
import { describeParse, parseOrdersText, type ParseResult } from "@/lib/orderText";
import type { PickupItem, PickupStatus, PushLog, Reservation } from "@/lib/types";

type Tab = "pickup" | "contacts" | "log";

const PIN_KEY = "hoam.admin.pin.v2";

interface CustomerRow {
  id: string;
  phone: string;
  phone4: string;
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
}

function itemStatus(item: PickupItem, lines: Reservation[]): PickupStatus {
  if (item.readyAt) return "ready";
  if (lines.some((line) => line.status === "confirmed")) return "confirmed";
  return "waiting";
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

  const [busyItem, setBusyItem] = useState<string | null>(null);
  const [sendNotes, setSendNotes] = useState<Record<string, string>>({});
  const [includeWaiting, setIncludeWaiting] = useState(true);

  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [customerStats, setCustomerStats] = useState({ total: 0, subscribed: 0 });
  const [contactSearch, setContactSearch] = useState("");
  const [csvBusy, setCsvBusy] = useState(false);

  const [openItemId, setOpenItemId] = useState<string | null>(null);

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
    const timer = setTimeout(() => setToast(null), 2600);
    return () => clearTimeout(timer);
  }, [toast]);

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
    const result = (await res.json()) as { reservation?: Reservation };
    setData((prev) =>
      prev && result.reservation
        ? {
            ...prev,
            reservations: prev.reservations.map((entry) =>
              entry.id === reservationId ? (result.reservation as Reservation) : entry,
            ),
          }
        : prev,
    );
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
      const reason = (result.failed || result.stale) && result.lastError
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

  async function testPush(phone4: string) {
    if (!pin) return;
    const res = await fetch("/api/admin/push/test", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ phone4 }),
    });
    const result = (await res.json()) as { ok?: boolean; error?: string; sent?: number; expired?: number; stale?: number };
    const extra = result.stale ? ` · 다시 연결 필요 ${result.stale}대` : "";
    setToast(res.ok ? `테스트 알림 ${result.sent ?? 0}건 보냈어요${extra}` : `${result.error ?? "보내지 못했어요"}${extra}`);
  }

  async function downloadCsv() {
    if (!pin) return;
    setCsvBusy(true);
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
      setCsvBusy(false);
    }
  }

  const filteredCustomers = useMemo(() => {
    const query = contactSearch.replace(/\D/g, "");
    if (!query) return customers;
    return customers.filter((customer) => customer.phone.replace(/\D/g, "").includes(query));
  }, [customers, contactSearch]);

  if (!pin) {
    return (
      <div className="admin-shell">
        <div className="login-wrap">
          <h1>사장님 로그인</h1>
          <p>
            픽업 주문·알림 관리 화면이에요. 사장님 비밀번호를 넣어 주세요.
          </p>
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
    <div className="admin-shell">
      <header className="admin-top">
        <div className="row">
          <h1>픽업 알림 · 주문 관리</h1>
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
          <button className="admin-tab" data-active={tab === "contacts"} onClick={() => setTab("contacts")}>
            단골 연락처
          </button>
          <button className="admin-tab" data-active={tab === "log"} onClick={() => setTab("log")}>
            알림 기록
          </button>
        </div>
      </header>

      <div className={`mode-note ${data?.mode === "upstash" ? "live" : ""}`}>
        {data?.mode === "upstash" ? (
          <span>실시간 저장 중 — 번호·예약이 서버(Upstash)에 안전하게 쌓입니다.</span>
        ) : (
          <span>
            체험 모드예요. 지금은 서버 임시 공간에 저장돼서 앱이 다시 뜨면 사라질 수 있어요. 실제 운영 전에
            README의 ‘Upstash 연결(3분)’을 따라 해 주세요.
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
                  placeholder={"- **효성어묵 (12/9) · 확정 (66개)** 0112(10) · 4871(5) · 9396(2)\n- **효성어묵 (12/9) · 대기 (23개)** 6815(2) · 4841(6)"}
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
                            {item.arrivalDate ? `${prettyArrival(item.arrivalDate)} 입고 · ` : ""}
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
              위에서 카톡 주문표를 붙여넣어 주세요.
            </div>
          ) : (
            orderedItems.map((item) => {
              const lines = reservationsByItem.get(item.id) ?? [];
              const active = lines.filter((line) => line.status !== "picked");
              const picked = lines.filter((line) => line.status === "picked");
              const status = itemStatus(item, lines);
              const totalQty = active.reduce((sum, line) => sum + line.qty, 0);
              const activePeople = new Set(active.map((line) => line.phone4)).size;
              const waitingCount = new Set(
                active.filter((line) => line.status === "waiting").map((line) => line.phone4),
              ).size;
              const subscribed = active.filter((line) => (data?.pushByPhone4[line.phone4] ?? 0) > 0).length;
              const isOpen = openItemId === item.id;
              const sortedLines = [...lines].sort((a, b) => {
                if (a.status === "picked" && b.status !== "picked") return 1;
                if (b.status === "picked" && a.status !== "picked") return -1;
                return a.phone4.localeCompare(b.phone4);
              });

              return (
                <article className="item-card" key={item.id} data-status={status}>
                  <div className="item-head">
                    <div className="item-title">
                      <b>{item.name}</b>
                      <span className={`badge ${status}`}>{STATUS_LABEL[status]}</span>
                    </div>
                    <button className="item-more" onClick={() => setOpenItemId(isOpen ? null : item.id)}>
                      {isOpen ? "접기" : "자세히"}
                    </button>
                  </div>

                  <div className="item-meta">
                    {item.arrivalDate ? <span>입고 {prettyArrival(item.arrivalDate)}</span> : <span>입고일 미정</span>}
                    {item.price ? <span>{formatPrice(item.price)}</span> : null}
                    <span>
                      예약 {activePeople}명 · {totalQty}개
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
                          <span className="p4">{line.phone4}</span>
                          <span className="qty">{line.qty}개</span>
                          <span className={`pill ${line.status}`}>{STATUS_LABEL[line.status]}</span>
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
                        ? "🔔 알림 다시 보내기"
                        : "✅ 입고 완료 · 무료 알림 보내기"}
                  </button>

                  {sendNotes[item.id] ? <p className="send-note">{sendNotes[item.id]}</p> : null}
                  {item.readyAt && !sendNotes[item.id] ? (
                    <p className="send-note muted">입고 알림 보냄 · {shortDateTime(item.readyAt)}</p>
                  ) : null}
                </article>
              );
            })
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
              <button className="mini ghost" onClick={() => void downloadCsv()} disabled={csvBusy}>
                {csvBusy ? "만드는 중…" : "CSV로 내려받기"}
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
                  <span className="c-sub">{shortDateTime(log.at)}</span>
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
    </div>
  );
}
