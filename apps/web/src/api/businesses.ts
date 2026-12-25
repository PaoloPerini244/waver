import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  businessDetailSchema,
  businessSchema,
  customFieldSchema,
  invitationSchema,
  memberSchema,
  membershipSchema,
  photoUploadSchema,
  resourceSchema,
  serviceSchema,
  settingsSchema,
  timeOffSchema,
  weeklyAvailabilitySchema,
  type CreateBusinessInput,
  type CustomFieldInput,
  type InvitationInput,
  type ResourceInput,
  type ServiceInput,
  type TimeOffInput,
  type UpdateBusinessInput,
  type UpdateSettingsInput,
  type WeeklyAvailability,
} from '@waver/shared';
import { z } from 'zod';
import { apiRequest } from './client.ts';

const list = <T extends z.ZodType>(item: T) => z.object({ data: z.array(item) });
const keys = {
  business: (id: string) => ['business', id] as const,
  part: (id: string, part: string) => ['business', id, part] as const,
};

export function useCreateBusiness() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateBusinessInput) =>
      apiRequest('/businesses', { method: 'POST', body: input, schema: businessDetailSchema }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useAcceptInvitation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) =>
      apiRequest('/invitations/accept', {
        method: 'POST',
        body: { token },
        schema: membershipSchema,
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['me'] }),
  });
}

export function useBusiness(id: string) {
  return useQuery({
    queryKey: keys.business(id),
    queryFn: () => apiRequest(`/businesses/${id}`, { schema: businessDetailSchema }),
    retry: false,
  });
}

/** Lectura de una parte del negocio (`/businesses/:id/<path>`). */
function usePart<T>(id: string, path: string, schema: z.ZodType<T>, enabled = true) {
  return useQuery({
    queryKey: keys.part(id, path),
    queryFn: () => apiRequest(`/businesses/${id}${path}`, { schema }),
    enabled,
  });
}

export const useSettings = (id: string) => usePart(id, '/settings', settingsSchema);
export const useServices = (id: string) => usePart(id, '/services', list(serviceSchema));
export const useResources = (id: string) => usePart(id, '/resources', list(resourceSchema));
export const useCustomFields = (id: string) =>
  usePart(id, '/custom-fields', list(customFieldSchema));
export const useTimeOff = (id: string) => usePart(id, '/time-off', list(timeOffSchema));
export const useMembers = (id: string, enabled: boolean) =>
  usePart(id, '/members', list(memberSchema), enabled);
export const useInvitations = (id: string, enabled: boolean) =>
  usePart(id, '/invitations', list(invitationSchema), enabled);
export const useAvailability = (id: string, resourceId: string) =>
  usePart(id, `/resources/${resourceId}/availability`, weeklyAvailabilitySchema);

/** Cambio sobre el negocio: al terminar, vuelve a pedir todo lo del negocio. */
function useBusinessMutation<Input, Output>(id: string, fn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: keys.business(id) }),
  });
}

type Method = 'POST' | 'PATCH' | 'PUT' | 'DELETE';
const send = (id: string, method: Method) => (path: string, body?: unknown) =>
  apiRequest(`/businesses/${id}${path}`, { method, body });

export function useBusinessActions(id: string) {
  const queryClient = useQueryClient();
  const post = send(id, 'POST');
  const patch = send(id, 'PATCH');
  const put = send(id, 'PUT');
  const del = send(id, 'DELETE');
  return {
    update: useBusinessMutation(id, async (input: UpdateBusinessInput) => {
      const business = await apiRequest(`/businesses/${id}`, {
        method: 'PATCH',
        body: input,
        schema: businessSchema,
      });
      await queryClient.invalidateQueries({ queryKey: ['me'] });
      return business;
    }),
    updateSettings: useBusinessMutation(id, (input: UpdateSettingsInput) =>
      patch('/settings', input),
    ),
    saveService: useBusinessMutation(id, ({ id: sid, ...input }: ServiceInput & { id?: string }) =>
      sid ? patch(`/services/${sid}`, input) : post('/services', input),
    ),
    archiveService: useBusinessMutation(id, (sid: string) => post(`/services/${sid}/archive`)),
    saveResource: useBusinessMutation(
      id,
      ({ id: rid, ...input }: ResourceInput & { id?: string }) =>
        apiRequest(`/businesses/${id}/resources${rid ? `/${rid}` : ''}`, {
          method: rid ? 'PATCH' : 'POST',
          body: input,
          schema: resourceSchema,
        }),
    ),
    setResourceServices: useBusinessMutation(
      id,
      ({ resourceId, serviceIds }: { resourceId: string; serviceIds: string[] }) =>
        put(`/resources/${resourceId}/services`, { serviceIds }),
    ),
    archiveResource: useBusinessMutation(id, (rid: string) => post(`/resources/${rid}/archive`)),
    setAvailability: useBusinessMutation(
      id,
      ({ resourceId, ...weekly }: WeeklyAvailability & { resourceId: string }) =>
        put(`/resources/${resourceId}/availability`, weekly),
    ),
    saveCustomField: useBusinessMutation(
      id,
      ({ id: fid, ...input }: CustomFieldInput & { id?: string }) =>
        fid
          ? patch(`/custom-fields/${fid}`, {
              label: input.label,
              required: input.required,
              ...(input.options && { options: input.options }),
            })
          : post('/custom-fields', input),
    ),
    archiveCustomField: useBusinessMutation(id, (fid: string) =>
      post(`/custom-fields/${fid}/archive`),
    ),
    saveTimeOff: useBusinessMutation(id, ({ id: tid, ...input }: TimeOffInput & { id?: string }) =>
      tid ? put(`/time-off/${tid}`, input) : post('/time-off', input),
    ),
    deleteTimeOff: useBusinessMutation(id, (tid: string) => del(`/time-off/${tid}`)),
    invite: useBusinessMutation(id, (input: InvitationInput) => post('/invitations', input)),
    revokeInvitation: useBusinessMutation(id, (iid: string) => del(`/invitations/${iid}`)),
    updateMember: useBusinessMutation(
      id,
      ({
        userId,
        ...input
      }: {
        userId: string;
        role?: 'ADMIN' | 'STAFF';
        resourceId?: string | null;
      }) => patch(`/members/${userId}`, input),
    ),
    archiveMember: useBusinessMutation(id, (userId: string) => post(`/members/${userId}/archive`)),
    /** Pide la URL prefirmada, sube el archivo directo al almacenamiento y confirma. */
    uploadPhoto: useBusinessMutation(id, async (file: File) => {
      const upload = await apiRequest(`/businesses/${id}/photo/upload-url`, {
        method: 'POST',
        body: { contentType: file.type, sizeBytes: file.size },
        schema: photoUploadSchema,
      });
      const res = await fetch(upload.uploadUrl, {
        method: 'PUT',
        headers: upload.headers,
        body: file,
      });
      if (!res.ok) throw new Error('No se pudo subir la foto. Probá de nuevo.');
      return apiRequest(`/businesses/${id}/photo`, {
        method: 'POST',
        body: { fileId: upload.fileId },
        schema: businessSchema,
      });
    }),
  };
}
