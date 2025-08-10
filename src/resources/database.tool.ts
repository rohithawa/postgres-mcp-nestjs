import { Injectable, Logger } from '@nestjs/common';
import { Tool } from '@rekog/mcp-nest';
import { z } from 'zod';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';

@Injectable()
export class DatabaseTool {
  private readonly logger = new Logger(DatabaseTool.name);
  constructor(@InjectDataSource() private dataSource: DataSource) { }

  @Tool({
    name: 'list_schemas',
    description: 'List all schemas in the database, including owner and type (system/user)',
  })
  async listSchemas() {
    try {
      const rows = await this.dataSource.query(`
        SELECT
          schema_name,
          schema_owner,
          CASE
            WHEN schema_name LIKE 'pg_%' THEN 'System Schema'
            WHEN schema_name = 'information_schema' THEN 'System Information Schema'
            ELSE 'User Schema'
          END as schema_type
        FROM information_schema.schemata
        ORDER BY schema_type, schema_name
      `);
      return { schemas: rows };
    } catch (err) {
      this.logger.error(`Error listing schemas: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'list_objects',
    description: "List objects in a schema (tables, views, sequences, extensions)",
    parameters: z.object({
      schema: z.string().describe('Schema name'),
      objectType: z.string().optional().describe("Object type: 'table', 'view', 'sequence', or 'extension' (default: 'table')"),
    }),
  })
  async listObjects({ schema, objectType = 'table' }) {
    try {
      let rows = [];
      if (objectType === 'table' || objectType === 'view') {
        const tableType = objectType === 'table' ? 'BASE TABLE' : 'VIEW';
        rows = await this.dataSource.query(
          `SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema = $1 AND table_type = $2 ORDER BY table_name`,
          [schema, tableType]
        );
      } else if (objectType === 'sequence') {
        rows = await this.dataSource.query(
          `SELECT sequence_schema, sequence_name, data_type FROM information_schema.sequences WHERE sequence_schema = $1 ORDER BY sequence_name`,
          [schema]
        );
      } else if (objectType === 'extension') {
        rows = await this.dataSource.query(
          `SELECT extname, extversion, extrelocatable FROM pg_extension ORDER BY extname`
        );
      } else {
        return { error: `Unsupported object type: ${objectType}` };
      }
      return { objects: rows };
    } catch (err) {
      this.logger.error(`Error listing objects: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'get_object_details',
    description: 'Show detailed information about a database object (columns, constraints, indexes, etc)',
    parameters: z.object({
      schema: z.string().describe('Schema name'),
      object: z.string().describe('Object name'),
      type: z.string().describe("Object type: 'table', 'view', 'sequence', or 'extension' (default: 'table')"),
    }),
  })
  async getObjectDetails({ schema, object, type }) {
    try {
      if (type === 'table' || type === 'view') {
        const columns = await this.dataSource.query(
          `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = $1 AND table_name = $2 ORDER BY ordinal_position`,
          [schema, object]
        );
        const constraints = await this.dataSource.query(
          `SELECT tc.constraint_name, tc.constraint_type, kcu.column_name FROM information_schema.table_constraints AS tc LEFT JOIN information_schema.key_column_usage AS kcu ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema WHERE tc.table_schema = $1 AND tc.table_name = $2`,
          [schema, object]
        );
        const constraintMap = {};
        for (const row of constraints) {
          if (!constraintMap[row.constraint_name]) {
            constraintMap[row.constraint_name] = { type: row.constraint_type, columns: [] };
          }
          if (row.column_name) constraintMap[row.constraint_name].columns.push(row.column_name);
        }
  const constraintsList = Object.entries(constraintMap).map(([name, data]: [string, any]) => ({ name, ...(data as object) }));
        const indexes = await this.dataSource.query(
          `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2`,
          [schema, object]
        );
        return { basic: { schema, name: object, type }, columns, constraints: constraintsList, indexes };
      } else if (type === 'sequence') {
        const seq = await this.dataSource.query(
          `SELECT sequence_schema, sequence_name, data_type, start_value, increment FROM information_schema.sequences WHERE sequence_schema = $1 AND sequence_name = $2`,
          [schema, object]
        );
        return { sequence: seq[0] || {} };
      } else if (type === 'extension') {
        const ext = await this.dataSource.query(
          `SELECT extname, extversion, extrelocatable FROM pg_extension WHERE extname = $1`,
          [object]
        );
        return { extension: ext[0] || {} };
      } else {
        return { error: `Unsupported object type: ${type}` };
      }
    } catch (err) {
      this.logger.error(`Error getting object details: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'execute_sql',
    description: 'Executes a SQL query against the database. If readOnly is true, only SELECTs are allowed.',
    parameters: z.object({
      sql: z.string().describe('SQL to run'),
      readOnly: z.boolean().optional().describe('If true, only allow SELECT statements'),
    }),
  })
  async executeSql({ sql, readOnly }) {
    try {
      if (readOnly && !/^\s*select/i.test(sql)) {
        return { error: 'Only SELECT statements are allowed in read-only mode.' };
      }
      const rows = await this.dataSource.query(sql);
      if (!rows) return { result: 'No results' };
      return { rows };
    } catch (err) {
      this.logger.error(`Error executing query: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'explain_query',
    description: 'Explains the execution plan for a SQL query, with analyze and hypothetical index support.',
    parameters: z.object({
      sql: z.string().describe('SQL query to explain'),
      analyze: z.boolean().optional().describe('When true, runs EXPLAIN ANALYZE for real execution stats'),
      hypotheticalIndexes: z.array(z.object({
        table: z.string(),
        columns: z.array(z.string()),
        using: z.string().optional()
      })).optional().describe('A list of hypothetical indexes to simulate.'),
    }),
  })
  async explainQuery({ sql, analyze = false, hypotheticalIndexes = [] }: {
    sql: string;
    analyze?: boolean;
    hypotheticalIndexes?: Array<{ table: string; columns: string[]; using?: string }>;
  }) {
    try {
      if (hypotheticalIndexes && hypotheticalIndexes.length > 0) {
        if (analyze) {
          return { error: 'Cannot use analyze and hypothetical indexes together' };
        }
        await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS hypopg');
        for (const idx of hypotheticalIndexes) {
          const cols = idx.columns.map((c: string) => '"' + c + '"').join(', ');
          const using = idx.using ? `USING ${idx.using}` : '';
          const idxSql = `CREATE INDEX ON ${idx.table} ${using} (${cols})`;
          await this.dataSource.query(`SELECT * FROM hypopg_create_index('${idxSql}')`);
        }
        const plan = await this.dataSource.query('EXPLAIN ' + sql);
        return { plan };
      } else if (analyze) {
        const plan = await this.dataSource.query('EXPLAIN ANALYZE ' + sql);
        return { plan };
      } else {
        const plan = await this.dataSource.query('EXPLAIN ' + sql);
        return { plan };
      }
    } catch (err) {
      this.logger.error(`Error explaining query: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'get_top_queries',
    description: "Reports the slowest or most resource-intensive queries using data from the 'pg_stat_statements' extension.",
    parameters: z.object({
      sortBy: z.string().optional().describe("Ranking criteria: 'total_time', 'mean_time', or 'resources' (default: 'resources')"),
      limit: z.number().optional().describe('Number of queries to return'),
    }).optional(),
  })
  async getTopQueries({ sortBy = 'resources', limit = 10 } = {}) {
    try {
      await this.dataSource.query('CREATE EXTENSION IF NOT EXISTS pg_stat_statements');
      let rows;
      if (sortBy === 'resources') {
        rows = await this.dataSource.query(`
          SELECT query, calls, total_time, rows, mean_time, stddev_time
          FROM pg_stat_statements
          ORDER BY (shared_blks_hit + shared_blks_read + shared_blks_dirtied + shared_blks_written) DESC
          LIMIT $1
        `, [limit]);
      } else if (sortBy === 'mean_time' || sortBy === 'total_time') {
        const col = sortBy === 'mean_time' ? 'mean_time' : 'total_time';
        rows = await this.dataSource.query(`
          SELECT query, calls, total_time, rows, mean_time, stddev_time
          FROM pg_stat_statements
          ORDER BY ${col} DESC
          LIMIT $1
        `, [limit]);
      } else {
        return { error: "Invalid sort criteria. Please use 'resources', 'mean_time', or 'total_time'." };
      }
      return { queries: rows };
    } catch (err) {
      this.logger.error(`Error getting top queries: ${err.message}`);
      return { error: err.message };
    }
  }

  @Tool({
    name: 'analyze_workload_indexes',
    description: 'Analyze frequently executed queries in the database and recommend optimal indexes',
    parameters: z.object({
      maxIndexSizeMb: z.number().optional().describe('Max index size in MB'),
      method: z.enum(['dta', 'llm']).optional().describe('Method to use for analysis'),
    }).optional(),
  })
  async analyzeWorkloadIndexes({ maxIndexSizeMb = 10000, method = 'dta' } = {}) {
    // TODO: Implement real workload index analysis logic
    return { recommendations: [`Index analysis (method: ${method}, max size: ${maxIndexSizeMb}MB) not implemented.`] };
  }

  @Tool({
    name: 'analyze_query_indexes',
    description: 'Analyze a list of (up to 10) SQL queries and recommend optimal indexes',
    parameters: z.object({
      queries: z.array(z.string()).max(10).describe('List of Query strings to analyze'),
      maxIndexSizeMb: z.number().optional().describe('Max index size in MB'),
      method: z.enum(['dta', 'llm']).optional().describe('Method to use for analysis'),
    }),
  })
  async analyzeQueryIndexes({ queries, maxIndexSizeMb = 10000, method = 'dta' }) {
    if (!queries || queries.length === 0) {
      return { error: 'Please provide a non-empty list of queries to analyze.' };
    }
    if (queries.length > 10) {
      return { error: 'Please provide a list of up to 10 queries to analyze.' };
    }
    // TODO: Implement real query index analysis logic
    return { recommendations: queries.map((q, i) => `Index recommendation for query ${i + 1} (method: ${method}, max size: ${maxIndexSizeMb}MB) not implemented.`) };
  }

  @Tool({
    name: 'analyze_db_health',
    description: 'Analyzes database health. Checks: index, connection, vacuum, sequence, replication, buffer, constraint, all.',
    parameters: z.object({
      healthType: z.string().optional().describe("Comma-separated list of health check types to perform. Valid values: index, connection, vacuum, sequence, replication, buffer, constraint, all"),
    }).optional(),
  })
  async analyzeDbHealth({ healthType = 'all' } = {}) {
    // TODO: Implement real health checks for each type
    const results: any = {};
    try {
      if (healthType === 'all' || healthType.includes('buffer')) {
        results.bufferCache = await this.dataSource.query('SELECT * FROM pg_buffercache LIMIT 10');
      }
      if (healthType === 'all' || healthType.includes('connection')) {
        results.connections = await this.dataSource.query('SELECT * FROM pg_stat_activity LIMIT 10');
      }
      if (healthType === 'all' || healthType.includes('constraint')) {
        results.constraints = await this.dataSource.query('SELECT * FROM information_schema.table_constraints LIMIT 10');
      }
      // Add more health checks as needed (vacuum, sequence, replication, index, etc)
      return results;
    } catch (err) {
      this.logger.error(`Error analyzing DB health: ${err.message}`);
      return { error: err.message };
    }
  }
}
