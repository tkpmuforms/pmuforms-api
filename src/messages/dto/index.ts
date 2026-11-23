import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

/** Limits shared with the contact forms. */
export const CONTACT_LIMITS = {
  name: { min: 1, max: 100 },
  email: { max: 254 },
  subject: { min: 2, max: 150 },
  message: { min: 10, max: 5000 },
} as const;

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

/** Trims and collapses line breaks, for values that end up in headers. */
const singleLine = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value.replace(/\s*[\r\n]+\s*/g, ' ').trim()
    : value;

export class CreateNewMessageDto {
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Email is required' })
  @MaxLength(CONTACT_LIMITS.email.max)
  @IsEmail({}, { message: 'Enter a valid email address' })
  email: string;

  @Transform(singleLine)
  @IsString()
  @IsNotEmpty({ message: 'Name is required' })
  @MinLength(CONTACT_LIMITS.name.min)
  @MaxLength(CONTACT_LIMITS.name.max, {
    message: `Name can be at most ${CONTACT_LIMITS.name.max} characters`,
  })
  @Matches(/^(?!.*(?:https?:\/\/|www\.))[^<>]*$/i, {
    message: 'Name can’t contain links or < > characters',
  })
  firstName: string;

  @Transform(singleLine)
  @IsString()
  @IsNotEmpty({ message: 'Subject is required' })
  @MinLength(CONTACT_LIMITS.subject.min, {
    message: `Subject must be at least ${CONTACT_LIMITS.subject.min} characters`,
  })
  @MaxLength(CONTACT_LIMITS.subject.max, {
    message: `Subject can be at most ${CONTACT_LIMITS.subject.max} characters`,
  })
  subject: string;

  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'Message is required' })
  @MinLength(CONTACT_LIMITS.message.min, {
    message: `Message must be at least ${CONTACT_LIMITS.message.min} characters`,
  })
  @MaxLength(CONTACT_LIMITS.message.max, {
    message: `Message can be at most ${CONTACT_LIMITS.message.max} characters`,
  })
  message: string;

  /** Cloudflare Turnstile token from the contact form widget. */
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  turnstileToken?: string;

  /** Honeypot: hidden from people, so any value means a bot filled it in. */
  @IsOptional()
  @IsString()
  website?: string;
}
