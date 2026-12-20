export interface VenueOperationalConfig {
  holdExpiryHours?: number;
  depositRatio?: number;
  turnaroundMinutes?: number;
  taxRate?: number;
}

function optionalNumber(name: string): number | undefined {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a finite number.`);
  return value;
}

export function getVenueConfig(): VenueOperationalConfig {
  const holdExpiryHours = optionalNumber('VENUE_HOLD_EXPIRY_HOURS');
  const depositRatio = optionalNumber('VENUE_DEPOSIT_RATIO');
  const turnaroundMinutes = optionalNumber('VENUE_TURNAROUND_MINUTES');
  const taxRate = optionalNumber('VENUE_TAX_RATE');
  if (holdExpiryHours !== undefined && holdExpiryHours <= 0) throw new Error('VENUE_HOLD_EXPIRY_HOURS must be greater than zero.');
  if (depositRatio !== undefined && (depositRatio < 0 || depositRatio > 1)) throw new Error('VENUE_DEPOSIT_RATIO must be between 0 and 1.');
  if (turnaroundMinutes !== undefined && turnaroundMinutes < 0) throw new Error('VENUE_TURNAROUND_MINUTES cannot be negative.');
  if (taxRate !== undefined && taxRate < 0) throw new Error('VENUE_TAX_RATE cannot be negative.');
  return { holdExpiryHours, depositRatio, turnaroundMinutes, taxRate };
}
