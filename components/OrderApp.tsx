"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CATEGORIES,
  CATEGORY_LABEL,
  STORE,
  emojiFor,
  formatPrice,
  pickupSlots,
  type PickupSlot,
} from "@/lib/catalog";
import type { Order, Product, ProductCategory } from "@/lib/types";

type Tab = "all" | "pickup" | "reserve";

const CART_KEY = "hoam.cart.v1";
const LAST_ORDER_KEY = "hoam.lastOrder.v1";

function isOpenNow(now = new Date()): boolean {
  const day = now.getDay();
  if (day === 0 || day === 6) return false;
  const hour = now.getHours() + now.getMinutes() / 60;
  return hour >= 13 && hour < 20;
}

export default function OrderApp({ initialProducts }: { initialProducts: Product[] }) {
  const [products, setProducts] = useState<Product[]>(initialProducts);
  const [tab, setTab] = useState<Tab>("all");
  const [cat, setCat] = useState<"all" | ProductCategory>("all");
  const [query, setQuery] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});
  const [sheet, setSheet] = useState<"cart" | "checkout" | "done" | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [slots, setSlots] = useState<PickupSlot[]>([]);
  const [open, setOpen] = useState<boolean | null>(null);

  const [name, setName] = useState("");
  const [phone4, setPhone4] = useState("");
  const [pickupAt, setPickupAt] = useState("");
  const [memo, setMemo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [placed, setPlaced] = useState<Order | null>(null);
  const [hydrated, setHydrated] = useState(false);

  // 장바구니 복원
  useEffect(() => {
    try {
      const raw = localStorage.getItem(CART_KEY);
      if (raw) setCart(JSON.parse(raw) as Record<string, number>);
      const last = localStorage.getItem(LAST_ORDER_KEY);
      if (last) {
        const parsed = JSON.parse(last) as { name?: string; phone4?: string };
        if (parsed.name) setName(parsed.name);
        if (parsed.phone4) setPhone4(parsed.phone4);
      }
    } catch {
      /* 무시 */
    }
    setSlots(pickupSlots());
    setOpen(isOpenNow());
    setHydrated(true);
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      /* 무시 */
    }
  }, [cart, hydrated]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch("/api/products", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as { products: Product[] };
      if (Array.isArray(data.products)) setProducts(data.products);
    } catch {
      /* 오프라인이면 받아 둔 목록으로 계속 */
    }
  }, []);

  useEffect(() => {
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh]);

  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 1700);
    return () => clearTimeout(timer);
  }, [toast]);

  const visible = useMemo(() => {
    const q = query.trim();
    return products
      .filter((p) => (tab === "all" ? true : tab === "pickup" ? p.kind === "pickup" : p.kind === "reserve"))
      .filter((p) => (cat === "all" ? true : p.category === cat))
      .filter((p) => (q ? p.name.includes(q) : true))
      .sort((a, b) => {
        if (a.soldOut !== b.soldOut) return a.soldOut ? 1 : -1;
        if (a.kind !== b.kind) return a.kind === "pickup" ? -1 : 1;
        return a.name.localeCompare(b.name, "ko");
      });
  }, [products, tab, cat, query]);

  const cartLines = useMemo(
    () =>
      Object.entries(cart)
        .map(([id, qty]) => {
          const product = products.find((p) => p.id === id);
          return product ? { product, qty } : null;
        })
        .filter((line): line is { product: Product; qty: number } => Boolean(line) && (line as { qty: number }).qty > 0),
    [cart, products],
  );

  const count = cartLines.reduce((sum, line) => sum + line.qty, 0);
  const total = cartLines.reduce((sum, line) => sum + line.product.price * line.qty, 0);

  const counts = useMemo(() => {
    const pickup = products.filter((p) => p.kind === "pickup" && !p.soldOut).length;
    const reserve = products.filter((p) => p.kind === "reserve" && !p.soldOut).length;
    return { all: products.filter((p) => !p.soldOut).length, pickup, reserve };
  }, [products]);

  function add(product: Product) {
    if (product.soldOut) return;
    setCart((prev) => ({ ...prev, [product.id]: (prev[product.id] ?? 0) + 1 }));
    setToast(`${product.name} 담았어요`);
  }

  function decrease(id: string) {
    setCart((prev) => {
      const next = { ...prev };
      const value = (next[id] ?? 0) - 1;
      if (value <= 0) delete next[id];
      else next[id] = value;
      return next;
    });
  }

  function openCheckout() {
    if (count === 0) return;
    setError(null);
    if (!pickupAt && slots.length) setPickupAt(slots[0].value);
    setSheet("checkout");
  }

  async function submit() {
    setError(null);
    if (count === 0) {
      setError("담긴 상품이 없어요.");
      return;
    }
    if (!name.trim()) {
      setError("성함을 적어 주세요.");
      return;
    }
    if (!/^\d{4}$/.test(phone4)) {
      setError("연락처 뒤 4자리를 숫자로 적어 주세요.");
      return;
    }
    if (!pickupAt) {
      setError("픽업 시간을 골라 주세요.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          phone4,
          pickupAt,
          memo: memo.trim(),
          items: cartLines.map((line) => ({ productId: line.product.id, qty: line.qty })),
        }),
      });
      const data = (await res.json()) as { order?: Order; error?: string };
      if (!res.ok || !data.order) {
        setError(data.error ?? "주문을 저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
        return;
      }
      setPlaced(data.order);
      setSheet("done");
      setCart({});
      setMemo("");
      try {
        localStorage.setItem(LAST_ORDER_KEY, JSON.stringify({ name: name.trim(), phone4 }));
      } catch {
        /* 무시 */
      }
    } catch {
      setError("인터넷 연결을 확인하고 다시 시도해 주세요.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="shell">
      <header className="hero">
        <div className="hero-top">
          <span className="addr">📍 {STORE.address}</span>
          <a className="hero-chip admin" href="/admin">
            사장님 →
          </a>
        </div>
        <h1>{STORE.name}</h1>
        <p>{STORE.tagline}</p>
        <div className="hero-chips">
          <span className="hero-chip">
            <i className="live-dot" />
            {open === null ? "영업시간 확인 중" : open ? "지금 영업 중" : "영업 준비 중"}
          </span>
          <span className="hero-chip">
            {STORE.hours} · {STORE.closed}
          </span>
        </div>
      </header>

      <div className="toolbar">
        <div className="search">
          <span aria-hidden>🔍</span>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="상품 이름으로 찾기 (예: 떡꼬치, 비타민)"
            aria-label="상품 검색"
          />
          {query ? (
            <button className="icon-btn" onClick={() => setQuery("")} aria-label="검색어 지우기">
              ✕
            </button>
          ) : null}
        </div>

        <div className="tabs" role="tablist">
          <button className="tab" data-active={tab === "all"} onClick={() => setTab("all")}>
            전체<span className="num">{counts.all}</span>
          </button>
          <button className="tab" data-active={tab === "pickup"} onClick={() => setTab("pickup")}>
            오늘 바로 픽업<span className="num">{counts.pickup}</span>
          </button>
          <button className="tab" data-active={tab === "reserve"} onClick={() => setTab("reserve")}>
            예약 공구<span className="num">{counts.reserve}</span>
          </button>
        </div>

        <div className="chips">
          <button className="chip" data-active={cat === "all"} onClick={() => setCat("all")}>
            모든 분류
          </button>
          {CATEGORIES.map((category) => (
            <button
              key={category}
              className="chip"
              data-active={cat === category}
              onClick={() => setCat(category)}
            >
              {CATEGORY_LABEL[category]}
            </button>
          ))}
        </div>
      </div>

      <div className="section-head">
        <h2>
          {tab === "all" ? "오늘 매장에 있는 상품" : tab === "pickup" ? "바로 픽업" : "예약 공구"}
        </h2>
        <span>{visible.length}가지</span>
      </div>

      {visible.length === 0 ? (
        <div className="empty">
          <span className="big">🧺</span>
          찾는 상품이 없어요.
          <br />
          다른 이름으로 검색해 보세요.
        </div>
      ) : (
        <div className="grid">
          {visible.map((product) => {
            const qty = cart[product.id] ?? 0;
            return (
              <article
                key={product.id}
                className="card"
                data-kind={product.kind}
                data-soldout={product.soldOut}
                onClick={() => add(product)}
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") add(product);
                }}
                aria-label={`${product.name} ${formatPrice(product.price)} 담기`}
              >
                <div className="card-thumb">
                  <div className="card-badges">
                    {product.soldOut ? <span className="badge soldout">품절</span> : null}
                    {!product.soldOut && product.kind === "pickup" ? (
                      <span className="badge pickup">바로 픽업</span>
                    ) : null}
                    {!product.soldOut && product.limited ? <span className="badge limit">한정수량</span> : null}
                  </div>
                  <span aria-hidden>{emojiFor(product.name, product.category)}</span>
                </div>
                <div className="card-body">
                  <span className="card-cat">
                    {CATEGORY_LABEL[product.category]} · {product.kind === "pickup" ? "매장 픽업" : "예약"}
                  </span>
                  <span className="card-name">{product.name}</span>
                  <div className="card-foot">
                    <span className="price">{formatPrice(product.price)}</span>
                    {qty > 0 ? (
                      <span
                        className="stepper"
                        onClick={(event) => event.stopPropagation()}
                        role="group"
                        aria-label="수량 조절"
                      >
                        <button onClick={() => decrease(product.id)} aria-label="하나 빼기">
                          −
                        </button>
                        <span>{qty}</span>
                        <button onClick={() => add(product)} aria-label="하나 더 담기">
                          +
                        </button>
                      </span>
                    ) : (
                      <button
                        className="add-btn"
                        disabled={product.soldOut}
                        onClick={(event) => {
                          event.stopPropagation();
                          add(product);
                        }}
                        aria-label="장바구니에 담기"
                      >
                        +
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <footer className="footer">
        {STORE.name} · {STORE.address}
        <br />
        {STORE.hours} / {STORE.closed}
        <br />
        주문 시 성함과 연락처 뒤 4자리만 받아 픽업 확인에 쓰고, 확인이 끝나면 파기합니다.
      </footer>

      {count > 0 && sheet === null ? (
        <div className="cartbar">
          <div className="info">
            <b>{count}개 담음</b>
            <span>{formatPrice(total)}</span>
          </div>
          <button className="go" onClick={() => setSheet("cart")}>
            장바구니 보기 →
          </button>
        </div>
      ) : null}

      {toast ? <div className="toast">{toast}</div> : null}

      {sheet === "cart" ? (
        <div className="overlay" onClick={() => setSheet(null)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="close-row">
              <button className="icon-btn" onClick={() => setSheet(null)} aria-label="닫기">
                ✕
              </button>
            </div>
            <h3>장바구니</h3>
            <p className="sub">수량을 확인하고 주문서를 적어 주세요.</p>

            {cartLines.map(({ product, qty }) => (
              <div className="line-item" key={product.id}>
                <span className="line-emoji" aria-hidden>
                  {emojiFor(product.name, product.category)}
                </span>
                <span className="name">{product.name}</span>
                <span className="stepper">
                  <button onClick={() => decrease(product.id)} aria-label="하나 빼기">
                    −
                  </button>
                  <span>{qty}</span>
                  <button onClick={() => add(product)} aria-label="하나 더 담기">
                    +
                  </button>
                </span>
                <span className="amt">{formatPrice(product.price * qty)}</span>
              </div>
            ))}

            <div className="total-row">
              <span>합계</span>
              <b>{formatPrice(total)}</b>
            </div>
            <button className="primary" onClick={openCheckout} disabled={count === 0}>
              주문서 작성하기
            </button>
            <button className="ghost" onClick={() => setSheet(null)}>
              더 담으러 가기
            </button>
          </div>
        </div>
      ) : null}

      {sheet === "checkout" ? (
        <div className="overlay" onClick={() => setSheet("cart")}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="close-row">
              <button className="icon-btn" onClick={() => setSheet("cart")} aria-label="뒤로">
                ←
              </button>
            </div>
            <h3>주문서</h3>
            <p className="sub">10초면 끝나요. 매장에서 성함으로 찾아 드려요.</p>

            <div className="field">
              <label htmlFor="order-name">성함</label>
              <input
                id="order-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="예) 김정현"
                autoComplete="name"
              />
            </div>

            <div className="field">
              <label htmlFor="order-phone">연락처 뒤 4자리</label>
              <input
                id="order-phone"
                value={phone4}
                onChange={(event) => setPhone4(event.target.value.replace(/\D/g, "").slice(0, 4))}
                placeholder="0000"
                inputMode="numeric"
                maxLength={4}
              />
            </div>

            <div className="field">
              <label>픽업 예정 시간</label>
              {slots.length ? (
                <div className="slot-grid">
                  {slots.map((slot) => (
                    <button
                      key={slot.value}
                      className="slot"
                      data-active={pickupAt === slot.value}
                      onClick={() => setPickupAt(slot.value)}
                    >
                      {slot.label}
                    </button>
                  ))}
                </div>
              ) : (
                <input
                  value={pickupAt}
                  onChange={(event) => setPickupAt(event.target.value)}
                  placeholder="예) 오늘 15시쯤"
                />
              )}
            </div>

            <div className="field">
              <label htmlFor="order-memo">요청사항 (선택)</label>
              <textarea
                id="order-memo"
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                placeholder="예) 냉동으로 따로 챙겨 주세요 / 15시 30분쯤 도착해요"
              />
            </div>

            <div className="receipt">
              {cartLines.map(({ product, qty }) => (
                <div className="row" key={product.id}>
                  <span>
                    {product.name} × {qty}
                  </span>
                  <b>{formatPrice(product.price * qty)}</b>
                </div>
              ))}
              <div className="row" style={{ borderTop: "1px dashed var(--line)", marginTop: 6, paddingTop: 10 }}>
                <span>결제 예정 금액</span>
                <b style={{ fontSize: 16 }}>{formatPrice(total)}</b>
              </div>
            </div>

            {cartLines.some((line) => line.product.kind === "reserve") ? (
              <p className="hint">예약 공구 상품이 섞여 있어요. 입고되면 매장에서 픽업 안내를 드립니다.</p>
            ) : null}
            <p className="hint">결제는 매장에서 해 주세요. 주문을 보낸 뒤 매장에서 확인 연락을 드릴 수 있어요.</p>

            {error ? <p className="error">{error}</p> : null}

            <button className="primary" onClick={submit} disabled={submitting}>
              {submitting ? "보내는 중…" : `${formatPrice(total)} 주문 보내기`}
            </button>
          </div>
        </div>
      ) : null}

      {sheet === "done" && placed ? (
        <div className="overlay" onClick={() => setSheet(null)}>
          <div className="sheet" onClick={(event) => event.stopPropagation()}>
            <div className="sheet-handle" />
            <div className="done-wrap">
              <div className="done-badge">✅</div>
              <h3>주문 접수됐어요!</h3>
              <p className="sub">매장에서 준비해 두고 기다릴게요.</p>
              <span className="order-no">{placed.number}</span>
              <div className="receipt">
                <div className="row">
                  <span>성함</span>
                  <b>
                    {placed.name} ({placed.phone4})
                  </b>
                </div>
                <div className="row">
                  <span>픽업 시간</span>
                  <b>{placed.pickupAt}</b>
                </div>
                {placed.items.map((item) => (
                  <div className="row" key={item.productId}>
                    <span>
                      {item.name} × {item.qty}
                    </span>
                    <b>{formatPrice(item.price * item.qty)}</b>
                  </div>
                ))}
                <div className="row">
                  <span>합계</span>
                  <b>{formatPrice(placed.total)}</b>
                </div>
                {placed.memo ? (
                  <div className="row">
                    <span>요청사항</span>
                    <b style={{ textAlign: "right", maxWidth: "65%" }}>{placed.memo}</b>
                  </div>
                ) : null}
              </div>
              <p className="hint">
                주문번호를 캡처해 두시면 편해요. 화면을 닫아도 매장에서 성함으로 찾아 드립니다.
              </p>
              <button className="primary" onClick={() => setSheet(null)}>
                확인
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
