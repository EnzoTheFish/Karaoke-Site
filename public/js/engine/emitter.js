export class Emitter {
  constructor() {
    this._handlers = new Map();
  }

  on(event, handler) {
    if (!this._handlers.has(event)) this._handlers.set(event, new Set());
    this._handlers.get(event).add(handler);
    return () => this.off(event, handler);
  }

  off(event, handler) {
    this._handlers.get(event)?.delete(handler);
  }

  emit(event, payload) {
    for (const h of [...(this._handlers.get(event) || [])]) {
      try {
        h(payload);
      } catch (err) {
        console.error(`[karaoke] erro no handler de "${event}":`, err);
      }
    }
  }
}
