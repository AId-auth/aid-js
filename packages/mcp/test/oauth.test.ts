import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

// Sin red: la API de Aid (JWKS y /agent/*) es un fetch falso. El MCP corre de verdad en un puerto libre de localhost.
const AID_API_URL = 'http://aid.test';
// Con path y barra final, como la API detrás del rewrite /api de la app: las claves están en http://aid.test/api/.well-known/jwks.json.
const ISSUER = `${AID_API_URL}/api/`;
const RESOURCE = 'http://localhost:3333/mcp';
Object.assign(process.env, { AID_API_URL, AID_ISSUER: ISSUER, MCP_RESOURCE_URL: RESOURCE, PORT: '0' });
delete process.env.AID_DEV_NO_AUTH;

const { privateKey, publicKey } = await generateKeyPair('ES256');
const otherKeyPair = await generateKeyPair('ES256');
const jwk = { ...(await exportJWK(publicKey)), kid: 'key_test', alg: 'ES256', use: 'sig' };

// null: Aid entrega las claves. Si no, lo que pasa al pedirlas (un 502, un corte de red).
let jwksFailure: (() => Response) | null = null;
const jwksRequests: string[] = [];
const apiCalls: { path: string; authorization: string | null }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
  const { origin, pathname } = new URL(String(url));
  if (origin !== AID_API_URL) return realFetch(url, init);
  if (pathname.endsWith('/.well-known/jwks.json')) {
    jwksRequests.push(String(url));
    return jwksFailure ? jwksFailure() : Response.json({ keys: [jwk] });
  }
  apiCalls.push({ path: pathname, authorization: new Headers(init?.headers).get('authorization') });
  // denied y no pending: con pending la tool espera a que la persona responda y haría más llamadas.
  return Response.json({ id: 'greq_1', status: 'denied', grant_id: null });
}) as typeof fetch;

const { httpServer } = await import('../src/index.ts');
const { resetJwksForTests } = await import('../src/auth.ts');
if (!httpServer.listening) await once(httpServer, 'listening');
const mcpBaseUrl = `http://localhost:${(httpServer.address() as AddressInfo).port}`;
after(() => {
  httpServer.closeAllConnections();
  httpServer.close();
});

// Un access token como los que emite la API (issueAccessToken en aid-core), con lo que cada test quiera romper.
// claims reemplaza los del payload; con undefined el claim no va.
function mint(o: { iss?: string; aud?: string; typ?: string; exp?: number | string; key?: CryptoKey | Uint8Array; alg?: string; claims?: Record<string, unknown> } = {}) {
  return new SignJWT({ agent_id: 'agt_1', client_id: 'https://claude.ai/oauth/mcp-oauth-client-metadata', scope: 'aid:agent', jti: 'at_1', ...o.claims })
    .setProtectedHeader({ alg: o.alg ?? 'ES256', typ: o.typ ?? 'at+jwt', kid: 'key_test' })
    .setIssuer(o.iss ?? ISSUER)
    .setSubject('usr_1')
    .setAudience(o.aud ?? RESOURCE)
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '15m')
    .sign(o.key ?? privateKey);
}

const callTool = (token?: string) =>
  realFetch(`${mcpBaseUrl}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_permission_status', arguments: { request_id: 'greq_1' } } }),
  });

const METADATA_URL = 'http://localhost:3333/.well-known/oauth-protected-resource/mcp';

test('si no se pueden leer las claves de Aid responde 503, no 401 (un 401 haría reconectarse a la persona)', async () => {
  const failures: Record<string, () => Response> = {
    'Aid responde 502': () => new Response('caída', { status: 502 }),
    'corte de red': () => {
      throw new TypeError('fetch failed');
    },
  };
  try {
    for (const [why, failure] of Object.entries(failures)) {
      resetJwksForTests(); // si no, las claves que guardó otro test responden por Aid
      jwksFailure = failure;
      assert.equal((await callTool(await mint())).status, 503, why);
    }
  } finally {
    jwksFailure = null;
    resetJwksForTests();
  }
});

test('las claves salen de AID_ISSUER con su path y sin la barra final', async () => {
  resetJwksForTests();
  jwksRequests.length = 0;
  assert.equal((await callTool(await mint())).status, 200);
  assert.deepEqual(jwksRequests, ['http://aid.test/api/.well-known/jwks.json']);
});

test('la metadata del recurso protegido (RFC 9728) está en la ruta con /mcp y en la raíz', async () => {
  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    const res = await realFetch(`${mcpBaseUrl}${path}`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      resource: RESOURCE,
      authorization_servers: [ISSUER],
      scopes_supported: ['aid:agent'],
      bearer_methods_supported: ['header'],
    });
  }
});

test('las rutas no miran el query string', async () => {
  assert.equal((await realFetch(`${mcpBaseUrl}/.well-known/oauth-protected-resource/mcp?x=1`)).status, 200);
  assert.equal((await realFetch(`${mcpBaseUrl}/mcp?x=1`, { method: 'POST' })).status, 401);
});

test('clientes web (MCP Inspector): OPTIONS responde 204 con CORS sin pedir token, y el 401 deja leer WWW-Authenticate', async () => {
  const preflight = await realFetch(`${mcpBaseUrl}/mcp`, { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Authorization, Content-Type, mcp-session-id, mcp-protocol-version');
  const unauthorized = await callTool();
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get('access-control-allow-origin'), '*');
  assert.equal(unauthorized.headers.get('access-control-expose-headers'), 'WWW-Authenticate');
});

test('sin token: 401 con la dirección de la metadata, para que Claude parta el flujo OAuth', async () => {
  apiCalls.length = 0;
  const res = await callTool();
  assert.equal(res.status, 401);
  assert.equal(res.headers.get('www-authenticate'), `Bearer resource_metadata="${METADATA_URL}", scope="aid:agent"`);
  assert.equal(apiCalls.length, 0);
});

test('token malo: 401 invalid_token y no se llama a la API', async () => {
  apiCalls.length = 0;
  const invalidTokens = {
    'otra audiencia': await mint({ aud: 'https://otro-mcp.example/mcp' }),
    'otro emisor': await mint({ iss: 'https://otro.example' }),
    'token de compra (aid+jwt)': await mint({ typ: 'aid+jwt' }),
    'algoritmo fuera de la lista': await mint({ alg: 'HS256', key: new TextEncoder().encode('un-secreto-de-al-menos-32-bytes!!') }),
    'firmado con otra clave': await mint({ key: otherKeyPair.privateKey }),
    vencido: await mint({ exp: Math.floor(Date.now() / 1000) - 60 }),
    'sin jti': await mint({ claims: { jti: undefined } }),
    'sin agent_id': await mint({ claims: { agent_id: undefined } }),
    'client_id que no es texto': await mint({ claims: { client_id: 123 } }),
    'no es un JWT': 'hola',
  };
  for (const [why, token] of Object.entries(invalidTokens)) {
    const res = await callTool(token);
    assert.equal(res.status, 401, why);
    assert.equal(res.headers.get('www-authenticate'), `Bearer error="invalid_token", resource_metadata="${METADATA_URL}", scope="aid:agent"`, why);
  }
  assert.equal(apiCalls.length, 0);
});

test('scope: aid:agent junto a otros pasa; sin aid:agent, 403 insufficient_scope', async () => {
  assert.equal((await callTool(await mint({ claims: { scope: 'aid:agent offline_access' } }))).status, 200);
  const res = await callTool(await mint({ claims: { scope: 'offline_access' } }));
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('www-authenticate'), `Bearer error="insufficient_scope", resource_metadata="${METADATA_URL}", scope="aid:agent"`);
});

test('token bueno: la tool corre y el mismo token va a la API, sin volver al modelo', async () => {
  const token = await mint();
  apiCalls.length = 0;
  const res = await callTool(token);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*', 'el navegador deja leer la respuesta');
  const body = await res.text();
  assert.match(body, /denied/);
  assert.ok(!body.includes(token));
  assert.deepEqual(apiCalls, [{ path: '/agent/grant-requests/greq_1', authorization: `Bearer ${token}` }]);
});

test('con AID_DEV_NO_AUTH=1 pasa sin token y no manda Authorization a la API', async () => {
  process.env.AID_DEV_NO_AUTH = '1';
  try {
    apiCalls.length = 0;
    const res = await callTool();
    assert.equal(res.status, 200);
    assert.deepEqual(apiCalls, [{ path: '/agent/grant-requests/greq_1', authorization: null }]);
  } finally {
    delete process.env.AID_DEV_NO_AUTH;
  }
});

test('con NODE_ENV=production y AID_DEV_NO_AUTH=1 el MCP no parte', () => {
  const out = spawnSync(process.execPath, ['src/index.ts'], {
    cwd: new URL('..', import.meta.url),
    env: { ...process.env, NODE_ENV: 'production', AID_DEV_NO_AUTH: '1', PORT: '0' },
    encoding: 'utf8',
    timeout: 10_000,
  });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /AID_DEV_NO_AUTH=1 no se puede usar con NODE_ENV=production/);
});

// Carga la configuración del MCP en otro proceso, solo con estas variables. Importa auth.ts y no index.ts para no abrir un puerto.
const loadConfig = (env: Record<string, string>) =>
  spawnSync(process.execPath, ['--input-type=module', '-e', "await import('./src/auth.ts')"], {
    cwd: new URL('..', import.meta.url),
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });

test('en producción no parte sin MCP_RESOURCE_URL ni AID_ISSUER, con AID_ISSUER sin https ni con un path distinto de /mcp', () => {
  const prod = { NODE_ENV: 'production', MCP_RESOURCE_URL: 'https://mcp.aid.example/mcp', AID_ISSUER: 'https://api.aid.example' };
  assert.equal(loadConfig(prod).status, 0, 'con todo bien parte');
  assert.equal(loadConfig({}).status, 0, 'en local usa los defaults');
  const broken: [string, Record<string, string>, RegExp][] = [
    ['sin MCP_RESOURCE_URL', { ...prod, MCP_RESOURCE_URL: '' }, /Falta MCP_RESOURCE_URL/],
    ['sin AID_ISSUER', { ...prod, AID_ISSUER: '' }, /Falta AID_ISSUER/],
    ['AID_ISSUER con http', { ...prod, AID_ISSUER: 'http://api.aid.example' }, /AID_ISSUER tiene que ser https/],
    ['MCP_RESOURCE_URL sin /mcp', { ...prod, MCP_RESOURCE_URL: 'https://mcp.aid.example' }, /MCP_RESOURCE_URL tiene que terminar en \/mcp/],
  ];
  for (const [why, env, message] of broken) {
    const out = loadConfig(env);
    assert.equal(out.status, 1, why);
    assert.match(out.stderr, message, why);
  }
});

test('AID_DEV_NO_AUTH=1 solo parte con MCP_RESOURCE_URL en localhost, y avisa fuerte al partir', () => {
  for (const host of ['localhost:3333', '127.0.0.1:3333', '[::1]:3333']) {
    const out = loadConfig({ AID_DEV_NO_AUTH: '1', MCP_RESOURCE_URL: `http://${host}/mcp` });
    assert.equal(out.status, 0, host);
    assert.match(out.stderr, /ATENCIÓN: AID_DEV_NO_AUTH=1/, host);
  }
  const out = loadConfig({ AID_DEV_NO_AUTH: '1', MCP_RESOURCE_URL: 'https://mcp.aid.example/mcp' });
  assert.equal(out.status, 1);
  assert.match(out.stderr, /AID_DEV_NO_AUTH=1 solo se acepta con MCP_RESOURCE_URL en localhost/);
});
