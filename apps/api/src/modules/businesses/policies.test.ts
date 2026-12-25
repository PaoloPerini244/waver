import { describe, expect, it } from 'vitest';
import { can, type Member } from './policies.ts';

const admin: Member = { businessId: 'b', userId: 'a', role: 'admin', resourceId: null };
const staff: Member = { businessId: 'b', userId: 's', role: 'staff', resourceId: 'r1' };

describe('policies', () => {
  it('el administrador puede todo', () => {
    expect(can(admin, 'catalog:write')).toBe(true);
    expect(can(admin, 'members:manage')).toBe(true);
    expect(can(admin, 'timeOff:write', { resourceId: null })).toBe(true);
  });

  it('el empleado lee pero no configura', () => {
    expect(can(staff, 'catalog:read')).toBe(true);
    expect(can(staff, 'catalog:write')).toBe(false);
    expect(can(staff, 'business:update')).toBe(false);
    expect(can(staff, 'members:manage')).toBe(false);
  });

  it('el empleado bloquea solo su recurso', () => {
    expect(can(staff, 'timeOff:write', { resourceId: 'r1' })).toBe(true);
    expect(can(staff, 'timeOff:write', { resourceId: 'r2' })).toBe(false);
    expect(can(staff, 'timeOff:write', { resourceId: null })).toBe(false);
    expect(can({ ...staff, resourceId: null }, 'timeOff:write', { resourceId: null })).toBe(false);
  });
});
