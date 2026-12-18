import type { Metadata } from 'next';
import { param } from '../format';

// reads its address on every visit
export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: '결제 실패 — Lovelace Research'
};

type Query = Record<string, string | string[] | undefined>;

// Toss sends the buyer here with ?code=…&message=…&orderId=…. Anyone can make such an address, so the values are
// shown only as text (React escapes them), cut short, and never trusted for anything else.
export default async function FailPage({ searchParams }: { searchParams: Promise<Query> }) {
  const query = await searchParams;
  const code = param(query.code, 64);
  const message = param(query.message, 200);
  const canceled = code === 'PAY_PROCESS_CANCELED' || code === 'USER_CANCEL';

  return (
    <section className="shop-result" aria-labelledby="shop-result-title">
      {canceled ? (
        <>
          <h1 id="shop-result-title" className="shop-title">
            결제를 취소했습니다
          </h1>
          <p className="shop-lede" role="status">
            결제되지 않았습니다. 언제든 다시 주문하실 수 있습니다.
          </p>
        </>
      ) : (
        <>
          <h1 id="shop-result-title" className="shop-title">
            결제하지 못했습니다
          </h1>
          <p className="shop-lede" role="alert">
            {message || '결제 중 문제가 생겼습니다. 잠시 후 다시 시도해 주세요.'}
          </p>
          {code && <p className="shop-code">{code}</p>}
        </>
      )}
      <p className="shop-actions">
        <a className="shop-link" href="/shop">
          샵으로 돌아가기
        </a>
      </p>
    </section>
  );
}
