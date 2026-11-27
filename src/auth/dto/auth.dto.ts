import {
  IsBoolean,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
} from 'class-validator';

export class CreateCustomerDto {
  @IsString()
  @IsNotEmpty()
  accessToken: string;

  @IsString()
  @IsOptional()
  artistId: string;
}

export class CreateArtistDto {
  @IsString()
  @IsNotEmpty()
  accessToken: string;

  /** where the artist came from (utm parameters, referral code...); only saved at signup */
  @IsOptional()
  @IsObject()
  attribution?: Record<string, unknown>;

  @IsOptional()
  @IsIn(['web', 'ios', 'android'])
  platform?: string;

  /** signing in to join a team: never start a business of their own */
  @IsOptional()
  @IsBoolean()
  joinTeam?: boolean;
}

export class SwitchCustomerAuthContextDto {
  @IsString()
  @IsNotEmpty()
  artistId: string;
}

export class ChangePasswordDto {
  @IsString()
  @IsNotEmpty()
  firebaseIdToken: string;

  @IsString()
  @IsNotEmpty()
  newPassword: string;
}
