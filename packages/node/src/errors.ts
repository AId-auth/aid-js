import type { ErrorCode } from './types.ts';

/**
 * Todo error del SDK. `code` es siempre uno de la tabla de `specs/contrato.md`.
 *
 * Fail-closed: si Aid no responde, se demora más que el timeout o responde algo que no se
 * entiende, se lanza `provider_unavailable` (503). La tienda no debe despachar. Puede
 * reintentar con el mismo `orderId`: Aid devuelve el mismo charge sin cobrar dos veces.
 */
export class AidError extends Error {
  readonly code: ErrorCode;
  /** HTTP status de la respuesta de Aid (503 cuando Aid no respondió). */
  readonly status: number;
  /** Código del proveedor (ej. Transbank -97) cuando viene en un `payment_failed`. */
  readonly providerCode: string | null;
  /**
   * En `rate_limited` (429): segundos que pide Aid antes de reintentar (header `Retry-After` o `RateLimit`).
   * null si Aid no lo dice o en otros errores.
   */
  readonly retryAfterSeconds: number | null;

  constructor(code: ErrorCode, message: string, status: number, providerCode: string | null = null, retryAfterSeconds: number | null = null) {
    super(message);
    this.name = 'AidError';
    this.code = code;
    this.status = status;
    this.providerCode = providerCode;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export const isAidError = (e: unknown): e is AidError => e instanceof AidError;
