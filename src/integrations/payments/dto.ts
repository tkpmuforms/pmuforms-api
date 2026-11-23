import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';
import { PaymentRequestKind } from 'src/enums';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class CreatePaymentRequestDto {
  @IsString()
  @IsNotEmpty()
  appointmentId: string;

  @IsEnum(PaymentRequestKind)
  kind: PaymentRequestKind;

  /** decimal text exactly as typed, e.g. "150" or "49.99" */
  @Transform(trim)
  @IsString()
  @Matches(/^\d{1,6}(\.\d{1,2})?$/, {
    message: 'Enter an amount like 50 or 49.99',
  })
  amount: string;

  /** shown to the client in the email */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;

  /** email the link to the client now (default true) */
  @IsOptional()
  @IsBoolean()
  sendEmail?: boolean;

  /** client-generated id; repeating it returns the same request and link */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  requestId: string;
}

export class ListPaymentRequestsQueryDto {
  @IsString()
  @IsNotEmpty()
  appointmentId: string;
}
