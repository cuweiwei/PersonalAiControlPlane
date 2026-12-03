import { isAbsolute } from "node:path";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const path = process.argv[2];
if (process.argv.length !== 3 || !isAbsolute(path)) throw new Error("A protected boot configuration path is required");
const { workerId, token, origin } = JSON.parse(await readFile(path, "utf8"));
const entry = new URL(origin);
const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(entry.hostname);
if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workerId) || !/^paib_[A-Za-z0-9_-]{43}$/.test(token) || entry.origin !== origin ||
    (entry.protocol !== "https:" && !(entry.protocol === "http:" && loopback))) throw new Error("Invalid boot configuration");

const endpoint = new URL("/api/v2/worker/boot-presence", entry);
const stop = new AbortController();
process.on("SIGINT", () => stop.abort());
process.on("SIGTERM", () => stop.abort());
let lastResult;
while (!stop.signal.aborted) {
  let outcome = "network-unavailable";
  try {
    const response = await fetch(endpoint, {
      method: "POST", redirect: "error",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ worker_id: workerId }),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(5_000)]),
    });
    outcome = response.status === 204 ? "connected" : `http-${response.status}`;
    await response.body?.cancel();
  } catch { /* A later pulse retries when the OS network becomes available. */ }
  if (!stop.signal.aborted && outcome !== lastResult) console.log(`worker.boot-presence ${outcome}`);
  lastResult = outcome;
  await wait(30_000, undefined, { signal: stop.signal }).catch((error) => { if (error.name !== "AbortError") throw error; });
}
