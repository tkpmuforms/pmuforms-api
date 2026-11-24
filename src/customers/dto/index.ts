import { Transform, Type } from 'class-transformer';
import {
  CLIENT_ACTIVITY,
  CLIENT_SORTS,
  ClientActivity,
  ClientSort,
} from '../client-filters';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  Min,
  IsString,
  IsNotEmpty,
  MaxLength,
  IsDate,
  IsEmail,
  IsPhoneNumber,
} from 'class-validator';

export class GetMyCustomersQueryParamsDto {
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

export class CreateCustomerNoteDto {
  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  note?: string;
}

export class EditCustomerNoteDto {
  @IsOptional()
  @IsString()
  imageUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  note?: string;
}

export class UpdateCustomerPersonalDetailsDto {
  @IsString()
  @MaxLength(500)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  primaryPhone?: string;

  @IsOptional()
  @IsString()
  @IsEmail()
  @MaxLength(100)
  email?: string;
}

export class SearchMyCustomersQueryParamsDto {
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

  @IsOptional()
  @IsString()
  @MaxLength(100)
  name: string | undefined;

  /** upcoming, no-upcoming, lapsed (no visit in 6 months), never, new */
  @IsOptional()
  @IsIn(CLIENT_ACTIVITY)
  activity?: ClientActivity;

  /** clients who've booked this service */
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  service?: number;

  /** clients with an appointment whose forms aren't signed yet */
  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true')
  @IsBoolean()
  formsPending?: boolean;

  @IsOptional()
  @IsIn(CLIENT_SORTS)
  sort?: ClientSort;
}

export class UpdatePersonalDetailsDto {
  @IsNotEmpty()
  @IsString()
  firstName: string;

  @IsNotEmpty()
  @IsString()
  lastName: string;

  @IsNotEmpty()
  @Type(() => Date) // Ensures the value is transformed into a Date object
  @IsDate()
  dob: Date;

  @IsNotEmpty()
  @IsString()
  homeAddress: string;

  @IsNotEmpty()
  @IsString()
  primaryPhone: string;

  @IsOptional()
  @IsString()
  referralSource: string;

  @IsOptional()
  @IsString()
  emergencyContactName: string;

  @IsOptional()
  @IsString()
  emergencyContactPhone: string;

  @IsOptional()
  @IsString()
  avatarUrl: string;
}

export class CreateCustomerDto {
  @IsString()
  @IsEmail()
  @IsOptional()
  email?: string | undefined;

  @IsString()
  @IsPhoneNumber()
  @IsOptional()
  phone?: string | undefined;

  @IsString()
  @IsNotEmpty()
  name: string;
}
