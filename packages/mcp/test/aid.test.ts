import test from 'node:test';
import assert from 'node:assert/strict';
import { AidApiError, getPermissionStatus, payAtStore, requestPermission } from '../src/aid.ts';

// Reemplaza fetch por respuestas fijas (de Aid o de la tienda) y guarda lo que el MCP mandó.
function fakeApi(responses: Record<string, [number, unknown] | 'network_error'>) {
  const calls: { method: string; path: string; body: unknown; headers: Record<string, string> }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    calls.push({ method: init.method!, path, body: init.body ? JSON.parse(init.body as string) : undefined, headers: (init.headers ?? {}) as Record<string, string> });
    const response = responses[`${init.method} ${path}`] ?? [404, { error: { code: 'not_found', message: 'No existe' } }];
    if (response === 'network_error') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(response[1]), { status: response[0] });
  }) as typeof fetch;
  return calls;
}

// IP pública escrita tal cual, para que la revisión de direcciones internas no salga a buscar el DNS.
const store_url = 'https://1.1.1.1';
const items = [{ product_id: 'ruta', quantity: 1 }];

test('pay_at_store: pide el token a Aid, se lo manda solo a la tienda y nunca lo devuelve', async () => {
  const calls = fakeApi({
    'POST /agent/grants/gr_1/tokens': [200, { token: 'tok_secreto' }],
    'POST /api/aid/checkout': [200, { ok: true, order_id: 'ord_1', amount: 39990 }],
  });
  const out = await payAtStore({ grant_id: 'gr_1', store_url, items });
  assert.deepEqual(calls[0].body, { merchant_domain: '1.1.1.1' });
  assert.equal(calls[1].headers.authorization, 'Bearer tok_secreto');
  assert.deepEqual(calls[1].body, { items });
  assert.equal(out.ok, true);
  assert.ok(!JSON.stringify(out).includes('tok_secreto'));
});

test('pay_at_store: los rechazos de Aid y de la tienda vuelven como motivo, sin lanzar', async () => {
  const calls = fakeApi({ 'POST /agent/grants/gr_1/tokens': [403, { error: { code: 'grant_revoked', message: 'El permiso fue revocado' } }] });
  assert.deepEqual(await payAtStore({ grant_id: 'gr_1', store_url, items }), { ok: false, error_code: 'grant_revoked', message: 'El permiso fue revocado' });
  assert.equal(calls.length, 1, 'sin token no se llama a la tienda');

  fakeApi({
    'POST /agent/grants/gr_1/tokens': [200, { token: 't' }],
    'POST /api/aid/checkout': [402, { ok: false, error: { code: 'grant_exceeded', message: 'El cargo supera el saldo del permiso' } }],
  });
  assert.deepEqual(await payAtStore({ grant_id: 'gr_1', store_url, items }), { ok: false, error_code: 'grant_exceeded', message: 'El cargo supera el saldo del permiso' });
});

test('pay_at_store: si la tienda no responde, avisa que no se sabe si cobró', async () => {
  fakeApi({ 'POST /agent/grants/gr_1/tokens': [200, { token: 't' }], 'POST /api/aid/checkout': 'network_error' });
  const out = await payAtStore({ grant_id: 'gr_1', store_url, items });
  assert.equal(out.ok, false);
  assert.equal(!out.ok && out.error_code, 'unknown');
});

test('request_permission: pasa los minutos a segundos y la tienda a su dominio', async () => {
  const calls = fakeApi({ 'POST /agent/grant-requests': [201, { id: 'greq_1', status: 'pending' }] });
  const out = await requestPermission({ description: 'Zapatillas', max_amount: 40000, duration_minutes: 15, store_url: 'https://www.nike.cl/zapatillas' });
  assert.deepEqual(calls[0].body, { description: 'Zapatillas', max_amount: 40000, duration_seconds: 900, merchant_domain: 'www.nike.cl' });
  assert.equal(out.request_id, 'greq_1');
});

test('get_permission_status: el saldo sale del grant, que la persona pudo bajar al aprobar', async () => {
  fakeApi({ 'GET /agent/grant-requests/greq_1': [200, { id: 'greq_1', status: 'pending', grant_id: null }] });
  assert.deepEqual(await getPermissionStatus('greq_1'), { status: 'pending' });

  fakeApi({
    'GET /agent/grant-requests/greq_1': [200, { id: 'greq_1', status: 'approved', grant_id: 'gr_1' }],
    'GET /agent/grants/gr_1': [200, { id: 'gr_1', remaining: 30000 }],
  });
  assert.deepEqual(await getPermissionStatus('greq_1'), { status: 'approved', grant_id: 'gr_1', remaining: 30000 });
});

test('los errores de Aid llegan con su código', async () => {
  fakeApi({});
  await assert.rejects(getPermissionStatus('greq_x'), (err: AidApiError) => err.code === 'not_found');
});
