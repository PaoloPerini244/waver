export interface Attempt {
  signature: string;
  key: string;
}

/**
 * Clave de idempotencia del pedido: la misma mientras no cambie lo que se manda (reintentar tras un
 * corte de red no reserva dos veces) y una nueva si cambió algo.
 */
export function attemptKey(previous: Attempt | null, input: unknown): Attempt {
  const signature = JSON.stringify(input);
  return previous?.signature === signature ? previous : { signature, key: crypto.randomUUID() };
}
