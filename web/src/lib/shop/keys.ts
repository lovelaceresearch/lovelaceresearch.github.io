import 'server-only';

// The Toss Payments keys come from the environment only (Vercel's project settings, or web/.env.local on a developer's
// machine, which git ignores). This repository is public: no key, test or live, belongs in a committed file.
//
//   NEXT_PUBLIC_TOSS_CLIENT_KEY  the client key (test_gck_… / live_gck_…): public by design, it is sent to browsers
//   TOSS_SECRET_KEY              the secret key (test_gsk_… / live_gsk_…): server only

export class NotConfigured extends Error {}

export function secretKey(): string {
  const secret = process.env.TOSS_SECRET_KEY;
  const client = process.env.NEXT_PUBLIC_TOSS_CLIENT_KEY;
  if (!secret || !client) throw new NotConfigured('The Toss Payments keys are not set.');
  const live = secret.startsWith('live_');
  // a test client key with a live secret key (or the reverse) never confirms a payment: say so at once
  if (live !== client.startsWith('live_')) throw new NotConfigured('The client key and the secret key are not a pair (test and live).');
  // live keys only on the production deployment: a preview or a laptop must not be able to take real money
  if (live && process.env.VERCEL_ENV !== 'production') throw new NotConfigured('A live secret key outside production.');
  return secret;
}
