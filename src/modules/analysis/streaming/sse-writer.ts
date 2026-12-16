import type { Response } from 'express';
import type { AnalysisSSEEvent } from './sse.types';

export class SSEWriter {
  constructor(private readonly response: Response) {}

  start(): void {
    this.response.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    this.response.flushHeaders();
  }

  send(event: AnalysisSSEEvent): void {
    if (this.response.destroyed || this.response.writableEnded) return;
    const frame = `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
    this.response.write(frame);
  }

  heartbeat(): void {
    if (!this.response.destroyed && !this.response.writableEnded) {
      this.response.write(': heartbeat\n\n');
    }
  }

  close(): void {
    if (!this.response.destroyed && !this.response.writableEnded) this.response.end();
  }
}
