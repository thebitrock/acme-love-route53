import { test } from "node:test";
import assert from "node:assert/strict";
import { createRoute53Dns01Solver } from "../dist/index.js";

/**
 * In-memory Route 53: UPSERT replaces the record set; DELETE must match the
 * current set exactly, or it fails with InvalidChangeBatch like the real API.
 */
function fakeRoute53() {
  const sets = new Map();
  const client = {
    async send(cmd) {
      const name = cmd.constructor.name;
      if (name === "GetChangeCommand")
        return { ChangeInfo: { Status: "INSYNC" } };
      if (name !== "ChangeResourceRecordSetsCommand")
        throw new Error(`unexpected ${name}`);
      for (const { Action, ResourceRecordSet: rrs } of cmd.input.ChangeBatch
        .Changes) {
        const values = rrs.ResourceRecords.map((r) => r.Value).sort();
        if (Action === "UPSERT") sets.set(rrs.Name, values);
        if (Action === "DELETE") {
          const current = sets.get(rrs.Name);
          if (JSON.stringify(current) !== JSON.stringify(values)) {
            const err = new Error(
              `Tried to delete resource record set ${rrs.Name} but it was not found`,
            );
            err.name = "InvalidChangeBatch";
            throw err;
          }
          sets.delete(rrs.Name);
        }
      }
      return { ChangeInfo: { Id: "change-1" } };
    },
  };
  return { sets, client };
}

const apex = { target: "_acme-challenge.example.com", value: "value-apex" };
const wildcard = {
  target: "_acme-challenge.example.com",
  value: "value-wildcard",
};

test("a domain and its wildcard: both TXT values are published, then removed", async () => {
  const { sets, client } = fakeRoute53();
  const solver = createRoute53Dns01Solver({ client, hostedZoneId: "Z1" });
  await solver.setDns(apex);
  await solver.setDns(wildcard);
  assert.deepEqual(sets.get(apex.target), ['"value-apex"', '"value-wildcard"']);

  await solver.cleanup(apex);
  assert.deepEqual(sets.get(apex.target), ['"value-wildcard"']);
  await solver.cleanup(wildcard);
  assert.equal(sets.size, 0);
});

test("cleanupAll after acme-love already ran cleanup does not fail", async () => {
  const { sets, client } = fakeRoute53();
  const solver = createRoute53Dns01Solver({ client, hostedZoneId: "Z1" });
  await solver.setDns(apex);
  await solver.cleanup(apex); // what solveDns01 does
  await solver.cleanupAll();
  assert.equal(sets.size, 0);
});
