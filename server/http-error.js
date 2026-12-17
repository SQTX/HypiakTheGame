export class HttpError extends Error {
  constructor(status, code, details = null) {
    super(code);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details; // dodatkowe pola odpowiedzi (np. które słowo zablokowało kategorię)
  }
}
