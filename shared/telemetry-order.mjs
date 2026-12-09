// A stream that publishes sequence numbers must keep using them. Untimed legacy
// streams retain arrival ordering until the producer supplies ordering evidence.
export function isLate(previous, sample, receivedAt = Date.now()) {
  // A bad device clock must not advance the watermark years into the future.
  // Sequence numbers remain authoritative for a sequenced stream.
  if (sample.seq == null && sample.ts > receivedAt / 1000 + 300) return true;
  if (!previous) return false;
  if (previous.seq != null) return sample.seq == null || sample.seq <= previous.seq;
  if (previous.ts > 0 && sample.seq == null) return !(sample.ts > previous.ts);
  return false;
}
