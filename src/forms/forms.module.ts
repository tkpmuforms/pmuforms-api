import { Module } from '@nestjs/common';
import { FormsController } from './forms.controller';
import { FormsService } from './forms.service';
import { FormScanService } from './form-scan.service';

@Module({
  controllers: [FormsController],
  providers: [FormsService, FormScanService],
})
export class FormsModule {}
