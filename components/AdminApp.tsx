"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { CATEGORIES, CATEGORY_LABEL, STATUS_LABEL, formatPrice, timeAgo } from "@/lib/catalog";
import type { Order, OrderStatus, Product, ProductCategory, ProductKind } from "@/lib/types";

type Tab = "orders" | "products" | "sales";
type Filter = "all" | OrderStatus;

const PIN_KEY = "hoam.admin.pin";

const NEXT_STATUS: Record<OrderStatus, OrderStatus | null> = {
  received: "ready",
  ready: "done",
  done: null,
  canceled: null,
};

const NEXT_LABEL: Record<OrderStatus, string> = {
  received: "준비완료로",
  ready: "픽업완료로",
  done: "픽업완료",
  canceled: "취소됨",
};

function timeOf(iso: string): string {
  return new Date(iso).toLocaleTimeString("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
}

function dayKey(iso: string | Date): string {
  return new Date(iso).toLocaleDateString("ko-KR", { timeZone: "Asia/Seoul" });
}

export default function AdminApp() {
  const [pin, setPin] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState("");
  const [loginError, setLoginError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [tab, setTab] = useState<Tab>("orders");
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [mode, setMode] = useState<"upstash" | "temporary" | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [loading, setLoading] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [prodSearch, setProdSearch] = useState("");

  const [newName, setNewName] = useState("");
  const [newPrice, setNewPrice] = useState("");
  const [newCategory, setNewCategory] = useState<ProductCategory>("식품");
  const [newKind, setNewKind] = useState<ProductKind>("reserve");

  const load = useCallback(async (currentPin: string) => {
    setLoading(true);
    try {
      const [ordersRes, productsRes] = await Promise.all([
        fetch("/api/orders", { headers: { "x-admin-pin": currentPin }, cache: "no-store" }),
        fetch("/api/products", { cache: "no-store" }),
      ]);
      if (ordersRes.status === 401) {
        setPin(null);
        sessionStorage.removeItem(PIN_KEY);
        setLoginError("로그인이 풀렸어요. PIN을 다시 넣어 주세요.");
        return;
      }
      const ordersData = (await ordersRes.json()) as { orders?: Order[]; mode?: "upstash" | "temporary" };
      const productsData = (await productsRes.json()) as { products?: Product[]; mode?: "upstash" | "temporary" };
      if (ordersData.orders) setOrders(ordersData.orders);
      if (productsData.products) setProducts(productsData.products);
      setMode(ordersData.mode ?? productsData.mode ?? null);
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
    const timer = setInterval(() => void load(pin), 20000);
    return () => clearInterval(timer);
  }, [pin, load]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 1800);
    return () => clearTimeout(timer);
  }, [toast]);

  async function login() {
    setLoginError(null);
    setChecking(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: pinInput }),
      });
      if (!res.ok) {
        setLoginError("PIN이 맞지 않아요. 다시 확인해 주세요.");
        return;
      }
      sessionStorage.setItem(PIN_KEY, pinInput);
      setPin(pinInput);
      setPinInput("");
      void load(pinInput);
    } catch {
      setLoginError("연결이 안 돼요. 잠시 후 다시 시도해 주세요.");
    } finally {
      setChecking(false);
    }
  }

  async function patchOrder(id: string, status: OrderStatus) {
    if (!pin) return;
    const res = await fetch("/api/orders", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ id, status }),
    });
    if (!res.ok) {
      setToast("바꾸지 못했어요. 새로고침 해 주세요.");
      return;
    }
    const data = (await res.json()) as { order?: Order };
    setOrders((prev) => prev.map((order) => (order.id === id && data.order ? data.order : order)));
    setToast(`${STATUS_LABEL[status]}로 바꿨어요`);
  }

  async function patchProduct(id: string, patch: Partial<Product>) {
    if (!pin) return;
    const res = await fetch("/api/products", {
      method: "PATCH",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ id, ...patch }),
    });
    if (!res.ok) {
      setToast("바꾸지 못했어요.");
      return;
    }
    const data = (await res.json()) as { product?: Product };
    if (data.product) setProducts((prev) => prev.map((p) => (p.id === id ? data.product! : p)));
  }

  async function addProduct() {
    if (!pin) return;
    if (!newName.trim() || !newPrice.trim()) {
      setToast("이름과 가격을 적어 주세요.");
      return;
    }
    const res = await fetch("/api/products", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-admin-pin": pin },
      body: JSON.stringify({ name: newName, price: Number(newPrice), category: newCategory, kind: newKind }),
    });
    if (!res.ok) {
      setToast("상품을 담지 못했어요.");
      return;
    }
    const data = (await res.json()) as { product?: Product };
    if (data.product) setProducts((prev) => [data.product!, ...prev]);
    setNewName("");
    setNewPrice("");
    setToast("상품을 올렸어요");
  }

  async function removeProduct(product: Product) {
    if (!pin) return;
    if (!window.confirm(`'${product.name}'을(를) 목록에서 뺄까요?`)) return;
    const res = await fetch(`/api/products?id=${encodeURIComponent(product.id)}`, {
      method: "DELETE",
      headers: { "x-admin-pin": pin },
    });
    if (!res.ok) {
      setToast("빼지 못했어요.");
      return;
    }
    setProducts((prev) => prev.filter((p) => p.id !== product.id));
    setToast("목록에서 뺐어요");
  }

  const filtered = useMemo(
    () => (filter === "all" ? orders : orders.filter((order) => order.status === filter)),
    [orders, filter],
  );

  const stats = useMemo(() => {
    const today = dayKey(new Date());
    const todayOrders = orders.filter((order) => dayKey(order.createdAt) === today && order.status !== "canceled");
    const sales = todayOrders.reduce((sum, order) => sum + order.total, 0);
    const counts: Record<OrderStatus, number> = { received: 0, ready: 0, done: 0, canceled: 0 };
    for (const order of orders) counts[order.status] += 1;

    const itemMap = new Map<string, { name: string; qty: number; amount: number }>();
    for (const order of todayOrders) {
      for (const item of order.items) {
        const prev = itemMap.get(item.productId) ?? { name: item.name, qty: 0, amount: 0 };
        prev.qty += item.qty;
        prev.amount += item.price * item.qty;
        itemMap.set(item.productId, prev);
      }
    }
    const top = [...itemMap.values()].sort((a, b) => b.qty - a.qty).slice(0, 5);

    return {
      todayCount: todayOrders.length,
      sales,
      avg: todayOrders.length ? Math.round(sales / todayOrders.length) : 0,
      counts,
      top,
    };
  }, [orders]);

  const productList = useMemo(() => {
    const q = prodSearch.trim();
    return products.filter((p) => (q ? p.name.includes(q) : true));
  }, [products, prodSearch]);

  if (!pin) {
    return (
      <div className="admin-shell">
        <div className="login-wrap">
          <h1>사장님 로그인</h1>
          <p>
            주문 관리 화면이에요. PIN을 넣어 주세요.
            <br />
            처음 설정은 <b>1234</b>이고, Vercel 환경변수 <b>ADMIN_PIN</b>으로 바꿀 수 있어요.
          </p>
          <input
            className="pin-input"
            value={pinInput}
            onChange={(event) => setPinInput(event.target.value.replace(/\D/g, "").slice(0, 12))}
            onKeyDown={(event) => {
              if (event.key === "Enter") void login();
            }}
            placeholder="••••"
            inputMode="numeric"
            aria-label="사장님 PIN"
          />
          {loginError ? <p className="error">{loginError}</p> : null}
          <button className="primary" onClick={login} disabled={checking}>
            {checking ? "확인 중…" : "들어가기"}
          </button>
          <a className="toplink" href="/" style={{ marginTop: 14, display: "inline-block" }}>
            ← 손님 주문 화면으로
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="admin-shell">
      <header className="admin-top">
        <div className="row">
          <h1>사장님 주문 관리</h1>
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
          <button className="admin-tab" data-active={tab === "orders"} onClick={() => setTab("orders")}>
            주문 현황 {stats.counts.received > 0 ? stats.counts.received : ""}
          </button>
          <button className="admin-tab" data-active={tab === "products"} onClick={() => setTab("products")}>
            상품 관리
          </button>
          <button className="admin-tab" data-active={tab === "sales"} onClick={() => setTab("sales")}>
            매출 요약
          </button>
        </div>
      </header>

      <div className={`mode-note ${mode === "upstash" ? "live" : ""}`}>
        {mode === "upstash" ? (
          <span>실시간 저장 중 — 주문과 상품이 서버(Upstash)에 안전하게 쌓입니다.</span>
        ) : (
          <span>
            체험 모드예요. 지금은 서버 임시 공간에 저장돼서 앱이 다시 뜨면 주문이 사라질 수 있어요. 실제 운영 전에
            README의 ‘Upstash 연결(3분)’을 따라 해 주세요.
          </span>
        )}
      </div>

      {tab === "orders" ? (
        <>
          <div className="stat-row">
            <div className="stat">
              <b>{stats.counts.received}</b>
              <span>새 주문</span>
            </div>
            <div className="stat">
              <b>{stats.counts.ready}</b>
              <span>준비완료</span>
            </div>
            <div className="stat">
              <b>{stats.counts.done}</b>
              <span>픽업완료</span>
            </div>
          </div>

          <div className="filters">
            {(["all", "received", "ready", "done", "canceled"] as Filter[]).map((value) => (
              <button
                key={value}
                className="tab"
                data-active={filter === value}
                onClick={() => setFilter(value)}
              >
                {value === "all" ? "전체" : STATUS_LABEL[value]}
              </button>
            ))}
            <button className="tab" onClick={() => void load(pin)}>
              {loading ? "…" : "새로고침"}
            </button>
          </div>

          {filtered.length === 0 ? (
            <div className="empty">
              <span className="big">🧾</span>
              아직 주문이 없어요.
              <br />
              손님이 주문하면 여기에 바로 뜹니다.
            </div>
          ) : (
            filtered.map((order) => (
              <article className="order" key={order.id} data-status={order.status}>
                <div className="order-head">
                  <span className="no">{order.number}</span>
                  <span className="name">{order.name}</span>
                  <span className={`pill ${order.status}`}>{STATUS_LABEL[order.status]}</span>
                  <span className="time">{timeAgo(order.createdAt)}</span>
                </div>
                <div className="order-items">
                  {order.items.map((item) => (
                    <div key={item.productId}>
                      {item.name} <span className="q">× {item.qty}</span>
                    </div>
                  ))}
                </div>
                <div className="order-meta">
                  <span>
                    픽업 <b>{order.pickupAt}</b>
                  </span>
                  <span>
                    연락처 <b>끝 {order.phone4}</b>
                  </span>
                  <span>
                    합계 <b>{formatPrice(order.total)}</b>
                  </span>
                  <span>접수 {timeOf(order.createdAt)}</span>
                </div>
                {order.memo ? (
                  <div className="order-meta">
                    <span>
                      요청 <b>{order.memo}</b>
                    </span>
                  </div>
                ) : null}
                {order.status !== "done" && order.status !== "canceled" ? (
                  <div className="order-actions">
                    <button className="mini" onClick={() => void patchOrder(order.id, NEXT_STATUS[order.status] as OrderStatus)}>
                      {NEXT_LABEL[order.status]}
                    </button>
                    <button className="mini ghost" onClick={() => void patchOrder(order.id, "canceled")}>
                      취소
                    </button>
                  </div>
                ) : null}
              </article>
            ))
          )}
        </>
      ) : null}

      {tab === "products" ? (
        <>
          <div className="panel">
            <h3>새 상품·공구 올리기</h3>
            <div className="field">
              <label htmlFor="new-name">상품 이름</label>
              <input
                id="new-name"
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                placeholder="예) 하남 묵은지 김치찜"
              />
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor="new-price">판매가(원)</label>
                <input
                  id="new-price"
                  value={newPrice}
                  onChange={(event) => setNewPrice(event.target.value.replace(/\D/g, ""))}
                  placeholder="5900"
                  inputMode="numeric"
                />
              </div>
              <div className="field">
                <label>분류</label>
                <div className="picker">
                  {CATEGORIES.map((category) => (
                    <button
                      key={category}
                      data-active={newCategory === category}
                      onClick={() => setNewCategory(category)}
                    >
                      {CATEGORY_LABEL[category]}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <div className="field">
              <label>어떤 상품인가요?</label>
              <div className="picker">
                <button data-active={newKind === "pickup"} onClick={() => setNewKind("pickup")}>
                  오늘 바로 픽업
                </button>
                <button data-active={newKind === "reserve"} onClick={() => setNewKind("reserve")}>
                  예약 공구
                </button>
              </div>
            </div>
            <button className="primary" onClick={addProduct}>
              상품 올리기
            </button>
          </div>

          <div className="panel">
            <h3>상품 {products.length}개</h3>
            <div className="search" style={{ height: 40 }}>
              <span aria-hidden>🔍</span>
              <input
                value={prodSearch}
                onChange={(event) => setProdSearch(event.target.value)}
                placeholder="상품 찾기"
                aria-label="상품 찾기"
              />
            </div>
            <div style={{ marginTop: 8 }}>
              {productList.map((product) => (
                <div className="manage-item" key={product.id}>
                  <div className="n">
                    {product.name}
                    <div className="p">{formatPrice(product.price)}</div>
                  </div>
                  <button
                    className="toggle ok"
                    data-on={product.kind === "pickup"}
                    onClick={() =>
                      void patchProduct(product.id, { kind: product.kind === "pickup" ? "reserve" : "pickup" })
                    }
                  >
                    {product.kind === "pickup" ? "바로 픽업" : "예약"}
                  </button>
                  <button
                    className="toggle"
                    data-on={product.soldOut}
                    onClick={() => void patchProduct(product.id, { soldOut: !product.soldOut })}
                  >
                    {product.soldOut ? "품절" : "판매중"}
                  </button>
                  <button className="toggle" onClick={() => void removeProduct(product)} aria-label="목록에서 빼기">
                    ✕
                  </button>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}

      {tab === "sales" ? (
        <>
          <div className="stat-row">
            <div className="stat">
              <b>{stats.todayCount}</b>
              <span>오늘 주문</span>
            </div>
            <div className="stat">
              <b>{stats.sales.toLocaleString("ko-KR")}</b>
              <span>오늘 주문 금액(원)</span>
            </div>
            <div className="stat">
              <b>{stats.avg.toLocaleString("ko-KR")}</b>
              <span>주문당 평균(원)</span>
            </div>
          </div>

          <div className="panel">
            <h3>오늘 많이 담긴 상품</h3>
            {stats.top.length === 0 ? (
              <p className="hint">아직 오늘 주문이 없어요.</p>
            ) : (
              stats.top.map((item, index) => (
                <div className="manage-item" key={item.name}>
                  <div className="n">
                    {index + 1}. {item.name}
                    <div className="p">{formatPrice(item.amount)}</div>
                  </div>
                  <span className="pill done">{item.qty}개</span>
                </div>
              ))
            )}
          </div>

          <div className="panel">
            <h3>상태별 주문</h3>
            <div className="order-meta">
              <span>
                접수 <b>{stats.counts.received}</b>
              </span>
              <span>
                준비완료 <b>{stats.counts.ready}</b>
              </span>
              <span>
                픽업완료 <b>{stats.counts.done}</b>
              </span>
              <span>
                취소 <b>{stats.counts.canceled}</b>
              </span>
            </div>
            <p className="hint">
              이 금액은 이 주문앱으로 들어온 주문만 계산한 거예요. 매장 포스 매출과는 따로 봐 주세요.
            </p>
          </div>
        </>
      ) : null}

      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  );
}
