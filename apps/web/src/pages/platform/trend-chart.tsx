import { Line } from '@ant-design/plots';
import type { PlatformTrendDay } from '@waver/shared';
import { useThemeMode } from '../../theme-mode.tsx';

const series = [
  ['created', 'Creados'],
  ['cancelled', 'Cancelados'],
  ['noShow', 'Ausentes'],
] as const;

/** Turnos por día de los últimos 30 días (se carga aparte: la librería de gráficos pesa). */
export default function TrendChart({ trend }: { trend: PlatformTrendDay[] }) {
  const { mode } = useThemeMode();
  const data = trend.flatMap((day) =>
    series.map(([key, label]) => ({ day: day.day.slice(5), serie: label, value: day[key] })),
  );
  return (
    <Line
      data={data}
      xField="day"
      yField="value"
      colorField="serie"
      height={280}
      autoFit
      theme={mode === 'dark' ? 'classicDark' : 'classic'}
      axis={{ y: { title: 'Turnos' }, x: { title: false } }}
    />
  );
}
