import type { AidEvent, Charge, WireCharge, WireEvent } from './types.ts';

// Contrato: snake_case en el cable, camelCase en el SDK.

export function toCharge(c: WireCharge): Charge {
  return {
    id: c.id,
    merchantId: c.merchant_id,
    grantId: c.grant_id,
    orderId: c.order_id,
    mode: c.mode,
    status: c.status,
    amount: c.amount,
    refundedAmount: c.refunded_amount,
    currency: c.currency,
    provider: c.provider,
    providerRef: c.provider_ref,
    cart: (c.cart ?? []).map((i) => ({ name: i.name, quantity: i.quantity, unitAmount: i.unit_amount })),
    failureCode: c.failure_code,
    reservedUntil: c.reserved_until,
    createdAt: c.created_at,
  };
}

export function toEvent(e: WireEvent): AidEvent {
  return { id: e.id, type: e.type, createdAt: e.created_at, data: { charge: toCharge(e.data.charge) } };
}

/** Lo mínimo para confiar en que la respuesta es un `Charge`. Si no, fail-closed. */
export function looksLikeCharge(x: unknown): x is WireCharge {
  if (!x || typeof x !== 'object') return false;
  const c = x as Record<string, unknown>;
  return typeof c.id === 'string' && typeof c.status === 'string' && Number.isInteger(c.amount) && typeof c.order_id === 'string';
}
