export interface ExpiredHoldCandidate {
  id: string;
  referenceNumber: string;
  status: 'HELD' | 'AWAITING_PAYMENT';
  holdExpiresAt: Date;
}

export interface HoldExpiryRepository {
  findExpiredHolds(now: Date, limit: number): Promise<ExpiredHoldCandidate[]>;
  expireHoldAtomically(reservationId: string, now: Date): Promise<{ expired: boolean }>;
}

export interface HoldSweepResult {
  scanned: number;
  expired: number;
  skipped: number;
}

export async function sweepExpiredHolds(
  repository: HoldExpiryRepository,
  options: { batchSize: number; now?: Date }
): Promise<HoldSweepResult> {
  const now = options.now ?? new Date();
  const candidates = await repository.findExpiredHolds(now, options.batchSize);
  let expired = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const outcome = await repository.expireHoldAtomically(candidate.id, now);
    if (outcome.expired) {
      expired += 1;
    } else {
      skipped += 1;
    }
  }

  return {
    scanned: candidates.length,
    expired,
    skipped
  };
}
