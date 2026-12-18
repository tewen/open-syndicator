// SPDX-License-Identifier: AGPL-3.0-only
import { connect } from "node:net";
import { type MalwareScanner, PdfOnlyScanner } from "./storage";

/**
 * ClamAV (clamd) over TCP using the INSTREAM command: the file is streamed in length-prefixed chunks,
 * and clamd answers "stream: OK" or "stream: <signature> FOUND". Anything else, a timeout or a
 * connection error is "error", which keeps the document unpublishable (fail closed).
 */
export class ClamAvScanner implements MalwareScanner {
  constructor(
    private readonly host: string,
    private readonly port = 3310,
    private readonly timeoutMs = 30_000,
  ) {}

  scan(body: Uint8Array): Promise<"clean" | "infected" | "error"> {
    return new Promise((resolve) => {
      let reply = "";
      let settled = false;
      const done = (r: "clean" | "infected" | "error") => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(r);
      };
      const socket = connect({ host: this.host, port: this.port }, () => {
        socket.write("zINSTREAM\0");
        const CHUNK = 64 * 1024;
        for (let i = 0; i < body.length; i += CHUNK) {
          const part = body.subarray(i, i + CHUNK);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(part.length);
          socket.write(len);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4)); // zero-length chunk ends the stream
      });
      socket.setTimeout(this.timeoutMs, () => done("error"));
      socket.on("data", (d) => {
        reply += d.toString("latin1");
        if (reply.includes("\0")) socket.end();
      });
      socket.on("error", () => done("error"));
      socket.on("close", () => {
        const text = reply.replace(/\0/g, "").trim();
        if (/^stream: OK$/.test(text)) done("clean");
        else if (/ FOUND$/.test(text)) done("infected");
        else done("error");
      });
    });
  }
}

/** Runs scanners in order; the first result that isn't "clean" wins. */
export class ChainScanner implements MalwareScanner {
  constructor(private readonly scanners: MalwareScanner[]) {}

  async scan(body: Uint8Array): Promise<"clean" | "infected" | "error"> {
    for (const s of this.scanners) {
      const r = await s.scan(body);
      if (r !== "clean") return r;
    }
    return "clean";
  }
}

/** PDF header check always; ClamAV too when CLAMAV_HOST is set. */
export function createScanner(config: { clamav: { host: string; port: number } | null }): MalwareScanner {
  const pdf = new PdfOnlyScanner();
  return config.clamav
    ? new ChainScanner([pdf, new ClamAvScanner(config.clamav.host, config.clamav.port)])
    : pdf;
}
