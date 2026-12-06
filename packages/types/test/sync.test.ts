import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { z } from 'zod';
import type * as T from '../src/index.ts';
import { ERROR_CODES, ERROR_STATUS } from '../src/index.ts';
import * as Z from '../src/zod.ts';

// Si un tipo y su schema se separan, `pnpm typecheck` falla aquí.
type Equal<A, B> = (<X>() => X extends A ? 1 : 2) extends <X>() => X extends B ? 1 : 2 ? true : false;
type Assert<_ extends true> = true;

export type _Sync = [
  Assert<Equal<z.infer<typeof Z.User>, T.User>>,
  Assert<Equal<z.infer<typeof Z.Agent>, T.Agent>>,
  Assert<Equal<z.infer<typeof Z.GrantRequest>, T.GrantRequest>>,
  Assert<Equal<z.infer<typeof Z.Grant>, T.Grant>>,
  Assert<Equal<z.infer<typeof Z.CartItem>, T.CartItem>>,
  Assert<Equal<z.infer<typeof Z.Charge>, T.Charge>>,
  Assert<Equal<z.infer<typeof Z.Merchant>, T.Merchant>>,
  Assert<Equal<z.infer<typeof Z.PaymentMethod>, T.PaymentMethod>>,
  Assert<Equal<z.infer<typeof Z.AidTokenClaims>, T.AidTokenClaims>>,
  Assert<Equal<z.infer<typeof Z.WebhookEvent>, T.WebhookEvent>>,
  Assert<Equal<z.infer<typeof Z.ErrorCode>, T.ErrorCode>>,
  Assert<Equal<z.infer<typeof Z.ApproveOptionsRequest>, T.ApproveOptionsRequest>>,
  Assert<Equal<z.infer<typeof Z.ApproveRequest>, T.ApproveRequest>>,
  Assert<Equal<z.infer<typeof Z.CreatePaymentMethodRequest>, T.CreatePaymentMethodRequest>>,
  Assert<Equal<z.infer<typeof Z.CreatePaymentMethodResponse>, T.CreatePaymentMethodResponse>>,
  Assert<Equal<z.infer<typeof Z.MeResponse>, T.MeResponse>>,
  Assert<Equal<z.infer<typeof Z.AgentGrantRequestRequest>, T.AgentGrantRequestRequest>>,
  Assert<Equal<z.infer<typeof Z.AgentTokenRequest>, T.AgentTokenRequest>>,
  Assert<Equal<z.infer<typeof Z.AgentTokenResponse>, T.AgentTokenResponse>>,
  Assert<Equal<z.infer<typeof Z.ChargeRequest>, T.ChargeRequest>>,
  Assert<Equal<z.infer<typeof Z.ChargeResultRequest>, T.ChargeResultRequest>>,
  Assert<Equal<z.infer<typeof Z.RefundRequest>, T.RefundRequest>>,
];

test('cada código de error tiene status', () => {
  assert.equal(ERROR_CODES.length, 19);
  for (const code of ERROR_CODES) assert.ok(ERROR_STATUS[code] >= 400);
});

test('ChargeRequest aplica los límites del contrato', () => {
  assert.ok(Z.ChargeRequest.safeParse({ token: 't', amount: 25000, order_id: 'ord_1' }).success);
  assert.ok(!Z.ChargeRequest.safeParse({ token: 't', amount: 10.5, order_id: 'ord_1' }).success, 'CLP entero');
  assert.ok(!Z.ChargeRequest.safeParse({ token: 't', amount: 1, order_id: 'x'.repeat(65) }).success, 'order_id <= 64');
});
