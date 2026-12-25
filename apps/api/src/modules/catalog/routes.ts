import {
  customFieldInputSchema,
  resourceInputSchema,
  resourceServicesInputSchema,
  serviceInputSchema,
  updateCustomFieldInputSchema,
  updateResourceInputSchema,
  updateServiceInputSchema,
} from '@waver/shared';
import { Router } from 'express';
import { idParam } from '../../http/params.ts';
import { memberOf } from '../businesses/policies.ts';
import type { CatalogService } from './service.ts';

/** Catálogo del negocio, bajo `/businesses/:businessId` (el miembro ya está verificado). */
export function catalogRoutes(catalog: CatalogService): Router {
  const router = Router({ mergeParams: true });

  router.get('/services', async (_req, res) => {
    res.json({ data: await catalog.listServices(memberOf(res)) });
  });
  router.post('/services', async (req, res) => {
    res
      .status(201)
      .json(await catalog.createService(memberOf(res), serviceInputSchema.parse(req.body)));
  });
  router.patch('/services/:id', async (req, res) => {
    const input = updateServiceInputSchema.parse(req.body);
    res.json(await catalog.updateService(memberOf(res), idParam(req, 'id'), input));
  });
  router.post('/services/:id/archive', async (req, res) => {
    await catalog.archiveService(memberOf(res), idParam(req, 'id'));
    res.sendStatus(204);
  });

  router.get('/resources', async (_req, res) => {
    res.json({ data: await catalog.listResources(memberOf(res)) });
  });
  router.post('/resources', async (req, res) => {
    res
      .status(201)
      .json(await catalog.createResource(memberOf(res), resourceInputSchema.parse(req.body)));
  });
  router.patch('/resources/:id', async (req, res) => {
    const input = updateResourceInputSchema.parse(req.body);
    res.json(await catalog.updateResource(memberOf(res), idParam(req, 'id'), input));
  });
  router.put('/resources/:id/services', async (req, res) => {
    const { serviceIds } = resourceServicesInputSchema.parse(req.body);
    res.json(await catalog.setResourceServices(memberOf(res), idParam(req, 'id'), serviceIds));
  });
  router.post('/resources/:id/archive', async (req, res) => {
    await catalog.archiveResource(memberOf(res), idParam(req, 'id'));
    res.sendStatus(204);
  });

  router.get('/custom-fields', async (_req, res) => {
    res.json({ data: await catalog.listCustomFields(memberOf(res)) });
  });
  router.post('/custom-fields', async (req, res) => {
    const input = customFieldInputSchema.parse(req.body);
    res.status(201).json(await catalog.createCustomField(memberOf(res), input));
  });
  router.patch('/custom-fields/:id', async (req, res) => {
    const input = updateCustomFieldInputSchema.parse(req.body);
    res.json(await catalog.updateCustomField(memberOf(res), idParam(req, 'id'), input));
  });
  router.post('/custom-fields/:id/archive', async (req, res) => {
    await catalog.archiveCustomField(memberOf(res), idParam(req, 'id'));
    res.sendStatus(204);
  });

  return router;
}
