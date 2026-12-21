// npm run seed — local mode only. Creates a demo org, user and 2 projects, then sends ~200 sample
// events through the real ingest handler (the same code as POST /api/{projectId}/events):
// a fatal checkout crash, a 502 payment error, an ANR-like warning and more. Resolves the 502 and
// then regresses it with a newer event. Stop `npm run dev` first (PGlite is single-process).
//
// Sign in afterwards as demo@kirana.example (the OTP is printed in the dev server console).

import { randomUUID } from 'node:crypto';

if (process.env.DATABASE_URL) { console.error('seed refuses to run when DATABASE_URL is set (production).'); process.exit(1); }
if (process.env.NODE_ENV === 'production') { console.error('seed refuses to run with NODE_ENV=production.'); process.exit(1); }

const { getDeps } = await import('../src/lib/server/deps.ts');
const { getAuth, lastOtpFor } = await import('../src/lib/server/auth.ts');
const { appUrl } = await import('../src/lib/server/env.ts');

const EMAIL = process.env.SEED_EMAIL ?? 'demo@kirana.example';
const SLUG = 'kirana-express-demo';

const d = await getDeps();
const auth = await getAuth();
const ac = await auth.$context;

if (await ac.adapter.findOne({ model: 'organization', where: [{ field: 'slug', value: SLUG }] })) {
  console.log(`Already seeded (org "${SLUG}" exists). Delete apps/web/.data to start over.`);
  process.exit(0);
}

// Sign-up through email OTP, exactly like the UI.
process.env.NAZAR_QUIET = '1';
await auth.api.sendVerificationOTP({ body: { email: EMAIL, type: 'sign-in' } });
const res = await auth.api.signInEmailOTP({ body: { email: EMAIL, otp: lastOtpFor(EMAIL)! }, asResponse: true });
const cookie = res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const user = await ac.internalAdapter.findUserByEmail(EMAIL);
await ac.internalAdapter.updateUser(user!.user.id, { name: 'Aditi Rao' });
const org = await auth.api.createOrganization({ body: { name: 'Kirana Express', slug: SLUG }, headers: new Headers({ cookie }) });
const orgId = org!.id;
const userId = user!.user.id;
delete process.env.NAZAR_QUIET;

const customer = await d.state.createProject(orgId, { name: 'Customer app', platform: 'react-native' }, userId);
const partner = await d.state.createProject(orgId, { name: 'Partner app', platform: 'android' }, userId);

// ---- sample data ----
const now = Date.now();
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const DEVICES = [
  { os: 'android', osv: '14', model: 'Redmi Note 12' }, { os: 'android', osv: '13', model: 'SM-A146B' }, { os: 'android', osv: '14', model: 'vivo Y21' },
  { os: 'android', osv: '12', model: 'realme Narzo 50' }, { os: 'ios', osv: '17.5', model: 'iPhone 13' }, { os: 'ios', osv: '18.1', model: 'iPhone 15' }
];
const NETS = ['4g', '4g', 'wifi', '3g', '2g'];
const iso = (t: number) => new Date(t).toISOString();
const ago = (hours: number) => now - hours * 3_600_000 - Math.floor(rnd() * 600_000);

type Item = Record<string, unknown>;
function base(ts: number, level: string, platform: string, release: Record<string, string>, screen: string, android = false): Item {
  const dev = android ? pick(DEVICES.slice(0, 4)) : pick(DEVICES);
  const net = pick(NETS);
  return {
    id: randomUUID(), ts: iso(ts), level, platform, environment: 'production', release,
    device: { ...dev, net, lowData: net === '2g' || net === '3g' }, user: { id: `u_${48000 + Math.floor(rnd() * 900)}` }, screen
  };
}

function checkoutCrash(ts: number): Item {
  return {
    ...base(ts, 'fatal', 'react-native', { version: '1.4.2', build: '57', bundle: '0193', channel: 'production' }, 'Checkout'),
    type: 'error', handled: false,
    exception: {
      type: 'TypeError', value: "Cannot read property 'items' of undefined",
      frames: [
        { fn: 'onPlaceOrder', file: 'app:///index.android.bundle', line: 1, col: 483920, inApp: true },
        { fn: 'handlePress', file: 'app:///index.android.bundle', line: 1, col: 120044, inApp: true },
        { fn: 'invokeGuardedCallback', file: 'app:///index.android.bundle', line: 1, col: 9021 },
        { fn: 'dispatchEvent', file: 'app:///index.android.bundle', line: 1, col: 10412 },
        { fn: 'batchedUpdates', file: 'app:///index.android.bundle', line: 1, col: 22311 }
      ]
    },
    tags: { orderId: `ord_${Math.floor(rnd() * 1e5).toString(16)}`, restoredFromCache: 'true', city: pick(['Pune', 'Bengaluru', 'Indore', 'Jaipur', 'Lucknow']) },
    breadcrumbs: [
      { t: iso(ts - 13_000), k: 'app', m: 'App resumed from background after 3 h' },
      { t: iso(ts - 12_300), k: 'app', m: 'Cart restored from offline cache (restoredFromCache: true)' },
      { t: iso(ts - 11_000), k: 'nav', m: 'Home -> Cart' },
      { t: iso(ts - 5_600), k: 'tap', m: 'Tapped "Proceed to checkout"' },
      { t: iso(ts - 5_500), k: 'nav', m: 'Cart -> Checkout' },
      { t: iso(ts - 4_700), k: 'http', m: 'GET /api/address/default 200 · 182 ms' },
      { t: iso(ts - 4), k: 'tap', m: 'Tapped "Place order"' }
    ]
  };
}

function payment502(ts: number, version = '1.4.1'): Item {
  return {
    ...base(ts, 'error', 'react-native', { version, build: '55' }, 'Payment'),
    type: 'error', handled: true,
    exception: {
      type: 'HttpError', value: 'POST /api/orders/:id/pay -> 502 Bad Gateway (payment-gateway timeout after 10 s)',
      frames: [
        { fn: 'payOrder', file: 'app:///index.android.bundle', line: 1, col: 301877, inApp: true },
        { fn: 'request', file: 'app:///index.android.bundle', line: 1, col: 88123, inApp: true },
        { fn: 'fetch', file: 'app:///index.android.bundle', line: 1, col: 4410 }
      ]
    },
    breadcrumbs: [
      { t: iso(ts - 11_000), k: 'tap', m: 'Tapped "Pay with UPI"' },
      { t: iso(ts - 10_500), k: 'http', m: 'POST /api/orders/:id/pay pending' },
      { t: iso(ts - 400), k: 'http', m: 'POST /api/orders/:id/pay 502 · 10,021 ms' }
    ]
  };
}

function anr(ts: number): Item {
  return {
    ...base(ts, 'warning', 'android', { version: '3.2.0', build: '310' }, 'SlotPickerSheet', true),
    type: 'error', handled: true,
    exception: {
      type: 'ApplicationNotResponding', value: 'App not responding in SlotPickerSheet: main thread blocked 6.2 s',
      frames: [
        { fn: 'SlotPickerSheet.computeSlots', file: 'SlotPickerSheet.kt', line: 214, inApp: true },
        { fn: 'SlotPickerSheet.onCreateView', file: 'SlotPickerSheet.kt', line: 88, inApp: true },
        { fn: 'androidx.fragment.app.Fragment.performCreateView', file: 'Fragment.java', line: 3104 },
        { fn: 'android.os.Looper.loop', file: 'Looper.java', line: 288 }
      ]
    },
    breadcrumbs: [{ t: iso(ts - 7_000), k: 'nav', m: 'Jobs -> SlotPickerSheet' }, { t: iso(ts - 6_300), k: 'app', m: 'Main thread blocked' }]
  };
}

function uploadRetry(ts: number): Item {
  return { ...base(ts, 'warning', 'android', { version: '3.2.0', build: '310' }, 'UploadProof', true), type: 'message', message: 'Image upload retried 3 times before success (uploadProof)' };
}

function otpFail(ts: number): Item {
  // The OTP in the value is scrubbed at ingest (shared scrubbing rules).
  return {
    ...base(ts, 'error', 'react-native', { version: '1.4.2', build: '57', bundle: '0188' }, 'Login'),
    type: 'error', handled: true,
    exception: { type: 'AuthError', value: `OTP verify failed for otp ${100000 + Math.floor(rnd() * 899999)}`, frames: [{ fn: 'AuthService.verifyOtp', file: 'app:///index.android.bundle', line: 1, col: 55120, inApp: true }] }
  };
}

function slotTime(ts: number): Item {
  return {
    ...base(ts, 'error', 'android', { version: '3.2.0', build: '310' }, 'JobDetail', true),
    type: 'error', handled: false,
    exception: {
      type: 'NullPointerException', value: "Attempt to invoke virtual method 'java.lang.String Slot.getTime()' on a null object reference",
      frames: [{ fn: 'JobDetailFragment.bindSlot', file: 'JobDetailFragment.kt', line: 142, inApp: true }, { fn: 'android.os.Handler.dispatchMessage', file: 'Handler.java', line: 106 }]
    }
  };
}

const items: { projectId: string; key: string; item: Item }[] = [];
const ck = customer.key.publicKey, pk = partner.key.publicKey;
for (let i = 0; i < 70; i++) items.push({ projectId: customer.project.id, key: ck, item: checkoutCrash(ago(rnd() * 10)) }); // bundle 0193 shipped ~10 h ago
for (let i = 0; i < 35; i++) items.push({ projectId: customer.project.id, key: ck, item: payment502(ago(24 + rnd() * 120)) });
for (let i = 0; i < 25; i++) items.push({ projectId: partner.project.id, key: pk, item: anr(ago(rnd() * 72)) });
for (let i = 0; i < 25; i++) items.push({ projectId: partner.project.id, key: pk, item: uploadRetry(ago(rnd() * 160)) });
for (let i = 0; i < 25; i++) items.push({ projectId: customer.project.id, key: ck, item: otpFail(ago(rnd() * 160)) });
for (let i = 0; i < 18; i++) items.push({ projectId: partner.project.id, key: pk, item: slotTime(ago(rnd() * 40)) });

async function send(projectId: string, key: string, batch: Item[]) {
  const req = new Request(`${appUrl()}/api/${projectId}/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-key': key },
    body: JSON.stringify({ v: 1, sdk: { name: 'nazar.seed', version: '1.0.0' }, sentAt: new Date().toISOString(), items: batch })
  });
  const r = await d.local!.ingest(req);
  const body = await r.json() as { accepted?: number; dropped?: unknown[]; error?: string };
  if (r.status !== 202 || body.dropped?.length) throw new Error(`ingest ${r.status} ${JSON.stringify(body)}`);
  return body.accepted ?? 0;
}

// Oldest first, so issue first_seen/last_seen follow time; batches of 25 per project.
items.sort((a, b) => String(a.item.ts).localeCompare(String(b.item.ts)));
let sent = 0;
for (const p of [customer.project.id, partner.project.id]) {
  const mine = items.filter((x) => x.projectId === p);
  for (let i = 0; i < mine.length; i += 25) sent += await send(p, mine[0].key, mine.slice(i, i + 25).map((x) => x.item));
}

// Resolve the 502, then a newer event regresses it.
const issues = await d.state.listIssues(orgId, { limit: 50 });
const pay = issues.find((i) => i.title.startsWith('HttpError'));
if (pay) {
  const resolved = await d.state.updateIssue(orgId, pay.id, { status: 'resolved' }, userId);
  d.local!.index.set(`${pay.projectId}:${pay.fingerprint}`, 'resolved');
  await new Promise((r) => setTimeout(r, 1100));
  sent += await send(customer.project.id, ck, [payment502(Date.now())]); // same release: stage-1 fingerprints are per release
  const after = await d.state.getIssue(orgId, pay.id);
  console.log(`Resolved ${resolved?.shortId}, then it ${after?.status === 'unresolved' && after.regressedAt ? 'regressed' : 'did NOT regress'}.`);
}

// A couple of uptime monitors and an alert channel-free rule set left for the user to configure.
await d.state.createUptimeMonitor(orgId, { name: 'Orders API', url: 'https://example.com/', expectStatus: 200 }, userId);

console.log(`Seeded org "Kirana Express" (${orgId}) with projects ${customer.project.id}, ${partner.project.id}; ${sent} events accepted; ${(await d.state.listIssues(orgId, { limit: 50 })).length} issues.`);
console.log(`Sign in at ${appUrl()}/sign-in as ${EMAIL}; the code is printed in the dev server console.`);
await d.local!.db.close();
process.exit(0);
