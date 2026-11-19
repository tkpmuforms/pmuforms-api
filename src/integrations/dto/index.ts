import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
} from 'class-validator';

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
