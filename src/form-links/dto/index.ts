import { IsNotEmpty, IsObject, IsString } from 'class-validator';

export class CreateFormLinkDto {
  @IsString()
  @IsNotEmpty()
  appointmentId: string;
}

export class SubmitFormLinkDto {
  @IsObject()
  data: Record<string, unknown>;
}
