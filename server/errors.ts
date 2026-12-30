/** An error whose message is safe to show to the caller. */
export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}
