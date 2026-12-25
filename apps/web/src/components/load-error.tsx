import { Alert, Button } from 'antd';
import type { ReactNode } from 'react';
import { Handoff } from '../craft/index.tsx';

interface Loadable {
  data: unknown;
  error: Error | null;
  isPending: boolean;
  isFetching: boolean;
  refetch: () => unknown;
}

/** No se pudo cargar: el motivo y reintentar (no es lo mismo que «no hay nada» o «no existe»). */
export function LoadError({
  query,
}: {
  query: Pick<Loadable, 'error' | 'isFetching' | 'refetch'>;
}) {
  return (
    <Alert
      type="error"
      showIcon
      title="No pudimos cargar los datos"
      description={query.error?.message}
      action={
        <Button size="small" loading={query.isFetching} onClick={() => void query.refetch()}>
          Reintentar
        </Button>
      }
    />
  );
}

/** Handoff de una consulta que además muestra su error; si ya había datos, los deja a la vista. */
export function QueryHandoff({
  query,
  skeleton,
  children,
}: {
  query: Loadable;
  skeleton: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      {query.error && <LoadError query={query} />}
      {(query.isPending || query.data !== undefined) && (
        <Handoff loading={query.isPending} skeleton={skeleton}>
          {children}
        </Handoff>
      )}
    </>
  );
}
