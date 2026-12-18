// Formatting shared by the shop's pages (server and client).

const WON = new Intl.NumberFormat('ko-KR');

/** 1000 → "1,000원" */
export function won(amount: number): string {
  return `${WON.format(amount)}원`;
}

const SEOUL = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23'
});

/** An ISO 8601 time, as Seoul reads it; the input itself if it does not parse. */
export function seoulTime(iso: string): string {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : SEOUL.format(time);
}

/** Digits of a Korean phone number, grouped: 01012345678 → "010-1234-5678", 0212345678 → "02-1234-5678". */
export function phone(digits: string): string {
  const d = digits.replace(/\D/g, '');
  const head = d.startsWith('02') ? 2 : d.length >= 9 ? 3 : 0;
  if (!head || d.length < head + 7 || d.length > head + 8) return digits;
  const rest = d.slice(head);
  const middle = rest.length - 4;
  return `${d.slice(0, head)}-${rest.slice(0, middle)}-${rest.slice(middle)}`;
}

/** The first value of a query parameter, cut to `max` characters, or '' if there is none. */
export function param(value: string | string[] | undefined, max = 200): string {
  const first = Array.isArray(value) ? value[0] : value;
  if (typeof first !== 'string') return '';
  const chars = Array.from(first.trim());
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

// Toss's bank codes for virtual accounts (two digits); an unknown code is shown as it is.
const BANKS: Record<string, string> = {
  '02': 'KDB산업은행',
  '03': 'IBK기업은행',
  '06': 'KB국민은행',
  '07': 'Sh수협은행',
  '11': 'NH농협은행',
  '12': '지역농축협',
  '20': '우리은행',
  '23': 'SC제일은행',
  '27': '씨티은행',
  '31': 'iM뱅크(대구)',
  '32': '부산은행',
  '34': '광주은행',
  '35': '제주은행',
  '37': '전북은행',
  '39': '경남은행',
  '45': '새마을금고',
  '48': '신협',
  '50': '저축은행',
  '54': 'HSBC은행',
  '64': '산림조합',
  '71': '우체국',
  '81': '하나은행',
  '88': '신한은행',
  '89': '케이뱅크',
  '90': '카카오뱅크',
  '92': '토스뱅크'
};

export function bankName(code: string): string {
  const name = BANKS[code];
  return name ? `${name} (${code})` : code;
}
