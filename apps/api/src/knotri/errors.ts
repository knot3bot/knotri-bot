import { ClientError } from "@rakazo/core";

/**
 * A task, covenant or receipt this actor cannot see. A client error rather than a server failure:
 * the route lets it propagate and `handleRpcError` answers 404 with this message.
 */
export class KnotriNotFoundError extends ClientError {
  constructor(what: string) {
    super("NOT_FOUND", `${what} not found`);
    this.name = "KnotriNotFoundError";
  }
}

/** A request that no longer applies, such as dispatching a task that already ran. Answered as 409. */
export class KnotriConflictError extends ClientError {
  constructor(message: string) {
    super("CONFLICT", message);
    this.name = "KnotriConflictError";
  }
}

/** A request this caller may not make, such as publishing a floor without being an admin. 403. */
export class KnotriForbiddenError extends ClientError {
  constructor(message: string) {
    super("FORBIDDEN", message);
    this.name = "KnotriForbiddenError";
  }
}
