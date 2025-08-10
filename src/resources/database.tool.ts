import type { Request } from 'express';
import { Injectable, Logger } from '@nestjs/common';
import { Tool } from '@rekog/mcp-nest';
import type { Context } from '@rekog/mcp-nest';
import { Progress } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseTool {
  private readonly logger = new Logger(DatabaseTool.name);
  constructor(@InjectDataSource() private dataSource: DataSource) { }

  @Tool({
    name: 'list_schemas',
    description:
      "List all database schemas",
  })
  async listSchemas() {
    try {
      this.logger.log(`List all database schemas`);
      const rows = await this.dataSource.query(`SELECT schema_name FROM information_schema.schemata ORDER BY schema_name`);
      this.logger.log(`Raw query result: ` + JSON.stringify(rows));
      if (!Array.isArray(rows)) {
        this.logger.error('Query did not return an array.');
        return { error: 'Query did not return an array.' };
      }
      this.logger.log(`Found ${rows.length} schemas`);
      return { schemas: rows.map((r: any) => r.schema_name) };
    } catch (err: unknown) {
      this.logger.error(`Error listing schemas: ${err instanceof Error ? err.message : String(err)}`);
      return { error: (err instanceof Error ? err.message : String(err)) };
    }
  }
  @Tool({
    name: 'list_objects',
    description: 'List tables, views, sequences, and extensions in a schema',
    parameters: z.object({
      schema: z.string().describe('Schema name'),
    }),
  })
  async listObjects({ schema }) {
    const sql = `
      SELECT table_name, 'table' AS type FROM information_schema.tables WHERE table_schema = $1
      UNION ALL
      SELECT table_name, 'view' AS type FROM information_schema.views WHERE table_schema = $1
      UNION ALL
      SELECT sequence_name AS table_name, 'sequence' AS type FROM information_schema.sequences WHERE sequence_schema = $1
      UNION ALL
      SELECT extname AS table_name, 'extension' AS type FROM pg_extension WHERE extnamespace = (SELECT oid FROM pg_namespace WHERE nspname = $1)
      ORDER BY type, table_name;
    `;
    try {
      const rows = await this.dataSource.query(sql, [schema]);
      return { objects: rows };
    } catch (err) {
      this.logger.error(`Error listing objects: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'get_object_details',
    description: 'Get details about a specific object (columns, constraints, indexes, etc)',
    parameters: z.object({
      schema: z.string().describe('Schema name'),
      object: z.string().describe('Object name'),
      type: z.string().describe('Object type (table, view, sequence, extension)'),
    }),
  })
  async getObjectDetails({ schema, object, type }) {
    try {
      if (type === 'table' || type === 'view') {
        const columns = await this.dataSource.query(
          `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2`,
          [schema, object]
        );
        const constraints = await this.dataSource.query(
          `SELECT constraint_type, constraint_name FROM information_schema.table_constraints WHERE table_schema = $1 AND table_name = $2`,
          [schema, object]
        );
        const indexes = await this.dataSource.query(
          `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`,
          [schema, object]
        );
        return { columns, constraints, indexes };
      } else if (type === 'sequence') {
        const seq = await this.dataSource.query(
          `SELECT * FROM information_schema.sequences WHERE sequence_schema = $1 AND sequence_name = $2`,
          [schema, object]
        );
        return { sequence: seq };
      } else if (type === 'extension') {
        const ext = await this.dataSource.query(
          `SELECT * FROM pg_extension WHERE extname = $1`,
          [object]
        );
        return { extension: ext };
      } else {
        return { error: 'Unsupported object type' };
      }
    } catch (err) {
      this.logger.error(`Error getting object details: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'execute_sql',
    description: 'Execute SQL statements (with read-only mode support)',
    parameters: z.object({
      sql: z.string().describe('SQL statement to execute'),
      readOnly: z.boolean().optional().describe('If true, only allow SELECT statements'),
    }),
  })
  async executeSql({ sql, readOnly }) {
    try {
      if (readOnly && !/^\s*select/i.test(sql)) {
        return { error: 'Only SELECT statements are allowed in read-only mode.' };
      }
      const rows = await this.dataSource.query(sql);
      return { rows };
    } catch (err) {
      this.logger.error(`Error executing SQL: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'explain_query',
    description: 'Get EXPLAIN plans, optionally with hypothetical indexes',
    parameters: z.object({
      sql: z.string().describe('SQL query to explain'),
      hypotheticalIndexes: z.array(z.string()).optional().describe('Hypothetical index definitions'),
    }),
  })
  async explainQuery({ sql, hypotheticalIndexes }) {
    try {
      if (hypotheticalIndexes && hypotheticalIndexes.length > 0) {
        await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS hypopg');
        for (const idx of hypotheticalIndexes) {
          await this.dataSource.query(`SELECT * FROM hypopg_create_index('${idx}')`);
        }
      }
      const plan = await this.dataSource.query('EXPLAIN ' + sql);
      return { plan };
    } catch (err) {
      this.logger.error(`Error explaining query: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'get_top_queries',
    description: 'Report slowest queries using pg_stat_statements',
  })
  async getTopQueries() {
    try {
      await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
      const rows = await this.dataSource.query(`
        SELECT query, calls, total_time, rows, mean_time, stddev_time
        FROM pg_stat_statements
        ORDER BY total_time DESC
        LIMIT 10
      `);
      return { queries: rows };
    } catch (err) {
      this.logger.error(`Error getting top queries: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'analyze_workload_indexes',
    description: 'Recommend indexes for resource-intensive queries',
  })
  async analyzeWorkloadIndexes() {
    // Placeholder: Real implementation would require query workload analysis
    return { recommendations: ['Index analysis not implemented.'] };
  }

  @Tool({
    name: 'analyze_query_indexes',
    description: 'Recommend indexes for up to 10 specific queries',
    parameters: z.object({
      queries: z.array(z.string()).max(10).describe('SQL queries to analyze'),
    }),
  })
  async analyzeQueryIndexes({ queries }) {
    // Placeholder: Real implementation would require query analysis
    return { recommendations: queries.map((q, i) => `Index recommendation for query ${i + 1} not implemented.`) };
  }

  @Tool({
    name: 'analyze_db_health',
    description: 'Comprehensive health checks (buffer cache, connections, constraints, etc)',
  })
  async analyzeDbHealth() {
    try {
      const bufferCache = await this.dataSource.query('SELECT * FROM pg_buffercache LIMIT 10');
      const connections = await this.dataSource.query('SELECT * FROM pg_stat_activity LIMIT 10');
      const constraints = await this.dataSource.query('SELECT * FROM information_schema.table_constraints LIMIT 10');
      return { bufferCache, connections, constraints };
    } catch (err) {
      this.logger.error(`Error analyzing DB health: ${err.message}`);
      return { error: err.message };
    }
  }
}
