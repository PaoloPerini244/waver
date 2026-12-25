import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useUserActive } from './idle.ts';
import {
  agendaBookingSchema,
  availabilitySchema,
  bookingSchema,
  createdBookingSchema,
  customerSchema,
  publicBusinessSchema,
  type AgendaBooking,
  type CreateBookingInput,
  type RescheduleInput,
  type StaffBookingInput,
} from '@waver/shared';
import { z } from 'zod';
import { apiRequest } from './client.ts';

const page = <T extends z.ZodType>(item: T) =>
  z.object({ data: z.array(item), nextCursor: z.string().nullable() });
const agendaSchema = z.object({
  data: z.array(agendaBookingSchema),
  date: z.string(),
  serverTime: z.string(),
});
const reassignResultSchema = z.object({ moved: z.number(), failed: z.array(agendaBookingSchema) });

export function usePublicBusiness(slug: string) {
  return useQuery({
    queryKey: ['public-business', slug],
    queryFn: () => apiRequest(`/public/businesses/${slug}`, { schema: publicBusinessSchema }),
    retry: false,
  });
}

/** De quién se piden los horarios: la página pública, o el panel (sin la antelación del cliente). */
export type AvailabilitySource =
  { slug: string } | { businessId: string; exceptBookingId?: string };

/** Horarios libres de un servicio entre dos fechas locales (`YYYY-MM-DD`). */
export function useAvailability(
  source: AvailabilitySource,
  params: {
    serviceId?: string | undefined;
    resourceId?: string | undefined;
    from: string;
    to: string;
  },
) {
  const { serviceId, resourceId, from, to } = params;
  return useQuery({
    queryKey: ['availability', source, serviceId, resourceId, from, to],
    enabled: serviceId !== undefined,
    queryFn: () => {
      const query = new URLSearchParams({ serviceId: serviceId ?? '', from, to });
      if (resourceId) query.set('resourceId', resourceId);
      if ('businessId' in source && source.exceptBookingId) {
        query.set('exceptBookingId', source.exceptBookingId);
      }
      const base =
        'slug' in source ? `/public/businesses/${source.slug}` : `/businesses/${source.businessId}`;
      return apiRequest(`${base}/availability?${query.toString()}`, {
        schema: availabilitySchema,
      });
    },
  });
}

/** Reservar sin cuenta: la clave de idempotencia es una por intento y se reusa si se reintenta. */
export function useCreateBooking() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      input,
      idempotencyKey,
    }: {
      input: CreateBookingInput;
      idempotencyKey: string;
    }) =>
      apiRequest('/public/bookings', {
        method: 'POST',
        body: input,
        headers: { 'Idempotency-Key': idempotencyKey },
        schema: createdBookingSchema,
      }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['availability'] }),
  });
}

/** El token del enlace del mail viaja en una cabecera, no en la URL de la API (ver 🔐 Seguridad). */
export const bookingTokenHeader = (token: string) => ({ 'X-Booking-Token': token });

export function useBookingByToken(token: string) {
  return useQuery({
    queryKey: ['booking-token', token],
    queryFn: () =>
      apiRequest('/public/booking', { schema: bookingSchema, headers: bookingTokenHeader(token) }),
    enabled: token !== '',
    retry: false,
  });
}

export function useCancelByToken(token: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      apiRequest('/public/booking/cancel', {
        method: 'POST',
        body: {},
        schema: bookingSchema,
        headers: bookingTokenHeader(token),
      }),
    onSuccess: (booking) => queryClient.setQueryData(['booking-token', token], booking),
  });
}

type AgendaDay = z.infer<typeof agendaSchema> & {
  /** Última lectura entera (ms): `since` no avisa de los turnos que se fueron a otro día. */
  fullAt: number;
};
const AGENDA_FULL_MS = 5 * 60_000;

/** Suma a lo que ya había lo que cambió, por id y en orden de horario. */
export function mergeAgenda(previous: AgendaBooking[], changed: AgendaBooking[]) {
  const byId = new Map(previous.map((b) => [b.id, b]));
  for (const booking of changed) byId.set(booking.id, booking);
  return [...byId.values()].sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}

/**
 * Agenda de un día. Consulta cada 45 s (solo con la pestaña visible, D22, y mientras alguien la use, D59) pidiendo solo lo que
 * cambió desde la última vez (`since`) y lo mezcla con lo que ya tenía. Cada 5 minutos, y después
 * de mover turnos, la lee entera para sacar los que pasaron a otro día o recurso.
 */
export function useAgenda(businessId: string, date: string, resourceId: string | undefined) {
  const queryClient = useQueryClient();
  const queryKey = ['agenda', businessId, date, resourceId] as const;
  const active = useUserActive();
  return useQuery({
    queryKey,
    refetchInterval: active ? 45_000 : false,
    refetchOnWindowFocus: true,
    queryFn: async (): Promise<AgendaDay> => {
      const previous = queryClient.getQueryData<AgendaDay>(queryKey);
      const startedAt = Date.now();
      const partial = previous && startedAt - previous.fullAt < AGENDA_FULL_MS;
      const query = new URLSearchParams({ date });
      if (resourceId) query.set('resourceId', resourceId);
      if (partial) query.set('since', previous.serverTime);
      const fresh = await apiRequest(`/businesses/${businessId}/bookings?${query.toString()}`, {
        schema: agendaSchema,
      });
      return partial
        ? { ...fresh, data: mergeAgenda(previous.data, fresh.data), fullAt: previous.fullAt }
        : { ...fresh, fullAt: startedAt };
    },
  });
}

export function useAgendaActions(businessId: string) {
  const queryClient = useQueryClient();
  const base = `/businesses/${businessId}/bookings`;
  // Lo cambiado vuelve en la próxima consulta con `since`; se fuerza para verlo ya.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['agenda', businessId] });
  // Un turno movido puede salir del día o del recurso que se mira: se vuelve a leer entera.
  const refreshAll = () => {
    queryClient.setQueriesData<AgendaDay>(
      { queryKey: ['agenda', businessId] },
      (day) => day && { ...day, fullAt: 0 },
    );
    return refresh();
  };
  const useAction = (name: 'cancel' | 'complete' | 'no-show') =>
    useMutation({
      mutationFn: (id: string) =>
        apiRequest(`${base}/${id}/${name}`, {
          method: 'POST',
          body: {},
          schema: agendaBookingSchema,
        }),
      onSuccess: refresh,
    });
  return {
    cancel: useAction('cancel'),
    complete: useAction('complete'),
    noShow: useAction('no-show'),
    notes: useMutation({
      mutationFn: ({ id, internalNotes }: { id: string; internalNotes: string | null }) =>
        apiRequest(`${base}/${id}/notes`, {
          method: 'PATCH',
          body: { internalNotes },
          schema: agendaBookingSchema,
        }),
      onSuccess: refresh,
    }),
    create: useMutation({
      mutationFn: (input: StaffBookingInput) =>
        apiRequest(base, { method: 'POST', body: input, schema: agendaBookingSchema }),
      onSuccess: refresh,
    }),
    reschedule: useMutation({
      mutationFn: ({ id, input }: { id: string; input: RescheduleInput }) =>
        apiRequest(`${base}/${id}/reschedule`, {
          method: 'POST',
          body: input,
          schema: agendaBookingSchema,
        }),
      onSuccess: refreshAll,
    }),
    /** Pasa los turnos futuros de un recurso a otro; devuelve los que no se pudieron mover. */
    reassign: useMutation({
      mutationFn: (input: { fromResourceId: string; toResourceId: string }) =>
        apiRequest(`${base}/reassign`, {
          method: 'POST',
          body: input,
          schema: reassignResultSchema,
        }),
      onSuccess: refreshAll,
    }),
  };
}

/** Clientes del negocio, de a 50 (`fetchNextPage` trae los siguientes). */
export function useCustomers(businessId: string, query: string) {
  return useInfiniteQuery({
    queryKey: ['customers', businessId, query],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ limit: '50' });
      if (query) params.set('query', query);
      if (pageParam) params.set('cursor', pageParam);
      return apiRequest(`/businesses/${businessId}/customers?${params.toString()}`, {
        schema: page(customerSchema),
      });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useCustomerActions(businessId: string) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['customers', businessId] });
  return {
    setBlocked: useMutation({
      mutationFn: ({ id, blocked }: { id: string; blocked: boolean }) =>
        apiRequest(`/businesses/${businessId}/customers/${id}/${blocked ? 'block' : 'unblock'}`, {
          method: 'POST',
        }),
      onSuccess: refresh,
    }),
    setNotes: useMutation({
      mutationFn: ({ id, notes }: { id: string; notes: string | null }) =>
        apiRequest(`/businesses/${businessId}/customers/${id}`, {
          method: 'PATCH',
          body: { notes },
        }),
      onSuccess: refresh,
    }),
  };
}
