import { timeOffInputSchema, weeklyAvailabilitySchema } from '@waver/shared';
import { Router } from 'express';
import { z } from 'zod';
import { idParam } from '../../http/params.ts';
import { memberOf } from '../businesses/policies.ts';
import type { AvailabilityService } from './service.ts';

const listTimeOffQuerySchema = z.object({ from: z.iso.datetime({ offset: true }).optional() });

/** Horarios y bloqueos, bajo `/businesses/:businessId`. */
export function availabilityRoutes(availability: AvailabilityService): Router {
  const router = Router({ mergeParams: true });

  router.get('/resources/:id/availability', async (req, res) => {
    res.json(await availability.getWeekly(memberOf(res), idParam(req, 'id')));
  });
  router.put('/resources/:id/availability', async (req, res) => {
    const input = weeklyAvailabilitySchema.parse(req.body);
    await availability.setWeekly(memberOf(res), idParam(req, 'id'), input);
    res.json(input);
  });

  router.get('/time-off', async (req, res) => {
    const { from } = listTimeOffQuerySchema.parse(req.query);
    const data = await availability.listTimeOff(memberOf(res), {
      from: from ? new Date(from) : undefined,
    });
    res.json({ data });
  });
  router.post('/time-off', async (req, res) => {
    const input = timeOffInputSchema.parse(req.body);
    res.status(201).json(await availability.createTimeOff(memberOf(res), input));
  });
  router.put('/time-off/:id', async (req, res) => {
    const input = timeOffInputSchema.parse(req.body);
    res.json(await availability.updateTimeOff(memberOf(res), idParam(req, 'id'), input));
  });
  router.delete('/time-off/:id', async (req, res) => {
    await availability.deleteTimeOff(memberOf(res), idParam(req, 'id'));
    res.sendStatus(204);
  });

  return router;
}
