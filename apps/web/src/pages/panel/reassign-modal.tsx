import type { AgendaBooking } from '@waver/shared';
import { Alert, App, Flex, Modal, Select, Typography } from 'antd';
import { useState } from 'react';
import { useAgendaActions } from '../../api/bookings.ts';
import { useResources } from '../../api/businesses.ts';
import { whenLabel } from '../booking/format.ts';
import { ProgressButton } from '../../craft/index.tsx';

/**
 * Pasa los turnos futuros de un recurso a otro y, si se movieron todos, archiva.
 * Los que no entran (el otro recurso no hace ese servicio o está ocupado) quedan listados
 * para reprogramarlos o cancelarlos desde la Agenda.
 */
export function ReassignModal({
  businessId,
  fromResourceId,
  title,
  onArchive,
  onClose,
}: {
  businessId: string;
  fromResourceId: string;
  title: string;
  onArchive: () => Promise<unknown>;
  onClose: () => void;
}) {
  const { message } = App.useApp();
  const resources = useResources(businessId);
  const { reassign } = useAgendaActions(businessId);
  const [toResourceId, setToResourceId] = useState<string>();
  const [failed, setFailed] = useState<AgendaBooking[]>([]);
  const [archiving, setArchiving] = useState(false);

  const options = (resources.data?.data ?? [])
    .filter((r) => !r.archivedAt && r.id !== fromResourceId)
    .map((r) => ({ value: r.id, label: r.name }));

  const archive = async () => {
    setArchiving(true);
    try {
      await onArchive();
      onClose();
    } catch (error) {
      void message.error((error as Error).message);
    } finally {
      setArchiving(false);
    }
  };

  const submit = () => {
    if (!toResourceId) return;
    reassign.mutate(
      { fromResourceId, toResourceId },
      {
        onSuccess: (result) => {
          setFailed(result.failed);
          if (result.moved > 0) void message.success(`Turnos reasignados: ${result.moved}`);
          if (result.failed.length === 0) void archive();
        },
        onError: (error) => void message.error(error.message),
      },
    );
  };

  return (
    <Modal
      open
      title={title}
      onCancel={onClose}
      cancelText="Volver"
      footer={(_, { CancelBtn }) => (
        <>
          <CancelBtn />
          <ProgressButton
            type="primary"
            disabled={!toResourceId}
            busy={reassign.isPending || archiving}
            onClick={submit}
          >
            Reasignar y archivar
          </ProgressButton>
        </>
      )}
      destroyOnHidden
    >
      <Flex vertical gap="middle">
        <Typography.Paragraph type="secondary" style={{ margin: 0 }}>
          Tiene turnos futuros. Elegí quién los atiende: les avisamos a los clientes por mail.
        </Typography.Paragraph>
        <Select
          placeholder="Recurso que los toma"
          value={toResourceId}
          onChange={setToResourceId}
          options={options}
          notFoundContent="No hay otro recurso activo"
          aria-label="Recurso que los toma"
        />
        {failed.length > 0 && (
          <Alert
            type="warning"
            showIcon
            title="Estos turnos no se pudieron mover"
            description={
              <>
                <Typography.Paragraph>
                  El recurso elegido no hace ese servicio o ya está ocupado a esa hora. Probá con
                  otro recurso, o reprogramalos o cancelalos desde la Agenda y volvé a archivar.
                </Typography.Paragraph>
                <Flex vertical gap={4}>
                  {failed.map((b) => (
                    <Typography.Text key={b.id}>
                      {whenLabel(b.startsAt)} · {b.serviceName} · {b.customer.name}
                    </Typography.Text>
                  ))}
                </Flex>
              </>
            }
          />
        )}
      </Flex>
    </Modal>
  );
}
