import { Alert, Result } from 'antd';
import { ProgressButton } from '../craft/index.tsx';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router';
import { useMe } from '../api/accounts.ts';
import { useAcceptInvitation } from '../api/businesses.ts';
import { AuthCard } from '../components/auth-card.tsx';
import { LoadError } from '../components/load-error.tsx';

/** Destino del enlace del mail de invitación (`/invitacion?token=…`). */
export function AcceptInvitationPage() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const me = useMe();
  const accept = useAcceptInvitation();
  const navigate = useNavigate();

  if (me.isPending) return null;
  if (me.isError && !me.data) {
    return (
      <AuthCard title="Invitación a un negocio">
        <LoadError query={me} />
      </AuthCard>
    );
  }
  if (!me.data) {
    const next = encodeURIComponent(`/invitacion?token=${token}`);
    return <Navigate to={`/entrar?next=${next}`} replace />;
  }

  return (
    <AuthCard title="Invitación a un negocio">
      {accept.isError && <Alert type="error" showIcon title={accept.error.message} />}
      {!token ? (
        <Result status="warning" title="El enlace no es válido" />
      ) : (
        <>
          <p>
            Vas a sumarte con tu cuenta <strong>{me.data.user.email}</strong>. La invitación tiene
            que ser para ese mismo mail.
          </p>
          <ProgressButton
            type="primary"
            block
            busy={accept.isPending}
            onClick={() =>
              accept.mutate(token, {
                onSuccess: (membership) => void navigate(`/panel/${membership.businessId}`),
              })
            }
          >
            Aceptar la invitación
          </ProgressButton>
          <p>
            <Link to="/cuenta">Volver a mi cuenta</Link>
          </p>
        </>
      )}
    </AuthCard>
  );
}
