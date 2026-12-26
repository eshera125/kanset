export class HttpError extends Error {
  readonly code: string;
  readonly status: number;

  constructor(code: string, status: number) {
    super(code);
    this.name = "HttpError";
    this.code = code;
    this.status = status;
  }
}
