import { recordEvent } from './telemetry.js';

export class PosQueue {
    constructor({ maxSize = 200 } = {}) {
        this.ws = null;
        this.queue = [];
        this.maxSize = maxSize;
    }

    attach(webSocket) {
        this.ws = webSocket;
        if (this.ws) {
            this.ws.addEventListener('open', () => {
                recordEvent('ws_open');
                this.flush();
            });
            this.ws.addEventListener('close', () => recordEvent('ws_close'));
            this.ws.addEventListener('error', error => recordEvent('ws_error', { error }));
        }
    }

    enqueue(payload) {
        if (this.ws && this.ws.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(payload));
            recordEvent('pos_send', { payload });
            return;
        }

        if (this.queue.length >= this.maxSize) {
            this.queue.shift();
            recordEvent('queue_drop', { dropped: true });
        }
        this.queue.push({ payload, enqueuedAt: performance.now?.() ?? Date.now() });
        recordEvent('pos_queue', { size: this.queue.length });
    }

    flush() {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return;
        }
        while (this.queue.length) {
            const entry = this.queue.shift();
            try {
                this.ws.send(JSON.stringify(entry.payload));
                recordEvent('pos_flush_send', { payload: entry.payload, remaining: this.queue.length });
            } catch (error) {
                recordEvent('pos_flush_error', { error, payload: entry.payload });
                this.queue.unshift(entry);
                break;
            }
        }
    }
}
