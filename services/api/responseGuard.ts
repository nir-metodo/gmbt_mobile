/**
 * The backend answers HTTP 200 even when a save failed: the body is then { Success: false, Message } (FirestoreResponse).
 * Without this check the app showed "saved" and the data was never stored. Call it on the body of every create / update / delete.
 *
 * It only throws on an EXPLICIT failure (Success / success === false, or an `error` string with no Success flag), so endpoints that answer with
 * a bare id / array / nothing keep working exactly as before. Returns the body so it can be used inline: `return assertSuccess(response.data)`.
 */
export class ServerSaveError extends Error {
  serverMessage?: string;
  constructor(message: string, serverMessage?: string) {
    super(message);
    this.name = 'ServerSaveError';
    this.serverMessage = serverMessage;
  }
}

export function assertSuccess<T = any>(data: T, fallbackMessage = 'Save failed'): T {
  const d: any = data;
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const failed = d.Success === false || d.success === false || (d.Success === undefined && d.success === undefined && typeof d.error === 'string' && d.error.length > 0);
    if (failed) {
      const raw = d.Message ?? d.message ?? d.error;
      const serverMessage = typeof raw === 'string' && raw.length > 0 && raw.length < 300 ? raw : undefined;
      throw new ServerSaveError(serverMessage || fallbackMessage, serverMessage);
    }
  }
  return data;
}
