import { createBookingInputSchema, demoSlug } from '@waver/shared';
import { AppError } from '../../http/errors.ts';
import type { BookingsService } from '../bookings/service.ts';
import type { BusinessesService } from '../businesses/service.ts';
import type { CatalogService } from '../catalog/service.ts';
import type { BotData } from './bot.ts';

/**
 * Lo que el bot lee del negocio de la demo, con los mismos servicios que la página pública
 * (nada de endpoints ni de otros negocios).
 */
export function createDemoBotData({
  businesses,
  catalog,
  bookings,
  slug = demoSlug,
}: {
  businesses: BusinessesService;
  catalog: CatalogService;
  bookings: BookingsService;
  slug?: string;
}): BotData {
  const business = async () => {
    const found = await businesses.findPublic(slug);
    if (!found || !('business' in found)) {
      throw new AppError(503, 'NOT_READY', 'La demo no está disponible');
    }
    return found.business;
  };
  return {
    business,
    async customFields() {
      return (await catalog.publicCatalog((await business()).id)).customFields;
    },
    // Las mismas validaciones, el mismo mail y el mismo doble turno que la reserva pública.
    book: (input, idempotencyKey) =>
      bookings.create(
        createBookingInputSchema.parse({ ...input, businessSlug: slug }),
        idempotencyKey,
      ),
    async catalog() {
      return catalog.publicCatalog((await business()).id);
    },
    availability: (query) => bookings.availability(slug, query),
    // Por id: el bot solo los pide con los turnos que guardó su conversación.
    booking: (id) => bookings.getById(id),
    cancel: (id) => bookings.cancelById(id, 'Cancelado por el chat'),
    reschedule: (id, to) => bookings.rescheduleById(id, to),
  };
}
