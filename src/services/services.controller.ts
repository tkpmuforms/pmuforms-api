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
} from '@nestjs/common';
import { ServicesService } from './services.service';
import { UserRole } from 'src/enums';
import { GetUser, Roles } from 'src/auth/decorator';
import { CustomServiceDto, UpdateServicesDto } from './dto';
import { UserDocument } from 'src/database/schema';

@Controller('api/services')
export class ServicesController {
  constructor(private readonly servicesService: ServicesService) {}

  @Get('/')
  async getAllServices(@GetUser() user?: UserDocument) {
    const services = await this.servicesService.getAllServices(user?.userId);

    return { services };
  }

  @Get('/artist-services/:artistId')
  async getArtistServices(@Param('artistId') artistId: string) {
    const services = await this.servicesService.getArtistServices(artistId);

    return { services };
  }

  @Roles(UserRole.ARTIST)
  @Put('/update-services')
  async updateArtistServices(
    @GetUser() user: UserDocument,
    @Body() dto: UpdateServicesDto,
  ) {
    const artist = await this.servicesService.updateArtistServices(
      user.userId,
      dto.services,
    );
    return { services: artist.services };
  }

  @Roles(UserRole.ARTIST)
  @Post('/custom')
  async createCustomService(
    @GetUser() user: UserDocument,
    @Body() dto: CustomServiceDto,
  ) {
    return this.servicesService.createCustomService(user.userId, dto.name);
  }

  @Roles(UserRole.ARTIST)
  @Patch('/custom/:serviceId')
  async renameCustomService(
    @GetUser() user: UserDocument,
    @Param('serviceId', ParseIntPipe) serviceId: number,
    @Body() dto: CustomServiceDto,
  ) {
    return this.servicesService.renameCustomService(
      user.userId,
      serviceId,
      dto.name,
    );
  }

  @Roles(UserRole.ARTIST)
  @Delete('/custom/:serviceId')
  async deleteCustomService(
    @GetUser() user: UserDocument,
    @Param('serviceId', ParseIntPipe) serviceId: number,
  ) {
    return this.servicesService.deleteCustomService(user.userId, serviceId);
  }

  @Get('/:serviceId')
  async getService(@Param('serviceId') serviceId: number) {
    const service = await this.servicesService.getService(serviceId);
    return { service };
  }
}
