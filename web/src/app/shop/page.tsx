import { PRODUCTS } from '@/lib/shop/catalog';
import BuyButton from './BuyButton';
import { won } from './format';

export default function ShopPage() {
  // public by design (it is sent to every buyer's browser); undefined until the shop is set up
  const clientKey = process.env.NEXT_PUBLIC_TOSS_CLIENT_KEY || null;
  return (
    <>
      <h1 className="shop-title">샵</h1>
      {!clientKey && (
        <p className="shop-note" role="status">
          결제 준비 중입니다. 지금은 상품만 둘러볼 수 있습니다.
        </p>
      )}
      <ul className="shop-products">
        {PRODUCTS.map((product) => (
          <li key={product.id} className="shop-product">
            <article aria-labelledby={`shop-p-${product.id}`}>
              {product.image && (
                <figure className="shop-pic">
                  <img src={product.image} alt="" loading="lazy" decoding="async" />
                </figure>
              )}
              <h2 id={`shop-p-${product.id}`} className="shop-name">
                {product.name}
              </h2>
              <p className="shop-desc">{product.description}</p>
              <p className="shop-price">
                <span className="shop-vh">가격 </span>
                {won(product.price)}
              </p>
              <BuyButton
                productId={product.id}
                productName={product.name}
                price={product.price}
                maxQuantity={product.maxQuantity}
                clientKey={clientKey}
              />
            </article>
          </li>
        ))}
      </ul>
    </>
  );
}
