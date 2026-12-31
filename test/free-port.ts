import { createServer } from 'node:net';

// Below the ports a system hands out when a program asks for any free one (32768 and up on Linux,
// 49152 and up on macOS and Windows). Another test asking for "any port" can never be given one of these
// between the check here and the moment the test uses it. Each test file starts from its own place.
const FIRST = 20000;
const COUNT = 10000;
let next = (process.pid * 131) % COUNT;

/** A port nothing is listening on. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = FIRST + next;
    next = (next + 1) % COUNT;
    const free = await new Promise<boolean>(ok => {
      const probe = createServer();
      probe.once('error', () => ok(false));
      probe.listen(port, '127.0.0.1', () => probe.close(() => ok(true)));
    });
    if (free) return port;
  }
}
