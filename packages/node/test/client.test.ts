import test from 'node:test';
import assert from 'node:assert/strict';
import { Aid, AidError } from '../src/index.ts';
import { retryAfterSeconds } from '../src/client.ts';

const wireCharge = (over: Record<string, unknown> = {}) => ({
  id: 'ch_1', merchant_id: 'mer_1', grant_id: 'gr_1', order_id: 'ord_1',
  mode: 'aid', status: 'captured', amount: 34990, refunded_amount: 0, currency: 'CLP',
  provider: 'transbank_oneclick', provider_ref: 'bo_1',
  cart: [{ name: 'Paso Hueso 42', quantity: 1, unit_amount: 34990 }],
  failure_code: null, reserved_until: null, created_at: '2026-12-05T20:00:00Z',
  ...over,
});

type Call = { url: string; init: RequestInit };

function fakeFetch(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    const call = { url, init };
    calls.push(call);
    return respond(call);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const params = {
  token: 'eyJ.token',
  amount: 34990,
  orderId: 'ord_1',
  description: 'Paso Hueso talla 42',
  cart: [{ name: 'Paso Hueso 42', quantity: 1, unitAmount: 34990 }],
};

test('charges.create manda POST /charges en snake_case con auth e Idempotency-Key', async () => {
  const f = fakeFetch(() => json(wireCharge()));
  const aid = new Aid({ secretKey: 'sk_test', baseUrl: 'https://mock.aid/', fetch: f.fn });
  const charge = await aid.charges.create(params);

  const { url, init } = f.calls[0];
  assert.equal(url, 'https://mock.aid/charges');
  assert.equal(init.method, 'POST');
  const h = init.headers as Record<string, string>;
  assert.equal(h.Authorization, 'Bearer sk_test');
  assert.equal(h['Idempotency-Key'], 'ord_1');
  assert.deepEqual(JSON.parse(init.body as string), {
    token: 'eyJ.token', amount: 34990, currency: 'CLP', order_id: 'ord_1',
    description: 'Paso Hueso talla 42', cart: [{ name: 'Paso Hueso 42', quantity: 1, unit_amount: 34990 }],
  });

  assert.equal(charge.status, 'captured');
  assert.equal(charge.orderId, 'ord_1');
  assert.equal(charge.providerRef, 'bo_1');
  assert.deepEqual(charge.cart, [{ name: 'Paso Hueso 42', quantity: 1, unitAmount: 34990 }]);
});

test('verify manda POST /verify y devuelve el charge reservado', async () => {
  const f = fakeFetch(() => json(wireCharge({ mode: 'merchant', status: 'reserved', reserved_until: '2026-12-05T20:15:00Z' })));
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
  const charge = await aid.verify(params);
  assert.equal(f.calls[0].url, 'https://mock.aid/verify');
  assert.equal((f.calls[0].init.headers as Record<string, string>)['Idempotency-Key'], 'ord_1');
  assert.equal(charge.status, 'reserved');
  assert.equal(charge.reservedUntil, '2026-12-05T20:15:00Z');
});

test('reportResult, refund y retrieve usan las rutas del contrato', async () => {
  const f = fakeFetch(() => json(wireCharge()));
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
  await aid.charges.reportResult('ch_1', { status: 'captured', providerRef: 'x1' });
  await aid.charges.refund('ch_1', { amount: 1000 });
  await aid.charges.refund('ch_1');
  await aid.charges.retrieve('ch_1');

  assert.deepEqual(f.calls.map((c) => [c.init.method, c.url, c.init.body ?? null]), [
    ['POST', 'https://mock.aid/charges/ch_1/result', '{"status":"captured","provider_ref":"x1"}'],
    ['POST', 'https://mock.aid/charges/ch_1/refund', '{"amount":1000}'],
    ['POST', 'https://mock.aid/charges/ch_1/refund', '{}'],
    ['GET', 'https://mock.aid/charges/ch_1', null],
  ]);
});

test('refund manda idempotencyKey como Idempotency-Key (no en el body) y la valida', async () => {
  const f = fakeFetch(() => json(wireCharge({ status: 'partially_refunded', refunded_amount: 1000 })));
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
  const c = await aid.charges.refund('ch_1', { amount: 1000, idempotencyKey: 'refund:ord_1:1' });
  assert.equal(c.refundedAmount, 1000);
  const headers = f.calls[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], 'refund:ord_1:1');
  assert.equal(f.calls[0].init.body, '{"amount":1000}');

  await aid.charges.refund('ch_1');
  assert.equal((f.calls[1].init.headers as Record<string, string>)['Idempotency-Key'], undefined, 'sin clave no se manda');

  for (const idempotencyKey of ['', 'x'.repeat(256)]) {
    await assert.rejects(aid.charges.refund('ch_1', { idempotencyKey }), { code: 'validation_error' });
  }
  assert.equal(f.calls.length, 2, 'una clave inválida no llama a Aid');
});

test('timeouts: create y refund esperan 55 s por defecto (Aid espera al banco); el resto 3 s; timeoutMs vale para todo', async () => {
  const seen: { path: string; ms: number }[] = [];
  const realTimeout = AbortSignal.timeout;
  AbortSignal.timeout = (ms: number) => ((seen.push({ path: '', ms }), realTimeout.call(AbortSignal, ms)));
  try {
    const f = fakeFetch((call) => ((seen[seen.length - 1].path = new URL(call.url).pathname), json(wireCharge())));
    const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
    await aid.charges.create(params);
    await aid.charges.refund('ch_1');
    await aid.verify(params);
    await aid.charges.retrieve('ch_1');
    assert.deepEqual(seen.map((s) => [s.path, s.ms]), [
      ['/charges', 55_000], ['/charges/ch_1/refund', 55_000], ['/verify', 3000], ['/charges/ch_1', 3000],
    ]);

    seen.length = 0;
    const custom = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn, timeoutMs: 10_000 });
    await custom.charges.create(params);
    await custom.verify(params);
    assert.deepEqual(seen.map((s) => s.ms), [10_000, 10_000]);
  } finally {
    AbortSignal.timeout = realTimeout;
  }
});

test('error de Aid se lanza como AidError con code, status y provider_code', async () => {
  const f = fakeFetch(() => json({ error: { code: 'grant_exceeded', message: 'El cargo supera el saldo del permiso' } }, 402));
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
  await assert.rejects(aid.charges.create(params), (e: unknown) => {
    assert.ok(e instanceof AidError);
    assert.equal(e.code, 'grant_exceeded');
    assert.equal(e.status, 402);
    return true;
  });

  const g = fakeFetch(() => json({ error: { code: 'payment_failed', message: 'Rechazado', provider_code: -97 } }, 402));
  const aid2 = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: g.fn });
  await assert.rejects(aid2.charges.create(params), { code: 'payment_failed', providerCode: '-97' });
});

test('fail-closed: si Aid no responde en 3 s se rechaza con provider_unavailable', async () => {
  const f = fakeFetch(
    ({ init }) =>
      new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
      }),
  );
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn, timeoutMs: 50 });
  await assert.rejects(aid.charges.create(params), { code: 'provider_unavailable', status: 503 });
});

test('fail-closed: error de red, 500 sin JSON o respuesta que no es Charge', async () => {
  const cases = [
    () => Promise.reject(new TypeError('fetch failed')),
    () => new Response('Internal error', { status: 500 }),
    () => json({ ok: true }),
    () => new Response('<html>', { status: 200 }),
  ];
  for (const respond of cases) {
    const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: fakeFetch(respond).fn });
    await assert.rejects(aid.charges.create(params), { code: 'provider_unavailable' });
  }
});

test('429 de Aid: rate_limited con los segundos de espera (Retry-After o RateLimit)', async () => {
  const tooMany = (headers: Record<string, string>) =>
    new Response(JSON.stringify({ error: { code: 'rate_limited', message: 'Demasiadas solicitudes, intenta más tarde' } }), {
      status: 429, headers: { 'content-type': 'application/json', ...headers },
    });
  for (const [headers, seconds] of [
    [{ 'retry-after': '30' }, 30],
    [{ ratelimit: '"300-in-1min"; r=0; t=42' }, 42],
    [{}, null],
  ] as const) {
    const aid = new Aid({ secretKey: 'sk_test', baseUrl: 'https://mock.aid', fetch: fakeFetch(() => tooMany(headers)).fn });
    await assert.rejects(aid.charges.create(params), (e: unknown) => {
      assert.ok(e instanceof AidError);
      assert.equal(e.code, 'rate_limited');
      assert.equal(e.status, 429);
      assert.equal(e.retryAfterSeconds, seconds);
      return true;
    });
  }
});

test('Retry-After también puede ser una fecha HTTP', () => {
  const now = Date.parse('2026-12-06T07:00:00Z');
  const h = new Headers({ 'retry-after': 'Sun, 06 Dec 2026 07:00:10 GMT' });
  assert.equal(retryAfterSeconds(h, now), 10);
  assert.equal(retryAfterSeconds(new Headers({ 'retry-after': 'mañana' }), now), null);
});

test('413 de Aid: payload_too_large', async () => {
  const f = fakeFetch(() => json({ error: { code: 'payload_too_large', message: 'Body demasiado grande' } }, 413));
  const aid = new Aid({ secretKey: 'sk_test', baseUrl: 'https://mock.aid', fetch: f.fn });
  await assert.rejects(aid.charges.create(params), { code: 'payload_too_large', status: 413, retryAfterSeconds: null });
});

test('429 o 413 sin un error de Aid en el body (un proxy) igual se mapean, no como provider_unavailable', async () => {
  const plain = (status: number, headers: Record<string, string> = {}) =>
    new Aid({ secretKey: 'sk_test', baseUrl: 'https://mock.aid', fetch: fakeFetch(() => new Response('Too Many Requests', { status, headers })).fn });
  await assert.rejects(plain(429, { 'retry-after': '5' }).verify(params), { code: 'rate_limited', status: 429, retryAfterSeconds: 5 });
  await assert.rejects(plain(413).verify(params), { code: 'payload_too_large', status: 413 });
  await assert.rejects(plain(502).verify(params), { code: 'provider_unavailable', status: 502 });
});

test('valida antes de llamar: monto entero positivo, CLP, token y orderId', async () => {
  const f = fakeFetch(() => json(wireCharge()));
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid', fetch: f.fn });
  for (const bad of [
    { ...params, amount: 100.5 },
    { ...params, amount: 0 },
    { ...params, token: '' },
    { ...params, orderId: '' },
    { ...params, currency: 'USD' as 'CLP' },
  ]) {
    await assert.rejects(aid.charges.create(bad), { code: 'validation_error' });
  }
  assert.equal(f.calls.length, 0);
});

test('lee AID_SECRET_KEY y AID_API_URL del entorno', () => {
  process.env.AID_SECRET_KEY = 'sk_env';
  process.env.AID_API_URL = 'https://env.aid';
  try {
    assert.doesNotThrow(() => new Aid());
  } finally {
    delete process.env.AID_SECRET_KEY;
    delete process.env.AID_API_URL;
  }
  assert.throws(() => new Aid(), /secretKey/);
});
