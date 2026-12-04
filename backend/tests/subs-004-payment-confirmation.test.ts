// TC-SUBS-004 — Receive Payment Confirmation After Successful Purchase
//
// Runs the real BarBuddy payment code from "choose a plan" to "receipt in the
// inbox" without a card, a real inbox or real money:
//   - PayMongo is replaced by a small local stand-in (PAYMONGO_API_URL) that
//     creates checkout sessions and reports them paid, like PayMongo test mode
//   - the "paid" notice arrives the way PayMongo sends it: a signed
//     checkout_session.payment.paid webhook to POST /api/payments/webhook
//   - email goes to a local SMTP catcher instead of SES, which plays the
//     registered inbox
//
// It uses the Supabase project in backend/.env: a throwaway reviewee
// (subs004+<random>@barbuddy.test, never deliverable) is created first and
// deleted with its payments, logs and daily sets at the end.
//
// Run: npm --prefix backend test

import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { createHmac, randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

// ---------- Local SMTP catcher (the "registered inbox") ----------

type Mail = { from: string; to: string[]; raw: string };
const inbox: Mail[] = [];

function startSmtp() {
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let authStep: 'none' | 'user' | 'pass' = 'none';
    let mail: Mail = { from: '', to: [], raw: '' };
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply('220 barbuddy-test ESMTP');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('latin1');
      while (true) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end === -1) return;
          mail.raw = Buffer.from(buffer.slice(0, end).replace(/^\.\./gm, '.'), 'latin1').toString('utf8');
          inbox.push(mail);
          mail = { from: '', to: [], raw: '' };
          buffer = buffer.slice(end + 5);
          inData = false;
          reply('250 2.0.0 queued');
          continue;
        }
        const eol = buffer.indexOf('\r\n');
        if (eol === -1) return;
        const line = buffer.slice(0, eol);
        buffer = buffer.slice(eol + 2);
        const cmd = line.toUpperCase();
        if (authStep === 'user') { authStep = 'pass'; reply('334 UGFzc3dvcmQ6'); }
        else if (authStep === 'pass') { authStep = 'none'; reply('235 2.7.0 accepted'); }
        else if (cmd.startsWith('EHLO')) socket.write('250-barbuddy-test\r\n250-AUTH PLAIN LOGIN\r\n250-8BITMIME\r\n250 SMTPUTF8\r\n');
        else if (cmd.startsWith('HELO')) reply('250 barbuddy-test');
        else if (cmd.startsWith('AUTH LOGIN')) { authStep = 'user'; reply('334 VXNlcm5hbWU6'); }
        else if (cmd.startsWith('AUTH')) reply('235 2.7.0 accepted');
        else if (cmd.startsWith('MAIL FROM')) { mail.from = /<([^>]*)>/.exec(line)?.[1] ?? ''; reply('250 ok'); }
        else if (cmd.startsWith('RCPT TO')) { mail.to.push((/<([^>]*)>/.exec(line)?.[1] ?? '').toLowerCase()); reply('250 ok'); }
        else if (cmd === 'DATA') { inData = true; reply('354 end with <CRLF>.<CRLF>'); }
        else if (cmd === 'RSET') { mail = { from: '', to: [], raw: '' }; reply('250 ok'); }
        else if (cmd === 'QUIT') { reply('221 bye'); socket.end(); }
        else reply('250 ok');
      }
    });
    socket.on('error', () => {});
  });
  return new Promise<net.Server>((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// Readable body: undo quoted-printable and base64 parts
function decodeMail(raw: string) {
  const qp = raw
    .replace(/=\r?\n/g, '')
    .replace(/(?:=[0-9A-F]{2})+/g, (m) => Buffer.from(m.split('=').slice(1).map((h) => parseInt(h, 16))).toString('utf8'));
  const b64 = [...raw.matchAll(/Content-Transfer-Encoding: base64\r?\n(?:[^\r\n]+\r?\n)*\r?\n([A-Za-z0-9+/=\r\n]+)/gi)]
    .map((m) => Buffer.from(m[1].replace(/\s/g, ''), 'base64').toString('utf8'))
    .join('\n');
  return `${qp}\n${b64}`;
}

const headerOf = (raw: string, name: string) => new RegExp(`^${name}: (.*)$`, 'mi').exec(raw)?.[1]?.trim() ?? '';

// ---------- Local PayMongo stand-in ----------

type Session = { id: string; attributes: any };
const sessions = new Map<string, Session>();
const paymongoCalls: { method: string; path: string; auth: string; body: any }[] = [];

function startPaymongo() {
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const json = body ? JSON.parse(body) : null;
    paymongoCalls.push({ method: req.method!, path: req.url!, auth: req.headers.authorization || '', body: json });
    const send = (status: number, data: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(status < 300 ? { data } : { errors: [{ detail: String(data) }] }));
    };
    const url = req.url!.replace(/^\/v1/, '');
    if (req.method === 'POST' && url === '/checkout_sessions') {
      const id = `cs_test_${randomBytes(8).toString('hex')}`;
      const session = {
        id,
        attributes: { ...json.data.attributes, status: 'active', checkout_url: `https://checkout.paymongo.test/${id}`, payments: [], payment_method_used: null },
      };
      sessions.set(id, session);
      return send(200, session);
    }
    const match = /^\/checkout_sessions\/([^/]+)(\/expire)?$/.exec(url);
    const session = match && sessions.get(match[1]);
    if (!session) return send(404, 'No such checkout session.');
    if (req.method === 'POST' && match![2]) {
      session.attributes.status = 'expired';
      return send(200, session);
    }
    return send(200, session);
  });
  return new Promise<http.Server>((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

// What PayMongo does when the reviewee completes checkout (GCash here)
function markPaid(session: Session, payer: { name: string; email: string }) {
  const amount = session.attributes.line_items[0].amount;
  session.attributes.payment_method_used = 'gcash';
  session.attributes.payments = [
    {
      id: `pay_test_${randomBytes(8).toString('hex')}`,
      attributes: { amount, status: 'paid', paid_at: Math.floor(Date.now() / 1000), billing: payer, source: { type: 'gcash' } },
    },
  ];
  return session;
}

const WEBHOOK_SECRET = `whsk_test_${randomBytes(12).toString('hex')}`;

function signedWebhook(session: Session) {
  const raw = JSON.stringify({
    data: {
      id: `evt_${randomBytes(8).toString('hex')}`,
      type: 'event',
      attributes: { type: 'checkout_session.payment.paid', livemode: false, data: session },
    },
  });
  const t = Math.floor(Date.now() / 1000);
  const sig = createHmac('sha256', WEBHOOK_SECRET).update(`${t}.${raw}`).digest('hex');
  return { raw, header: `t=${t},te=${sig},li=` };
}

// ---------- Test setup ----------

let smtp: net.Server;
let paymongo: http.Server;
let app: typeof import('../src/app').app;
let supabaseAdmin: typeof import('../src/lib/supabase').supabaseAdmin;
let createPaymentLink: typeof import('../src/lib/payments').createPaymentLink;
let loadSubscription: typeof import('../src/lib/packages').loadSubscription;

const email = `subs004+${randomBytes(4).toString('hex')}@barbuddy.test`;
let userId = '';

before(async () => {
  smtp = await startSmtp();
  paymongo = await startPaymongo();

  // Point the real code at the stand-ins before it is loaded. Nothing in this
  // test can reach SES, PayMongo or a real inbox.
  process.env.SMTP_HOST = '127.0.0.1';
  process.env.SMTP_PORT = String((smtp.address() as AddressInfo).port);
  process.env.SMTP_USER = 'test@barbuddy.test';
  process.env.SMTP_PASS = 'not-a-real-password';
  process.env.MAIL_FROM = 'BarBuddy <noreply@barbuddy.test>';
  process.env.PAYMONGO_API_URL = `http://127.0.0.1:${(paymongo.address() as AddressInfo).port}/v1`;
  process.env.PAYMONGO_SECRET_KEY = 'sk_test_stand_in_for_tc_subs_004';
  process.env.PAYMONGO_WEBHOOK_SECRET = WEBHOOK_SECRET;

  ({ app } = await import('../src/app'));
  ({ supabaseAdmin } = await import('../src/lib/supabase'));
  ({ createPaymentLink } = await import('../src/lib/payments'));
  ({ loadSubscription } = await import('../src/lib/packages'));
  const { REVIEWEE_PERMISSION_ID } = await import('../src/lib/competency');

  // Pre-condition: a registered reviewee with no active subscription
  const { data, error } = await supabaseAdmin
    .from('bb_users_tbl')
    .insert({
      permission_id: REVIEWEE_PERMISSION_ID,
      user_fname: 'Subs',
      user_lname: 'Tester',
      user_email: email,
      user_status: 'ACTIVE',
      user_progress: 0,
      user_attempts: 0,
      is_archived: false,
      updated_at: new Date().toISOString(),
    })
    .select('user_id')
    .single();
  if (error) throw new Error(`Could not create the test reviewee: ${error.message}`);
  userId = data.user_id;
});

after(async () => {
  if (userId) {
    await supabaseAdmin.from('bb_payments_tbl').delete().eq('user_id', userId);
    await supabaseAdmin.from('bb_logs_tbl').delete().eq('user_id', userId);
    const { error } = await supabaseAdmin.from('bb_users_tbl').delete().eq('user_id', userId);
    if (error) console.error(`Cleanup: could not delete test reviewee ${email}: ${error.message}`);
  }
  smtp?.close();
  paymongo?.close();
});

// ---------- TC-SUBS-004 ----------

test('TC-SUBS-004: a reviewee receives a payment confirmation email after a successful purchase', async (t) => {
  let plan: { subscription_id: string; subscription_price: number; subscription_duration: number; subscription_package: number };
  let payment: Awaited<ReturnType<typeof createPaymentLink>>;
  let session: Session;
  let receipt: Mail;

  await t.test('Pre-condition: the reviewee has no active subscription', async () => {
    const sub = await loadSubscription(userId);
    assert.ok(!sub?.active, 'the new reviewee should not have an active package');
  });

  await t.test('Steps 2–3: open the Subscription page and select an available plan', async () => {
    const res = await app.request('/api/reviewee/packages'); // the page's API needs a signed-in reviewee
    assert.equal(res.status, 401, 'packages must not be readable without signing in');

    const { data, error } = await supabaseAdmin
      .from('bb_subscriptions_tbl')
      .select('subscription_id, subscription_price, subscription_duration, subscription_package')
      .eq('is_archived', false)
      .not('subscription_package', 'is', null)
      .gt('subscription_price', 0)
      .order('subscription_price')
      .limit(1);
    assert.ifError(error);
    assert.ok(data?.length, 'there must be at least one priced, active package plan');
    plan = data[0] as any;
  });

  await t.test('Step 4: start the payment (BarBuddy creates a PayMongo checkout)', async () => {
    payment = await createPaymentLink(userId, plan.subscription_id);
    assert.equal(payment.payment_status, 'pending');
    assert.match(payment.payment_reference, /^BB-\d{8}-[0-9A-F]{6}$/);
    assert.equal(Number(payment.payment_amount), Number(plan.subscription_price));

    const call = paymongoCalls.find((c) => c.method === 'POST' && c.path.endsWith('/checkout_sessions'));
    assert.ok(call, 'BarBuddy should create a PayMongo checkout session');
    assert.match(call.auth, /^Basic /, 'the PayMongo call is authenticated with the secret key');
    const attrs = call.body.data.attributes;
    assert.equal(attrs.line_items[0].amount, Math.round(Number(plan.subscription_price) * 100), 'amount is sent in centavos');
    assert.equal(attrs.reference_number, payment.payment_reference);
    assert.equal(attrs.send_email_receipt, true, "PayMongo's own e-receipt is requested too");

    session = sessions.get(payment.paymongo_checkout_id!)!;
    assert.ok(session, 'the payment row is linked to its checkout session');
  });

  await t.test('Step 5: confirm the payment (PayMongo reports it paid through the signed webhook)', async () => {
    const forged = await app.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paymongo-Signature': 't=1,te=bad,li=' },
      body: JSON.stringify({ data: { attributes: { type: 'checkout_session.payment.paid', livemode: false, data: session } } }),
    });
    assert.equal(forged.status, 401, 'an unsigned webhook must be rejected');

    markPaid(session, { name: 'Subs Tester', email });
    const { raw, header } = signedWebhook(session);
    const res = await app.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paymongo-Signature': header },
      body: raw,
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { received: true });

    const { data: row } = await supabaseAdmin
      .from('bb_payments_tbl')
      .select('payment_status, payment_method, paid_at, paymongo_payment_id')
      .eq('payment_id', payment.payment_id)
      .single();
    assert.equal(row!.payment_status, 'paid');
    assert.equal(row!.payment_method, 'GCash');
    assert.ok(row!.paid_at);

    const sub = await loadSubscription(userId);
    assert.ok(sub?.active, 'the package is active after payment');
  });

  await t.test('Steps 6–7: the registered inbox has the payment confirmation with the transaction details', async () => {
    const receipts = inbox.filter((m) => m.to.includes(email) && headerOf(m.raw, 'Subject').startsWith('BarBuddy payment receipt'));
    assert.equal(receipts.length, 1, 'exactly one payment receipt is emailed to the registered address');
    receipt = receipts[0];

    const subject = headerOf(receipt.raw, 'Subject');
    assert.equal(subject, `BarBuddy payment receipt ${payment.payment_reference}`);

    const body = decodeMail(receipt.raw);
    const amount = Number(plan.subscription_price).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const paymentId = session.attributes.payments[0].id;
    for (const expected of [
      'Hello, Subs',
      `Amount Paid: PHP ${amount}`,
      `Receipt No.: ${payment.payment_reference}`,
      `(${plan.subscription_duration} days)`,
      'Active Until:',
      'Date Paid:',
      'Payment Method: GCash',
      'Paid By: Subs Tester',
      `Transaction ID: ${paymentId}`,
      '/subscription',
    ]) {
      assert.ok(body.includes(expected), `receipt should contain "${expected}"`);
    }
  });

  await t.test('Post-condition: a repeated webhook does not send a second receipt', async () => {
    const { raw, header } = signedWebhook(session);
    const res = await app.request('/api/payments/webhook', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Paymongo-Signature': header },
      body: raw,
    });
    assert.equal(res.status, 200);
    const receipts = inbox.filter((m) => m.to.includes(email) && headerOf(m.raw, 'Subject').startsWith('BarBuddy payment receipt'));
    assert.equal(receipts.length, 1, 'PayMongo retries must not email the reviewee twice');
  });
});
