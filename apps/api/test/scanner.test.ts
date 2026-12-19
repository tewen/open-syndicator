// SPDX-License-Identifier: AGPL-3.0-only
/** DOC-01 Sec: ClamAV INSTREAM client against a fake clamd, and the scanner chain. */
import { type AddressInfo, createServer, type Server } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { ChainScanner, ClamAvScanner, createScanner } from "../src/integrations/scanner";
import { PdfOnlyScanner } from "../src/integrations/storage";

const EICAR = "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*";

/** A minimal clamd: parses zINSTREAM chunks and answers like the real daemon. */
function fakeClamd(answer: (body: Buffer) => string | null): Promise<{ server: Server; port: number }> {
  const server = createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const cmd = "zINSTREAM\0";
      if (buf.length < cmd.length) return;
      expect(buf.subarray(0, cmd.length).toString()).toBe(cmd);
      let off = cmd.length;
      const parts: Buffer[] = [];
      while (off + 4 <= buf.length) {
        const len = buf.readUInt32BE(off);
        if (len === 0) {
          const reply = answer(Buffer.concat(parts));
          if (reply === null) sock.destroy();
          else sock.end(`${reply}\0`);
          return;
        }
        if (off + 4 + len > buf.length) return; // wait for more data
        parts.push(buf.subarray(off + 4, off + 4 + len));
        off += 4 + len;
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve({ server, port: (server.address() as AddressInfo).port })),
  );
}

let server: Server | undefined;
afterEach(() => server?.close());

describe("ClamAvScanner", () => {
  it("streams the whole file in chunks and reports clean", async () => {
    const body = Buffer.alloc(200_000, 7); // spans several 64KB chunks
    let received = 0;
    const s = await fakeClamd((b) => {
      received = b.length;
      return b.equals(body) ? "stream: OK" : "stream: corrupted ERROR";
    });
    server = s.server;
    expect(await new ClamAvScanner("127.0.0.1", s.port).scan(body)).toBe("clean");
    expect(received).toBe(body.length);
  });

  it("reports infected when clamd finds a signature", async () => {
    const s = await fakeClamd((b) =>
      b.toString().includes("EICAR") ? "stream: Eicar-Test-Signature FOUND" : "stream: OK",
    );
    server = s.server;
    expect(await new ClamAvScanner("127.0.0.1", s.port).scan(Buffer.from(EICAR))).toBe("infected");
  });

  it("fails closed: errors, dropped connections, refused connections and timeouts are 'error'", async () => {
    const s = await fakeClamd(() => "INSTREAM size limit exceeded. ERROR");
    server = s.server;
    expect(await new ClamAvScanner("127.0.0.1", s.port).scan(Buffer.from("x"))).toBe("error");
    server.close();

    const dropped = await fakeClamd(() => null);
    server = dropped.server;
    expect(await new ClamAvScanner("127.0.0.1", dropped.port).scan(Buffer.from("x"))).toBe("error");
    server.close();

    // Nothing listens on the closed port any more.
    expect(await new ClamAvScanner("127.0.0.1", dropped.port).scan(Buffer.from("x"))).toBe("error");

    const silent = createServer(() => {});
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", r));
    server = silent;
    const port = (silent.address() as AddressInfo).port;
    expect(await new ClamAvScanner("127.0.0.1", port, 100).scan(Buffer.from("x"))).toBe("error");
  });
});

describe("scanner chain", () => {
  it("checks the PDF header first, then ClamAV", async () => {
    let calls = 0;
    const s = await fakeClamd(() => {
      calls++;
      return "stream: OK";
    });
    server = s.server;
    const chain = createScanner({ clamav: { host: "127.0.0.1", port: s.port } });
    expect(chain).toBeInstanceOf(ChainScanner);
    expect(await chain.scan(Buffer.from("not a pdf"))).toBe("infected");
    expect(calls).toBe(0);
    expect(await chain.scan(Buffer.from("%PDF-1.7 ok"))).toBe("clean");
    expect(calls).toBe(1);
  });

  it("is only the PDF check when ClamAV isn't configured", () => {
    expect(createScanner({ clamav: null })).toBeInstanceOf(PdfOnlyScanner);
  });
});
