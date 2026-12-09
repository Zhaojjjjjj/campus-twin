type Version = { seq?: number | null; ts?: number | null };
export function isLate(previous: Version | undefined, sample: Version, receivedAt?: number): boolean;
