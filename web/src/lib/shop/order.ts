import 'server-only';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { findProduct } from './catalog';
import { secretKey } from './keys';
import { hashShipping, parseEmail, parseShipping, toMetadata } from './shipping';
import type { CreatedOrder } from './types';

// There is no order database. Instead the server signs each order it prices (HMAC-SHA256), and the signed token rides
// along in successUrl. When the buyer comes back from Toss, the signature proves which amount the server asked for,
// so an amount changed in the browser (setAmount() with a smaller figure) is refused before the payment is confirmed.

const TOKEN_LIFE_MS = 30 * 60 * 1000;

type Payload = { o: string; p: string; q: number; a: number; e: number; s: string };

export class OrderError extends Error {
  constructor(
    readonly code: 'INVALID_ORDER' | 'EXPIRED_ORDER' | 'AMOUNT_MISMATCH',
    message: string
  ) {
    super(message);
  }
}

// A key of its own, derived from the Toss secret key, so the secret key itself never signs anything a buyer sees.
function signingKey(): Buffer {
  return createHmac('sha256', secretKey()).update('lovelace-shop/order-token/v1').digest();
}

function sign(body: string): string {
  return createHmac('sha256', signingKey()).update(body).digest('base64url');
}

/** Throws OrderError, or ShippingError for a field of the address. */
export function createOrder(productId: unknown, quantity: unknown, shippingInput: unknown, emailInput: unknown): CreatedOrder {
  const product = typeof productId === 'string' ? findProduct(productId) : undefined;
  if (!product) throw new OrderError('INVALID_ORDER', '없는 상품입니다.');
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > product.maxQuantity) {
    throw new OrderError('INVALID_ORDER', `수량은 1개부터 ${product.maxQuantity}개까지 고를 수 있습니다.`);
  }
  const shipping = parseShipping(shippingInput);
  const email = parseEmail(emailInput);
  const amount = product.price * quantity;
  // Toss: 6 to 64 characters of letters, digits, - and _ ; random, so it cannot be guessed
  const orderId = `lr-${randomBytes(16).toString('base64url')}`;
  // s: a hash of the address, not the address: the token travels in an address bar
  const payload: Payload = { o: orderId, p: product.id, q: quantity, a: amount, e: Date.now() + TOKEN_LIFE_MS, s: hashShipping(shipping) };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return {
    orderId,
    orderName: orderName(product.name, quantity),
    amount,
    token: `${body}.${sign(body)}`,
    payment: { customerName: shipping.name, customerMobilePhone: shipping.phone, ...(email && { customerEmail: email }), metadata: toMetadata(shipping) }
  };
}

function orderName(name: string, quantity: number): string {
  return (quantity > 1 ? `${name} ${quantity}개` : name).slice(0, 100);
}

/** The order the server signed, if the token is ours, in date, and agrees with what came back from Toss. */
export function verifyOrder(token: unknown, orderId: unknown, amount: unknown): { orderId: string; orderName: string; amount: number; shippingHash: string } {
  const invalid = () => new OrderError('INVALID_ORDER', '주문 정보를 확인할 수 없습니다.');
  if (typeof token !== 'string' || typeof orderId !== 'string' || token.length > 1024) throw invalid();
  const [body, signature, ...rest] = token.split('.');
  if (!body || !signature || rest.length) throw invalid();
  const expected = Buffer.from(sign(body));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw invalid();

  let payload: Payload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    throw invalid();
  }
  if (payload.o !== orderId) throw invalid();
  if (Date.now() > payload.e) throw new OrderError('EXPIRED_ORDER', '주문 시간이 지났습니다. 다시 주문해 주세요.');
  // the amount in the address, as a whole number of won
  if (typeof amount !== 'string' || !/^\d{1,12}$/.test(amount) || Number(amount) !== payload.a) {
    throw new OrderError('AMOUNT_MISMATCH', '결제 금액이 주문 금액과 다릅니다.');
  }
  // the price may have changed since the order was signed
  const product = findProduct(payload.p);
  if (!product || product.price * payload.q !== payload.a) {
    throw new OrderError('AMOUNT_MISMATCH', '상품 가격이 바뀌었습니다. 다시 주문해 주세요.');
  }
  return { orderId: payload.o, orderName: orderName(product.name, payload.q), amount: payload.a, shippingHash: payload.s };
}
