# @aid-auth/node

SDK de Aid para tiendas. Cobra compras que hace un agente de IA con el permiso de la persona, sin manejar tarjetas.

```ts
import { Aid, AidError } from '@aid-auth/node';

const aid = new Aid(); // usa AID_SECRET_KEY y AID_API_URL

// Modo B: Aid cobra (por defecto)
const charge = await aid.charges.create({ token, amount: 34990, orderId, description, cart });
if (charge.status === 'captured') despachar(orderId);

// Modo A: la tienda cobra con su pasarela
const r = await aid.verify({ token, amount: 34990, orderId, description, cart }); // reserva
await aid.charges.reportResult(r.id, { status: ok ? 'captured' : 'failed' });

// Devoluciones y consulta
await aid.charges.refund(charge.id, { amount: 10000, idempotencyKey: `refund:${orderId}:1` }); // sin monto = total
await aid.charges.retrieve(charge.id);

// Webhooks: pasar el body crudo
const event = aid.webhooks.verify(rawBody, req.headers['aid-signature'], process.env.AID_WEBHOOK_SECRET!);
```

## Errores
Todo error es un `AidError` con `code` de la tabla de `specs/contrato.md` (`grant_exceeded`, `grant_revoked`, `token_invalid`, ...), `status` HTTP y `providerCode` cuando Aid lo manda.

**Fail-closed.** Si Aid no responde a tiempo (55 s por defecto en `charges.create` y `charges.refund`, porque Aid puede esperar hasta 45 s al banco, y 3 s en lo demás; `timeoutMs` cambia todas), hay error de red o la respuesta no se entiende, se lanza `provider_unavailable` (503). No despaches. Tu backend puede reintentar con el mismo `orderId` y los mismos datos (token incluido): va como `Idempotency-Key` y Aid no cobra dos veces.

**Límites de Aid.** Con `rate_limited` (429), Aid no procesó nada (no cobró ni gastó el token): reintenta con el mismo `orderId` después de `err.retryAfterSeconds` segundos (viene de `Retry-After` o `RateLimit`; `null` si Aid no lo dice). Con `payload_too_large` (413) el body supera el límite de Aid, normalmente por un carrito enorme: reintentar igual no sirve.

**Devoluciones.** Pasa siempre un `idempotencyKey` (una por devolución que quieras hacer) y reintenta con la misma: Aid nunca devuelve dos veces. Si responde `provider_unavailable` con la devolución en revisión, el banco no confirmó: no la pidas con otra clave, porque podría devolverse dos veces. Si responde `payment_failed`, el banco la rechazó y puedes pedirla de nuevo.

## Desarrollo
```sh
corepack pnpm install
corepack pnpm --filter @aid-auth/node test
corepack pnpm --filter @aid-auth/node build
```

Los tipos están copiados del contrato en `src/types.ts` hasta que exista `@aid-auth/types`.

## Publicar en npm
Hace falta la organización `@aid-auth` en npm (el nombre estaba libre el 2026-12-05) y una cuenta con permiso de publicar.
```sh
npm login
cd packages/node
npm version patch           # 0.1.0 → 0.1.1
corepack pnpm publish       # corre tests y build antes (prepublishOnly), sale público
```
Después, en `ecommerce`, cambiar `"@aid-auth/node": "link:../aid-js/packages/node"` por `"^0.1.0"`. Probado: la tienda compila con el paquete instalado desde el tarball y sin `../aid-js` al lado, como en Vercel.
