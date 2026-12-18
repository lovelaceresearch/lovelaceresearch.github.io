// Shapes shared by the shop's server code and its pages.

/** POST /api/shop/orders answers this (200), or { error: string } with a 4xx/5xx status. */
export type CreatedOrder = {
  orderId: string;
  orderName: string;
  /** KRW, priced by the server */
  amount: number;
  /** the server's signature over this order; goes back to it in successUrl as ?token= */
  token: string;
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
    }
  | {
      ok: false;
      /** Toss's error code, or one of ours: INVALID_ORDER, EXPIRED_ORDER, AMOUNT_MISMATCH, NOT_CONFIGURED, NETWORK */
      code: string;
      /** safe to show the buyer (Korean) */
      message: string;
    };
