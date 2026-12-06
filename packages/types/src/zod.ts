// Schemas zod del contrato. `test/sync.test.ts` revisa en compilación que coincidan con los tipos de `index.ts`.
// Uso: `import { Charge } from '@aid-auth/types/zod'` (requiere zod ^4).
import { z } from 'zod';
import {
  CHARGE_MODES,
  CHARGE_STATUSES,
  ERROR_CODES,
  EVENT_TYPES,
  GRANT_REQUEST_STATUSES,
  GRANT_STATUSES,
  PAYMENT_METHOD_STATUSES,
  PROVIDER_IDS,
  type ErrorCode as ErrorCodeT,
} from './index.ts';

const Amount = z.number().int().positive();
const Iso = z.string().datetime();
const Currency = z.literal('CLP');

export const GrantRequestStatus = z.enum(GRANT_REQUEST_STATUSES);
export const GrantStatus = z.enum(GRANT_STATUSES);
export const ChargeStatus = z.enum(CHARGE_STATUSES);
export const ChargeMode = z.enum(CHARGE_MODES);
export const ProviderId = z.enum(PROVIDER_IDS);
export const PaymentMethodStatus = z.enum(PAYMENT_METHOD_STATUSES);
export const EventType = z.enum(EVENT_TYPES);
export const ErrorCode = z.enum(ERROR_CODES as [ErrorCodeT, ...ErrorCodeT[]]);

export const ErrorBody = z
  .object({ error: z.looseObject({ code: z.string(), message: z.string() }) })
  .meta({ id: 'Error' });

export const User = z.object({ id: z.string(), email: z.string().email(), name: z.string() }).meta({ id: 'User' });

export const Agent = z.object({ id: z.string(), name: z.string(), created_at: Iso }).meta({ id: 'Agent' });

export const GrantRequest = z
  .object({
    id: z.string(),
    status: GrantRequestStatus,
    description: z.string(),
    max_amount: Amount,
    currency: Currency,
    duration_seconds: z.number().int().positive(),
    merchant_id: z.string().nullable(),
    grant_id: z.string().nullable(),
    created_at: Iso,
    expires_at: Iso,
  })
  .meta({ id: 'GrantRequest' });

export const Grant = z
  .object({
    id: z.string(),
    user_id: z.string(),
    agent_id: z.string(),
    status: GrantStatus,
    description: z.string(),
    max_amount: Amount,
    spent: z.number().int(),
    remaining: z.number().int(),
    currency: Currency,
    merchant_id: z.string().nullable(),
    created_at: Iso,
    expires_at: Iso,
    revoked_at: Iso.nullable(),
  })
  .meta({ id: 'Grant' });

export const CartItem = z
  .object({ name: z.string(), quantity: z.number().int().positive(), unit_amount: z.number().int() })
  .meta({ id: 'CartItem' });

export const Charge = z
  .object({
    id: z.string(),
    merchant_id: z.string(),
    grant_id: z.string(),
    order_id: z.string(),
    mode: ChargeMode,
    status: ChargeStatus,
    amount: Amount,
    refunded_amount: z.number().int(),
    currency: Currency,
    provider: ProviderId.nullable(),
    provider_ref: z.string().nullable(),
    cart: z.array(CartItem),
    failure_code: z.string().nullable(),
    reserved_until: Iso.nullable(),
    created_at: Iso,
  })
  .meta({ id: 'Charge' });

export const Merchant = z
  .object({ id: z.string(), name: z.string(), domain: z.string(), logo_url: z.string().nullable() })
  .meta({ id: 'Merchant' });

export const PaymentMethod = z
  .object({
    id: z.string(),
    provider: ProviderId,
    status: PaymentMethodStatus,
    card_brand: z.string().nullable(),
    card_last4: z.string().nullable(),
  })
  .meta({ id: 'PaymentMethod' });

export const AidTokenClaims = z.object({
  iss: z.string(),
  sub: z.string(),
  act: z.object({ sub: z.string() }),
  aud: z.string(),
  grant_id: z.string(),
  max_amount: z.number().int(),
  currency: Currency,
  jti: z.string(),
  iat: z.number().int(),
  exp: z.number().int(),
});

export const WebhookEvent = z
  .object({ id: z.string(), type: EventType, created_at: Iso, data: z.object({ charge: Charge }) })
  .meta({ id: 'WebhookEvent' });

// ---------- Requests ----------

export const ApproveOptionsRequest = z.object({
  max_amount: Amount.optional(),
  duration_seconds: z.number().int().positive().optional(),
});
export const ApproveRequest = ApproveOptionsRequest.extend({ assertion: z.unknown().optional() });

export const CreatePaymentMethodRequest = z.object({ provider: ProviderId });
export const CreatePaymentMethodResponse = z.object({
  payment_method_id: z.string(),
  redirect_url: z.string(),
  form_fields: z.record(z.string(), z.string()).optional(),
});
export const MeResponse = z.object({ user: User, payment_methods: z.array(PaymentMethod) });

export const AgentGrantRequestRequest = z.object({
  description: z.string().min(1).max(500),
  max_amount: Amount,
  duration_seconds: z.number().int().positive().max(24 * 3600),
  merchant_domain: z.string().optional(),
});
export const AgentTokenRequest = z.object({ merchant_domain: z.string() });
export const AgentTokenResponse = z.object({ token: z.string(), expires_at: Iso, merchant: Merchant });

export const ChargeRequest = z.object({
  token: z.string(),
  amount: Amount,
  currency: Currency.optional(),
  order_id: z.string().min(1).max(64),
  description: z.string().max(500).optional(),
  cart: z.array(CartItem).optional(),
});
export const ChargeResultRequest = z.object({
  status: z.enum(['captured', 'failed']),
  provider_ref: z.string().optional(),
});
export const RefundRequest = z.object({ amount: Amount.optional() });
