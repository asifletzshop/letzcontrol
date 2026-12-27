export function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

export function toId(value) {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function placeholders(count) {
  return Array.from({ length: count }, () => '?').join(', ');
}
