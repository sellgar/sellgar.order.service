import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { DataSource, EntityManager, In, Not } from 'typeorm';

import { CustomerSnapshotDto } from './dto/customer-snapshot.dto';
import { EventEnvelope } from '@sellgar/outbox';
import { StaffSnapshotDto } from './dto/staff-snapshot.dto';
import { IdentityOwner } from './identity-owner.entity';
import { CustomerAccountSnapshotModel } from './model/customer-account-snapshot.model';
import { CustomerProfileSnapshotModel } from './model/customer-profile-snapshot.model';
import { StaffAccountSnapshotModel } from './model/staff-account-snapshot.model';
import { StaffProfileSnapshotModel } from './model/staff-profile-snapshot.model';

type Snapshot = CustomerSnapshotDto | StaffSnapshotDto;

@Injectable()
export class IdentityProjectionRepository {
  constructor(@InjectDataSource() private readonly source: DataSource) {}

  async validate(event: EventEnvelope): Promise<void> {
    if (event.producer !== 'identity_srv' || event.schemaVersion !== 3)
      throw new BadRequestException('Unsupported Identity event contract');
    const payload = await this.snapshot(event.payload);
    if (event.eventType !== `identity.${payload.realm}.updated.v1`)
      throw new BadRequestException('Identity event does not match its realm');
  }

  async apply(manager: EntityManager, event: EventEnvelope): Promise<void> {
    const payload = await this.snapshot(event.payload);
    await this.lock(manager, payload);
    const current = await this.version(manager, payload);
    if (BigInt(payload.version) > current + 1n)
      throw new Error(`Identity projection version gap: expected ${current + 1n}`);
    if (BigInt(payload.version) > current) await this.write(manager, payload);
  }

  async synchronize(input: unknown): Promise<void> {
    const payload = await this.snapshot(input);
    await this.source.transaction(async (manager) => {
      await this.lock(manager, payload);
      if (BigInt(payload.version) >= (await this.version(manager, payload)))
        await this.write(manager, payload);
    });
  }

  private async snapshot(input: unknown): Promise<Snapshot> {
    const realm = (input as { realm?: unknown } | null)?.realm;
    const payload: Snapshot =
      realm === 'staff'
        ? await this.checked(StaffSnapshotDto, input)
        : await this.checked(CustomerSnapshotDto, input);
    if (BigInt(payload.version) > 9223372036854775807n)
      throw new BadRequestException('Identity version exceeds bigint range');
    if (payload.profile && payload.profile.accountUuid !== payload.uuid)
      throw new BadRequestException('Identity profile belongs to another account');
    return payload;
  }

  private async checked<T extends object>(type: new () => T, input: unknown): Promise<T> {
    const value = plainToInstance(type, input);
    if (!value || (await validate(value, { whitelist: true, forbidUnknownValues: true })).length)
      throw new BadRequestException('Invalid Identity snapshot');
    return value;
  }

  private lock(manager: EntityManager, payload: Snapshot): Promise<unknown> {
    return manager.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', [
      `identity_srv:${payload.realm}:${payload.uuid}`,
    ]);
  }

  private async version(manager: EntityManager, payload: Pick<Snapshot, 'realm' | 'uuid'>): Promise<bigint> {
    const row =
      payload.realm === 'staff'
        ? await manager.findOneBy(StaffAccountSnapshotModel, { uuid: payload.uuid })
        : await manager.findOneBy(CustomerAccountSnapshotModel, { uuid: payload.uuid });
    return BigInt(row?.sourceVersion ?? 0);
  }

  private async write(manager: EntityManager, payload: Snapshot): Promise<void> {
    const account = {
      uuid: payload.uuid,
      sourceVersion: payload.version,
      status: payload.status,
      syncedAt: new Date(),
    };
    if (payload.realm === 'staff') {
      await manager.upsert(StaffAccountSnapshotModel, account, ['uuid']);
      await manager.delete(StaffProfileSnapshotModel, {
        accountUuid: payload.uuid,
        ...(payload.profile ? { uuid: Not(payload.profile.uuid) } : {}),
      });
      if (payload.profile)
        await manager.upsert(
          StaffProfileSnapshotModel,
          {
            ...payload.profile,
            sourceVersion: payload.version,
            syncedAt: account.syncedAt,
          },
          ['uuid'],
        );
      return;
    }
    await manager.upsert(CustomerAccountSnapshotModel, account, ['uuid']);
    await manager.delete(CustomerProfileSnapshotModel, {
      accountUuid: payload.uuid,
      ...(payload.profile ? { uuid: Not(payload.profile.uuid) } : {}),
    });
    if (payload.profile)
      await manager.upsert(
        CustomerProfileSnapshotModel,
        {
          ...payload.profile,
          sourceVersion: payload.version,
          syncedAt: account.syncedAt,
        },
        ['uuid'],
      );
  }

  async owners(manager: EntityManager, uuids: string[]): Promise<Map<string, IdentityOwner>> {
    if (!uuids.length) return new Map();
    const rows = await manager.find(CustomerAccountSnapshotModel, {
      where: { uuid: In(uuids) },
      relations: { profile: true },
    });
    return new Map(
      rows.map((row) => [
        row.uuid,
        {
          kind: 'user' as const,
          user: {
            name: row.profile?.name ?? null,
            surname: row.profile?.surname ?? null,
            patronymic: row.profile?.patronymic ?? null,
          },
        },
      ]),
    );
  }

  async staff(manager: EntityManager, uuids: string[]): Promise<Map<string, IdentityOwner>> {
    if (!uuids.length) return new Map();
    const rows = await manager.find(StaffAccountSnapshotModel, {
      where: { uuid: In(uuids) },
      relations: { profile: true },
    });
    return new Map(
      rows.map((row) => [
        row.uuid,
        {
          kind: 'user' as const,
          user: {
            name: row.profile?.name ?? null,
            surname: row.profile?.surname ?? null,
            patronymic: row.profile?.patronymic ?? null,
          },
        },
      ]),
    );
  }

  unknown(): IdentityOwner {
    return { kind: 'unknown', user: null };
  }
}

export const REALMS: readonly string[] = ['staff', 'customer'];
