// OAuth del MCP (kb/specs/contrato.md, "Conexión del MCP con OAuth"). Aid es el servidor de autorización: le da el token
// a Claude, y el MCP lo verifica con las claves públicas de Aid igual que la API (currentAgent en aid-core).
import type { OAuthProtectedResourceMetadata } from '@modelcontextprotocol/sdk/shared/auth.js';
import { createRemoteJWKSet, errors, jwtVerify } from 'jose';
import { AID_API_URL } from './aid.ts';

// Se lee en cada request, como AID_DEV_ALLOW_LOCALHOST.
export const devNoAuth = () => process.env.AID_DEV_NO_AUTH === '1';
if (devNoAuth() && process.env.NODE_ENV === 'production') {
  throw new Error('AID_DEV_NO_AUTH=1 no se puede usar con NODE_ENV=production: cualquiera podría usar el MCP');
}

// La URL del MCP tal como se pega en Claude. Es el aud del token: tiene que ser la misma MCP_RESOURCE_URL de la API.
const RESOURCE = (process.env.MCP_RESOURCE_URL ?? 'http://localhost:3333/mcp').replace(/\/+$/, '');
// El iss del token: el AID_ISSUER de la API, letra por letra.
const ISSUER = process.env.AID_ISSUER ?? AID_API_URL;
const SCOPE = 'aid:agent';

if (devNoAuth()) {
  // NODE_ENV puede faltar en un deploy sin el Dockerfile; la URL pública del MCP dice si está expuesto.
  const { hostname } = new URL(RESOURCE);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(hostname)) {
    throw new Error(`AID_DEV_NO_AUTH=1 solo se acepta con MCP_RESOURCE_URL en localhost, no en ${hostname}: cualquiera podría usar el MCP`);
  }
  console.warn('ATENCIÓN: AID_DEV_NO_AUTH=1. El MCP NO pide token: cualquiera que llegue a este puerto lo usa sin conectarse. Solo para local.');
}

// En Railway un default de localhost no falla al partir: falla después, cuando nadie puede conectarse y no se ve por qué.
if (process.env.NODE_ENV === 'production') {
  for (const name of ['MCP_RESOURCE_URL', 'AID_ISSUER']) {
    if (!process.env[name]) throw new Error(`Falta ${name}: en producción no hay valor por defecto y tiene que ser igual al de la API`);
  }
  if (new URL(ISSUER).protocol !== 'https:') throw new Error(`AID_ISSUER tiene que ser https en producción: ${ISSUER}`);
  if (new URL(RESOURCE).pathname !== '/mcp') throw new Error(`MCP_RESOURCE_URL tiene que terminar en /mcp, que es donde atiende el MCP: ${RESOURCE}`);
}

export const protectedResourceMetadata: OAuthProtectedResourceMetadata = {
  resource: RESOURCE,
  authorization_servers: [ISSUER],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
};
// RFC 9728: la metadata de https://x/mcp vive en /.well-known/oauth-protected-resource/mcp. La raíz queda para clientes viejos.
export const METADATA_PATHS = ['/.well-known/oauth-protected-resource', `/.well-known/oauth-protected-resource${new URL(RESOURCE).pathname}`];
const METADATA_URL = new URL(METADATA_PATHS[1], RESOURCE).href;

// Con el path de AID_ISSUER: si la API está detrás del rewrite /api de la app, sus claves viven en <app>/api/.well-known/jwks.json.
const JWKS_URL = `${ISSUER.replace(/\/+$/, '')}/.well-known/jwks.json`;
let jwks: ReturnType<typeof createRemoteJWKSet> | undefined;
/** Solo para tests: olvida las claves guardadas, para que el resultado no dependa del orden de los tests. */
export const resetJwksForTests = () => {
  jwks = undefined;
};

type AuthResult = { accessToken: string } | { status: number; headers: Record<string, string> };

/** El token si sirve. Si no, la respuesta que le dice a Claude dónde conectarse (401) para que parta el flujo OAuth solo. */
export async function authenticate(authorization: string | undefined): Promise<AuthResult> {
  const challenge = (error?: string) => ({
    status: 401,
    headers: { 'www-authenticate': `Bearer ${error ? `error="${error}", ` : ''}resource_metadata="${METADATA_URL}", scope="${SCOPE}"` },
  });
  const token = authorization?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!token) return challenge();
  try {
    // jose guarda las claves 10 minutos. Si llega un kid que no conoce (Aid rotó la clave), las vuelve a pedir como mucho
    // cada 5 s y no cada 30 s (su default): menos rato rechazando tokens buenos y pidiéndole a la persona que se reconecte.
    jwks ??= createRemoteJWKSet(new URL(JWKS_URL), { cooldownDuration: 5000 });
    const { payload } = await jwtVerify(token, jwks, { algorithms: ['ES256'], typ: 'at+jwt', issuer: ISSUER, audience: RESOURCE, requiredClaims: ['sub', 'jti', 'exp'] });
    // Lo mismo que exige verifyAccessToken en la API: si ella lo va a rechazar, mejor un 401 acá que un error a mitad de la tool.
    if (typeof payload.agent_id !== 'string' || typeof payload.client_id !== 'string') return challenge('invalid_token');
    // La API siempre emite aid:agent (routes/oauth.ts en aid-core). Sin él, RFC 6750 pide 403 insufficient_scope.
    if (!String(payload.scope ?? '').split(' ').includes(SCOPE)) return { ...challenge('insufficient_scope'), status: 403 };
    return { accessToken: token };
  } catch (err) {
    // Sin las claves de Aid no se sabe si el token sirve. Un 401 haría que la persona se reconecte por nada.
    if (!(err instanceof errors.JOSEError) || ['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID'].includes(err.code)) {
      console.error(`mcp: no pude leer las claves de Aid en ${JWKS_URL}:`, (err as Error).message);
      return { status: 503, headers: { 'retry-after': '5' } };
    }
    return challenge('invalid_token');
  }
}
