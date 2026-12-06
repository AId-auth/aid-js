// Tipos del contrato de Aid (kb/specs/contrato.md), tal como viajan por el cable: snake_case,
// montos en CLP enteros, fechas ISO 8601 UTC. Sin dependencias en runtime.
// Los schemas zod equivalentes están en `@aid-auth/types/zod`.

// ---------- Estados y enums ----------

export const GRANT_REQUEST_STATUSES = ['pending', 'approved', 'denied', 'expired'] as const;
export type GrantRequestStatus = (typeof GRANT_REQUEST_STATUSES)[number];

export const GRANT_STATUSES = ['active', 'exhausted', 'expired', 'revoked'] as const;
export type GrantStatus = (typeof GRANT_STATUSES)[number];

export const CHARGE_STATUSES = ['reserved', 'captured', 'failed', 'expired', 'refunded', 'partially_refunded'] as const;
export type ChargeStatus = (typeof CHARGE_STATUSES)[number];

export const CHARGE_MODES = ['aid', 'merchant'] as const;
/** `aid` = modo B (Aid cobra). `merchant` = modo A (la tienda cobra). */
export type ChargeMode = (typeof CHARGE_MODES)[number];

export const PROVIDER_IDS = ['transbank_oneclick', 'payku'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export const PAYMENT_METHOD_STATUSES = ['pending', 'active', 'deleted'] as const;
export type PaymentMethodStatus = (typeof PAYMENT_METHOD_STATUSES)[number];

export const EVENT_TYPES = ['charge.captured', 'charge.failed', 'charge.refunded', 'charge.expired'] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export type Currency = 'CLP';

// ---------- Errores ----------

/** Código de error → status HTTP. Respuesta: `{ error: { code, message } }`. */
export const ERROR_STATUS = {
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  validation_error: 400,
  grant_not_found: 404,
  grant_revoked: 403,
  grant_expired: 403,
  grant_exceeded: 402,
  wrong_merchant: 403,
  token_invalid: 401,
  token_expired: 401,
  token_already_used: 401,
  no_payment_method: 402,
  provider_not_supported_by_merchant: 402,
  payment_failed: 402,
  provider_unavailable: 503,
  idempotency_conflict: 409,
  /** Demasiadas solicitudes: esperar y reintentar (header RateLimit-*). */
  rate_limited: 429,
  /** El body supera el tamaño permitido. */
  payload_too_large: 413,
} as const;
export type ErrorCode = keyof typeof ERROR_STATUS;
export const ERROR_CODES = Object.keys(ERROR_STATUS) as ErrorCode[];

export interface ErrorBody {
  error: { code: string; message: string; [extra: string]: unknown };
}

// ---------- Recursos ----------

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Agent {
  id: string;
  name: string;
  created_at: string;
}

export interface GrantRequest {
  id: string;
  status: GrantRequestStatus;
  /** Texto del agente: se muestra aparte y rotulado, nunca como título. */
  description: string;
  max_amount: number;
  currency: Currency;
  duration_seconds: number;
  /** null = cualquier tienda. */
  merchant_id: string | null;
  /** Se llena al aprobar. */
  grant_id: string | null;
  created_at: string;
  /** La solicitud vence a los 10 min si nadie responde. */
  expires_at: string;
}

export interface Grant {
  id: string;
  user_id: string;
  agent_id: string;
  status: GrantStatus;
  description: string;
  max_amount: number;
  spent: number;
  remaining: number;
  currency: Currency;
  merchant_id: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
}

export interface CartItem {
  name: string;
  quantity: number;
  unit_amount: number;
}

export interface Charge {
  id: string;
  merchant_id: string;
  grant_id: string;
  order_id: string;
  mode: ChargeMode;
  status: ChargeStatus;
  amount: number;
  refunded_amount: number;
  currency: Currency;
  provider: ProviderId | null;
  provider_ref: string | null;
  cart: CartItem[];
  failure_code: string | null;
  /** Solo modo A: si la tienda no avisa antes, la reserva vence. */
  reserved_until: string | null;
  created_at: string;
}

export interface Merchant {
  id: string;
  name: string;
  domain: string;
  logo_url: string | null;
}

export interface PaymentMethod {
  id: string;
  provider: ProviderId;
  status: PaymentMethodStatus;
  card_brand: string | null;
  card_last4: string | null;
}

// ---------- Token del agente ----------

/** Claims del JWT (ES256, `typ: aid+jwt`). Vida de 5 min, una tienda, un uso. */
export interface AidTokenClaims {
  iss: string;
  /** usr_ */
  sub: string;
  /** agt_ */
  act: { sub: string };
  /** mer_ */
  aud: string;
  grant_id: string;
  /** Saldo del grant al emitirlo. Manda lo que diga la base al cobrar. */
  max_amount: number;
  currency: Currency;
  jti: string;
  iat: number;
  exp: number;
}

// ---------- Webhooks a la tienda ----------

/** Header `Aid-Signature: t=<unix>,v1=<hex>`, HMAC-SHA256 de `<t>.<body>`. */
export interface WebhookEvent {
  id: string;
  type: EventType;
  created_at: string;
  data: { charge: Charge };
}

// ---------- Requests: persona ----------

export interface ApproveOptionsRequest {
  /** Solo se puede bajar. */
  max_amount?: number;
  /** Solo se puede bajar. */
  duration_seconds?: number;
}

export interface ApproveRequest extends ApproveOptionsRequest {
  /** Respuesta WebAuthn. */
  assertion?: unknown;
}

export interface CreatePaymentMethodRequest {
  provider: ProviderId;
}

export interface CreatePaymentMethodResponse {
  payment_method_id: string;
  redirect_url: string;
  /** Transbank: form auto-submit con `TBK_TOKEN`. */
  form_fields?: Record<string, string>;
}

export interface MeResponse {
  user: User;
  payment_methods: PaymentMethod[];
}

// ---------- Requests: agente ----------

export interface AgentGrantRequestRequest {
  description: string;
  max_amount: number;
  duration_seconds: number;
  merchant_domain?: string;
}

export interface AgentTokenRequest {
  merchant_domain: string;
}

export interface AgentTokenResponse {
  token: string;
  expires_at: string;
  merchant: Merchant;
}

// ---------- Requests: tienda ----------

/** Body de `POST /charges` (modo B) y `POST /verify` (modo A). Lleva también `Idempotency-Key: <order_id>`. */
export interface ChargeRequest {
  token: string;
  amount: number;
  currency?: Currency;
  order_id: string;
  description?: string;
  cart?: CartItem[];
}

export interface ChargeResultRequest {
  status: 'captured' | 'failed';
  provider_ref?: string;
}

export interface RefundRequest {
  /** Sin monto = devolución total. */
  amount?: number;
}
