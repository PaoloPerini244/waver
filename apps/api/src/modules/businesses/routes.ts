import {
  acceptInvitationInputSchema,
  confirmPhotoInputSchema,
  createBusinessInputSchema,
  invitationInputSchema,
  photoUploadInputSchema,
  slugSchema,
  updateBusinessInputSchema,
  updateMemberInputSchema,
  updateSettingsInputSchema,
  publicBusinessSchema,
  type PublicBusiness,
} from '@waver/shared';
import { Router, type RequestHandler } from 'express';
import { AppError } from '../../http/errors.ts';
import { idParam } from '../../http/params.ts';
import { authOf } from '../accounts/routes.ts';
import { availabilityRoutes } from '../availability/routes.ts';
import type { AvailabilityService } from '../availability/service.ts';
import { catalogRoutes } from '../catalog/routes.ts';
import type { CatalogService } from '../catalog/service.ts';
import { businessBookingRoutes } from '../bookings/routes.ts';
import type { BookingsService } from '../bookings/service.ts';
import { memberOf } from './policies.ts';
import type { BusinessesService } from './service.ts';
import { businessPaymentRoutes } from '../payments/routes.ts';
import type { PaymentsService } from '../payments/service.ts';

export interface BusinessRoutesDeps {
  businesses: BusinessesService;
  catalog: CatalogService;
  availability: AvailabilityService;
  bookings: BookingsService;
  payments: PaymentsService;
  requireAuth: RequestHandler;
  /**
   * Un administrador sin segundo factor no entra al negocio (D53). Solo los tests de integración
   * lo apagan, para no activar el segundo factor en cada caso.
   */
  requireAdminMfa?: boolean;
}

const noStore: RequestHandler = (_req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  next();
};

export function businessRoutes({
  businesses,
  catalog,
  availability,
  bookings,
  payments,
  requireAuth,
  requireAdminMfa = true,
}: BusinessRoutesDeps): Router {
  const router = Router();

  // Página pública del negocio (sin sesión). Un enlace viejo redirige con 302 al nuevo.
  router.get('/public/businesses/:slug', async (req, res) => {
    const slug = slugSchema.safeParse(req.params.slug);
    const found = slug.success ? await businesses.findPublic(slug.data) : null;
    if (!found) {
      res.set('Cache-Control', 'public, max-age=30');
      throw new AppError(404, 'NOT_FOUND', 'No existe un negocio con ese enlace');
    }
    if ('redirectTo' in found) {
      res.set('Cache-Control', 'public, max-age=60');
      res.redirect(302, `${req.baseUrl}/public/businesses/${found.redirectTo}`);
      return;
    }
    // zod saca el id y la información para el chat (es del bot: la página pública no la necesita).
    const { id } = found.business;
    const business = publicBusinessSchema.shape.business.parse(found.business);
    const body: PublicBusiness = { business, ...(await catalog.publicCatalog(id)) };
    res.set('Cache-Control', 'public, max-age=60, stale-while-revalidate=600');
    res.json(body);
  });

  router.use(['/businesses', '/invitations'], noStore, requireAuth);

  router.post('/businesses', async (req, res) => {
    const input = createBusinessInputSchema.parse(req.body);
    res.status(201).json(await businesses.create(authOf(res).user, input));
  });

  // El token va en el cuerpo, no en la URL (que queda en los logs).
  router.post('/invitations/accept', async (req, res) => {
    const { token } = acceptInvitationInputSchema.parse(req.body);
    const membership = await businesses.acceptInvitation(authOf(res).user, { token });
    res.json(membership);
  });

  // Todo lo de un negocio: solo sus miembros activos; lo ajeno responde 404.
  const tenant = Router({ mergeParams: true });
  router.use('/businesses/:businessId', tenant);
  tenant.use(async (req, res, next) => {
    const member = await businesses.findMember(idParam(req, 'businessId'), authOf(res).user.id);
    if (!member) throw new AppError(404, 'NOT_FOUND', 'No encontrado');
    const auth = authOf(res);
    if (requireAdminMfa && member.role === 'admin' && !auth.user.mfaEnabled && !auth.mfaExempt) {
      throw new AppError(
        403,
        'MFA_REQUIRED',
        'Para administrar un negocio tenés que activar el segundo factor en Mi cuenta',
      );
    }
    res.locals.member = member;
    next();
  });

  tenant.get('/', async (_req, res) => {
    res.json(await businesses.get(memberOf(res)));
  });
  tenant.patch('/', async (req, res) => {
    const input = updateBusinessInputSchema.parse(req.body);
    res.json(await businesses.update(memberOf(res), input));
  });
  tenant.get('/settings', async (_req, res) => {
    res.json(await businesses.getSettings(memberOf(res)));
  });
  tenant.patch('/settings', async (req, res) => {
    const input = updateSettingsInputSchema.parse(req.body);
    res.json(await businesses.updateSettings(memberOf(res), input));
  });
  tenant.post('/photo/upload-url', async (req, res) => {
    const input = photoUploadInputSchema.parse(req.body);
    res.status(201).json(await businesses.createPhotoUpload(memberOf(res), input));
  });
  tenant.post('/photo', async (req, res) => {
    const input = confirmPhotoInputSchema.parse(req.body);
    res.json(await businesses.confirmPhoto(memberOf(res), input));
  });

  tenant.get('/members', async (_req, res) => {
    res.json({ data: await businesses.listMembers(memberOf(res)) });
  });
  tenant.patch('/members/:userId', async (req, res) => {
    const input = updateMemberInputSchema.parse(req.body);
    await businesses.updateMember(memberOf(res), idParam(req, 'userId'), input);
    res.sendStatus(204);
  });
  tenant.post('/members/:userId/archive', async (req, res) => {
    await businesses.archiveMember(memberOf(res), idParam(req, 'userId'));
    res.sendStatus(204);
  });
  tenant.get('/invitations', async (_req, res) => {
    res.json({ data: await businesses.listInvitations(memberOf(res)) });
  });
  tenant.post('/invitations', async (req, res) => {
    const input = invitationInputSchema.parse(req.body);
    res.status(201).json(await businesses.invite(memberOf(res), input));
  });
  tenant.delete('/invitations/:id', async (req, res) => {
    await businesses.revokeInvitation(memberOf(res), idParam(req, 'id'));
    res.sendStatus(204);
  });

  tenant.use(catalogRoutes(catalog));
  tenant.use(availabilityRoutes(availability));
  tenant.use(businessBookingRoutes(bookings));
  tenant.use(businessPaymentRoutes(payments));
  return router;
}
