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
pnpm start                       # http://localhost:3333/mcp, pide OAuth con la API de Aid
AID_DEV_NO_AUTH=1 pnpm start     # sin OAuth, contra la API mock de aid-core (que no emite tokens)
claude mcp add --transport http aid http://localhost:3333/mcp
```

| Variable | Para qué |
|---|---|
| `AID_API_URL` | API de Aid (por defecto `http://localhost:3000`, la API mock de `aid-core`) |
| `MCP_RESOURCE_URL` | La URL pública del MCP tal como se pega en Claude, terminada en `/mcp` (por defecto `http://localhost:3333/mcp`). Tiene que ser **la misma** `MCP_RESOURCE_URL` de la API: es el `aud` de los tokens. Obligatoria en producción |
| `AID_ISSUER` | El `iss` de los tokens, igual letra por letra al `AID_ISSUER` de la API. Por defecto `AID_API_URL`. De ahí salen también las claves: `<AID_ISSUER sin barra final>/.well-known/jwks.json`, con su path si tiene. Obligatoria y con `https` en producción |
| `PORT` | Puerto del MCP (por defecto 3333) |
| `AID_DEV_NO_AUTH=1` | Solo en local: no pide token y llama a la API sin `Authorization` (la mock no revisa; la real con `AUTH_STUB=true` usa `agt_demo`). El MCP no parte con `NODE_ENV=production` (el `Dockerfile` ya lo fija) ni si `MCP_RESOURCE_URL` no es `localhost`, `127.0.0.1` o `[::1]` |
| `AID_DEV_ALLOW_LOCALHOST=1` | Solo en local: deja abrir tiendas en `localhost`, como la tienda demo. Sin esto se rechaza toda dirección interna |

## Conectarlo en Claude (OAuth)
Aid es el servidor de autorización (kb/specs/contrato.md, "Conexión del MCP con OAuth"). El MCP solo verifica el token:

1. Claude llama a `/mcp` sin token y recibe `401` con `WWW-Authenticate: Bearer resource_metadata="<MCP>/.well-known/oauth-protected-resource/mcp", scope="aid:agent"`.
2. Lee esa metadata (RFC 9728), ve que el servidor de autorización es `AID_ISSUER` y hace el flujo OAuth con la API: la persona entra con su passkey en la app y aprueba en `/conectar`.
3. Cada llamada a `/mcp` trae `Authorization: Bearer <token>`. El MCP lo verifica igual que la API (ES256 con el JWKS de Aid, `typ` `at+jwt`, `iss`, `aud` = `MCP_RESOURCE_URL`, `exp`, `sub`, `jti`, `agent_id` y `client_id`; además el scope `aid:agent`, si falta responde `403 insufficient_scope`) y manda **el mismo token** a `/agent/*`, donde la API saca quién es el agente. Token malo o vencido: `401` con `error="invalid_token"` y Claude lo renueva solo. Si no se pueden leer las claves de Aid: `503`.

`browse_store` no consulta la API, así que un agente desconectado puede seguir viendo productos hasta que venza su token (15 min), aunque no puede pedir permisos ni comprar.

Para agregarlo:
- claude.ai o Claude Desktop: Configuración → Conectores → Agregar conector personalizado → la URL de `MCP_RESOURCE_URL`.
- Claude Code: `claude mcp add --transport http aid <MCP_RESOURCE_URL>` y después `/mcp` → Authenticate.
- MCP Inspector u otro cliente web: `/mcp` responde CORS (`OPTIONS` da `204` sin token y los `401` exponen `WWW-Authenticate`).

En la API tienen que calzar: `MCP_RESOURCE_URL` (la misma del MCP), `AID_ISSUER` (su URL pública) y `APP_URL` (la app con `/conectar`). Con `AUTH_STUB=false`, la API exige el token en `/agent/*`.

Para Playwright en local: `npx playwright install chromium`. En Railway se usa el `Dockerfile`, que ya trae Chromium.

## Códigos propios del MCP
Además de los códigos de error del contrato, `pay_at_store` y las otras tools pueden responder:

| Código | Qué pasó | ¿Se reintenta? |
|---|---|---|
| `unknown` | La tienda pudo haber cobrado (timeout, 5xx, respuesta ilegible o `provider_unavailable`) | No. Mirar `remaining` con `get_permission_status` |
| `store_unreachable` | No se llegó a la tienda (redirección, DNS, conexión, TLS). No se cobró nada | Sí |
| `aid_unavailable` | La API de Aid no respondió JSON o no entregó un token válido. No se cobró nada | Sí |

## Pendiente
- Si la API responde 401 a mitad de una tool (la persona desconectó el agente o venció su token), el MCP lo devuelve como error de la tool (`unauthorized`, con un mensaje que le dice al modelo que pida reconectar Aid) y no como 401 HTTP, así que Claude no ofrece reconectar solo. El contrato pide el 401: el transporte ya mandó el 200 cuando la tool llama a la API.
- Descubrir tiendas con Aid por `/.well-known/agent-actions.json` cuando el SDK lo publique.
