import { Module } from '@nestjs/common';

import { McpModule, McpTransportType } from '@rekog/mcp-nest';
import { GreetingResource } from './resources/greeting.resource';
import { GreetingPrompt } from './resources/greeting.prompt';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DatabaseTool } from './resources/database.tool';

require("dotenv").config();

@Module({
  imports: [
    McpModule.forRoot({
      name: 'playground-mcp-server',
      version: '0.0.1',
      transport: McpTransportType.STREAMABLE_HTTP,
      streamableHttp: {
        enableJsonResponse: true,
        sessionIdGenerator: undefined,
        statelessMode: true,
      },
    }),
    TypeOrmModule.forRoot({
      type: 'postgres',
      host: process.env.POSTGRES_HOST || 'localhost',
      port: process.env.POSTGRES_PORT ? parseInt(process.env.POSTGRES_PORT, 10) : 5432,
      username: process.env.POSTGRES_USER,
      password: process.env.POSTGRES_PASSWORD,
      database: process.env.POSTGRES_DATABASE || 'mcp_db',
      entities: [],
      synchronize: true,
    }),
  ],
  providers: [GreetingResource, DatabaseTool, GreetingPrompt],
})
export class AppModule {}