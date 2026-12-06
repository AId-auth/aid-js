# @aid-auth/mcp

MCP de Aid para agentes de IA. Deja que el agente vea productos, le pida permiso de gasto a la persona y compre con ese permiso, sin ver nunca el token de pago.

| Tool | Qué hace |
|---|---|
| `browse_store` | Productos de una tienda. VTEX, Shopify y WooCommerce por su catálogo público; tiendas con Aid por `/api/products`; el resto con Playwright (respeta `robots.txt`, se presenta como `AidBot`) |
| `request_permission` | Le pide a la persona, en su teléfono, permiso para gastar un monto por un tiempo |
| `get_permission_status` | Si la persona aprobó y cuánto queda |
| `pay_at_store` | Compra en una tienda con Aid: pide el token a Aid y llama a `POST /api/aid/checkout` de la tienda |

## Correrlo

```sh
pnpm start                # http://localhost:3333/mcp
claude mcp add --transport http aid http://localhost:3333/mcp
```

| Variable | Para qué |
|---|---|
| `AID_API_URL` | API de Aid (por defecto `http://localhost:3000`, la API mock de `aid-core`) |
| `PORT` | Puerto del MCP (por defecto 3333) |
| `AID_DEV_ALLOW_LOCALHOST=1` | Solo en local: deja abrir tiendas en `localhost`, como la tienda demo. Sin esto se rechaza toda dirección interna |

Para Playwright en local: `npx playwright install chromium`. En Railway se usa el `Dockerfile`, que ya trae Chromium.

## Códigos propios del MCP
Además de los códigos de error del contrato, `pay_at_store` y las otras tools pueden responder:

| Código | Qué pasó | ¿Se reintenta? |
|---|---|---|
| `unknown` | La tienda pudo haber cobrado (timeout, 5xx, respuesta ilegible o `provider_unavailable`) | No. Mirar `remaining` con `get_permission_status` |
| `store_unreachable` | No se llegó a la tienda (redirección, DNS, conexión, TLS). No se cobró nada | Sí |
| `aid_unavailable` | La API de Aid no respondió JSON o no entregó un token válido. No se cobró nada | Sí |

## Pendiente
- OAuth con Claude (H3): hoy cualquiera puede llamar al MCP y la API mock no revisa quién es el agente.
- Descubrir tiendas con Aid por `/.well-known/agent-actions.json` cuando el SDK lo publique.
