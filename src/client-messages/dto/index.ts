import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

export const CARE_KINDS = ['pre-care', 'aftercare'] as const;

export class CareKindQueryDto {
  @IsIn(CARE_KINDS)
  type: (typeof CARE_KINDS)[number];

  // toClassOnly: the global ValidationPipe (whitelist, no transform) converts
  // the DTO back to a plain object, and a two-way transform would run again
  // on `true` and flip it to false
  @IsOptional()
  @Transform(
    ({ value }) =>
      value === undefined ? undefined : [true, '1', 'true'].includes(value),
    { toClassOnly: true },
  )
  @IsBoolean()
  ai?: boolean;
}

export class SendCareMessageDto {
  @IsIn(CARE_KINDS)
  type: (typeof CARE_KINDS)[number];

  // { subject, intro, sections: [{ heading, items }], closing }, validated
  // in the service; omit to send the default content
  @IsOptional()
  @IsObject()
  content?: Record<string, unknown>;
}

export const DELAY_UNITS = ['days', 'weeks', 'months'] as const;

export class DraftCheckInDto {
  // the per-unit maximum is checked in the service
  @IsInt()
  @Min(1)
  @Max(90)
  amount: number;

  @IsIn(DELAY_UNITS)
  unit: (typeof DELAY_UNITS)[number];

  @IsBoolean()
  requestPhoto: boolean;

  // false: the standard message instead of an AI draft
  @IsOptional()
  @IsBoolean()
  useAi?: boolean;
}

export class ScheduleCheckInDto {
  @IsInt()
  @Min(1)
  @Max(90)
  amount: number;

  @IsIn(DELAY_UNITS)
  unit: (typeof DELAY_UNITS)[number];

  @IsBoolean()
  requestPhoto: boolean;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  subject: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(3000)
  message: string;
}

export class CompleteAppointmentDto {
  @IsBoolean()
  sendAftercare: boolean;

  @IsOptional()
  @IsObject()
  aftercare?: Record<string, unknown>;

  // a healing check-in to schedule as part of completing
  @IsOptional()
  @ValidateNested()
  @Type(() => ScheduleCheckInDto)
  checkIn?: ScheduleCheckInDto;
}
