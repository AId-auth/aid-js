# aid-js
SDKs públicos de AId-auth: tipos, middleware para servidores, React y servidor MCP para agentes

## Docs para desarrolladores (H21)
- `spec/openapi.yaml`: endpoints de la tienda (`/charges`, `/verify`, result, refund, `GET /charges/:id`), errores y webhook. Sale de `kb/specs/contrato.md`.
- `docs/`: página en Mintlify con quickstart de 3 pasos (TypeScript, curl y Python), guías de errores, webhooks, modo A y pruebas contra la API mock, y la referencia generada del OpenAPI.

```sh
corepack pnpm docs:dev     # vista previa en http://localhost:3000
corepack pnpm docs:sync    # copia spec/openapi.yaml a docs/ (Mintlify no lee fuera de docs/)
corepack pnpm docs:check   # spec sincronizado + mint validate + links rotos
```

Para publicarla: conectar el repo en Mintlify con `docs/` como carpeta de la documentación.

