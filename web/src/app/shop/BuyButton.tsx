'use client';

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { TossPaymentsSDK, TossPaymentsWidgets } from '@tosspayments/tosspayments-sdk';
import type { CreatedOrder } from '@/lib/shop/types';
import { won } from './format';

type Props = {
  productId: string;
  productName: string;
  /** for the running total shown to the buyer only: the server prices the order */
  price: number;
  maxQuantity: number;
  /** null: payments are not set up yet */
  clientKey: string | null;
};

// ---- one payment at a time, across every product on the page ----
// Toss renders only one payment window at a time (a second renderPaymentWindow() throws), so the busy flag is shared.
let busy = false;
const listeners = new Set<() => void>();
function setBusy(value: boolean) {
  busy = value;
  listeners.forEach((listener) => listener());
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const getBusy = () => busy;
const getServerBusy = () => false;

// The SDK fetches Toss's script on first use; load it once per page and keep one widgets object.
let widgetsPromise: Promise<TossPaymentsWidgets> | null = null;
function loadWidgets(clientKey: string): Promise<TossPaymentsWidgets> {
  widgetsPromise ??= import('@tosspayments/tosspayments-sdk')
    .then(async ({ loadTossPayments, ANONYMOUS }) => {
      const tossPayments: TossPaymentsSDK = await loadTossPayments(clientKey);
      return tossPayments.widgets({ customerKey: ANONYMOUS });
    })
    .catch((error: unknown) => {
      widgetsPromise = null; // try again on the next click
      throw error;
    });
  return widgetsPromise;
}

type PaymentWindow = Awaited<ReturnType<TossPaymentsWidgets['renderPaymentWindow']>>;
let openWindow: PaymentWindow | null = null;
async function closeWindow() {
  const current = openWindow;
  openWindow = null;
  if (!current) return;
  try {
    await current.destroy();
  } catch {
    // already gone
  }
}

/** The buyer closing the window or backing out is not an error. */
function isCancel(error: unknown): boolean {
  const code = typeof error === 'object' && error !== null && 'code' in error ? (error as { code: unknown }).code : undefined;
  return code === 'USER_CANCEL' || code === 'PAY_PROCESS_CANCELED';
}

function sdkMessage(error: unknown): string {
  const message = typeof error === 'object' && error !== null && 'message' in error ? (error as { message: unknown }).message : undefined;
  // Toss's own messages are written for buyers, in Korean; anything else gets ours
  if (typeof message === 'string' && message.trim() && /[가-힣]/.test(message)) return message.slice(0, 200);
  return '결제창을 열지 못했습니다. 잠시 후 다시 시도해 주세요.';
}

function isCreatedOrder(value: unknown): value is CreatedOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Record<string, unknown>;
  return (
    typeof order.orderId === 'string' &&
    typeof order.orderName === 'string' &&
    typeof order.token === 'string' &&
    typeof order.amount === 'number' &&
    Number.isInteger(order.amount) &&
    order.amount > 0
  );
}

async function requestOrder(productId: string, quantity: number): Promise<CreatedOrder> {
  let response: Response;
  try {
    response = await fetch('/api/shop/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, quantity }),
      cache: 'no-store'
    });
  } catch {
    throw new Error('연결에 문제가 생겼습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof body === 'object' && body !== null && 'error' in body ? (body as { error: unknown }).error : undefined;
    throw new Error(typeof message === 'string' && message ? message.slice(0, 200) : '주문을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
  }
  if (!isCreatedOrder(body)) throw new Error('주문을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
  return body;
}

export default function BuyButton({ productId, productName, price, maxQuantity, clientKey }: Props) {
  const id = useId();
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState(false); // this product's payment is the one under way
  const anyBusy = useSyncExternalStore(subscribe, getBusy, getServerBusy);
  const mounted = useRef(true);
  const mineRef = useRef(false);

  const finish = useCallback(async () => {
    if (!mineRef.current) return;
    mineRef.current = false;
    await closeWindow();
    setBusy(false);
    if (mounted.current) setMine(false);
  }, []);

  useEffect(() => {
    mounted.current = true;
    // back from Toss with the browser's back button: the page may come back from the bfcache mid-payment
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) void finish();
    };
    window.addEventListener('pageshow', onPageShow);
    return () => {
      mounted.current = false;
      window.removeEventListener('pageshow', onPageShow);
      // leaving the page (client-side) takes the window with it
      void finish();
    };
  }, [finish]);

  const fail = useCallback(
    async (message: string) => {
      await finish();
      if (mounted.current) setError(message);
    },
    [finish]
  );

  const buy = async () => {
    if (!clientKey || busy) return;
    setBusy(true);
    mineRef.current = true;
    setMine(true);
    setError(null);

    let order: CreatedOrder;
    try {
      order = await requestOrder(productId, quantity);
    } catch (e) {
      await fail(e instanceof Error ? e.message : '주문을 만들지 못했습니다.');
      return;
    }

    try {
      const widgets = await loadWidgets(clientKey);
      // the amount, order number and name are the server's, never worked out here
      await widgets.setAmount({ currency: 'KRW', value: order.amount });
      const paymentWindow = await widgets.renderPaymentWindow({ orderName: order.orderName });
      openWindow = paymentWindow;

      paymentWindow.on('paymentRequest', async () => {
        try {
          await widgets.requestPayment({
            orderId: order.orderId,
            orderName: order.orderName, // must equal the one given to renderPaymentWindow
            successUrl: `${location.origin}/shop/success?token=${encodeURIComponent(order.token)}`,
            failUrl: `${location.origin}/shop/fail`
          });
          // on success the browser goes to successUrl
        } catch (e) {
          if (isCancel(e)) await finish();
          else await fail(sdkMessage(e));
        }
      });
      paymentWindow.on('cancel', async () => {
        await finish();
      });
    } catch (e) {
      if (isCancel(e)) await finish();
      else await fail(sdkMessage(e));
    }
  };

  if (!clientKey) {
    return (
      <p className="shop-buy-off">
        결제 준비 중
      </p>
    );
  }

  const working = mine && anyBusy;
  const label = `${id}-qty`;
  return (
    <div className="shop-buy">
      <div className="shop-qty" role="group" aria-labelledby={label}>
        <span id={label} className="shop-qty-label">
          수량
        </span>
        <button
          type="button"
          className="shop-step"
          onClick={() => setQuantity((q) => Math.max(1, q - 1))}
          disabled={quantity <= 1 || anyBusy}
          aria-label="수량 줄이기"
        >
          −
        </button>
        <output className="shop-qty-n" aria-live="polite" aria-atomic="true">
          {quantity}
          <span className="shop-vh">개</span>
        </output>
        <button
          type="button"
          className="shop-step"
          onClick={() => setQuantity((q) => Math.min(maxQuantity, q + 1))}
          disabled={quantity >= maxQuantity || anyBusy}
          aria-label="수량 늘리기"
        >
          +
        </button>
      </div>
      <button type="button" className="shop-go" onClick={buy} disabled={anyBusy} aria-busy={working} aria-describedby={error ? `${id}-err` : undefined}>
        {working ? '결제 진행 중…' : `${won(price * quantity)} 결제하기`}
        <span className="shop-vh"> — {productName}</span>
      </button>
      {error && (
        <p id={`${id}-err`} className="shop-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
