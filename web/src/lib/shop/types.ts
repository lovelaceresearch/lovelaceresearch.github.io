// Shapes shared by the shop's server code and its pages.

/** Where an order is sent. Every value is one line of text; address2 and memo may be ''. */
export type Shipping = {
  /** 받는 분 */
  name: string;
  /** digits only, e.g. 01012345678 */
  phone: string;
  /** 우편번호, five digits */
  zip: string;
  /** 도로명 or 지번 address, as the postcode search gives it */
  address1: string;
  /** 상세 주소 */
  address2: string;
  /** 배송 메모 */
  memo: string;
};

/**
 * POST /api/shop/orders { productId, quantity, shipping: Shipping, email?: string } answers this (200),
 * or { error: string, field?: keyof Shipping | 'email' } with a 4xx/5xx status.
 */
export type CreatedOrder = {
  orderId: string;
  orderName: string;
  /** KRW, priced by the server */
  amount: number;
  /** the server's signature over this order; goes back to it in successUrl as ?token= */
  token: string;
  /** the buyer and the address as the server checked them: spread into widgets.requestPayment() unchanged */
  payment: {
    customerName: string;
    customerMobilePhone: string;
    customerEmail?: string;
    /** the address, as Toss stores it with the payment */
    metadata: Record<string, string>;
  };
};

export type ConfirmResult =
  | {
      ok: true;
      orderId: string;
      orderName: string;
      amount: number;
      /** DONE: paid. WAITING_FOR_DEPOSIT: a virtual account was issued and awaits the transfer. */
      status: 'DONE' | 'WAITING_FOR_DEPOSIT';
      /** as Toss names it: 카드, 간편결제, 계좌이체, 가상계좌 … */
      method: string | null;
      /** ISO 8601 */
      approvedAt: string | null;
      receiptUrl: string | null;
      virtualAccount: { bankCode: string | null; accountNumber: string; dueDate: string | null } | null;
      /** where it will be sent; null if the address stored with the payment is not the one the server checked */
      shipping: Shipping | null;
    }
  | {
      ok: false;
      /** Toss's error code, or one of ours: INVALID_ORDER, EXPIRED_ORDER, AMOUNT_MISMATCH, NOT_CONFIGURED, NETWORK */
      code: string;
      /** safe to show the buyer (Korean) */
      message: string;
    };
