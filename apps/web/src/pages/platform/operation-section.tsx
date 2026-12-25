import type { PlatformOperation } from '@waver/shared';
import { Alert, Card, Descriptions, Flex, Progress, Table, Tag } from 'antd';
import { usePlatformOperation } from '../../api/platform.ts';
import { size, when } from './format.ts';
import { Handoff } from '../../craft/index.tsx';
import { Block, PlatformError, SectionSkeleton, Stat } from './platform-common.tsx';

/** El Worker llama una vez por hora (D59): con 75 minutos sin pulso, faltó una corrida. */
const CRON_LATE_MS = 75 * 60_000;

function uptime(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  return hours >= 24
    ? `${Math.floor(hours / 24)} d ${hours % 24} h`
    : `${hours} h ${Math.floor((seconds % 3600) / 60)} min`;
}

/** `now`: cuándo llegó la lectura (sin `Date.now()` en el render). */
function CronState({ cron, now }: { cron: PlatformOperation['cron']; now: number }) {
  if (!cron.lastAt) return <Tag color="red">Nunca corrió</Tag>;
  const late = now - Date.parse(cron.lastAt) >= CRON_LATE_MS;
  return (
    <Flex gap={4} wrap>
      <Tag color={late ? 'red' : 'green'}>{late ? 'Atrasado' : 'Al día'}</Tag>
      {cron.lastFailed.map((task) => (
        <Tag key={task} color="orange">
          Falló {task}
        </Tag>
      ))}
    </Flex>
  );
}

type Data = NonNullable<ReturnType<typeof usePlatformOperation>['data']>;

/** Salud de la API, la cola y el cron, errores, versión desplegada, backups y topes del plan. */
export default function OperationSection() {
  const operation = usePlatformOperation();
  return (
    <Handoff loading={operation.isPending} skeleton={<SectionSkeleton cards={4} />}>
      {operation.isError ? (
        <PlatformError error={operation.error} />
      ) : (
        operation.data && (
          <OperationSectionView data={operation.data} now={operation.dataUpdatedAt} />
        )
      )}
    </Handoff>
  );
}

function OperationSectionView({ data, now }: { data: Data; now: number }) {
  const { api, database, queue, failedJobs, cron, apiErrors, recentErrors, backups } = data;
  const used = Math.min(100, Math.round((database.sizeBytes / database.limitBytes) * 100));
  return (
    <Flex vertical gap="middle">
      <Card title="Servicio" size="small">
        <Descriptions
          size="small"
          column={{ xs: 1, md: 2 }}
          items={[
            {
              key: 'version',
              label: 'Versión desplegada',
              children: api.version?.slice(0, 7) ?? 'Local',
            },
            { key: 'uptime', label: 'API encendida hace', children: uptime(api.uptimeSeconds) },
            { key: 'cron', label: 'Último pulso del cron', children: when(cron.lastAt) },
            {
              key: 'cronState',
              label: 'Cron',
              children: <CronState cron={cron} now={now} />,
            },
            { key: 'runs', label: 'Corridas del cron (24 h)', children: cron.runs24h },
            {
              key: 'backups',
              label: 'Backups',
              children:
                backups === 'paused' ? (
                  <Tag color="gold">En pausa (demo)</Tag>
                ) : (
                  <Tag color="green">Activos</Tag>
                ),
            },
          ]}
        />
      </Card>
      <Card title="Base de datos (plan gratis de Neon)" size="small">
        <Flex vertical gap="small">
          <Progress percent={used} status={used >= 80 ? 'exception' : 'normal'} />
          <span>
            {size(database.sizeBytes)} de {size(database.limitBytes)}; archivos:{' '}
            {size(database.filesBytes)}
          </span>
          {used >= 80 && (
            <Alert type="warning" showIcon title="La base está cerca del tope del plan" />
          )}
        </Flex>
      </Card>
      <Block title="Cola y errores">
        <Stat title="Trabajos fallidos (7 días)" value={queue.failed7d} />
        <Stat title="Trabajos atrasados" value={queue.late} />
        <Stat title="Errores de la API (24 h)" value={apiErrors.errors24h} />
        <Stat title="Errores de la API (7 días)" value={apiErrors.errors7d} />
      </Block>
      <Card title="Últimos errores de la API" size="small">
        <Table
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: true }}
          dataSource={recentErrors}
          locale={{ emptyText: 'Sin errores' }}
          columns={[
            { title: 'Método', dataIndex: 'method' },
            { title: 'Ruta', dataIndex: 'path' },
            { title: 'Cuándo', dataIndex: 'at', render: when },
          ]}
        />
      </Card>
      <Card title="Trabajos fallidos de la cola" size="small">
        <Table
          rowKey={(job) => `${job.name}-${job.at}`}
          size="small"
          pagination={false}
          dataSource={failedJobs}
          locale={{ emptyText: 'Sin trabajos fallidos' }}
          columns={[
            { title: 'Trabajo', dataIndex: 'name' },
            { title: 'Reintentos', dataIndex: 'retries' },
            { title: 'Cuándo', dataIndex: 'at', render: when },
          ]}
        />
      </Card>
    </Flex>
  );
}
