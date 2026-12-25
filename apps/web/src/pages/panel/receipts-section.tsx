import type { Receipt, ReceiptStatus } from '@waver/shared';
import { App, Button, Flex, Input, Modal, Segmented, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useReceiptActions, useReceipts } from '../../api/payments.ts';
import { whenLabel } from '../booking/format.ts';
import { pesos, usePanel } from './panel-context.ts';
import { QueryHandoff } from '../../components/load-error.tsx';
import { ProgressButton, TableSkeleton } from '../../craft/index.tsx';

const statusTags: Record<ReceiptStatus, { text: string; color: string }> = {
  PENDING_REVIEW: { text: 'Por revisar', color: 'gold' },
  APPROVED: { text: 'Aprobado', color: 'green' },
  REJECTED: { text: 'Rechazado', color: 'red' },
};

/** Comprobantes de transferencia: verlos, aprobarlos (confirma el turno) o rechazarlos. */
export function ReceiptsSection() {
  const { businessId } = usePanel();
  const { message } = App.useApp();
  const [status, setStatus] = useState<ReceiptStatus>('PENDING_REVIEW');
  const receipts = useReceipts(businessId, status);
  const { approve, reject, fileUrl } = useReceiptActions(businessId);
  const [rejecting, setRejecting] = useState<Receipt | null>(null);
  const [reason, setReason] = useState('');

  const open = async (receipt: Receipt) => {
    // Se abre la pestaña antes de pedir la URL para que el navegador no la bloquee.
    const tab = window.open('', '_blank');
    try {
      const { url } = await fileUrl(receipt.id);
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else {
        window.location.assign(url);
      }
    } catch (error) {
      tab?.close();
      void message.error((error as Error).message);
    }
  };

  const confirmReject = () => {
    if (!rejecting) return;
    reject.mutate(
      { id: rejecting.id, reason: reason.trim() },
      {
        onSuccess: () => {
          void message.success('Comprobante rechazado: el turno se canceló');
          setRejecting(null);
        },
        onError: (error) => void message.error(error.message),
      },
    );
  };

  return (
    <Flex vertical gap="middle">
      <Typography.Title level={3} style={{ margin: 0 }}>
        Comprobantes
      </Typography.Title>
      <Segmented<ReceiptStatus>
        value={status}
        onChange={setStatus}
        options={(Object.keys(statusTags) as ReceiptStatus[]).map((value) => ({
          value,
          label: statusTags[value].text,
        }))}
      />
      <QueryHandoff query={receipts} skeleton={<TableSkeleton />}>
        <Table<Receipt>
          rowKey="id"
          dataSource={receipts.data?.data ?? []}
          pagination={false}
          scroll={{ x: true }}
          locale={{ emptyText: 'No hay comprobantes acá' }}
          columns={[
            {
              title: 'Turno',
              key: 'booking',
              render: (_, r) => (
                <Flex vertical>
                  <Typography.Text strong>{r.booking.customerName}</Typography.Text>
                  <Typography.Text>
                    {r.booking.serviceName} con {r.booking.resourceName}
                  </Typography.Text>
                  <Typography.Text type="secondary">
                    {whenLabel(r.booking.startsAt)}
                  </Typography.Text>
                </Flex>
              ),
            },
            { title: 'Monto', key: 'amount', render: (_, r) => pesos(r.booking.amountDueCents) },
            { title: 'Subido', key: 'created', render: (_, r) => whenLabel(r.createdAt) },
            {
              title: 'Estado',
              key: 'status',
              render: (_, r) => (
                <Flex vertical gap={4}>
                  <Tag color={statusTags[r.status].color}>{statusTags[r.status].text}</Tag>
                  {r.rejectReason && (
                    <Typography.Text type="secondary">{r.rejectReason}</Typography.Text>
                  )}
                </Flex>
              ),
            },
            {
              title: 'Acciones',
              key: 'actions',
              render: (_, r) => (
                <Flex gap="small" wrap>
                  <Button onClick={() => void open(r)}>
                    {r.contentType === 'application/pdf' ? 'Descargar' : 'Ver'}
                  </Button>
                  {r.status === 'PENDING_REVIEW' && (
                    <>
                      <Button
                        type="primary"
                        loading={approve.isPending && approve.variables === r.id}
                        onClick={() =>
                          approve.mutate(r.id, {
                            onSuccess: () =>
                              void message.success('Aprobado: el turno quedó confirmado'),
                            onError: (error) => void message.error(error.message),
                          })
                        }
                      >
                        Aprobar
                      </Button>
                      <Button
                        danger
                        onClick={() => {
                          setReason('');
                          setRejecting(r);
                        }}
                      >
                        Rechazar
                      </Button>
                    </>
                  )}
                </Flex>
              ),
            },
          ]}
        />
      </QueryHandoff>
      <Modal
        open={rejecting !== null}
        title="Rechazar el comprobante"
        cancelText="Volver"
        footer={(_, { CancelBtn }) => (
          <>
            <CancelBtn />
            <ProgressButton
              type="primary"
              danger
              disabled={reason.trim() === ''}
              busy={reject.isPending}
              onClick={confirmReject}
            >
              Rechazar y cancelar el turno
            </ProgressButton>
          </>
        )}
        onCancel={() => setRejecting(null)}
        destroyOnHidden
      >
        <Flex vertical gap="small">
          <Typography.Text>
            El turno se cancela y el horario queda libre. El cliente recibe un mail con el motivo.
          </Typography.Text>
          <Input.TextArea
            aria-label="Motivo"
            placeholder="Por ejemplo: el monto no coincide"
            maxLength={500}
            showCount
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </Flex>
      </Modal>
    </Flex>
  );
}
