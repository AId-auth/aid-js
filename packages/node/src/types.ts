// Copia de los tipos de `specs/contrato.md` que usa la tienda.
// Cuando Gabo publique `@aid-auth/types`, se importan desde ahí y este archivo se borra.

/** Tipos tal como viajan por el cable (snake_case). */
export type ChargeStatus = 'reserved' | 'captured' | 'failed' | 'expired' | 'refunded' | 'partially_refunded';
export type ProviderId = 'transbank_oneclick' | 'payku';

export interface WireCartItem { name: string; quantity: number; unit_amount: number }

export interface WireCharge {
  id: string; merchant_id: string; grant_id: string; order_id: string;
  mode: 'aid' | 'merchant'; status: ChargeStatus;
  amount: number; refunded_amount: number; currency: 'CLP';
  provider: ProviderId | null; provider_ref: string | null;
  cart: WireCartItem[]; failure_code: string | null;
  reserved_until: string | null; created_at: string;
}

export interface WireEvent {
  id: string; type: EventType; created_at: string;
  data: { charge: WireCharge };
}

export type EventType = 'charge.captured' | 'charge.failed' | 'charge.refunded' | 'charge.expired';

export type ErrorCode =
  | 'unauthorized' | 'forbidden' | 'not_found' | 'validation_error'
  | 'grant_not_found' | 'grant_revoked' | 'grant_expired' | 'grant_exceeded'
  | 'wrong_merchant' | 'token_invalid' | 'token_expired' | 'token_already_used'
  | 'no_payment_method' | 'provider_not_supported_by_merchant'
  | 'payment_failed' | 'provider_unavailable' | 'idempotency_conflict'
  /** 429: demasiadas solicitudes. Aid no procesó nada: reintenta después de `retryAfterSeconds`. */
  | 'rate_limited'
  /** 413: el body supera el límite de Aid (por ejemplo, un carrito enorme). Aid no procesó nada. */
  | 'payload_too_large';

/** Los mismos tipos en camelCase, como los ve quien usa el SDK. */
export interface CartItem { name: string; quantity: number; unitAmount: number }

export interface Charge {
  id: string; merchantId: string; grantId: string; orderId: string;
  mode: 'aid' | 'merchant'; status: ChargeStatus;
  amount: number; refundedAmount: number; currency: 'CLP';
  provider: ProviderId | null; providerRef: string | null;
  cart: CartItem[]; failureCode: string | null;
  reservedUntil: string | null; createdAt: string;
}

export interface AidEvent {
  id: string; type: EventType; createdAt: string;
  data: { charge: Charge };
}

/** Body de `POST /charges` (modo B) y `POST /verify` (modo A). */
export interface ChargeParams {
  /** Token del agente (JWT de Aid) que llegó en `Authorization: Bearer` al checkout de la tienda. */
  token: string;
  /** CLP, entero. Lo calcula la tienda con sus precios, nunca lo manda el agente. */
  amount: number;
  currency?: 'CLP';
  /** Se manda también como `Idempotency-Key`. */
  orderId: string;
  description: string;
  cart: CartItem[];
}

export interface ReportResultParams {
  status: 'captured' | 'failed';
  providerRef?: string;
}

export interface RefundParams {
  /** Sin monto = devolución total. */
  amount?: number;
  /**
   * Va como `Idempotency-Key`. Con la misma clave, un reintento nunca devuelve dos veces: Aid responde la misma
   * devolución (el cobro si se hizo, `payment_failed` si falló, `provider_unavailable` si sigue en revisión).
   * Usa una por devolución que quieras hacer (por ejemplo `refund:<orderId>:1`). Máximo 255 caracteres.
   */
  idempotencyKey?: string;
}
