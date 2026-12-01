// A minimal WebSocket server (RFC 6455): text and binary frames, ping, close. No dependencies.
// Measured through desolate in brief 01 (docs/results/01-sound.md).
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export interface Socket {
  readonly id: number;
  send(data: string | Buffer): void;
  close(): void;
  /** Anything the server wants to remember about this client. */
  state: Record<string, unknown>;
}

function frame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let head: Buffer;
  if (len < 126) head = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) head = Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
  else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

let nextId = 1;

export function acceptWebSocket(
  req: IncomingMessage,
  socket: Duplex,
  on: { message(s: Socket, text: string): void; open?(s: Socket): void; close?(s: Socket): void },
): Socket | undefined {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string") {
    socket.destroy();
    return undefined;
  }
  const accept = createHash("sha1").update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  let closed = false;
  const s: Socket = {
    id: nextId++,
    state: {},
    send(data) {
      if (!closed && !socket.destroyed) socket.write(typeof data === "string" ? frame(1, Buffer.from(data)) : frame(2, data));
    },
    close() {
      if (!closed && !socket.destroyed) socket.end(frame(8, Buffer.alloc(0)));
    },
  };
  let buf = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  socket.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = buf[0] & 0x80, opcode = buf[0] & 15, masked = buf[1] & 128;
      let len = buf[1] & 127, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      const maskAt = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;
      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) for (let i = 0; i < len; i++) payload[i] ^= buf[maskAt + (i & 3)];
      buf = buf.subarray(off + len);
      if (opcode === 8) { s.close(); return; }
      if (opcode === 9) { socket.write(frame(10, payload)); continue; }
      if (opcode === 10) continue;
      fragments.push(payload);
      if (!fin) continue;
      const whole = Buffer.concat(fragments);
      fragments = [];
      on.message(s, whole.toString("utf8"));
    }
  });
  const end = () => {
    if (closed) return;
    closed = true;
    on.close?.(s);
  };
  socket.on("close", end);
  socket.on("error", end);
  on.open?.(s);
  return s;
}
