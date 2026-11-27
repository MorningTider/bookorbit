import { ConflictException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import * as schema from '../../db/schema';
import { BookConsolidationRepository, type ConsolidationTx } from './book-consolidation.repository';

function transaction(active: boolean, collision: boolean) {
  const where = vi.fn().mockResolvedValue(undefined);
  const set = vi.fn().mockReturnValue({ where });
  const update = vi.fn().mockReturnValue({ set });
  const limit = vi.fn().mockResolvedValue(active ? [{ id: 1 }] : []);
  const select = vi.fn().mockReturnValue({ from: vi.fn().mockReturnValue({ where: vi.fn().mockReturnValue({ limit }) }) });
  const execute = vi.fn().mockResolvedValue({ rows: collision ? [{ exists: 1 }] : [] });
  return { tx: { select, execute, update } as unknown as ConsolidationTx, update, set };
}

describe('follow settings during book consolidation', () => {
  let repository: BookConsolidationRepository;

  beforeEach(async () => {
    const module = await Test.createTestingModule({ providers: [BookConsolidationRepository] }).compile();
    repository = module.get(BookConsolidationRepository);
  });

  it('moves subscriptions, historical jobs and file provenance without resetting their state', async () => {
    const { tx, update, set } = transaction(false, false);
    await repository.moveFollowRows(tx, 20, 10);
    expect(update.mock.calls.map(([table]) => table)).toEqual([schema.bookFollows, schema.bookFollowJobs, schema.bookSerialization]);
    expect(set.mock.calls).toEqual([[{ bookId: 20 }], [{ bookId: 20 }], [{ bookId: 20 }]]);
  });

  it('rejects active work before changing associations', async () => {
    const { tx, update } = transaction(true, false);
    await expect(repository.moveFollowRows(tx, 20, 10)).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });

  it('protects both subscriptions when the same user follows both books', async () => {
    const { tx, update } = transaction(false, true);
    await expect(repository.moveFollowRows(tx, 20, 10)).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
  });
});
