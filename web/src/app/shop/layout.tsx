import type { Metadata } from 'next';
import { REFUND_POLICY, SELLER } from '@/lib/shop/seller';
import './shop.css';

export const metadata: Metadata = {
  title: 'Shop — Lovelace Research',
  description: '러브레이스 샵',
  // the products are samples for now
  robots: { index: false, follow: false },
  icons: { icon: [{ url: '/favicon-32x32.png', sizes: '32x32' }], apple: '/apple-touch-icon.png' }
};

// 전자상거래법: the seller's details on every page of the shop. An empty value is left out, label and all.
const DETAILS: [string, string][] = [
  ['상호', SELLER.company],
  ['대표자', SELLER.representative],
  ['사업자등록번호', SELLER.businessNumber],
  ['통신판매업 신고번호', SELLER.mailOrderNumber],
  ['주소', SELLER.address],
  ['전화', SELLER.phone],
  ['이메일', SELLER.email]
];

export default function ShopLayout({ children }: { children: React.ReactNode }) {
  const details = DETAILS.filter(([, value]) => value.trim() !== '');
  return (
    <div className="shop" lang="ko">
      <a className="shop-skip" href="#shop-main">
        본문으로 건너뛰기
      </a>
      <header className="shop-top">
        <a className="shop-mark" href="/" aria-label="Lovelace 첫 화면으로">
          <img src="/home/logo.svg" width={31.407} height={28} alt="" />
        </a>
        <a className="shop-word" href="/shop">
          Shop
        </a>
      </header>

      <main id="shop-main" className="shop-main" tabIndex={-1}>
        {children}
      </main>

      <footer className="shop-foot">
        <a className="shop-mark" href="/" aria-label="Lovelace 첫 화면으로">
          <img src="/home/logo-blue.svg" width={31.407} height={28} alt="" />
        </a>
        <section className="shop-refund" aria-labelledby="shop-refund-title">
          <h2 id="shop-refund-title">교환·환불 안내</h2>
          <p>{REFUND_POLICY}</p>
        </section>
        {details.length > 0 && (
          <section aria-labelledby="shop-seller-title">
            <h2 id="shop-seller-title" className="shop-vh">
              판매자 정보
            </h2>
            <dl className="shop-seller">
              {details.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>
                    {label === '이메일' ? (
                      <a href={`mailto:${value}`}>{value}</a>
                    ) : label === '전화' ? (
                      <a href={`tel:${value.replace(/[^\d+]/g, '')}`}>{value}</a>
                    ) : (
                      value
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        )}
        <p className="shop-pg">결제는 토스페이먼츠를 통해 처리됩니다.</p>
      </footer>
    </div>
  );
}
