import type { Metadata } from 'next';
import { confirmOrder } from '@/lib/shop/toss';
import { SELLER } from '@/lib/shop/seller';
import { bankName, phone, seoulTime, won } from '../format';

// Every visit confirms (or re-reads) the payment named in the address: never cached, never prerendered.
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '결제 결과 — Lovelace Research',
  // the address carries the payment key and the order token: do not hand it to the receipt page or anyone else
  referrer: 'no-referrer'
};

type Query = Record<string, string | string[] | undefined>;

export default async function SuccessPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  // arrays go through as they are: confirmOrder refuses anything but a string
  const result = await confirmOrder({
    paymentKey: query.paymentKey,
    orderId: query.orderId,
    amount: query.amount,
    token: query.token
  });

  if (!result.ok) {
    return (
      <section className="shop-result" aria-labelledby="shop-result-title">
        <h1 id="shop-result-title" className="shop-title">
          결제를 완료하지 못했습니다
        </h1>
        <p className="shop-lede" role="alert">
          {result.message}
        </p>
        <p className="shop-code">{result.code}</p>
        <p className="shop-actions">
          <a className="shop-link" href="/shop">
            샵으로 돌아가기
          </a>
        </p>
      </section>
    );
  }

  const waiting = result.status === 'WAITING_FOR_DEPOSIT';
  const account = result.virtualAccount;
  const rows: [string, string][] = [
    ['상품', result.orderName],
    ['금액', won(result.amount)]
  ];
  if (result.method) rows.push(['결제수단', result.method]);
  if (!waiting && result.approvedAt) rows.push(['결제 시각', seoulTime(result.approvedAt)]);
  if (waiting && account) {
    if (account.bankCode) rows.push(['입금 은행', bankName(account.bankCode)]);
    rows.push(['계좌번호', account.accountNumber]);
    if (account.dueDate) rows.push(['입금 기한', seoulTime(account.dueDate)]);
  }
  rows.push(['주문번호', result.orderId]);
  const shipping = result.shipping;
  if (shipping) {
    rows.push(['받는 분', shipping.name]);
    rows.push(['연락처', phone(shipping.phone)]);
    rows.push(['주소', [`(${shipping.zip})`, shipping.address1, shipping.address2].filter(Boolean).join(' ')]);
    if (shipping.memo) rows.push(['배송 메모', shipping.memo]);
  }
  // paid, but the address stored with the payment is not the one that was checked: ask the buyer to get in touch
  const contact = [SELLER.email.trim(), SELLER.phone.trim()].filter(Boolean).join(', ');

  return (
    <section className="shop-result" aria-labelledby="shop-result-title">
      <h1 id="shop-result-title" className="shop-title">
        {waiting ? '입금을 기다리고 있습니다' : '결제 완료'}
      </h1>
      <p className="shop-lede" role="status">
        {waiting
          ? '아래 가상계좌로 입금하시면 주문이 완료됩니다.'
          : '주문해 주셔서 감사합니다. 결제가 정상적으로 처리되었습니다.'}
      </p>
      <dl className="shop-receipt">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd className={label === '주문번호' || label === '계좌번호' || label === '연락처' ? 'shop-mono' : undefined}>{value}</dd>
          </div>
        ))}
      </dl>
      {!shipping && (
        <p className="shop-lede">
          {waiting ? '주문은 접수되었지만' : '결제는 완료되었지만'} 배송지를 확인하지 못했습니다. 주문번호와 함께 판매자
          {contact ? `(${contact})` : ''}에게 연락해 주세요.
        </p>
      )}
      <p className="shop-actions">
        {result.receiptUrl && /^https:\/\//.test(result.receiptUrl) && (
          <a className="shop-link" href={result.receiptUrl} target="_blank" rel="noopener noreferrer">
            영수증 보기<span className="shop-vh"> (새 창)</span> ↗
          </a>
        )}
        <a className="shop-link" href="/shop">
          샵으로 돌아가기
        </a>
      </p>
    </section>
  );
}
