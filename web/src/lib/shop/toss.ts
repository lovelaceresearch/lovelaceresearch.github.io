import 'server-only';
import { NotConfigured, secretKey } from './keys';
import { OrderError, verifyOrder } from './order';
import { fromMetadata, hashShipping } from './shipping';
import type { ConfirmResult } from './types';

const API = 'https://api.tosspayments.com/v1/payments';

type Payment = {
  orderId?: string;
  status?: string;
  totalAmount?: number;
  method?: string | null;
  approvedAt?: string | null;
  receipt?: { url?: string } | null;
  virtualAccount?: { bankCode?: string; accountNumber?: string; dueDate?: string } | null;
  metadata?: unknown;
  // an error body
  code?: string;
  message?: string;
};

async function toss(path: string, init: { method: 'GET' } | { method: 'POST'; body: unknown; idempotencyKey: string }): Promise<{ status: number; body: Payment }> {
  // Basic auth: the secret key as the user name, no password (hence the colon)
  const authorization = `Basic ${Buffer.from(`${secretKey()}:`).toString('base64')}`;
  const response = await fetch(`${API}${path}`, {
    method: init.method,
    headers:
      init.method === 'POST'
        ? { Authorization: authorization, 'Content-Type': 'application/json', 'Idempotency-Key': init.idempotencyKey }
        : { Authorization: authorization },
    body: init.method === 'POST' ? JSON.stringify(init.body) : undefined,
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000)
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Payment };
}

/**
 * Confirms the payment a buyer has just authorised: what the success page calls with the query parameters Toss
 * (paymentKey, orderId, amount) and we (token) put on successUrl. Nothing is charged until this succeeds.
 * Safe to call again for the same order (a reload of the success page): the same answer comes back.
 */
export async function confirmOrder(query: { paymentKey?: unknown; orderId?: unknown; amount?: unknown; token?: unknown }): Promise<ConfirmResult> {
  try {
    const { paymentKey } = query;
    if (typeof paymentKey !== 'string' || !/^[\w-]{1,200}$/.test(paymentKey)) throw new OrderError('INVALID_ORDER', '결제 정보를 확인할 수 없습니다.');
    // the amount the server signed, not the one in the address
    const order = verifyOrder(query.token, query.orderId, query.amount);

    let { status, body } = await toss('/confirm', {
      method: 'POST',
      body: { paymentKey, orderId: order.orderId, amount: order.amount },
      // one confirmation per order, however often the page is loaded
      idempotencyKey: order.orderId
    });
    // confirmed by an earlier request whose answer we no longer have: read the payment instead
    if (status !== 200 && body.code === 'ALREADY_PROCESSED_PAYMENT') {
      // (by payment key: the answer's orderId and amount are checked against the order below)
      ({ status, body } = await toss(`/${encodeURIComponent(paymentKey)}`, { method: 'GET' }));
    }
    if (status !== 200) {
      // Toss's messages for 4xx are written for the buyer; a 5xx is ours to word
      return { ok: false, code: body.code ?? 'UNKNOWN', message: (status < 500 && body.message) || '결제를 승인하지 못했습니다. 잠시 후 다시 시도해 주세요.' };
    }
    // believe only a payment that is this order, for this amount
    if (body.orderId !== order.orderId || body.totalAmount !== order.amount) {
      console.error('shop: Toss answered with another order or amount', { orderId: order.orderId });
      return { ok: false, code: 'AMOUNT_MISMATCH', message: '결제 금액이 주문 금액과 다릅니다. 문의해 주세요.' };
    }
    if (body.status !== 'DONE' && body.status !== 'WAITING_FOR_DEPOSIT') {
      return { ok: false, code: body.status ?? 'UNKNOWN', message: '결제가 완료되지 않았습니다.' };
    }
    // the address stored with the payment, if it is the one the server checked when it priced the order
    let shipping = fromMetadata(body.metadata);
    if (!shipping || hashShipping(shipping) !== order.shippingHash) {
      console.error('shop: a paid order without the address that was checked', { orderId: order.orderId });
      shipping = null;
    }
    return {
      ok: true,
      orderId: order.orderId,
      orderName: order.orderName,
      amount: order.amount,
      status: body.status,
      method: body.method ?? null,
      approvedAt: body.approvedAt ?? null,
      receiptUrl: body.receipt?.url ?? null,
      virtualAccount: body.virtualAccount?.accountNumber
        ? { bankCode: body.virtualAccount.bankCode ?? null, accountNumber: body.virtualAccount.accountNumber, dueDate: body.virtualAccount.dueDate ?? null }
        : null,
      shipping
    };
  } catch (error) {
    if (error instanceof OrderError) return { ok: false, code: error.code, message: error.message };
    if (error instanceof NotConfigured) {
      console.error(`shop: ${error.message}`);
      return { ok: false, code: 'NOT_CONFIGURED', message: '결제가 아직 준비되지 않았습니다.' };
    }
    // never the error itself: it may carry the request, and with it the Authorization header
    console.error('shop: the confirm request failed', error instanceof Error ? error.name : 'unknown');
    return { ok: false, code: 'NETWORK', message: '결제 승인 중 연결에 문제가 생겼습니다. 이 화면을 새로 고치면 다시 확인합니다.' };
  }
}
