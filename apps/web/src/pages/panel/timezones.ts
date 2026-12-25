import dayjs, { type Dayjs } from 'dayjs';
import timezone from 'dayjs/plugin/timezone';
import utc from 'dayjs/plugin/utc';

dayjs.extend(utc);
dayjs.extend(timezone);

const LOCAL = 'YYYY-MM-DDTHH:mm';

/** Instante de la API → fecha y hora del negocio, para mostrar y cargar en un DatePicker. */
export const toBusinessTime = (iso: string, zone: string) =>
  dayjs(dayjs(iso).tz(zone).format(LOCAL));

/** Lo elegido en el DatePicker es hora del negocio, no del navegador → instante para la API. */
export const fromBusinessTime = (value: Dayjs, zone: string) =>
  dayjs.tz(value.format(LOCAL), zone).toISOString();

/** Zonas horarias que se ofrecen (las de Argentina primero; la API acepta cualquier IANA). */
const zones = [
  'America/Argentina/Buenos_Aires',
  'America/Argentina/Cordoba',
  'America/Argentina/Mendoza',
  'America/Argentina/Salta',
  'America/Argentina/Tucuman',
  'America/Argentina/Ushuaia',
  'America/Montevideo',
  'America/Santiago',
  'America/Asuncion',
  'America/Sao_Paulo',
  'America/Bogota',
  'America/Lima',
  'America/Mexico_City',
  'Europe/Madrid',
];

export const timezoneOptions = zones.map((zone) => ({
  value: zone,
  label: zone.replace('America/', '').replaceAll('_', ' '),
}));
