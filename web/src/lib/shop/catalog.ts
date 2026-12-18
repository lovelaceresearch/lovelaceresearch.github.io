// What the shop sells. The server prices every order from this file: a price sent by a browser is never used.

export type Product = {
  /** in addresses and order tokens: lowercase letters, digits and hyphens */
  id: string;
  name: string;
  description: string;
  /** KRW, VAT included */
  price: number;
  /** a path under public/, if there is a picture */
  image?: string;
  /** the most of it one order may hold */
  maxQuantity: number;
};

// SAMPLE: replace with the real products before taking live payments.
export const PRODUCTS: Product[] = [
  {
    id: 'sample',
    name: '샘플 상품',
    description: '결제 흐름을 확인하기 위한 자리 표시 상품입니다. 실제로 판매하지 않습니다.',
    price: 1000,
    maxQuantity: 5
  }
];

export function findProduct(id: string): Product | undefined {
  return PRODUCTS.find((product) => product.id === id);
}
