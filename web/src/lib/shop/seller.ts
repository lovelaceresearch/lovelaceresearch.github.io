// The seller's details that Korean law (전자상거래법) and the card companies' review want shown on a shop.
// An empty value is not shown. Fill these in before applying for live payments.

export const SELLER = {
  /** 상호 */
  company: 'Lovelace Research',
  /** 대표자 */
  representative: '',
  /** 사업자등록번호 */
  businessNumber: '',
  /** 통신판매업 신고번호 */
  mailOrderNumber: '',
  /** 사업장 주소 */
  address: '',
  /** 고객 문의 전화 */
  phone: '',
  /** 고객 문의 이메일 */
  email: ''
};

// 교환·환불 안내: shown under the products. SAMPLE wording; set the real policy before live payments.
export const REFUND_POLICY = '교환·환불 정책은 준비 중입니다.';
