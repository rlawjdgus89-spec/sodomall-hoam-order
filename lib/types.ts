export type ProductCategory = "식품" | "생활" | "선물";
export type ProductKind = "pickup" | "reserve";

export interface Product {
  id: string;
  name: string;
  price: number;
  category: ProductCategory;
  /** pickup = 매장에 있어서 오늘 바로 픽업 / reserve = 예약 공구 */
  kind: ProductKind;
  /** 수량이 몇 개 안 남았을 때만 true (숫자는 화면에 쓰지 않습니다) */
  limited: boolean;
  soldOut: boolean;
  createdAt?: string;
}

export type OrderStatus = "received" | "ready" | "done" | "canceled";

export interface OrderItem {
  productId: string;
  name: string;
  price: number;
  qty: number;
}

export interface Order {
  id: string;
  number: string;
  name: string;
  phone4: string;
  pickupAt: string;
  memo: string;
  items: OrderItem[];
  total: number;
  status: OrderStatus;
  createdAt: string;
}

export interface StoreState {
  products: Product[];
  orders: Order[];
  seq: number;
}
