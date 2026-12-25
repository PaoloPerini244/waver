import type { MemberRole } from '../../db/schema.ts';
import { AppError } from '../../http/errors.ts';

/** Miembro verificado en el servidor: de acá sale el `business_id` de todo lo que sigue. */
export interface Member {
  businessId: string;
  userId: string;
  role: MemberRole;
  /** Recurso al que está vinculado (un empleado ve y bloquea solo el suyo). */
  resourceId: string | null;
}

export type Action =
  | 'business:read'
  | 'business:update'
  | 'catalog:read'
  | 'catalog:write'
  | 'availability:read'
  | 'availability:write'
  | 'timeOff:read'
  | 'timeOff:write'
  | 'members:manage'
  | 'bookings:read'
  | 'bookings:write'
  | 'bookings:reassign'
  | 'customers:read'
  | 'customers:write'
  | 'customers:block'
  | 'receipts:review'
  | 'audit:read';

/** Qué roles pueden cada acción (ver 🔗 API › Negocio: A = admin, E = admin o empleado). */
const allowed: Record<Action, readonly MemberRole[]> = {
  'business:read': ['admin', 'staff'],
  'business:update': ['admin'],
  'catalog:read': ['admin', 'staff'],
  'catalog:write': ['admin'],
  'availability:read': ['admin', 'staff'],
  'availability:write': ['admin'],
  'timeOff:read': ['admin', 'staff'],
  'timeOff:write': ['admin', 'staff'],
  'members:manage': ['admin'],
  'bookings:read': ['admin', 'staff'],
  'bookings:write': ['admin', 'staff'],
  'bookings:reassign': ['admin'],
  'customers:read': ['admin', 'staff'],
  'customers:write': ['admin', 'staff'],
  'customers:block': ['admin'],
  'receipts:review': ['admin', 'staff'],
  'audit:read': ['admin'],
};

/** Denegar por defecto: el único lugar donde se decide qué puede hacer cada rol. */
export function can(member: Member, action: Action, target?: { resourceId: string | null }) {
  if (!allowed[action].includes(member.role)) return false;
  // El empleado solo bloquea horarios de su propio recurso, nunca de todo el negocio.
  if (action === 'timeOff:write' && member.role === 'staff') {
    return (
      target !== undefined && target.resourceId !== null && target.resourceId === member.resourceId
    );
  }
  return true;
}

export function authorize(member: Member, action: Action, target?: { resourceId: string | null }) {
  if (!can(member, action, target)) {
    throw new AppError(403, 'FORBIDDEN', 'No tenés permiso para hacer esto en este negocio');
  }
}

/** Miembro del negocio de la ruta: solo existe detrás del middleware de `businessRoutes`. */
export function memberOf(res: { locals: Record<string, unknown> }): Member {
  return res.locals.member as Member;
}
