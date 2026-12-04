import OrderApp from "@/components/OrderApp";
import { listProducts } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const products = await listProducts();
  return <OrderApp initialProducts={products} />;
}
