'use client';

import { useCallback, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import type { TossPaymentsSDK, TossPaymentsWidgets } from '@tosspayments/tosspayments-sdk';
import type { CreatedOrder } from '@/lib/shop/types';
import { EMPTY, FIELDS, MAX, isField, loadPostcode, pickedAddress, validate } from './checkout';
import type { Errors, Field, FormValues } from './checkout';
import { RETENTION } from './privacy';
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

function isStringRecord(value: unknown): value is Record<string, string> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((v) => typeof v === 'string');
}

function isCreatedOrder(value: unknown): value is CreatedOrder {
  if (typeof value !== 'object' || value === null) return false;
  const order = value as Record<string, unknown>;
  const payment = order.payment as Record<string, unknown> | null | undefined;
  return (
    typeof order.orderId === 'string' &&
    typeof order.orderName === 'string' &&
    typeof order.token === 'string' &&
    typeof order.amount === 'number' &&
    Number.isInteger(order.amount) &&
    order.amount > 0 &&
    typeof payment === 'object' &&
    payment !== null &&
    typeof payment.customerName === 'string' &&
    typeof payment.customerMobilePhone === 'string' &&
    (payment.customerEmail === undefined || typeof payment.customerEmail === 'string') &&
    isStringRecord(payment.metadata)
  );
}

/** The server turned the order down because of one field: shown by that field. */
class FieldError extends Error {
  constructor(
    readonly field: Field,
    message: string
  ) {
    super(message);
  }
}

// The address goes only into this request's body: never into an address bar, storage or the console.
async function requestOrder(productId: string, quantity: number, values: FormValues): Promise<CreatedOrder> {
  const { name, phone, zip, address1, address2, memo } = values;
  const email = values.email.trim();
  let response: Response;
  try {
    response = await fetch('/api/shop/orders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId, quantity, shipping: { name, phone, zip, address1, address2, memo }, ...(email && { email }) }),
      cache: 'no-store'
    });
  } catch {
    throw new Error('연결에 문제가 생겼습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.');
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const record = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const message = typeof record.error === 'string' && record.error ? record.error.slice(0, 200) : '주문을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.';
    if (response.status === 400 && isField(record.field)) throw new FieldError(record.field, message);
    throw new Error(message);
  }
  if (!isCreatedOrder(body)) throw new Error('주문을 만들지 못했습니다. 잠시 후 다시 시도해 주세요.');
  return body;
}

const LABELS: Record<Field, string> = {
  name: '받는 분',
  phone: '연락처',
  email: '이메일',
  zip: '우편번호',
  address1: '주소',
  address2: '상세 주소',
  memo: '배송 메모'
};

type PostcodeState = 'idle' | 'loading' | 'open' | 'failed';

export default function BuyButton({ productId, productName, price, maxQuantity, clientKey }: Props) {
  const id = useId();
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [mine, setMine] = useState(false); // this product's payment is the one under way
  const anyBusy = useSyncExternalStore(subscribe, getBusy, getServerBusy);
  const mounted = useRef(true);
  const mineRef = useRef(false);

  // the order form: component state only
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<FormValues>(EMPTY);
  const [errors, setErrors] = useState<Errors>({});
  const [consent, setConsent] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [formNote, setFormNote] = useState<string | null>(null);
  const [postcode, setPostcode] = useState<PostcodeState>('idle');
  const inputs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  const consentRef = useRef<HTMLInputElement | null>(null);
  const openRef = useRef<HTMLButtonElement | null>(null);
  const postcodeRef = useRef<HTMLDivElement | null>(null);
  const postcodeButtonRef = useRef<HTMLButtonElement | null>(null);
  const focusAfter = useRef<'form' | 'opener' | null>(null);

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

  // focus follows the form opening and closing
  useEffect(() => {
    if (focusAfter.current === 'form' && open) inputs.current.name?.focus();
    if (focusAfter.current === 'opener' && !open) openRef.current?.focus();
    focusAfter.current = null;
  }, [open]);

  const fail = useCallback(
    async (message: string) => {
      await finish();
      if (mounted.current) setError(message);
    },
    [finish]
  );

  const setField = (field: Field, value: string) => {
    setValues((v) => ({ ...v, [field]: value }));
    // a corrected field stops saying it is wrong
    setErrors((e) => (e[field] ? { ...e, [field]: undefined } : e));
    setFormNote(null);
  };

  const showFieldErrors = (found: Errors) => {
    setErrors(found);
    const first = FIELDS.find((field) => found[field]);
    if (first) inputs.current[first]?.focus();
    return first;
  };

  // ---- 우편번호 찾기: Kakao's search, embedded under the field ----
  const findPostcode = async () => {
    if (postcode === 'open' || postcode === 'loading') return;
    setPostcode('loading');
    try {
      await loadPostcode();
      if (mounted.current) setPostcode('open');
    } catch {
      if (mounted.current) setPostcode('failed');
    }
  };

  const closePostcode = useCallback((focusButton: boolean) => {
    setPostcode('idle');
    if (focusButton) postcodeButtonRef.current?.focus();
  }, []);

  useEffect(() => {
    const element = postcodeRef.current;
    const Postcode = window.daum?.Postcode;
    if (postcode !== 'open' || !element || !Postcode) return;
    new Postcode({
      oncomplete(data) {
        const address = pickedAddress(data);
        setValues((v) => ({ ...v, zip: data.zonecode, address1: address }));
        setErrors((e) => ({ ...e, zip: undefined, address1: undefined }));
        setFormNote(null);
        setPostcode('idle');
        inputs.current.address2?.focus();
      },
      width: '100%',
      height: '100%'
    }).embed(element, { autoClose: true });
    return () => element.replaceChildren();
  }, [postcode]);

  const openForm = () => {
    focusAfter.current = 'form';
    setError(null);
    setOpen(true);
  };

  const closeForm = () => {
    if (mineRef.current) return;
    focusAfter.current = 'opener';
    setPostcode('idle');
    setOpen(false);
  };

  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (postcode === 'open') closePostcode(true);
    else closeForm();
  };

  const pay = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!clientKey || busy) return;
    setError(null);

    const found = validate(values);
    const count = Object.values(found).filter(Boolean).length;
    if (showFieldErrors(found)) {
      setConsentError(consent ? null : '개인정보 수집·이용에 동의해 주세요.');
      setFormNote(`${count === 1 ? '입력한 내용 한 곳을' : `입력한 내용 ${count}곳을`} 확인해 주세요.${consent ? '' : ' 개인정보 수집·이용 동의도 필요합니다.'}`);
      return;
    }
    if (!consent) {
      setConsentError('개인정보 수집·이용에 동의해 주세요.');
      setFormNote('결제하려면 개인정보 수집·이용에 동의해 주세요.');
      consentRef.current?.focus();
      return;
    }
    setConsentError(null);
    setFormNote(null);

    setBusy(true);
    mineRef.current = true;
    setMine(true);

    let order: CreatedOrder;
    try {
      order = await requestOrder(productId, quantity, values);
    } catch (e) {
      await finish();
      if (!mounted.current) return;
      if (e instanceof FieldError) {
        showFieldErrors({ [e.field]: e.message });
        setFormNote('입력한 내용을 확인해 주세요.');
      } else {
        setError(e instanceof Error ? e.message : '주문을 만들지 못했습니다.');
      }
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
            failUrl: `${location.origin}/shop/fail`,
            // the buyer and the address exactly as the server checked them: it compares them after payment
            ...order.payment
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
    return <p className="shop-buy-off">결제 준비 중</p>;
  }

  const working = mine && anyBusy;
  const label = `${id}-qty`;
  const formId = `${id}-form`;
  const errorId = `${id}-err`;
  const fid = (field: Field) => `${id}-${field}`;

  const describedBy = (field: Field, hint?: boolean) =>
    [hint ? `${fid(field)}-hint` : '', errors[field] ? `${fid(field)}-err` : ''].filter(Boolean).join(' ') || undefined;

  const input = (
    field: Field,
    extra: {
      autoComplete: string;
      type?: string;
      inputMode?: 'text' | 'tel' | 'email' | 'numeric';
      optional?: boolean;
      hint?: string;
      after?: React.ReactNode;
    }
  ) => (
    <div className={`shop-field shop-field-${field}`}>
      <label className="shop-label" htmlFor={fid(field)}>
        {LABELS[field]}
        {extra.optional && <span className="shop-optional"> (선택)</span>}
      </label>
      {extra.hint && (
        <p id={`${fid(field)}-hint`} className="shop-hint">
          {extra.hint}
        </p>
      )}
      <div className="shop-field-row">
        <input
          ref={(element) => {
            inputs.current[field] = element;
          }}
          id={fid(field)}
          name={field}
          className="shop-input"
          type={extra.type ?? 'text'}
          inputMode={extra.inputMode}
          autoComplete={extra.autoComplete}
          maxLength={MAX[field]}
          value={values[field]}
          onChange={(event) => setField(field, event.target.value)}
          required={!extra.optional}
          aria-required={!extra.optional}
          aria-invalid={errors[field] ? true : undefined}
          aria-describedby={describedBy(field, Boolean(extra.hint))}
          spellCheck={false}
        />
        {extra.after}
      </div>
      {errors[field] && (
        <p id={`${fid(field)}-err`} className="shop-field-err">
          {errors[field]}
        </p>
      )}
    </div>
  );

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

      {!open && (
        <button ref={openRef} type="button" className="shop-go" onClick={openForm} aria-expanded={false} aria-controls={formId}>
          {won(price * quantity)} 구매하기
          <span className="shop-vh"> — {productName}, 배송지 입력</span>
        </button>
      )}

      {open && (
        <form id={formId} className="shop-form" onSubmit={pay} onKeyDown={onFormKeyDown} noValidate aria-label={`${productName} 주문서`}>
          <div className="shop-form-head">
            <h3 className="shop-form-title">배송지</h3>
            <button type="button" className="shop-text-button" onClick={closeForm} disabled={working}>
              닫기<span className="shop-vh"> — 주문서</span>
            </button>
          </div>

          <fieldset className="shop-fields" disabled={working}>
            <legend className="shop-vh">받는 분과 배송지</legend>
            {input('name', { autoComplete: 'shipping name' })}
            {input('phone', { autoComplete: 'shipping tel', type: 'tel', inputMode: 'tel' })}
            {input('email', { autoComplete: 'email', type: 'email', inputMode: 'email', optional: true, hint: '결제 내역을 받을 주소' })}
            {input('zip', {
              autoComplete: 'shipping postal-code',
              inputMode: 'numeric',
              after: (
                <button
                  ref={postcodeButtonRef}
                  type="button"
                  className="shop-find"
                  onClick={findPostcode}
                  aria-expanded={postcode === 'open'}
                  aria-controls={`${id}-postcode`}
                  aria-busy={postcode === 'loading'}
                >
                  {postcode === 'loading' ? '불러오는 중…' : '우편번호 찾기'}
                </button>
              )
            })}
            {postcode === 'failed' && (
              <p className="shop-field-note" role="status">
                주소 검색을 불러오지 못했습니다. 우편번호와 주소를 직접 입력해 주세요.
              </p>
            )}
            <div id={`${id}-postcode`} className="shop-postcode-wrap" hidden={postcode !== 'open'}>
              <div className="shop-postcode-head">
                <span>도로명, 건물명 또는 지번으로 검색하세요.</span>
                <button type="button" className="shop-text-button" onClick={() => closePostcode(true)}>
                  닫기<span className="shop-vh"> — 우편번호 찾기</span>
                </button>
              </div>
              <div ref={postcodeRef} className="shop-postcode" />
            </div>
            {input('address1', { autoComplete: 'shipping address-line1' })}
            {input('address2', { autoComplete: 'shipping address-line2', optional: true })}
            {input('memo', { autoComplete: 'off', optional: true })}

            <div className="shop-consent">
              <dl id={`${id}-notice`} className="shop-notice">
                <div>
                  <dt>수집 항목</dt>
                  <dd>받는 분, 연락처, 주소, 이메일(선택)</dd>
                </div>
                <div>
                  <dt>목적</dt>
                  <dd>주문 처리와 배송</dd>
                </div>
                <div>
                  <dt>보유 기간</dt>
                  <dd>{RETENTION}</dd>
                </div>
              </dl>
              <p className="shop-notice-pg">결제와 위 정보는 토스페이먼츠를 통해 처리됩니다.</p>
              <label className="shop-check">
                <input
                  ref={consentRef}
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => {
                    setConsent(event.target.checked);
                    if (event.target.checked) {
                      setConsentError(null);
                      setFormNote(null);
                    }
                  }}
                  required
                  aria-required
                  aria-invalid={consentError ? true : undefined}
                  aria-describedby={[`${id}-notice`, consentError ? `${id}-consent-err` : ''].filter(Boolean).join(' ')}
                />
                <span>개인정보 수집·이용에 동의합니다 (필수)</span>
              </label>
              {consentError && (
                <p id={`${id}-consent-err`} className="shop-field-err">
                  {consentError}
                </p>
              )}
            </div>
          </fieldset>

          <button
            type="submit"
            className="shop-go"
            disabled={anyBusy}
            aria-busy={working}
            aria-describedby={[formNote ? `${id}-note` : '', error ? errorId : ''].filter(Boolean).join(' ') || undefined}
          >
            {working ? '결제 진행 중…' : `${won(price * quantity)} 결제하기`}
            <span className="shop-vh"> — {productName}</span>
          </button>
          {formNote && (
            <p id={`${id}-note`} className="shop-error" role="alert">
              {formNote}
            </p>
          )}
        </form>
      )}

      {error && (
        <p id={errorId} className="shop-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
