# Imagen oficial de Playwright: trae Chromium y las librerías de Linux que necesita.
# Su versión tiene que ser la misma de playwright en pnpm-lock.yaml (hoy 1.65.2), si no, no encuentra el navegador.
FROM mcr.microsoft.com/playwright:v1.65.2-noble
WORKDIR /app
# La imagen trae Node 26, que ya no incluye corepack. Misma versión de pnpm que "packageManager" en package.json.
RUN npm install -g pnpm@12.26.0
# Se construye desde la raíz del repo porque el lockfile es del workspace.
COPY . .
RUN pnpm install --frozen-lockfile --prod --filter @aid-auth/mcp
WORKDIR /app/packages/mcp
# Con esto el MCP se niega a partir si alguien deja AID_DEV_NO_AUTH=1 en Railway.
ENV NODE_ENV=production
CMD ["node", "src/index.ts"]
