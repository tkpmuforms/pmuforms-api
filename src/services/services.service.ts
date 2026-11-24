import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UserDocument } from 'src/database/schema';
import {
  CUSTOM_SERVICE_ID_BASE,
  ServiceDocument,
} from 'src/database/schema/service.schema';

/** most custom services one artist can have at once */
export const MAX_CUSTOM_SERVICES = 50;

const sameName = (a: string, b: string) =>
  a.trim().toLowerCase() === b.trim().toLowerCase();

const escapeRegex = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

@Injectable()
export class ServicesService {
  constructor(
    @InjectModel('services')
    private serviceModel: Model<ServiceDocument>,
    @InjectModel('users')
    private userModel: Model<UserDocument>,
  ) {}

  /**
   * The shared list plus, for an artist, the services they created
   * (marked `custom: true`).
   */
  async getAllServices(artistId?: string) {
    const services = await this.serviceModel
      .find({
        $or: [
          { artistId: null },
          ...(artistId ? [{ artistId, isDeleted: { $ne: true } }] : []),
        ],
      })
      .sort({ service: 'asc' })
      .lean();

    return services.map(({ artistId: owner, isDeleted, ...service }) => {
      void isDeleted;
      return owner ? { ...service, custom: true } : service;
    });
  }

  async getArtistServices(artistId: string) {
    const artist = await this.userModel.findOne({ userId: artistId });
    if (!artist) {
      throw new NotFoundException(`artist with id ${artistId} not found`);
    }
    return artist.services ?? [];
  }

  async updateArtistServices(artistId: string, services: number[]) {
    // check if services exist
    const newServices: Pick<ServiceDocument, 'id' | 'service'>[] = [];
    for (const serviceId of services) {
      const service = await this.serviceModel.findOne({ id: serviceId });
      // another artist's custom service, or one that was removed, is not on
      // offer to this artist
      if (
        !service ||
        (service.artistId &&
          (service.artistId !== artistId || service.isDeleted))
      ) {
        throw new NotFoundException(`service with id ${serviceId} not found`);
      }
      newServices.push({ id: service.id, service: service.service });
    }

    const artist = await this.userModel.findOneAndUpdate(
      { userId: artistId },
      { services: newServices },
      { new: true },
    );

    return artist;
  }

  async getService(serviceId: number) {
    const service = this.serviceModel.findOne({ id: serviceId });

    return service;
  }

  /**
   * Creates a service only this artist sees and adds it to the services they
   * offer. Turns a name that matches one on the shared list, or one they
   * already made, into a clear message instead of a duplicate.
   */
  async createCustomService(artistId: string, name: string) {
    const clash = await this.serviceModel
      .findOne({
        service: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
        $or: [{ artistId: null }, { artistId, isDeleted: { $ne: true } }],
      })
      .lean();
    if (clash) {
      throw new ConflictException(
        clash.artistId
          ? `You already have a service called "${clash.service}".`
          : `"${clash.service}" is already on the list. Pick it from the services list instead.`,
      );
    }

    const count = await this.serviceModel.countDocuments({
      artistId,
      isDeleted: { $ne: true },
    });
    if (count >= MAX_CUSTOM_SERVICES) {
      throw new BadRequestException(
        `You can have up to ${MAX_CUSTOM_SERVICES} services of your own. Remove one you no longer offer first.`,
      );
    }

    // next free id in the custom range; a race with another artist creating
    // one at the same moment hits the unique index, so try again
    let service: ServiceDocument | null = null;
    for (let attempt = 0; attempt < 5 && !service; attempt++) {
      const last = await this.serviceModel
        .findOne({ id: { $gte: CUSTOM_SERVICE_ID_BASE } })
        .sort({ id: -1 })
        .select('id')
        .lean();
      const id = Math.max(CUSTOM_SERVICE_ID_BASE, (last?.id ?? 0) + 1);
      try {
        service = await this.serviceModel.create({
          id,
          service: name,
          artistId,
        });
      } catch (error) {
        if ((error as { code?: number })?.code !== 11000) throw error;
      }
    }
    if (!service) {
      throw new ConflictException('Could not save the service. Try again.');
    }

    const artist = await this.userModel.findOneAndUpdate(
      { userId: artistId, 'services.id': { $ne: service.id } },
      { $push: { services: { id: service.id, service: service.service } } },
      { new: true },
    );

    return {
      service: { id: service.id, service: service.service, custom: true },
      services: artist?.services ?? [],
    };
  }

  private async findOwnCustomService(artistId: string, serviceId: number) {
    const service = await this.serviceModel.findOne({
      id: serviceId,
      artistId,
      isDeleted: { $ne: true },
    });
    if (!service) {
      throw new NotFoundException('Service not found');
    }
    return service;
  }

  /** Renames a service the artist created, everywhere it is listed. */
  async renameCustomService(artistId: string, serviceId: number, name: string) {
    const service = await this.findOwnCustomService(artistId, serviceId);
    if (sameName(service.service, name) && service.service === name) {
      return { service: { id: service.id, service: name, custom: true } };
    }

    const clash = await this.serviceModel
      .findOne({
        id: { $ne: service.id },
        service: { $regex: `^${escapeRegex(name)}$`, $options: 'i' },
        $or: [{ artistId: null }, { artistId, isDeleted: { $ne: true } }],
      })
      .lean();
    if (clash) {
      throw new ConflictException(
        clash.artistId
          ? `You already have a service called "${clash.service}".`
          : `"${clash.service}" is already on the list.`,
      );
    }

    service.service = name;
    await service.save();
    await this.userModel.updateOne(
      { userId: artistId },
      { $set: { 'services.$[s].service': name } },
      { arrayFilters: [{ 's.id': service.id }] },
    );

    return { service: { id: service.id, service: name, custom: true } };
  }

  /**
   * Stops offering a service the artist created. Past appointments keep
   * showing its name; forms that were attached to it stay in their forms.
   */
  async deleteCustomService(artistId: string, serviceId: number) {
    const service = await this.findOwnCustomService(artistId, serviceId);
    service.isDeleted = true;
    await service.save();

    const artist = await this.userModel.findOneAndUpdate(
      { userId: artistId },
      { $pull: { services: { id: service.id } } },
      { new: true },
    );

    return { services: artist?.services ?? [] };
  }
}
