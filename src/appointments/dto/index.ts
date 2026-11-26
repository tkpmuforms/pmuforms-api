import { Type } from 'class-transformer';
import {
  ID_CHECK_TYPES,
  IdCheckType,
} from 'src/database/schema/appointment.schema';
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsIn,
  Max,
  IsDate,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
} from 'class-validator';

export class BookAnApppointmentAsCustomerDto {
  @IsNotEmpty()
  @Type(() => Date) // Ensures the value is transformed into a Date object
  @IsDate()
  appointmentDate: Date;

  @IsString()
  @IsNotEmpty()
  artistId: string;

  @IsArray()
  @ArrayNotEmpty()
  @Type(() => Number)
  @IsInt({ each: true })
  services: number[];

  // the booker's IANA zone, e.g. 'America/New_York'; invalid zones are ignored
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;
}
export class BookAnApppointmentAsArtistDto {
  @IsNotEmpty()
  @Type(() => Date) // Ensures the value is transformed into a Date object
  @IsDate()
  appointmentDate: Date;

  @IsString()
  @IsNotEmpty()
  customerId: string;

  @IsArray()
  @ArrayNotEmpty()
  @Type(() => Number)
  @IsInt({ each: true })
  services: number[];

  // the booker's IANA zone, e.g. 'America/New_York'; invalid zones are ignored
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timeZone?: string;
}

export class PaginationParamsDto {
  @IsOptional()
  @Type(() => Number) // Ensures the value is cast to a number
  @IsInt({ message: 'Page must be an integer.' })
  @Min(1, { message: 'Page must be at least 1.' })
  page?: number;

  @IsOptional()
  @Type(() => Number) // Ensures the value is cast to a number
  @IsInt({ message: 'Limit must be an integer.' })
  @Min(1, { message: 'Limit must be at least 1.' })
  limit?: number;
}

export const APPOINTMENT_STATUSES = ['pending', 'signed', 'completed'] as const;
export type AppointmentStatusFilter = (typeof APPOINTMENT_STATUSES)[number];

/** the artist's appointment list: paging plus search and filters */
export class ArtistAppointmentsQueryDto extends PaginationParamsDto {
  // what the web and mobile apps send; the same as limit
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  perPage?: number;

  /** part of the client's name or email, or of a service name */
  @IsOptional()
  @IsString()
  @MaxLength(100)
  search?: string;

  /** pending: forms not signed; signed: signed, not done; completed: done */
  @IsOptional()
  @IsIn(APPOINTMENT_STATUSES)
  status?: AppointmentStatusFilter;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  service?: number;

  /** on or after (the client sends its own start of today for "upcoming") */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  /** before */
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  /** by date; newest first unless asc */
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sort?: 'asc' | 'desc';
}

export class EditAppointmentDto {
  @IsNotEmpty()
  @Type(() => Date) // Ensures the value is transformed into a Date object
  @IsDate()
  appointmentDate: Date;

  @IsArray()
  @ArrayNotEmpty()
  @Type(() => Number)
  @IsInt({ each: true })
  services: number[];
}

export class SignAppointmentDto {
  @IsString()
  @IsUrl()
  @IsNotEmpty()
  signatureUrl: string;
}

/** the artist looked at the client's ID; never the number or a photo */
export class RecordIdCheckDto {
  @IsIn(ID_CHECK_TYPES)
  idType: IdCheckType;

  @IsBoolean()
  over18: boolean;
}
