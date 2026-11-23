import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

// where the artist started connecting, so the callback can send them back
// there. A fixed list, never a URL, so it can't be used to redirect elsewhere.
export const SQUARE_RETURN_TARGETS = ['web', 'mobile'] as const;
export type SquareReturnTarget = (typeof SQUARE_RETURN_TARGETS)[number];

export class SquareConnectQueryDto {
  @IsOptional()
  @IsIn(SQUARE_RETURN_TARGETS)
  returnTo?: SquareReturnTarget;
}

export class SquareOAuthCallbackQueryDto {
  @IsString()
  @IsOptional()
  code?: string;

  @IsString()
  @IsOptional()
  state?: string;

  @IsString()
  @IsOptional()
  error?: string;

  @IsString()
  @IsOptional()
  error_description?: string;
}

export class SquareServiceMappingDto {
  @IsInt()
  pmuServiceId: number;

  @IsString()
  @IsNotEmpty()
  squareServiceId: string;

  @IsString()
  @IsNotEmpty()
  squareVariationId: string;

  @IsBoolean()
  enabled: boolean;
}
