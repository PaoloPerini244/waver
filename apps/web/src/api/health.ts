import { healthReadySchema, type HealthReady } from '@waver/shared';

export async function fetchHealthReady(): Promise<HealthReady> {
  const res = await fetch('/api/v1/health/ready');
  if (!res.ok) throw new Error(`La API respondió ${res.status}`);
  return healthReadySchema.parse(await res.json());
}
