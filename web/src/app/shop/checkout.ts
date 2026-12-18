// The order form's fields and the browser's check of them: the same rules as the server (lib/shop/shipping.ts),
// so a mistake is shown by its field before anything is sent. The server checks again either way.

export type Field = 'name' | 'phone' | 'email' | 'zip' | 'address1' | 'address2' | 'memo';

/** the order the fields appear in on the form, for focusing the first bad one */
export const FIELDS: Field[] = ['name', 'phone', 'email', 'zip', 'address1', 'address2', 'memo'];

export type FormValues = Record<Field, string>;

export const EMPTY: FormValues = { name: '', phone: '', email: '', zip: '', address1: '', address2: '', memo: '' };

export const MAX: Record<Field, number> = { name: 50, phone: 20, email: 100, zip: 5, address1: 200, address2: 100, memo: 200 };

export function isField(value: unknown): value is Field {
  return typeof value === 'string' && (FIELDS as string[]).includes(value);
}

// one line of text: no control characters, runs of spaces as one (as the server reads it)
function line(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export type Errors = Partial<Record<Field, string>>;

export function validate(values: FormValues): Errors {
  const errors: Errors = {};
  const name = line(values.name);
  if (!name) errors.name = '받는 분 이름을 입력해 주세요.';
  else if (name.length > 50) errors.name = '이름은 50자까지 쓸 수 있습니다.';
  const phone = line(values.phone).replace(/[^\d]/g, '');
  if (!phone) errors.phone = '연락처를 입력해 주세요.';
  else if (!/^0\d{8,10}$/.test(phone)) errors.phone = '연락처를 확인해 주세요. 예: 010-1234-5678';
  const email = line(values.email);
  if (email && (email.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) errors.email = '이메일 주소를 확인해 주세요.';
  if (!/^\d{5}$/.test(line(values.zip))) errors.zip = '우편번호 다섯 자리를 입력해 주세요.';
  const address1 = line(values.address1);
  if (!address1) errors.address1 = '주소를 입력해 주세요.';
  else if (address1.length > 200) errors.address1 = '주소가 너무 깁니다.';
  if (line(values.address2).length > 100) errors.address2 = '상세 주소가 너무 깁니다. 100자까지 쓸 수 있습니다.';
  if (line(values.memo).length > 200) errors.memo = '배송 메모가 너무 깁니다. 200자까지 쓸 수 있습니다.';
  return errors;
}

// ---- 우편번호 찾기: Kakao's postcode service, loaded only when asked for ----

export type PostcodeData = {
  zonecode: string;
  roadAddress: string;
  jibunAddress: string;
  userSelectedType: 'R' | 'J';
  bname?: string;
  buildingName?: string;
  apartment?: 'Y' | 'N';
};

type Postcode = { embed(element: HTMLElement, options?: { autoClose?: boolean }): void };
type PostcodeConstructor = new (options: {
  oncomplete(data: PostcodeData): void;
  width?: string | number;
  height?: string | number;
}) => Postcode;

declare global {
  interface Window {
    daum?: { Postcode?: PostcodeConstructor };
  }
}

// no query string: the script reads its own address and refuses parameters it does not know
const POSTCODE_SRC = 'https://t1.kakaocdn.net/mapjsapi/bundle/postcode/prod/postcode.v2.js';
let postcodePromise: Promise<PostcodeConstructor> | null = null;

export function loadPostcode(): Promise<PostcodeConstructor> {
  const ready = window.daum?.Postcode;
  if (ready) return Promise.resolve(ready);
  postcodePromise ??= new Promise<PostcodeConstructor>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = POSTCODE_SRC;
    script.async = true;
    const timer = window.setTimeout(() => done(new Error('timeout')), 15000);
    function done(error?: Error) {
      window.clearTimeout(timer);
      script.onload = script.onerror = null;
      const Postcode = window.daum?.Postcode;
      if (!error && Postcode) return resolve(Postcode);
      script.remove();
      reject(error ?? new Error('no postcode'));
    }
    script.onload = () => done();
    script.onerror = () => done(new Error('blocked'));
    document.head.append(script);
  }).catch((error: unknown) => {
    postcodePromise = null; // try again on the next click
    throw error;
  });
  return postcodePromise;
}

/** the address the buyer picked, with the building's name for a road address, as Kakao's own sample does */
export function pickedAddress(data: PostcodeData): string {
  if (data.userSelectedType === 'J') return data.jibunAddress || data.roadAddress;
  const extra: string[] = [];
  if (data.bname && /[동로가]$/.test(data.bname)) extra.push(data.bname);
  if (data.buildingName && data.apartment === 'Y') extra.push(data.buildingName);
  const road = data.roadAddress || data.jibunAddress;
  return extra.length ? `${road} (${extra.join(', ')})` : road;
}
