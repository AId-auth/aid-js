import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Aid, verifyWebhook } from '../src/index.ts';

const secret = 'whsec_test';
const now = 1764950000;
const body = JSON.stringify({
  id: 'evt_1', type: 'charge.captured', created_at: '2026-12-05T20:00:00Z',
  data: { charge: {
    id: 'ch_1', merchant_id: 'mer_1', grant_id: 'gr_1', order_id: 'ord_1', mode: 'aid', status: 'captured',
    amount: 34990, refunded_amount: 0, currency: 'CLP', provider: 'transbank_oneclick', provider_ref: 'bo_1',
    cart: [], failure_code: null, reserved_until: null, created_at: '2026-12-05T20:00:00Z',
  } },
});
const sign = (t: number, b = body, s = secret) => `t=${t},v1=${createHmac('sha256', s).update(`${t}.${b}`).digest('hex')}`;

test('acepta una firma válida y devuelve el evento en camelCase', () => {
  const event = verifyWebhook(body, sign(now), secret, { now });
  assert.equal(event.type, 'charge.captured');
  assert.equal(event.data.charge.orderId, 'ord_1');
  assert.equal(event.createdAt, '2026-12-05T20:00:00Z');
});

test('también está como aid.webhooks.verify y acepta Buffer', () => {
  const aid = new Aid({ secretKey: 'sk', baseUrl: 'https://mock.aid' });
  const event = aid.webhooks.verify(Buffer.from(body), sign(now), secret, { now });
  assert.equal(event.id, 'evt_1');
});

test('rechaza firma de otro secreto, body alterado, header ausente o mal formado', () => {
  const bad: [string | undefined, string][] = [
    [sign(now, body, 'otro'), body],
    [sign(now), body.replace('34990', '1')],
    [undefined, body],
    ['v1=abc', body],
    [`t=${now},v1=zz`, body],
  ];
  for (const [header, b] of bad) {
    assert.throws(() => verifyWebhook(b, header, secret, { now }), { name: 'AidError', code: 'unauthorized' });
  }
});

test('rechaza si t tiene más de 5 minutos', () => {
  assert.doesNotThrow(() => verifyWebhook(body, sign(now - 300), secret, { now }));
  assert.throws(() => verifyWebhook(body, sign(now - 301), secret, { now }), { code: 'unauthorized' });
});
