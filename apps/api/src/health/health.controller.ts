import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/decorators.js';

@Public()
@Controller('health')
export class HealthController {
  @Get()
  get(): { status: 'ok'; time: string } {
    return { status: 'ok', time: new Date().toISOString() };
  }
}
