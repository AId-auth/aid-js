import { looksLikeCharge, toCharge } from './case.ts';
import { AidError } from './errors.ts';
import type { Charge, ChargeParams, ErrorCode, RefundParams, ReportResultParams } from './types.ts';
import { verifyWebhook, type VerifyWebhookOptions } from './webhooks.ts';

export interface AidOptions {
  /** Llave secreta de la tienda. Por defecto `process.env.AID_SECRET_KEY`. */
  secretKey?: string;
  /** URL de la API de Aid (o de la API mock). Por defecto `process.env.AID_API_URL`. */
  baseUrl?: string;
  /**
   * Si Aid no responde en este tiempo, se rechaza (fail-closed). Sin definir: 3 s (H12), salvo `charges.create` y
   * `charges.refund`, que usan 55 s porque Aid puede esperar hasta ~50 s al banco. Si lo defines, vale para todo.
   */
  timeoutMs?: number;
  /** Para tests. */
  fetch?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 3000;
/** `charges.create` y `charges.refund` sin `timeoutMs`: Aid espera hasta 45 s a Transbank, más su guarda de 5 s. */
export const PROVIDER_TIMEOUT_MS = 55_000;

export class Aid {
  readonly charges: {
    /** Modo B: Aid valida el permiso y cobra. `POST /charges`. */
    create: (params: ChargeParams) => Promise<Charge>;
    /** Modo A: la tienda cobra después. `POST /charges/:id/result`. */
    reportResult: (chargeId: string, params: ReportResultParams) => Promise<Charge>;
    /** Modos A y B. `POST /charges/:id/refund`. */
    refund: (chargeId: string, params?: RefundParams) => Promise<Charge>;
    /** Modos A y B. `GET /charges/:id`. */
    retrieve: (chargeId: string) => Promise<Charge>;
  };

  readonly webhooks: {
    /** Verifica `Aid-Signature` y devuelve el evento. Lanza `AidError` si la firma no sirve. */
    verify: (rawBody: string | Buffer, signatureHeader: string | null | undefined, secret: string, options?: VerifyWebhookOptions) => ReturnType<typeof verifyWebhook>;
  };

  readonly #secretKey: string;
  readonly #baseUrl: string;
  readonly #timeoutMs: number;
  /** El que esperan create y refund: el de la tienda si lo definió, si no PROVIDER_TIMEOUT_MS. */
  readonly #providerTimeoutMs: number;
  readonly #fetch: typeof fetch;

  constructor(options: AidOptions = {}) {
    const secretKey = options.secretKey ?? process.env.AID_SECRET_KEY;
    const baseUrl = options.baseUrl ?? process.env.AID_API_URL;
    if (!secretKey) throw new Error('Aid: falta secretKey (o AID_SECRET_KEY)');
    if (!baseUrl) throw new Error('Aid: falta baseUrl (o AID_API_URL)');
    this.#secretKey = secretKey;
    this.#baseUrl = baseUrl.replace(/\/+$/, '');
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#providerTimeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS;
    this.#fetch = options.fetch ?? globalThis.fetch;

    this.charges = {
      create: (params) => this.#charge('/charges', params, this.#providerTimeoutMs),
      reportResult: async (chargeId, params) => {
        if (params.status !== 'captured' && params.status !== 'failed') {
          throw new AidError('validation_error', "status tiene que ser 'captured' o 'failed'", 400);
        }
        const body: Record<string, unknown> = { status: params.status };
        if (params.providerRef !== undefined) body.provider_ref = params.providerRef;
        return this.#request('POST', `/charges/${encodeId(chargeId)}/result`, body);
      },
      refund: async (chargeId, params = {}) => {
        const body: Record<string, unknown> = {};
        if (params.amount !== undefined) {
          assertAmount(params.amount);
          body.amount = params.amount;
        }
        const key = params.idempotencyKey;
        if (key !== undefined && (typeof key !== 'string' || key.length === 0 || key.length > 255)) {
          throw new AidError('validation_error', 'idempotencyKey tiene que tener entre 1 y 255 caracteres', 400);
        }
        return this.#request('POST', `/charges/${encodeId(chargeId)}/refund`, body, key, this.#providerTimeoutMs);
      },
      retrieve: async (chargeId) => this.#request('GET', `/charges/${encodeId(chargeId)}`),
    };

    this.webhooks = { verify: verifyWebhook };
  }

  /** Modo A: Aid valida el permiso y reserva el monto. `POST /verify`. */
  async verify(params: ChargeParams): Promise<Charge> {
    return this.#charge('/verify', params);
  }

  async #charge(path: '/charges' | '/verify', p: ChargeParams, timeoutMs = this.#timeoutMs): Promise<Charge> {
    if (!p.token) throw new AidError('validation_error', 'Falta el token del agente', 400);
    if (!p.orderId) throw new AidError('validation_error', 'Falta orderId', 400);
    assertAmount(p.amount);
    const currency = p.currency ?? 'CLP';
    if (currency !== 'CLP') throw new AidError('validation_error', 'Solo se acepta CLP', 400);
    const body = {
      token: p.token,
      amount: p.amount,
      currency,
      order_id: p.orderId,
      description: p.description,
      cart: p.cart.map((i) => ({ name: i.name, quantity: i.quantity, unit_amount: i.unitAmount })),
    };
    return this.#request('POST', path, body, p.orderId, timeoutMs);
  }

  async #request(method: 'GET' | 'POST', path: string, body?: unknown, idempotencyKey?: string, timeoutMs = this.#timeoutMs): Promise<Charge> {
    const headers: Record<string, string> = { Authorization: `Bearer ${this.#secretKey}`, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res: Response;
    let text: string;
    try {
      res = await this.#fetch(this.#baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await res.text();
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === 'TimeoutError' || e.name === 'AbortError');
      throw new AidError(
        'provider_unavailable',
        timedOut ? `Aid no respondió en ${timeoutMs} ms` : 'No se pudo conectar con Aid',
        503,
      );
    }

    let json: unknown;
    try {
      json = text ? JSON.parse(text) : undefined;
    } catch {
      json = undefined;
    }

    if (!res.ok) {
      const retryAfter = res.status === 429 ? retryAfterSeconds(res.headers) : null;
      const err = (json as { error?: { code?: unknown; message?: unknown; provider_code?: unknown } } | undefined)?.error;
      if (err && typeof err.code === 'string') {
        throw new AidError(
          err.code as ErrorCode,
          typeof err.message === 'string' ? err.message : err.code,
          res.status,
          err.provider_code == null ? null : String(err.provider_code),
          retryAfter,
        );
      }
      // Sin un error de Aid en el body (por ejemplo, lo cortó un proxy): 429 y 413 igual se sabe qué son.
      if (res.status === 429) throw new AidError('rate_limited', 'Demasiadas solicitudes a Aid, intenta más tarde', 429, null, retryAfter);
      if (res.status === 413) throw new AidError('payload_too_large', 'El body supera el límite de Aid', 413);
      throw new AidError('provider_unavailable', `Aid respondió ${res.status} sin un error válido`, res.status >= 500 ? res.status : 503);
    }

    if (!looksLikeCharge(json)) {
      throw new AidError('provider_unavailable', 'Aid respondió algo que no es un Charge', 503);
    }
    return toCharge(json);
  }
}

/**
 * Segundos de espera de un 429: `Retry-After` (segundos o fecha HTTP) o, si falta, el `t=` del header `RateLimit`
 * (formato IETF draft-8, el que manda la API: `"60-in-1min"; r=0; t=42`). null si no viene ninguno.
 */
export function retryAfterSeconds(headers: Headers, now = Date.now()): number | null {
  const retryAfter = headers.get('retry-after')?.trim();
  if (retryAfter) {
    if (/^\d+$/.test(retryAfter)) return Number(retryAfter);
    const at = Date.parse(retryAfter);
    if (!Number.isNaN(at)) return Math.max(0, Math.ceil((at - now) / 1000));
  }
  const t = /(?:^|[;,\s])t=(\d+)/.exec(headers.get('ratelimit') ?? '');
  return t ? Number(t[1]) : null;
}

function assertAmount(amount: number) {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw new AidError('validation_error', 'amount tiene que ser un entero positivo en CLP', 400);
  }
}

function encodeId(id: string) {
  if (!id) throw new AidError('validation_error', 'Falta el id del charge', 400);
  return encodeURIComponent(id);
}
