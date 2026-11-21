// Fake infrastructure. Nothing real is restarted, scaled, rolled back, paged or posted.
// Each call changes the demo records and writes a line to infra.log in the data folder.
// Tests can make a single item fail, to check partial results are kept and labelled.
import fs from "node:fs";
import path from "node:path";

export function makeInfra(store) {
  const failures = new Set();
  const calls = [];
  const write = (line) => {
    calls.push(line);
    fs.appendFileSync(path.join(store.dataDir, "infra.log"), `${new Date().toISOString()} ${line}\n`);
  };
  const maybeFail = (kind, itemId) => {
    if (failures.delete(`${kind}:${itemId}`)) throw new Error(`fake ${kind} failed for ${itemId}`);
  };
  return {
    calls,
    failNext(kind, itemId) {
      failures.add(`${kind}:${itemId}`);
    },
    restart(item) {
      maybeFail("restart", item.id);
      const s = store.service(item.serviceId, item.region);
      s.lastRestartAt = new Date().toISOString();
      write(`[FAKE RESTART] ${item.id}`);
      return { restarted: true };
    },
    scale(item, to) {
      maybeFail("scale", item.id);
      const s = store.service(item.serviceId, item.region);
      const from = s.replicas;
      s.replicas = to;
      write(`[FAKE SCALE] ${item.id} ${from} -> ${to}`);
      return { from, to };
    },
    rollback(item, deploy) {
      maybeFail("rollback", item.id);
      const s = store.service(item.serviceId, item.region);
      s.version = deploy.from;
      write(`[FAKE ROLLBACK] ${item.id} ${deploy.to} -> ${deploy.from} (column not restored)`);
      return { version: deploy.from };
    },
    page(person, text) {
      maybeFail("page", person.id);
      write(`[FAKE PAGE] to ${person.id}: ${text}`);
      return { paged: true };
    },
    publishStatus(title, text) {
      maybeFail("status", "public");
      write(`[FAKE STATUS PAGE, PUBLIC] ${title}: ${text}`);
      return { posted: true };
    },
  };
}
