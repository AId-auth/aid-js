// Llamadas del MCP a la API de Aid (endpoints /agent/* de kb/specs/contrato.md).
import { assertPublicUrl, USER_AGENT } from './catalog.ts';

const AID_API_URL = process.env.AID_API_URL ?? 'http://localhost:3000';

export class AidApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

async function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  // TODO: identidad del agente. La API real la va a pedir cuando esté el OAuth (kb/specs/contrato.md, "Conexión del MCP con OAuth"); el mock no la revisa.
  const res = await fetch(`${AID_API_URL}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new AidApiError(data?.error?.code ?? 'provider_unavailable', data?.error?.message ?? `Aid respondió ${res.status}`);
  return data;
}

export async function requestPermission(input: { description: string; max_amount: number; duration_minutes: number; store_url?: string }) {
  const request = await call('POST', '/agent/grant-requests', {
    description: input.description,
    max_amount: input.max_amount,
    duration_seconds: input.duration_minutes * 60,
    // Sin tienda, el permiso sirve en cualquier tienda que trabaje con Aid.
    ...(input.store_url && { merchant_domain: new URL(input.store_url).hostname }),
  });
  return { request_id: request.id, status: request.status, message: 'Le pedí permiso a la persona en su teléfono.' };
}

export async function getPermissionStatus(requestId: string) {
  const request = await call('GET', `/agent/grant-requests/${encodeURIComponent(requestId)}`);
  if (!request.grant_id) return { status: request.status };
  // La persona pudo bajar el monto al aprobar: el saldo real sale del grant, no de lo que pidió el agente.
  const grant = await call('GET', `/agent/grants/${encodeURIComponent(request.grant_id)}`);
  return { status: request.status, grant_id: grant.id, remaining: grant.remaining };
}

type PayResult = { ok: true; order_id: string; amount: number; message: string } | { ok: false; error_code: string; message: string };

/** Compra en una tienda que trabaja con Aid. El token va directo a la tienda y nunca vuelve al modelo (H6). */
export async function payAtStore(input: { grant_id: string; store_url: string; items: { product_id: string; quantity: number }[] }): Promise<PayResult> {
  await assertPublicUrl(input.store_url);
  const { origin, hostname } = new URL(input.store_url);
  let token: string;
  try {
    ({ token } = await call('POST', `/agent/grants/${encodeURIComponent(input.grant_id)}/tokens`, { merchant_domain: hostname }));
  } catch (err) {
    if (err instanceof AidApiError) return { ok: false, error_code: err.code, message: err.message };
    throw err;
  }

  let res: Response;
  try {
    res = await fetch(`${origin}/api/aid/checkout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({ items: input.items }),
      // Sin redirecciones: el token no puede terminar en otra dirección.
      redirect: 'error',
      // La tienda espera a que Aid cobre, y Aid puede esperar hasta 45 s a Transbank (H8).
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    // La tienda pudo haber cobrado igual: reintentar podría cobrar dos veces.
    return { ok: false, error_code: 'unknown', message: 'La tienda no respondió a tiempo. No sé si cobró: no reintentes, cuéntale a la persona y que revise sus compras en Aid.' };
  }
  const data = await res.json().catch(() => null);
  if (data?.ok === true) return { ok: true, order_id: data.order_id, amount: data.amount, message: `Compra lista: pedido ${data.order_id} por $${data.amount}.` };
  return { ok: false, error_code: data?.error?.code ?? 'store_error', message: data?.error?.message ?? `La tienda respondió ${res.status}.` };
}
