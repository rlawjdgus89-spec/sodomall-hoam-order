import { isAdmin, unauthorized } from "@/lib/auth";
import { getState, saveState, storageMode } from "@/lib/store";
import type { Product, ProductCategory, ProductKind } from "@/lib/types";

export const dynamic = "force-dynamic";

const CATEGORIES: ProductCategory[] = ["식품", "생활", "선물"];

function noStore(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

export async function GET() {
  const state = await getState();
  return noStore({ products: state.products, mode: storageMode });
}

export async function POST(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: Partial<Product> & { price?: number | string };
  try {
    body = (await request.json()) as Partial<Product> & { price?: number | string };
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }

  const name = String(body.name ?? "").trim();
  const price = Number(body.price);
  const category = CATEGORIES.includes(body.category as ProductCategory)
    ? (body.category as ProductCategory)
    : "식품";
  const kind: ProductKind = body.kind === "pickup" ? "pickup" : "reserve";

  if (!name) return noStore({ error: "상품 이름을 적어 주세요." }, 400);
  if (!Number.isFinite(price) || price < 0) return noStore({ error: "가격을 숫자로 적어 주세요." }, 400);
  if (name.length > 60) return noStore({ error: "상품 이름이 너무 길어요." }, 400);

  const state = await getState();
  const product: Product = {
    id: `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    name,
    price: Math.round(price),
    category,
    kind,
    limited: Boolean(body.limited),
    soldOut: false,
    createdAt: new Date().toISOString(),
  };
  state.products = [product, ...state.products];
  await saveState(state);
  return noStore({ product });
}

export async function PATCH(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  let body: { id?: string; soldOut?: boolean; kind?: ProductKind; price?: number; name?: string; limited?: boolean };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return noStore({ error: "요청을 읽지 못했어요." }, 400);
  }
  if (!body.id) return noStore({ error: "상품을 찾지 못했어요." }, 400);

  const state = await getState();
  const index = state.products.findIndex((p) => p.id === body.id);
  if (index < 0) return noStore({ error: "상품을 찾지 못했어요." }, 404);

  const current = state.products[index];
  const next: Product = { ...current };
  if (typeof body.soldOut === "boolean") next.soldOut = body.soldOut;
  if (typeof body.limited === "boolean") next.limited = body.limited;
  if (body.kind === "pickup" || body.kind === "reserve") next.kind = body.kind;
  if (typeof body.price === "number" && Number.isFinite(body.price) && body.price >= 0) {
    next.price = Math.round(body.price);
  }
  if (typeof body.name === "string" && body.name.trim()) next.name = body.name.trim().slice(0, 60);

  state.products[index] = next;
  await saveState(state);
  return noStore({ product: next });
}

export async function DELETE(request: Request) {
  if (!isAdmin(request)) return unauthorized();

  const id = new URL(request.url).searchParams.get("id");
  if (!id) return noStore({ error: "상품을 찾지 못했어요." }, 400);

  const state = await getState();
  const before = state.products.length;
  state.products = state.products.filter((p) => p.id !== id);
  await saveState(state);
  return noStore({ removed: before - state.products.length });
}
