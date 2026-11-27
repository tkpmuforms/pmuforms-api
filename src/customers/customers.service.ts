import type { ActorRef } from 'src/database/schema';
import { collectStorageUrls, storedFileKey } from 'src/firebase/storage-urls';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Model, PipelineStage, RootFilterQuery } from 'mongoose';
import { InjectModel } from '@nestjs/mongoose';
import {
  AppointmentDocument,
  CustomerDocument,
  FilledFormDocument,
  RelationshipDocument,
  UserDocument,
} from 'src/database/schema';
import { paginationMetaGenerator } from 'src/utils';
import { literalPattern } from 'src/appointments/appointment-search';
import {
  AppointmentRow,
  ClientRow,
  ClientSummary,
  emptySummary,
  filterAndSortClients,
  needsAllAppointments,
  summarizeAppointments,
} from './client-filters';
import {
  CreateCustomerDto,
  CreateCustomerNoteDto,
  EditCustomerNoteDto,
  GetMyCustomersQueryParamsDto,
  SearchMyCustomersQueryParamsDto,
  UpdateCustomerPersonalDetailsDto,
  UpdatePersonalDetailsDto,
} from './dto';
import { randomUUID } from 'node:crypto';
import { FirebaseService } from 'src/firebase/firebase.service';
import { FilledFormStatus, NoteKind } from 'src/enums';
import { UserRecord } from 'firebase-admin/auth';
import { PlanLimitsService } from 'src/plans/plan-limits.service';

@Injectable()
export class CustomersService {
  constructor(
    private firebaseService: FirebaseService,
    @InjectModel('relationships')
    private relationshipModel: Model<RelationshipDocument>,
    @InjectModel('users')
    private userModel: Model<UserDocument>,
    @InjectModel('customers')
    private customerModel: Model<CustomerDocument>,
    @InjectModel('appointments')
    private appointmentModel: Model<AppointmentDocument>,
    @InjectModel('filled-forms')
    private filledFormModel: Model<FilledFormDocument>,
    private planLimits: PlanLimitsService,
  ) {}

  private async checkRelationship({
    artistId,
    customerId,
  }: {
    artistId: string;
    customerId: string;
  }) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      throw new ForbiddenException(
        `there is no relationship between customer ${customerId}`,
      );
    }
  }

  async getArtistCustomers(
    artistId: string,
    options: GetMyCustomersQueryParamsDto,
  ) {
    const queryObject: RootFilterQuery<RelationshipDocument> = { artistId };

    const { page = 1, limit = 10 } = options;
    const skip = (page - 1) * limit;

    const docCount = await this.relationshipModel.countDocuments(queryObject);

    const metadata = paginationMetaGenerator(docCount, page, limit);

    const customers = await this.relationshipModel
      .find(queryObject)
      .populate('customer', '-notes')
      .skip(skip)
      .limit(limit);

    const sortedCustomers = customers.sort((a, b) =>
      a.customer?.info?.client_name.localeCompare(
        b.customer?.info?.client_name,
      ),
    );

    return { metadata, customers: sortedCustomers };
  }

  async getCustomer(artistId: string, customerId: string) {
    const relationship = await this.relationshipModel
      .findOne({
        customerId,
        artistId,
      })
      .populate('customer', '-notes');

    if (!relationship) {
      throw new ForbiddenException(
        `artist with id ${artistId} and customer with id ${customerId} have no relationship`,
      );
    }

    return relationship.customer;
  }

  async deleteCustomer(artistId: string, customerId: string) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      throw new NotFoundException(
        `there is no relationship between customer ${customerId} and artist ${artistId}`,
      );
    }

    // check if customer has appointments
    const numOfCustomerAppointments =
      await this.appointmentModel.countDocuments({ customerId });

    if (numOfCustomerAppointments > 0) {
      throw new BadRequestException(
        `customer has ${numOfCustomerAppointments} appointments, cannot delete customer`,
      );
    }

    await relationship.deleteOne();

    const customer = await this.customerModel.findOne({ id: customerId });
    if (!customer) return;

    // still another artist's client: only this artist's notes (and their
    // photos) go; the client's own record and login stay for the other artist
    const otherArtists = await this.relationshipModel.countDocuments({
      customerId,
    });
    if (otherArtists > 0) {
      const mine = customer.notes?.filter((n) => n.artistId === artistId) ?? [];
      if (mine.length) {
        customer.notes = customer.notes.filter((n) => n.artistId !== artistId);
        await customer.save();
        await this.firebaseService.deleteFilesByUrl(
          mine.map((n) => n.imageUrl),
        );
      }
      return;
    }

    // every file the record links to: note photos, signature, profile photo
    const files = collectStorageUrls(customer.toObject());
    await this.customerModel.deleteOne({ id: customerId });
    await this.firebaseService.deleteFilesByUrl(files);

    const uuidRegex =
      /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    if (!uuidRegex.test(customerId)) {
      await this.firebaseService.deleteUser(customerId);
    }
  }

  async getCustomerNotes(artistId: string, customerId: string) {
    await this.checkRelationship({ artistId, customerId });
    const customer = await this.customerModel.findOne({ id: customerId });

    const artistsNotesForCustomer = customer.notes?.filter((note) => {
      return note.artistId === artistId;
    });

    return artistsNotesForCustomer ?? [];
  }

  async createCustomerNote(
    artistId: string,
    customerId: string,
    dto: CreateCustomerNoteDto,
    // who wrote it: the owner or a team member
    addedBy?: ActorRef,
  ) {
    await this.checkRelationship({ artistId, customerId });

    const customer = await this.customerModel.findOne({ id: customerId });

    if (!customer) {
      throw new NotFoundException(`customer with id ${customerId} not found`);
    }

    const newNote = {
      id: randomUUID(),
      imageUrl: dto?.imageUrl || undefined,
      date: new Date(),
      note: dto?.note || '',
      artistId,
      kind: NoteKind.NOTE,
      ...(addedBy ? { addedBy } : {}),
    };

    if (!newNote.note && !newNote.imageUrl) {
      return newNote;
    }

    const existingNotes = customer.notes ?? [];

    customer.notes = [newNote, ...existingNotes];

    await customer.save();

    return newNote;
  }

  async editCustomerNote(
    artistId: string,
    customerId: string,
    noteId: string,
    dto: EditCustomerNoteDto,
  ) {
    if (!dto?.imageUrl && !dto?.note) {
      throw new ForbiddenException(`there is no note content to update`);
    }

    await this.checkRelationship({ artistId, customerId });

    const customer = await this.customerModel.findOne({ id: customerId });

    const noteIndex = customer.notes.findIndex((note) => note.id === noteId);

    if (noteIndex === -1) {
      throw new NotFoundException(`customer note with id ${noteId} not found`);
    }

    if (customer.notes[noteIndex].artistId !== artistId) {
      throw new ForbiddenException(`you are not authorized to edit this note`);
    }

    // emails and client photos are a record of what happened
    if ((customer.notes[noteIndex].kind ?? NoteKind.NOTE) !== NoteKind.NOTE) {
      throw new ForbiddenException(
        `this note is a record of communication with the client and can't be changed`,
      );
    }

    // a replaced photo's file goes too, once the note no longer points at it
    // (compared by file: the same photo can come back as a different link)
    const replacedImage =
      dto?.imageUrl &&
      storedFileKey(customer.notes[noteIndex].imageUrl) !==
        storedFileKey(dto.imageUrl)
        ? customer.notes[noteIndex].imageUrl
        : undefined;
    if (dto?.imageUrl) {
      customer.notes[noteIndex].imageUrl = dto.imageUrl;
    }

    if (dto?.note) {
      customer.notes[noteIndex].note = dto.note;
    }

    customer.notes[noteIndex].date = new Date();

    await customer.save();
    if (replacedImage) {
      await this.firebaseService.deleteFilesByUrl([replacedImage]);
    }

    return customer.notes[noteIndex];
  }

  async deleteCustomerNote(
    artistId: string,
    customerId: string,
    noteId: string,
  ) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      throw new ForbiddenException(
        `there is no relationship between you and customer ${customerId}`,
      );
    }

    const customer = await this.customerModel.findOne({ id: customerId });

    const noteIndex = customer.notes.findIndex((note) => note.id === noteId);

    if (noteIndex === -1) {
      throw new NotFoundException(`customer note with id ${noteId} not found`);
    }

    if (customer.notes[noteIndex].artistId !== artistId) {
      throw new ForbiddenException(`you are not authorized to edit this note`);
    }

    // emails and client photos are a record of what happened
    if ((customer.notes[noteIndex].kind ?? NoteKind.NOTE) !== NoteKind.NOTE) {
      throw new ForbiddenException(
        `this note is a record of communication with the client and can't be changed`,
      );
    }

    const deletedNote = customer.notes.splice(noteIndex, 1);

    await customer.save();
    // and its photo, which would otherwise outlive the note
    await this.firebaseService.deleteFilesByUrl(
      deletedNote.map((note) => note.imageUrl),
    );

    return deletedNote;
  }

  async searchMyCustomers(
    artistId: string,
    params: SearchMyCustomersQueryParamsDto,
  ) {
    const { page = 1, limit = 10, name } = params;
    const skip = (page - 1) * limit;
    const now = new Date();
    const search = name?.trim();
    const pattern = search ? literalPattern(search) : null;

    // every client of this artist that matches the search: just enough to
    // filter, sort and pick a page
    const rows: (ClientRow & { _id?: unknown })[] =
      await this.relationshipModel.aggregate([
        { $match: { artistId } },
        {
          $lookup: {
            from: 'customers',
            localField: 'customerId',
            foreignField: 'id',
            as: 'customer',
          },
        },
        { $unwind: '$customer' },
        ...(pattern
          ? [
              {
                $match: {
                  $or: [
                    { 'customer.info.client_name': pattern },
                    { 'customer.name': pattern },
                    { 'customer.email': pattern },
                    { 'customer.info.cell_phone': pattern },
                  ],
                },
              },
            ]
          : []),
        {
          $project: {
            _id: 0,
            customerId: 1,
            addedAt: '$createdAt',
            sortName: {
              $toLower: {
                $ifNull: [
                  '$customer.info.client_name',
                  { $ifNull: ['$customer.name', ''] },
                ],
              },
            },
          },
        },
      ]);

    // one row per client, even if the link was saved twice
    const seen = new Set<string>();
    const clients = rows.filter(
      (row) => !seen.has(row.customerId) && !!seen.add(row.customerId),
    );

    const options = {
      activity: params.activity,
      service: params.service,
      formsPending: params.formsPending,
      sort: params.sort,
    };
    const appointmentsOf = (customerIds?: string[]) =>
      this.appointmentModel
        .find(
          {
            artistId,
            deleted: { $ne: true },
            ...(customerIds ? { customerId: { $in: customerIds } } : {}),
          },
          { customerId: 1, date: 1, services: 1, signed: 1, completedAt: 1 },
        )
        .lean<AppointmentRow[]>();

    let summaries = new Map<string, ClientSummary>();
    if (needsAllAppointments(options)) {
      summaries = summarizeAppointments(await appointmentsOf(), now);
    }
    const matching = filterAndSortClients(clients, summaries, options, now);
    const pageIds = matching
      .slice(skip, skip + Number(limit))
      .map((c) => c.customerId);
    if (!needsAllAppointments(options) && pageIds.length) {
      summaries = summarizeAppointments(await appointmentsOf(pageIds), now);
    }

    const customers = pageIds.length
      ? await this.customerModel.find({ id: { $in: pageIds } }).lean()
      : [];
    const byId = new Map(customers.map((c) => [c.id, c]));

    return {
      metadata: paginationMetaGenerator(matching.length, page, limit),
      customers: pageIds
        .filter((id) => byId.has(id))
        .map((id) => ({
          ...byId.get(id),
          summary: summaries.get(id) ?? emptySummary(),
        })),
    };
  }

  async updatePersonalDetails(
    customerId: string,
    personalDetails: UpdatePersonalDetailsDto,
  ) {
    const customer = await this.customerModel.findOne({ id: customerId });

    if (!customer) {
      throw new NotFoundException(`customer with id ${customerId} not found`);
    }

    //update the details
    const name = `${personalDetails.firstName} ${personalDetails.lastName}`;
    const updateCustomerData = {
      name,
      info: {
        client_name: name,
        date_of_birth: personalDetails.dob.toISOString(),
        home_address: personalDetails.homeAddress,
        cell_phone: personalDetails.primaryPhone,
        referred: personalDetails.referralSource,
        emergency_contact_name: personalDetails.emergencyContactName,
        emergency_contact_phone: personalDetails.emergencyContactPhone,
        avatar_url: personalDetails.avatarUrl,
      },
    };

    const updatedCustomer = await this.customerModel.findOneAndUpdate(
      { id: customerId },
      updateCustomerData,
    );

    return updatedCustomer;
  }

  async updateCustomerPersonalDetails(
    artistId: string,
    customerId: string,
    personalDetails: UpdateCustomerPersonalDetailsDto,
  ) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      throw new ForbiddenException(
        'there is no relationship between customer and artist',
      );
    }

    const customer = await this.customerModel.findOne({ id: customerId });

    //update the details
    const name = personalDetails.name;
    customer.name = name;
    customer.info.client_name = name;

    if (personalDetails.primaryPhone)
      customer.info.cell_phone = personalDetails.primaryPhone;

    if (personalDetails.email) {
      customer.email = personalDetails.email;
      const uuidRegex =
        /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
      if (!uuidRegex.test(customerId)) {
        await this.firebaseService.updateEmail(
          customer.id,
          personalDetails.email,
        );
      }
    }

    await customer.save();

    return customer;
  }

  async updateCustomerSignatureUrl(
    artistId: string,
    customerId: string,
    url: string,
  ) {
    const relationship = await this.relationshipModel.findOne({
      artistId,
      customerId,
    });

    if (!relationship) {
      throw new ForbiddenException(
        'there is no relationship between customer and artist',
      );
    }

    const customer = await this.customerModel.findOne({ id: customerId });

    if (!customer) {
      throw new NotFoundException(`customer with id ${customerId} not found`);
    }

    customer.signature_url = url;
    await customer.save();

    delete customer.notes;

    return customer;
  }

  async createCustomer(artistId: string, dto: CreateCustomerDto) {
    let firebaseUser: UserRecord | undefined;
    if (dto.email) {
      firebaseUser = await this.firebaseService.getUserByEmail(
        dto.email.toLowerCase(),
      );
      if (!firebaseUser) {
        firebaseUser = await this.firebaseService.createUser({
          email: dto.email.toLowerCase(),
          displayName: dto.name,
        });
      }
    }

    let customer = await this.customerModel.findOne({
      id: firebaseUser.uid ?? undefined,
      email: dto?.email,
    });

    if (customer) {
      const relationship = await this.relationshipModel.findOne({
        artistId,
        customerId: customer.id,
      });

      if (relationship) {
        throw new BadRequestException('Client already exists');
      }
    }

    // Starter: 10 clients in the account
    const artist = await this.userModel.findOne({ userId: artistId });
    if (artist) {
      await this.planLimits.assertCanAddClient(artist, { source: 'artist' });
    }

    const customerId = customer?.id ?? firebaseUser?.uid ?? randomUUID();

    if (!customer) {
      customer = await this.customerModel.create({
        id: customerId,
        email: dto?.email ?? undefined,
        name: dto.name,
        info: { client_name: dto.name, cell_phone: dto?.phone ?? undefined },
      });
    }

    await this.relationshipModel.findOneAndUpdate(
      { artistId, customerId: customer.id },
      { artistId, customerId: customer.id },
      { upsert: true },
    );
    if (artist) void this.planLimits.afterClientAdded(artist);
    return customer;
  }

  /** Whether this email is already one of the artist's clients. */
  async isClientOfArtist(artistId: string, rawEmail: string) {
    const email = rawEmail.trim().toLowerCase();
    const customers = await this.customerModel
      .find({ email: { $in: [email, rawEmail] } })
      .select('id')
      .lean<Array<{ id: string }>>();
    if (!customers.length) return false;
    return Boolean(
      await this.relationshipModel.exists({
        artistId,
        customerId: { $in: customers.map((c) => c.id) },
      }),
    );
  }

  /**
   * Same account setup as createCustomer, but returns the existing client
   * instead of failing when they already belong to this artist. Used when
   * importing bookings from a connected provider.
   */
  async findOrCreateCustomerForArtist(
    artistId: string,
    details: { email: string; name: string; phone?: string },
  ) {
    const email = details.email.trim().toLowerCase();

    let firebaseUser = await this.firebaseService.getUserByEmail(email);
    if (!firebaseUser) {
      firebaseUser = await this.firebaseService.createUser({
        email,
        displayName: details.name,
      });
    }

    let customer = await this.customerModel.findOne({
      $or: [{ id: firebaseUser.uid }, { email }, { email: details.email }],
    });

    if (!customer) {
      customer = await this.customerModel.create({
        id: firebaseUser.uid,
        email,
        name: details.name,
        info: {
          client_name: details.name,
          cell_phone: details.phone ?? undefined,
        },
      });
    }

    await this.relationshipModel.findOneAndUpdate(
      { artistId, customerId: customer.id },
      { artistId, customerId: customer.id },
      { upsert: true },
    );

    return customer;
  }

  async getCustomerMetrics(artistId: string, customerId: string) {
    await this.checkRelationship({ artistId, customerId });

    const totalApppointmentsPromise = this.appointmentModel.countDocuments({
      artistId,
      customerId,
    });

    const pendingFilledForms: PipelineStage[] = [
      {
        $lookup: {
          from: 'appointments',
          localField: 'appointmentId',
          foreignField: 'id',
          as: 'appointment',
        },
      },
      {
        $unwind: {
          path: '$appointment',
          includeArrayIndex: '0',
          preserveNullAndEmptyArrays: false,
        },
      },
      {
        $project: {
          id: 1,
          status: 1,
          clientId: 1,
          appointmentId: 1,
          appointment: 1,
        },
      },
      {
        $match: {
          'appointment.artistId': artistId,
          clientId: customerId,
          status: FilledFormStatus.INCOMPLETE,
        },
      },

      {
        $facet: {
          aggregation: [
            {
              $count: 'count',
            },
          ],
        },
      },
    ];

    const pendingFilledFormsPromise =
      this.filledFormModel.aggregate(pendingFilledForms);

    const [totalAppointments, pendingFormsAgg] = await Promise.all([
      totalApppointmentsPromise,
      pendingFilledFormsPromise,
    ]);

    const pendingForms = pendingFormsAgg?.[0]?.aggregation?.[0]?.count || 0;

    return { totalAppointments, pendingForms };
  }
}
