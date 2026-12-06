import { createHmac, timingSafeEqual } from 'node:crypto';
import { toEvent } from './case.ts';
import { AidError } from './errors.ts';
import type { AidEvent, WireEvent } from './types.ts';

export interface VerifyWebhookOptions {
  /** Contrato: se rechaza si `t` tiene más de 5 minutos. */
  toleranceSeconds?: number;
  /** Para tests: segundos unix de "ahora". */
  now?: number;
}

const DEFAULT_TOLERANCE_SECONDS = 300;

/**
 * Header `Aid-Signature: t=<unix>,v1=<hex>`, con `v1` = HMAC-SHA256 de `<t>.<body>` usando el `webhook_secret`.
 * Pasar el body crudo, tal como llegó (no el JSON ya parseado).
 */
export function verifyWebhook(
  rawBody: string | Buffer,
  signatureHeader: string | null | undefined,
  secret: string,
  options: VerifyWebhookOptions = {},
): AidEvent {
  const reject = (message: string): never => {
    throw new AidError('unauthorized', message, 401);
  };

  if (!secret) reject('Falta el webhook secret');
  if (!signatureHeader) reject('Falta el header Aid-Signature');

  let t: string | undefined;
  const signatures: string[] = [];
  for (const part of signatureHeader!.split(',')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const key = part.slice(0, i).trim();
    const value = part.slice(i + 1).trim();
    if (key === 't') t = value;
    else if (key === 'v1') signatures.push(value);
  }
  if (!t || !/^\d+$/.test(t) || signatures.length === 0) reject('Aid-Signature mal formado');

  const now = options.now ?? Math.floor(Date.now() / 1000);
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(now - Number(t)) > tolerance) reject('Aid-Signature vencido');

  const body = typeof rawBody === 'string' ? rawBody : rawBody.toString('utf8');
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest();
  const valid = signatures.some((hex) => {
    if (!/^[0-9a-f]+$/i.test(hex) || hex.length !== expected.length * 2) return false;
    return timingSafeEqual(Buffer.from(hex, 'hex'), expected);
  });
  if (!valid) reject('Firma de Aid inválida');

  let event: WireEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return reject('Body del webhook no es JSON');
  }
  if (!event || typeof event.id !== 'string' || typeof event.type !== 'string' || !event.data?.charge) {
    reject('Evento de Aid mal formado');
  }
  return toEvent(event);
}
