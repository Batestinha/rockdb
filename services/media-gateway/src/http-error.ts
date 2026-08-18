export class GatewayHttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    readonly detail?: Readonly<Record<string, unknown>>,
  ) {
    super(code);
  }
}
