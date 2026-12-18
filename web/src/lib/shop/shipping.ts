import 'server-only';
import { createHash } from 'node:crypto';
import type { Shipping } from './types';

// Where an order goes. There is no order database, so the address travels with the payment itself, as Toss's
// `metadata` (five keys at most, stored with the payment and returned whenever it is read). The server checks the
// address when it prices the order and signs a hash of it into the order token, so the address that comes back with
// the confirmed payment is known to be the one that was checked. The address itself is never put in an address bar
// or a log.

export class ShippingError extends Error {
  constructor(
    readonly field: keyof Shipping | 'email',
    message: string
  ) {
    super(message);
  }
}

// one line of text: no control characters, runs of spaces as one
function line(value: unknown): string {
  return typeof value === 'string'
    ? value
        .replace(/[\u0000-\u001f\u007f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
}

export function parseShipping(input: unknown): Shipping {
  const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const name = line(raw.name);
  if (!name || name.length > 50) throw new ShippingError('name', '받는 분 이름을 입력해 주세요.');
  const phone = line(raw.phone).replace(/[^\d]/g, '');
  if (!/^0\d{8,10}$/.test(phone)) throw new ShippingError('phone', '연락처를 확인해 주세요.');
  const zip = line(raw.zip);
  if (!/^\d{5}$/.test(zip)) throw new ShippingError('zip', '우편번호 다섯 자리를 입력해 주세요.');
  const address1 = line(raw.address1);
  if (!address1 || address1.length > 200) throw new ShippingError('address1', '주소를 입력해 주세요.');
  const address2 = line(raw.address2);
  if (address2.length > 100) throw new ShippingError('address2', '상세 주소가 너무 깁니다.');
  const memo = line(raw.memo);
  if (memo.length > 200) throw new ShippingError('memo', '배송 메모가 너무 깁니다.');
  return { name, phone, zip, address1, address2, memo };
}

/** '' if none was given */
export function parseEmail(input: unknown): string {
  const email = line(input);
  if (!email) return '';
  if (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ShippingError('email', '이메일 주소를 확인해 주세요.');
  return email;
}

// Toss's metadata: at most 5 keys; a value is a string of up to 2000 characters. An empty value is left out.
export function toMetadata(shipping: Shipping): Record<string, string> {
  const metadata: Record<string, string> = {
    shipName: shipping.name,
    shipPhone: shipping.phone,
    shipZip: shipping.zip,
    shipAddress: shipping.address2 ? `${shipping.address1}\n${shipping.address2}` : shipping.address1
  };
  if (shipping.memo) metadata.shipMemo = shipping.memo;
  return metadata;
}

export function fromMetadata(metadata: unknown): Shipping | null {
  if (typeof metadata !== 'object' || metadata === null) return null;
  const m = metadata as Record<string, unknown>;
  if (typeof m.shipName !== 'string' || typeof m.shipPhone !== 'string' || typeof m.shipZip !== 'string' || typeof m.shipAddress !== 'string') return null;
  const [address1, address2 = ''] = m.shipAddress.split('\n');
  return { name: m.shipName, phone: m.shipPhone, zip: m.shipZip, address1, address2, memo: typeof m.shipMemo === 'string' ? m.shipMemo : '' };
}

export function hashShipping(shipping: Shipping): string {
  const canonical = JSON.stringify([shipping.name, shipping.phone, shipping.zip, shipping.address1, shipping.address2, shipping.memo]);
  return createHash('sha256').update(canonical).digest('base64url').slice(0, 22);
}
