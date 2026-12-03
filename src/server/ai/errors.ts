import { AdminError } from "../admin/errors.ts";

export class AiError extends AdminError {
  constructor(status: number, code: string, message: string) {
    // Preserve adminError's safe serialization while supporting provider/media statuses.
    super(status as AdminError["status"], code, message);
  }
}
