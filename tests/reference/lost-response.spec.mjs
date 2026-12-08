import { expect, test } from "@playwright/test";
import {
  foundationMigrationsDirectory,
  PostgresDatabase,
  runSqlMigrations
} from "@product-foundation/backend-postgres";
import { createNestApplication } from "../../apps/api/dist/app/create-nest-application.js";

test("an explicit retry recovers a committed probe whose HTTP response was lost", async ({
  page
}) => {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("TEST_DATABASE_URL is required.");
  const database = { url, maxConnections: 2, connectionTimeoutMs: 5000 };
  await runSqlMigrations({ ...database, directory: foundationMigrationsDirectory });
  await runSqlMigrations({
    ...database,
    namespace: "reference-integration",
    directory: new URL("../../apps/api/migrations/", import.meta.url)
  });
  const app = await createNestApplication(
    {
      database,
      corsOrigins: [],
      dataScopeMode: "global",
      environment: "test",
      logLevel: "silent",
      maxRpcBodyBytes: 1048576,
      rateLimit: { max: 100, windowMs: 60000 },
      trustProxy: false
    },
    { logger: false }
  );
  const sql = new PostgresDatabase(database);
  const attempts = [];
  try {
    await app.listen(0, "127.0.0.1");
    const api = await app.getUrl();
    await page.route("**/rpc/v1/**", async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const response = await route.fetch({ url: api + path });
      if (path === "/rpc/v1/reference-durable-probe-create") {
        expect(response.status()).toBe(200);
        const { data } = await response.json();
        const key = await request.headerValue("x-idempotency-key");
        expect(key).toBeTruthy();
        attempts.push({ body: request.postData(), key, data });
        // The API has committed. Only the browser-facing response is discarded.
        if (attempts.length === 1) return route.abort("connectionreset");
      }
      await route.fulfill({ response });
    });

    await page.goto("/");
    await page.getByText("Test a durable write", { exact: true }).click();
    await page.getByRole("button", { name: "Create probe" }).click();
    await expect(page.getByText("The write has not been confirmed.")).toBeVisible();
    expect(attempts).toHaveLength(1);
    await page.getByRole("button", { name: "Retry the same probe" }).click();
    const { id, createdAt } = attempts[0].data;
    await expect(page.getByText(`Saved probe ${id} at ${createdAt}`)).toBeVisible();
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toEqual(attempts[0]);
    const counts = await sql.query(
      `SELECT (SELECT count(*)::int FROM app.reference_durable_probes WHERE id = $1::uuid) AS probes,
              (SELECT count(*)::int FROM platform.outbox_messages
               WHERE aggregate_id = $1::text AND event_type = 'reference-durable-probe.created.v1') AS events`,
      [id]
    );
    expect(counts.rows).toEqual([{ probes: 1, events: 1 }]);
  } finally {
    await app.close();
    try {
      for (const { key, data } of attempts) {
        await sql.query(
          "DELETE FROM platform.outbox_messages WHERE aggregate_id = $1 AND event_type = 'reference-durable-probe.created.v1'",
          [data.id]
        );
        await sql.query(
          "DELETE FROM platform.idempotency_records WHERE procedure_id = 'reference-durable-probe.create' AND idempotency_key = $1",
          [key]
        );
        await sql.query("DELETE FROM app.reference_durable_probes WHERE id = $1", [data.id]);
      }
    } finally {
      await sql.close();
    }
  }
});
