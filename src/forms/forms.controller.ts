import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { FormsService } from './forms.service';
import { GetUser, Roles } from 'src/auth/decorator';
import { UserRole } from 'src/enums';
import { UserDocument } from 'src/database/schema';
import {
  AddSectionDataDto,
  CreateCustomFormDto,
  NewFormVersionDto,
  UpdateCertainSectionsDto,
  UpdateSectionDataDto,
} from './dto';
import { UpdateServicesDto } from 'src/services/dto';
import { ParseServicesPipe } from './pipes/parse-services.pipe';
import {
  FormScanService,
  MAX_SCAN_PAGES,
  MAX_SCAN_PAGE_BYTES,
  ScanPage,
} from './form-scan.service';

@Controller('api/forms')
export class FormsController {
  constructor(
    private formsService: FormsService,
    private formScan: FormScanService,
  ) {}

  @Get('/root-templates')
  async getRootTemplates() {
    const forms = await this.formsService.getRootFormTemplates();

    return { forms };
  }

  @Roles(UserRole.ARTIST)
  @Get('/my-forms')
  async getArtistFormTemplate(@GetUser() artist: UserDocument) {
    const forms = await this.formsService.getArtistFormTemplates(artist);

    return { forms };
  }

  @Roles(UserRole.ARTIST)
  @Get('/my-service-forms')
  async getArtistFormTemplateForServices(
    @GetUser() artist: UserDocument,
    @Query('services', ParseServicesPipe) services: number[],
  ) {
    const forms = await this.formsService.getFormTemplatesForServices(
      artist.userId,
      services,
    );

    return { forms };
  }

  /** every form clients booking this service get, of every kind */
  @Roles(UserRole.ARTIST)
  @Get('/service/:serviceId')
  async getFormsForService(
    @GetUser() artist: UserDocument,
    @Param('serviceId', ParseIntPipe) serviceId: number,
  ) {
    const forms = await this.formsService.getFormsForService(
      artist.userId,
      serviceId,
    );
    return { forms };
  }

  /** whether scanning a paper form is available (needs OpenAI) */
  @Roles(UserRole.ARTIST)
  @Get('/scan/status')
  scanStatus() {
    return { enabled: this.formScan.enabled, maxPages: MAX_SCAN_PAGES };
  }

  /**
   * Reads photos of a paper form into a draft for the artist to check and
   * edit. Nothing is saved until they create the form.
   */
  @Roles(UserRole.ARTIST)
  @Post('/scan')
  @UseInterceptors(
    FilesInterceptor('pages', MAX_SCAN_PAGES + 1, {
      limits: { fileSize: MAX_SCAN_PAGE_BYTES },
    }),
  )
  async scanPaperForm(
    @GetUser() artist: UserDocument,
    @UploadedFiles() pages?: ScanPage[],
  ) {
    return this.formScan.scan(artist.userId, pages);
  }

  /** a form the artist built from scratch or from a scan */
  @Roles(UserRole.ARTIST)
  @Post('/custom')
  async createCustomForm(
    @GetUser() artist: UserDocument,
    @Body() dto: CreateCustomFormDto,
  ) {
    const form = await this.formsService.createCustomForm(artist.userId, dto);
    return { form };
  }

  @Roles(UserRole.ARTIST)
  @Post('/:templateId/services/:serviceId')
  async addServiceToForm(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('serviceId', ParseIntPipe) serviceId: number,
  ) {
    const form = await this.formsService.addServiceToForm(
      artist.userId,
      templateId,
      serviceId,
    );
    return { form };
  }

  @Roles(UserRole.ARTIST)
  @Delete('/:templateId/services/:serviceId')
  async removeServiceFromForm(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('serviceId', ParseIntPipe) serviceId: number,
  ) {
    const form = await this.formsService.removeServiceFromForm(
      artist.userId,
      templateId,
      serviceId,
    );
    return { form };
  }

  @Get('/appointment/:appointmentId')
  async getFormsForAnAppointment(
    @Param('appointmentId') appointmentId: string,
  ) {
    const { forms, metadata } =
      await this.formsService.getFormTemplatesForAppointment(appointmentId);

    return { metadata, forms };
  }

  @Roles(UserRole.ARTIST)
  @Post('/new-version')
  async createNewFormVersion(
    @GetUser() artist: UserDocument,
    @Body() dto: NewFormVersionDto,
  ) {
    const form = await this.formsService.createNewFormFromExistingTemplate(
      artist.userId,
      dto,
    );
    return form;
  }

  @Get('/:templateId')
  async getFormTemplateById(@Param('templateId') templateId: string) {
    const form = await this.formsService.getFormTemplateById(templateId);

    return { form };
  }

  @Put('/:templateId/update-services')
  async updateServicesForFormTemplate(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Body() dto: UpdateServicesDto,
  ) {
    const form = await this.formsService.updateServicesForFormTemplate(
      templateId,
      artist.userId,
      dto.services,
    );

    return { form };
  }

  @Patch('/:templateId/sections/:sectionId/data/:dataId/update')
  async updateDataInASeciton(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('sectionId') sectionId: string,
    @Param('dataId') dataId: string,
    @Body() dto: UpdateSectionDataDto,
  ) {
    const form = await this.formsService.updateDataInASection(
      artist.userId,
      templateId,
      sectionId,
      dataId,
      dto,
    );

    return { form };
  }

  @Patch('/:templateId/update-sections')
  async updateCertainFormTemplateSections(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Body() dto: UpdateCertainSectionsDto,
  ) {
    const form = await this.formsService.updateCertainFormTemplateSections(
      templateId,
      artist.userId,
      dto,
    );

    return { form };
  }

  @Delete('/:templateId/delete')
  async deleteFormTemplate(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
  ) {
    const form = await this.formsService.deleteFormTemplate(
      templateId,
      artist.userId,
    );

    return { form };
  }

  @Post('/:templateId/sections/:sectionId')
  async addDataToSection(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('sectionId') sectionId: string,
    @Body() dto: AddSectionDataDto,
  ) {
    const form = await this.formsService.addNewDataInASection(
      artist.userId,
      templateId,
      sectionId,
      dto,
    );

    return { form };
  }

  @Delete('/:templateId/sections/:sectionId')
  async deleteSection(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('sectionId') sectionId: string,
  ) {
    const form = await this.formsService.deleteSection(
      artist.userId,
      templateId,
      sectionId,
    );

    return { form };
  }

  @Delete('/:templateId/sections/:sectionId/data/:dataId')
  async deleteDataInSection(
    @GetUser() artist: UserDocument,
    @Param('templateId') templateId: string,
    @Param('sectionId') sectionId: string,
    @Param('dataId') dataId: string,
  ) {
    const form = await this.formsService.deleteDataInASection(
      artist.userId,
      templateId,
      sectionId,
      dataId,
    );

    return { form };
  }
}
