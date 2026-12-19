export class HttpError extends Error {
  readonly status: number;
  readonly headers: Record<string, string> | undefined;

  constructor(
    status: number,
    message: string,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.headers = headers;
  }
}

export function errorResponse(error: unknown): Response {
  if (error instanceof HttpError) {
    return Response.json(
      { error: error.message },
      { status: error.status, headers: error.headers },
    );
  }

  console.error(error);
  return Response.json({ error: "Internal server error" }, { status: 500 });
}

export function messageFromError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
