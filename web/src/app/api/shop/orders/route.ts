import { NextResponse } from 'next/server';
import { NotConfigured } from '@/lib/shop/keys';
import { createOrder, OrderError } from '@/lib/shop/order';
import { ShippingError } from '@/lib/shop/shipping';

// POST /api/shop/orders { productId, quantity, shipping, email? } → { orderId, orderName, amount, token, payment }
// Prices an order on the server, checks its address and signs both; the page then opens Toss's payment window with exactly these values.

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  // only our own pages order: a browser always sends Origin with a POST
  const origin = request.headers.get('origin');
  if (origin && new URL(origin).host !== request.headers.get('host')) {
    return NextResponse.json({ error: '허용되지 않은 요청입니다.' }, { status: 403, headers: NO_STORE });
  }
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 415, headers: NO_STORE });
  }
  let body: { productId?: unknown; quantity?: unknown; shipping?: unknown; email?: unknown };
  try {
    const text = await request.text();
    if (text.length > 4096) throw new Error('too long');
    body = JSON.parse(text) ?? {};
  } catch {
    return NextResponse.json({ error: '잘못된 요청입니다.' }, { status: 400, headers: NO_STORE });
  }
  try {
    return NextResponse.json(createOrder(body.productId, body.quantity, body.shipping, body.email), { headers: NO_STORE });
  } catch (error) {
    if (error instanceof ShippingError) return NextResponse.json({ error: error.message, field: error.field }, { status: 400, headers: NO_STORE });
    if (error instanceof OrderError) return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE });
    if (error instanceof NotConfigured) {
      console.error(`shop: ${error.message}`);
      return NextResponse.json({ error: '결제가 아직 준비되지 않았습니다.' }, { status: 503, headers: NO_STORE });
    }
    console.error('shop: could not create an order', error instanceof Error ? error.name : 'unknown');
    return NextResponse.json({ error: '주문을 만들지 못했습니다.' }, { status: 500, headers: NO_STORE });
  }
}
