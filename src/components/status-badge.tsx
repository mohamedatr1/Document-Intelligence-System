const MAP: Record<string, { label: string; className: string }> = {
  processing: { label: "Processing", className: "chip-blue" },
  queued: { label: "Queued", className: "chip-neutral" },
  running: { label: "Running", className: "chip-blue" },
  completed: { label: "Completed", className: "chip-green" },
  needs_review: { label: "Needs review", className: "chip-amber" },
  reviewed: { label: "Reviewed", className: "chip-neutral" },
  approved: { label: "Approved", className: "chip-green" },
  failed: { label: "Failed", className: "chip-red" },
  dead: { label: "Dead", className: "chip-red" },
  cancelled: { label: "Cancelled", className: "chip-neutral" },
  canceled: { label: "Cancelled", className: "chip-neutral" },
  uploaded: { label: "Uploaded", className: "chip-neutral" },
  deleted: { label: "Deleted", className: "chip-neutral" },
  pending: { label: "Pending", className: "chip-neutral" },
  leased: { label: "Leased", className: "chip-blue" },
  done: { label: "Done", className: "chip-green" },
  skipped: { label: "Skipped", className: "chip-neutral" },
  extracted: { label: "Extracted", className: "chip-blue" },
  rejected: { label: "Rejected", className: "chip-red" },
  abstained: { label: "Abstained", className: "chip-neutral" },
  superseded: { label: "Superseded", className: "chip-neutral" },
  supported: { label: "Evidence supported", className: "chip-green" },
  weak: { label: "Weak evidence", className: "chip-amber" },
  unsupported: { label: "Unsupported", className: "chip-red" },
  none: { label: "No evidence", className: "chip-red" },
  valid: { label: "Valid", className: "chip-green" },
  warning: { label: "Warning", className: "chip-amber" },
  invalid: { label: "Invalid", className: "chip-red" },
  unvalidated: { label: "Unvalidated", className: "chip-neutral" },
  error: { label: "Error", className: "chip-red" },
  info: { label: "Info", className: "chip-blue" },
  unknown: { label: "Unknown", className: "chip-neutral" },
  idle: { label: "Idle", className: "chip-neutral" },
  busy: { label: "Busy", className: "chip-blue" },
  stopped: { label: "Stopped", className: "chip-neutral" },
  passed: { label: "Passed", className: "chip-green" },
};

export function StatusBadge({ status, label }: { status: string | null | undefined; label?: string }) {
  const key = (status ?? "unknown").toLowerCase();
  const entry = MAP[key] ?? { label: status ?? "Unknown", className: "chip-neutral" };
  return <span className={`chip ${entry.className}`}>{label ?? entry.label}</span>;
}

export function humanize(value: string | null | undefined): string {
  if (!value) return "—";
  return value.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
