import { ConflictException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, EntityManager } from 'typeorm';

import { requestHash } from '../../common/request-hash';

@Injectable()
export class OrderCommandRepository {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  execute<T extends object>(
    type: string,
    commandId: string,
    input: object,
    effect: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    const hash = requestHash({ type, input });
    return this.source.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
        `order-command:${commandId}`,
      ]);
      const [receipt] = await manager.query(
        'SELECT command_type,request_hash,result FROM command_request WHERE command_id=$1',
        [commandId],
      );
      if (receipt) {
        if (receipt.command_type !== type || receipt.request_hash !== hash)
          throw new ConflictException('Command ID belongs to another request');
        return receipt.result as T;
      }
      const result = await effect(manager);
      await manager.query(
        'INSERT INTO command_request(command_id,command_type,request_hash,result) VALUES ($1,$2,$3,$4)',
        [commandId, type, hash, JSON.stringify(result)],
      );
      return result;
    });
  }
}
