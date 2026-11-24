import { Model, RootFilterQuery } from 'mongoose';
import type {
  AppointmentDocument,
  CustomerDocument,
  ServiceDocument,
} from 'src/database/schema';
import type { ArtistAppointmentsQueryDto } from './dto';

/** typed text, matched literally and case-insensitively */
export const literalPattern = (text: string) =>
  new RegExp(text.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

/**
 * The filter for an artist's appointment list. Search matches the client's
 * name or email, or the name of a service on the appointment.
 */
export async function artistAppointmentsFilter(
  artistId: string,
  options: Pick<
    ArtistAppointmentsQueryDto,
    'search' | 'status' | 'service' | 'from' | 'to'
  >,
  models: {
    appointments: Model<AppointmentDocument>;
    customers: Model<CustomerDocument>;
    services: Model<ServiceDocument>;
  },
): Promise<RootFilterQuery<AppointmentDocument>> {
  const filter: RootFilterQuery<AppointmentDocument> = {
    artistId,
    deleted: false,
  };
  const and: RootFilterQuery<AppointmentDocument>[] = [];

  if (options.status === 'pending') {
    filter.signed = { $ne: true };
    and.push({
      $or: [{ completedAt: null }, { completedAt: { $exists: false } }],
    });
  } else if (options.status === 'signed') {
    filter.signed = true;
    and.push({
      $or: [{ completedAt: null }, { completedAt: { $exists: false } }],
    });
  } else if (options.status === 'completed') {
    filter.completedAt = { $ne: null };
  }

  if (options.service !== undefined && options.service !== null) {
    filter.services = options.service;
  }

  if (options.from || options.to) {
    filter.date = {
      ...(options.from ? { $gte: options.from } : {}),
      ...(options.to ? { $lt: options.to } : {}),
    };
  }

  const search = options.search?.trim();
  if (search) {
    const pattern = literalPattern(search);
    // only this artist's clients, so no other artist's client data is read
    const clientIds = await models.appointments.distinct('customerId', {
      artistId,
      deleted: false,
    });
    const [clients, services] = await Promise.all([
      clientIds.length
        ? models.customers
            .find(
              {
                id: { $in: clientIds },
                $or: [{ 'info.client_name': pattern }, { email: pattern }],
              },
              { id: 1 },
            )
            .lean()
        : [],
      models.services
        .find(
          {
            service: pattern,
            $or: [
              { artistId: null },
              { artistId: { $exists: false } },
              { artistId },
            ],
          },
          { id: 1 },
        )
        .lean(),
    ]);
    and.push({
      $or: [
        { customerId: { $in: clients.map((c) => c.id) } },
        { services: { $in: services.map((s) => s.id) } },
      ],
    });
  }

  if (and.length) {
    filter.$and = and;
  }
  return filter;
}
