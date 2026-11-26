import {
  IsNotEmpty,
  IsString,
  IsInt,
  IsOptional,
  Min,
  IsPhoneNumber,
  IsUrl,
  IsBoolean,
  IsIn,
  MaxLength,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import { HEARD_FROM, HeardFrom } from 'src/growth/attribution';

export class UpdateBusinessNameDto {
  @IsString()
  @IsNotEmpty()
  businessName: string;
}

export class UpdateFcmTokenDto {
  @IsString()
  @IsNotEmpty()
  fcmToken: string;
}

export class UpdateSignatureUrlDto {
  @IsString()
  @IsNotEmpty()
  signature_url: string;
}

export class TestPushNotificationDto {
  @IsString()
  @IsNotEmpty()
  title: string;

  @IsString()
  @IsNotEmpty()
  body: string;
}

export class SearchMyArtistsQueryParamsDto {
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
  name?: string;
}

export class UpdateProfileDto {
  @IsString()
  @IsNotEmpty()
  firstName: string;

  @IsString()
  @IsOptional()
  lastName?: string;

  @IsString()
  @IsOptional()
  @IsPhoneNumber()
  phoneNumber?: string;

  @IsString()
  @IsOptional()
  @IsUrl()
  avatarUrl?: string;

  @IsBoolean()
  @IsOptional()
  removeAvatar?: boolean;
}

export class UpdateBusinessInfoDto {
  @IsString()
  @IsNotEmpty()
  businessName: string;

  @IsString()
  businessPhoneNumber: string;

  @IsString()
  @IsNotEmpty()
  businessAddress: string;

  @IsString()
  @IsOptional()
  website?: string;
}

/** "How did you hear about PMU Forms?", answered during onboarding */
export class UpdateHeardFromDto {
  @IsIn(HEARD_FROM)
  heardFrom: HeardFrom;

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(100)
  heardFromOther?: string;
}
