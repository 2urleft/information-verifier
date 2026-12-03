import type { PipelineErrorCode } from '../schemas';

export class PipelineError extends Error {
  constructor(
    public code: PipelineErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'PipelineError';
  }
}
