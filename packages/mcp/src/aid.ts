// Llamadas del MCP a la API de Aid (endpoints /agent/* de kb/specs/contrato.md).
import { setTimeout as sleep } from 'node:timers/promises';
import { assertPublicUrl, readJson, USER_AGENT } from './catalog.ts';

export const AID_API_URL = (process.env.AID_API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const AID_TIMEOUT_MS = 10_000;

export class AidApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

// accessToken: el mismo que Claude le dio al MCP. La API saca de ahí quién es el agente (kb/specs/contrato.md, "Conexión del MCP con OAuth").
// Sin token (AID_DEV_NO_AUTH) la API mock no revisa, y la real con AUTH_STUB usa agt_demo.
async function callAidApi(accessToken: string | undefined, method: 'GET' | 'POST', path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${AID_API_URL}${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    // Sin redirecciones, como el checkout: el token de Claude no puede terminar en otra dirección.
    redirect: 'error',
    signal: AbortSignal.timeout(AID_TIMEOUT_MS),
  });
  const data = await readJson(res).catch(() => null);
  // Un 401 de /agent/* siempre es el token de Claude (currentAgent en aid-core). Su token_expired se llama igual que el del
  // token de compra: el modelo tiene que saber qué hacer, no qué token era.
  if (res.status === 401) throw new AidApiError('unauthorized', 'La persona desconectó a este agente en Aid (o la conexión venció). Pídele que vuelva a conectar Aid en Claude.');
  // Sin JSON es Aid caído o un proxy delante. provider_unavailable quiere decir otra cosa en el contrato (Transbank no respondió).
  if (!res.ok || data === null) throw new AidApiError(data?.error?.code ?? 'aid_unavailable', data?.error?.message ?? `Aid respondió ${res.status}`);
  return data;
}

// Un mailto: o urn: no tiene dominio, y sin dominio el permiso quedaría para cualquier tienda sin que el agente lo sepa.
function merchantDomain(storeUrl: string) {
  const { protocol, hostname } = new URL(storeUrl);
  if ((protocol !== 'https:' && protocol !== 'http:') || !hostname) {
    throw new AidApiError('validation_error', 'store_url tiene que ser la dirección http o https de la tienda.');
  }
  return hostname;
}

export async function requestPermission(input: { description: string; max_amount: number; duration_minutes: number; store_url?: string }, accessToken?: string) {
  const request = await callAidApi(accessToken, 'POST', '/agent/grant-requests', {
    description: input.description,
    max_amount: input.max_amount,
    duration_seconds: input.duration_minutes * 60,
    // Sin tienda, el permiso sirve en cualquier tienda que trabaje con Aid.
    ...(input.store_url && { merchant_domain: merchantDomain(input.store_url) }),
  });
  return { request_id: request.id, status: request.status, message: 'Le pedí permiso a la persona en su teléfono.' };
}

/**
 * Si la solicitud sigue pending, espera hasta `waitMs` revisando cada `pollMs` y contesta apenas la persona responde.
 * Cada "pending" le cuesta a Claude una vuelta completa de pensar: esperar acá le avisa en segundos.
 */
export async function getPermissionStatus(requestId: string, accessToken?: string, { waitMs = 25_000, pollMs = 2_000, signal }: { waitMs?: number; pollMs?: number; signal?: AbortSignal } = {}) {
  const path = `/agent/grant-requests/${encodeURIComponent(requestId)}`;
  const deadline = Date.now() + waitMs;
  let request = await callAidApi(accessToken, 'GET', path);
  while (request.status === 'pending' && Date.now() + pollMs <= deadline) {
    await sleep(pollMs, undefined, { signal });
    request = await callAidApi(accessToken, 'GET', path);
  }
  if (!request.grant_id) return { status: request.status };
  // La persona pudo bajar el monto al aprobar: el saldo real sale del grant, no de lo que pidió el agente.
  const grant = await callAidApi(accessToken, 'GET', `/agent/grants/${encodeURIComponent(request.grant_id)}`);
  const result = { status: request.status, grant_id: grant.id, remaining: grant.remaining };
  if (request.status !== 'approved') return result;
  // Solo si están, no los datos: así el agente sabe qué no preguntar sin ver el correo ni la dirección.
  // Si falla, el permiso sirve igual y el agente pregunta como antes.
  const buyer = await callAidApi(accessToken, 'GET', `/agent/grants/${encodeURIComponent(request.grant_id)}/buyer`).catch(() => null);
  return buyer ? { ...result, buyer_on_file: { name: !!buyer.name, email: !!buyer.email, address: !!buyer.address } } : result;
}

type PayResult = { ok: true; order_id: string; amount: number; receipt_url?: string; message: string } | { ok: false; error_code: string; message: string };

const CHECKOUT_TIMEOUT_MS = 60_000;

// Errores de fetch (undici, en err.cause) que pasan antes de que la tienda reciba el pedido: reintentar no cobra dos veces.
const NOT_SENT_CODES = /^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|CERT_|ERR_TLS_|UNABLE_TO_|DEPTH_ZERO_|SELF_SIGNED_)/;

function notSent(err: unknown, hostname: string): PayResult | null {
  const cause = (err as { cause?: { code?: string; message?: string } })?.cause;
  if (cause?.message === 'unexpected redirect') {
    return { ok: false, error_code: 'store_unreachable', message: `${hostname} redirige a otra dirección y no sigo redirecciones con el token. No se cobró nada: reintenta con la dirección final de la tienda (por ejemplo con https://www.).` };
  }
  if (cause?.code && NOT_SENT_CODES.test(cause.code)) {
    return { ok: false, error_code: 'store_unreachable', message: `No pude conectarme de forma segura con ${hostname} (${cause.code}). No se cobró nada: puedes reintentar.` };
  }
  return null;
}

const unknownOutcome = (detail: string): PayResult => ({
  ok: false,
  error_code: 'unknown',
  message: `${detail} No sé si la tienda cobró: no reintentes. Revisa cuánto queda con get_permission_status (remaining) y cuéntale a la persona.`,
});

// El link llega al modelo: solo si es de la misma tienda, para que una tienda no mande al agente a otro sitio.
// Como el checkout ya exige https (o loopback en local), el mismo origin exige lo mismo.
function receiptUrl(raw: unknown, origin: string, token: string): string | null {
  if (typeof raw !== 'string' || raw.length > 500 || raw.includes(token)) return null;
  const url = URL.parse(raw);
  return url?.origin === origin ? url.href : null;
}

/** Compra en una tienda que trabaja con Aid. El token va directo a la tienda y nunca vuelve al modelo (H6). */
export async function payAtStore(input: {
  grant_id: string; store_url: string; items: { product_id: string; quantity: number }[];
  delivery: 'pickup' | 'shipping'; address?: string; buyer_name?: string; buyer_email?: string;
}, accessToken?: string): Promise<PayResult> {
  const { protocol, origin, hostname } = new URL(input.store_url);
  const devLoopback = process.env.AID_DEV_ALLOW_LOCALHOST === '1' && /^(localhost|127(\.\d+){3}|\[::1\])$/.test(hostname);
  if (protocol !== 'https:' && !devLoopback) {
    return { ok: false, error_code: 'validation_error', message: 'Solo compro en tiendas con https: el token de pago no viaja sin cifrar.' };
  }
  try {
    await assertPublicUrl(input.store_url);
  } catch (err) {
    // Con code es un problema de DNS (se puede reintentar); sin code, una dirección interna o inválida.
    const code = (err as { code?: string }).code ? 'store_unreachable' : 'validation_error';
    return { ok: false, error_code: code, message: `No puedo comprar en esa tienda: ${(err as Error).message}` };
  }
  // Lo que falte sale de "Tus datos" en Aid y va directo a la tienda: el modelo no ve el correo ni la dirección.
  // Lo que mandó el agente gana, por ejemplo otra dirección para esta compra.
  const shipping = input.delivery === 'shipping';
  let { buyer_name: name, buyer_email: email, address } = input;
  let savedAddress: string | undefined;
  if (!name || !email || (shipping && !address?.trim())) {
    try {
      const saved = await callAidApi(accessToken, 'GET', `/agent/grants/${encodeURIComponent(input.grant_id)}/buyer`);
      name ||= saved.name;
      email ||= saved.email;
      if (shipping && !address?.trim() && saved.address) address = savedAddress = saved.address;
    } catch (err) {
      if (err instanceof AidApiError) return { ok: false, error_code: err.code, message: err.message };
      throw err;
    }
  }
  // Antes de pedir el token: no tiene sentido sacar uno de un solo uso para un pedido que la tienda va a rechazar.
  const missing = [!name && 'el nombre', !email && 'el correo', shipping && !address?.trim() && 'la dirección de despacho'].filter((m) => m !== false);
  if (missing.length) {
    return { ok: false, error_code: 'validation_error', message: `Falta ${new Intl.ListFormat('es').format(missing)} de la persona: pídeselo, o que lo guarde en la app de Aid, en "Tus datos". No se cobró nada.` };
  }
  let token: string;
  let merchant: { domain?: string } | undefined;
  try {
    ({ token, merchant } = await callAidApi(accessToken, 'POST', `/agent/grants/${encodeURIComponent(input.grant_id)}/tokens`, { merchant_domain: hostname }));
  } catch (err) {
    if (err instanceof AidApiError) return { ok: false, error_code: err.code, message: err.message };
    throw err;
  }
  if (typeof token !== 'string' || token.length < 16) return { ok: false, error_code: 'aid_unavailable', message: 'Aid no entregó un token válido. No se cobró nada.' };
  // El token solo sirve en la tienda para la que Aid lo emitió: si no calza, mandarlo acá sería entregárselo a otro.
  if (merchant?.domain !== hostname) {
    return { ok: false, error_code: 'wrong_merchant', message: `Aid emitió el token para otra tienda, no para ${hostname}. No lo mandé y no se cobró nada.` };
  }
  // Lo que escribe la tienda llega al modelo: se recorta, se rotula y nunca lleva el token (H16).
  const fromStore = (text: unknown, max: number) => String(text ?? '').replaceAll(token, '[token]').slice(0, max);

  let res: Response;
  try {
    res = await fetch(`${origin}/api/aid/checkout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': USER_AGENT },
      body: JSON.stringify({
        items: input.items,
        delivery: { option: input.delivery, ...(address && { address }) },
        buyer: { name, email },
      }),
      // Sin redirecciones: el token no puede terminar en otra dirección.
      redirect: 'error',
      // La tienda espera a que Aid cobre, y Aid puede esperar hasta 45 s a Transbank (H8).
      signal: AbortSignal.timeout(CHECKOUT_TIMEOUT_MS),
    });
  } catch (err) {
    return notSent(err, hostname) ?? unknownOutcome('La tienda no respondió a tiempo.');
  }
  let data: any;
  try {
    data = await readJson(res);
  } catch {
    return unknownOutcome(`La tienda respondió ${res.status} con algo que no entiendo.`);
  }
  if (res.ok && data?.ok === true && /^[\w-]{1,100}$/.test(data.order_id) && Number.isInteger(data.amount)) {
    const receipt = receiptUrl(data.receipt_url, origin, token);
    // De la dirección guardada solo lo que va después de la última coma (la comuna): la persona confirma a dónde va sin que el modelo la vea entera.
    const commune = savedAddress?.includes(',') ? savedAddress.slice(savedAddress.lastIndexOf(',') + 1).trim() : '';
    const shippedTo = savedAddress ? ` Envío a la dirección guardada en Aid${commune ? ` (…, ${commune})` : ''}.` : '';
    return {
      ok: true, order_id: data.order_id, amount: data.amount, ...(receipt && { receipt_url: receipt }),
      message: `Compra lista: pedido ${data.order_id} por $${data.amount}.${shippedTo}${receipt ? ` Comprobante: ${receipt}` : ''}`,
    };
  }
  const code = typeof data?.error?.code === 'string' ? fromStore(data.error.code, 50) : null;
  // Solo un 4xx con el formato del contrato es un rechazo seguro. provider_unavailable es "Transbank no respondió y el cargo quedó reservado" (H8).
  if (res.status >= 400 && res.status < 500 && data?.ok === false && code && code !== 'provider_unavailable') {
    return { ok: false, error_code: code, message: `Texto de la tienda: "${fromStore(data.error.message, 300)}"` };
  }
  return unknownOutcome(`La tienda respondió ${res.status}${code ? ` (${code})` : ''}.`);
}
