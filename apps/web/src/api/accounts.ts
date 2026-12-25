import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  meSchema,
  mfaChallengeSchema,
  mfaSetupSchema,
  mfaStatusSchema,
  recoveryCodesSchema,
  type ForgotPasswordInput,
  type LoginInput,
  type MfaDisableInput,
  type Me,
  type RegisterInput,
  type ResetPasswordInput,
  type UpdateMeInput,
} from '@waver/shared';
import { ApiError, apiRequest } from './client.ts';

const meKey = ['me'] as const;

/** Usuario de la sesión, o `null` si no inició sesión. */
export function useMe() {
  return useQuery({
    queryKey: meKey,
    queryFn: async (): Promise<Me | null> => {
      try {
        return await apiRequest('/me', { schema: meSchema });
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) return null;
        throw error;
      }
    },
    staleTime: 60_000,
    retry: false,
  });
}

/** Mutación que deja la sesión al día al terminar. */
function useSessionMutation<Input, Output>(fn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: (data) => {
      if (data && typeof data === 'object' && 'user' in data) {
        queryClient.setQueryData(meKey, data);
      } else {
        void queryClient.invalidateQueries({ queryKey: meKey });
      }
    },
  });
}

/** Crea la cuenta sin sesión: la sesión empieza al abrir el enlace del mail (ver 🔐 Seguridad). */
export const useRegister = () =>
  useMutation({
    mutationFn: (input: RegisterInput) =>
      apiRequest('/auth/register', { method: 'POST', body: input }),
  });

/** Con segundo factor responde `{ mfaRequired: true }`: falta el código (`useLoginMfa`). */
export const useLogin = () =>
  useSessionMutation((input: LoginInput) =>
    apiRequest('/auth/login', {
      method: 'POST',
      body: input,
      schema: meSchema.or(mfaChallengeSchema),
    }),
  );

/** Segundo paso del login: código de la app, del mail o de recuperación. */
export const useLoginMfa = () =>
  useSessionMutation((code: string) =>
    apiRequest('/auth/login/mfa', { method: 'POST', body: { code }, schema: meSchema }),
  );

/** Con el código por mail: otro código para el mismo intento de entrar (límite por minuto y por hora). */
export const useLoginMfaResend = () =>
  useMutation({
    mutationFn: () => apiRequest('/auth/login/mfa/resend', { method: 'POST' }),
  });

const mfaKey = ['mfa'] as const;

export const useMfaStatus = () =>
  useQuery({ queryKey: mfaKey, queryFn: () => apiRequest('/me/mfa', { schema: mfaStatusSchema }) });

/** Al activar o desactivar cambia `/me` y lo que se puede ver del panel: se recarga todo. */
function useMfaMutation<Input, Output>(fn: (input: Input) => Promise<Output>) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => void queryClient.invalidateQueries(),
  });
}

export const useMfaSetup = () =>
  useMutation({
    mutationFn: (password: string) =>
      apiRequest('/me/mfa/setup', { method: 'POST', body: { password }, schema: mfaSetupSchema }),
  });

export const useMfaEnable = () =>
  useMfaMutation((code: string) =>
    apiRequest('/me/mfa/enable', { method: 'POST', body: { code }, schema: recoveryCodesSchema }),
  );

/** Código por mail, paso 1: pide la contraseña y manda un código (también para pasarse de la app al mail). */
export const useEmailMfaStart = () =>
  useMutation({
    mutationFn: (password: string) =>
      apiRequest('/me/mfa/email/start', { method: 'POST', body: { password } }),
  });

export const useEmailMfaEnable = () =>
  useMfaMutation((code: string) =>
    apiRequest('/me/mfa/email/enable', {
      method: 'POST',
      body: { code },
      schema: recoveryCodesSchema,
    }),
  );

/** Con el mail activo: un código para desactivar o generar códigos de recuperación nuevos. */
export const useEmailMfaCode = () =>
  useMutation({
    mutationFn: () => apiRequest('/me/mfa/email/code', { method: 'POST' }),
  });

export const useMfaDisable = () =>
  useMfaMutation((input: MfaDisableInput) =>
    apiRequest('/me/mfa/disable', { method: 'POST', body: input }),
  );

export const useRegenerateRecoveryCodes = () =>
  useMfaMutation((code: string) =>
    apiRequest('/me/mfa/recovery-codes', {
      method: 'POST',
      body: { code },
      schema: recoveryCodesSchema,
    }),
  );

/** Cierra la sesión; después la pantalla recarga la app en el inicio. */
export const useLogout = () =>
  useMutation({
    mutationFn: () => apiRequest('/auth/logout', { method: 'POST' }),
  });

/** Borra la cuenta (pide la contraseña); después la pantalla recarga la app en el inicio. */
export const useDeleteAccount = () =>
  useMutation({
    mutationFn: (password: string) => apiRequest('/me', { method: 'DELETE', body: { password } }),
  });

export const useVerifyEmail = () =>
  useSessionMutation((token: string) =>
    apiRequest('/auth/verify-email', { method: 'POST', body: { token }, schema: meSchema }),
  );

const SIGNUP_POLLS = 200;

/**
 * «Revisá tu mail» pregunta cada 3 s si el mail ya se confirmó (en cualquier dispositivo): cuando
 * sí, la API abre la sesión en esta ventana y devuelve la cuenta.
 */
export const useSignupContinue = (enabled: boolean) => {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: ['signup-continue'],
    enabled,
    queryFn: async () => {
      const me = await apiRequest('/auth/register/continue', {
        method: 'POST',
        schema: meSchema.optional(),
      });
      if (me) queryClient.setQueryData(meKey, me);
      return me ?? null;
    },
    // Como mucho 10 minutos (200 consultas): después pregunta solo al volver a la pestaña.
    refetchInterval: (query) =>
      query.state.data || query.state.dataUpdateCount >= SIGNUP_POLLS ? false : 3000,
    // El mail se suele abrir en otra pestaña o en el celular: esta ventana queda de fondo.
    refetchIntervalInBackground: true,
    gcTime: 0,
  });
};

export const useResendVerification = () =>
  useMutation({
    mutationFn: () => apiRequest('/auth/resend-verification', { method: 'POST' }),
  });

/** Sin sesión: la API responde 202 exista o no la cuenta. */
export const useResendVerificationPublic = () =>
  useMutation({
    mutationFn: (email: string) =>
      apiRequest('/auth/resend-verification-public', { method: 'POST', body: { email } }),
  });

export const useForgotPassword = () =>
  useMutation({
    mutationFn: (input: ForgotPasswordInput) =>
      apiRequest('/auth/forgot-password', { method: 'POST', body: input }),
  });

export const useResetPassword = () =>
  useSessionMutation((input: ResetPasswordInput) =>
    apiRequest('/auth/reset-password', { method: 'POST', body: input }),
  );

export const useUpdateMe = () =>
  useSessionMutation((input: UpdateMeInput) =>
    apiRequest('/me', { method: 'PATCH', body: input, schema: meSchema }),
  );
