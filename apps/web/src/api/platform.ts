import { queryOptions, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import {
  platformAuditRowSchema,
  platformBusinessRowSchema,
  platformBusinessSchema,
  platformOperationSchema,
  platformPageSchema,
  platformPrivacySchema,
  platformSecuritySchema,
  platformSummarySchema,
  platformUserRowSchema,
} from '@waver/shared';
import type { z } from 'zod';
import { apiRequest } from './client.ts';

/** Resumen de toda la plataforma (solo `PLATFORM_ADMINS` con segundo factor). */
export function usePlatformSummary() {
  return useQuery({
    queryKey: ['platform', 'summary'],
    queryFn: () => apiRequest('/platform/summary', { schema: platformSummarySchema }),
    retry: false,
  });
}

/** Lista paginada por cursor («Cargar más»), con búsqueda o filtros. */
function usePlatformList<T extends z.ZodType>(
  path: string,
  item: T,
  filters: Record<string, string | undefined>,
) {
  return useInfiniteQuery({
    queryKey: ['platform', path, filters],
    initialPageParam: '',
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '20' });
      for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
      if (pageParam) params.set('cursor', pageParam);
      return apiRequest(`/platform/${path}?${params.toString()}`, {
        schema: platformPageSchema(item),
      });
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
}

export const usePlatformBusinesses = (query: string) =>
  usePlatformList('businesses', platformBusinessRowSchema, { query });

export const usePlatformUsers = (query: string) =>
  usePlatformList('users', platformUserRowSchema, { query });

/** Filtros de la auditoría (vacíos: sin filtrar). */
export interface PlatformAuditFilters {
  scope?: 'business' | 'platform' | undefined;
  actor?: string | undefined;
  action?: string | undefined;
  businessId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
}

export const usePlatformAudit = (filters: PlatformAuditFilters) =>
  usePlatformList('audit', platformAuditRowSchema, { ...filters });

function usePlatformRead<T>(path: string, schema: z.ZodType<T>) {
  return useQuery({
    queryKey: ['platform', path],
    queryFn: () => apiRequest(`/platform/${path}`, { schema }),
    retry: false,
  });
}

export const usePlatformSecurity = () => usePlatformRead('security', platformSecuritySchema);
export const usePlatformOperation = () => usePlatformRead('operation', platformOperationSchema);
export const usePlatformPrivacy = () => usePlatformRead('privacy', platformPrivacySchema);

/** Detalle de un negocio; la lista lo pide antes de navegar (prefetch) para que el detalle llegue listo. */
export const platformBusinessQuery = (id: string) =>
  queryOptions({
    queryKey: ['platform', 'business', id],
    queryFn: () => apiRequest(`/platform/businesses/${id}`, { schema: platformBusinessSchema }),
    retry: false,
    staleTime: 30_000,
  });

export function usePlatformBusiness(id: string) {
  return useQuery(platformBusinessQuery(id));
}
