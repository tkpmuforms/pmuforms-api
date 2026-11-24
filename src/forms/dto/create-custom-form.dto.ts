import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { FormTemplateType } from 'src/enums';
import { CUSTOM_FIELD_KINDS, CustomFormFieldKind } from '../custom-form';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CustomFormFieldDto {
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  title: string;

  @IsIn(CUSTOM_FIELD_KINDS)
  kind: CustomFormFieldKind;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  autofill?: string;
}

export class CustomFormSectionDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(300)
  title?: string;

  @IsOptional()
  @IsBoolean()
  clientInformation?: boolean;

  @IsArray()
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => CustomFormFieldDto)
  fields: CustomFormFieldDto[];
}

export class CreateCustomFormDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Give the form a title' })
  @MaxLength(150)
  title: string;

  @IsEnum(FormTemplateType)
  type: FormTemplateType;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @Type(() => Number)
  @IsInt({ each: true })
  services?: number[];

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(40)
  @ValidateNested({ each: true })
  @Type(() => CustomFormSectionDto)
  sections: CustomFormSectionDto[];

  /** how it was started, kept as a tag */
  @IsOptional()
  @IsIn(['scratch', 'scan'])
  source?: 'scratch' | 'scan';
}
