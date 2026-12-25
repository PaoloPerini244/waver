import { isIPv4, isIPv6 } from 'node:net';

/**
 * Red de una IP para el aviso de inicio de sesión: /24 en IPv4 y /48 en IPv6. Así cambiar de IP
 * dentro del mismo proveedor (lo normal en casa o en el celular) no manda un aviso cada vez.
 */
export function networkOf(ip: string | undefined): string | null {
  if (!ip) return null;
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (isIPv4(v4)) return `${v4.split('.').slice(0, 3).join('.')}.0/24`;
  if (!isIPv6(ip)) return null;
  const [head = '', tail = ''] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::')
    ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right]
    : left;
  return `${groups
    .slice(0, 3)
    .map((group) => group.toLowerCase().replace(/^0+(?=.)/, ''))
    .join(':')}::/48`;
}

const browsers: [RegExp, string][] = [
  [/Edg\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/Firefox\//, 'Firefox'],
  [/Chrome\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const systems: [RegExp, string][] = [
  [/Android/, 'Android'],
  [/iPhone|iPad/, 'iOS'],
  [/Windows/, 'Windows'],
  [/Mac OS X/, 'macOS'],
  [/Linux/, 'Linux'],
];

/** «Chrome en Windows»: lo justo para que la persona reconozca (o no) el dispositivo. */
export function describeDevice(userAgent: string | undefined): string {
  if (!userAgent) return 'desconocido';
  const browser = browsers.find(([re]) => re.test(userAgent))?.[1] ?? 'navegador desconocido';
  const system = systems.find(([re]) => re.test(userAgent))?.[1];
  return system ? `${browser} en ${system}` : browser;
}
