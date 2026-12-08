import assert from "node:assert/strict";
import test from "node:test";
import { defineRpcProcedure } from "@app/contracts";
import {
  createTenantId,
  createUserId,
  type TransactionRunner,
  type UserId
} from "@product-foundation/backend-core";
import {
  assertTenantRuntimeRoleSafe,
  foundationMigrationsDirectory,
  PostgresDatabase,
  PostgresIdempotencyStore,
  runSqlMigrations
} from "@product-foundation/backend-postgres";
import { executeRpcProcedure, RpcApplicationError } from "@product-foundation/rpc-server";
import { z } from "zod";
import { createIdempotentRpcHandlerInvoker } from "../../shared/application/create-idempotent-rpc-handler-invoker.js";

const contract = defineRpcProcedure({
  id: "reference-user.issue-receipt",
  kind: "mutation",
  method: "POST",
  path: "/rpc/v1/reference-user-issue-receipt",
  inputSchema: z.object({}),
  outputSchema: z.object({ receipt: z.string().uuid() })
});

test("authorized replay requires a current grant and belongs to the original user", {
  skip: !process.env.TEST_DATABASE_URL
}, async () => {
  const url = process.env.TEST_DATABASE_URL;
  assert.ok(url);
  await runSqlMigrations({
    directory: foundationMigrationsDirectory,
    connectionTimeoutMs: 5000,
    url
  });
  const db = new PostgresDatabase({ url, maxConnections: 2, connectionTimeoutMs: 5000 });
  const role = `probe_${crypto.randomUUID().replaceAll("-", "")}`;
  const grants = `platform.${role}_grants`;
  const scope = { kind: "tenant" as const, tenantId: createTenantId(crypto.randomUUID()) };
  const alice = createUserId(crypto.randomUUID());
  const bob = createUserId(crypto.randomUUID());
  const key = crypto.randomUUID();
  let executions = 0;
  const runtime: TransactionRunner = {
    run: (work, options) =>
      db.run(async (tx) => {
        await tx.query(`SET LOCAL ROLE ${role}`);
        return work(tx);
      }, options)
  };

  // The caller supplies an already authenticated identity. Grants are system records.
  function invokeAs(userId: UserId) {
    const store = new PostgresIdempotencyStore({
      run: (work) =>
        runtime.run(async (tx) => {
          const grant = await tx.query(
            `SELECT 1 FROM ${grants} WHERE tenant_id = $1 AND user_id = $2 FOR SHARE`,
            [scope.tenantId, userId]
          );
          if (!grant.rowCount)
            throw new RpcApplicationError({ code: "FORBIDDEN", message: "Access revoked." });
          return work(tx);
        })
    });
    return executeRpcProcedure(
      contract,
      () => {
        executions++;
        return { receipt: crypto.randomUUID() };
      },
      {
        actor: { kind: "user", subjectId: userId },
        body: {},
        contentType: "application/json",
        idempotencyKey: key,
        handlerInvoker: createIdempotentRpcHandlerInvoker({
          scope,
          store,
          idempotencyKey: `${userId}:${key}`
        }),
        logError: (error) => {
          throw error;
        },
        signal: new AbortController().signal
      }
    );
  }

  try {
    await db.run(async (tx) => {
      await tx.query(`CREATE ROLE ${role} NOLOGIN NOSUPERUSER NOBYPASSRLS`);
      await tx.query(
        `CREATE TABLE ${grants} (tenant_id uuid, user_id uuid, PRIMARY KEY (tenant_id, user_id))`
      );
      await tx.query(`INSERT INTO ${grants} VALUES ($1, $2), ($1, $3)`, [
        scope.tenantId,
        alice,
        bob
      ]);
      await tx.query(`GRANT USAGE ON SCHEMA platform TO ${role}`);
      await tx.query(`GRANT SELECT, UPDATE(user_id) ON ${grants} TO ${role}`);
      await tx.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON platform.idempotency_records TO ${role}`
      );
    });
    try {
      await runtime.run(assertTenantRuntimeRoleSafe);
      const first = await invokeAs(alice);
      const replay = await invokeAs(alice);
      assert.ok(first.body.ok && replay.body.ok);
      assert.deepEqual(replay.body.data, first.body.data);
      assert.equal(executions, 1);

      const other = await invokeAs(bob);
      assert.ok(other.body.ok);
      assert.notEqual(other.body.data.receipt, first.body.data.receipt);
      assert.equal(executions, 2);

      await db.query(`DELETE FROM ${grants} WHERE tenant_id = $1 AND user_id = $2`, [
        scope.tenantId,
        alice
      ]);
      const denied = await invokeAs(alice);
      assert.equal(denied.status, 403);
      assert.ok(!denied.body.ok);
      assert.equal(denied.body.error.code, "FORBIDDEN");
      assert.equal("data" in denied.body, false);
      assert.equal(executions, 2);
    } finally {
      await db.run(async (tx) => {
        await tx.query(
          "DELETE FROM platform.idempotency_records WHERE scope_id = $1 AND procedure_id = $2",
          [scope.tenantId, contract.id]
        );
        await tx.query(`DROP TABLE ${grants}`);
        await tx.query(`DROP OWNED BY ${role}`);
        await tx.query(`DROP ROLE ${role}`);
      });
    }
  } finally {
    await db.close();
  }
});
