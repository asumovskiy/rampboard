import { PGlite } from "@electric-sql/pglite";
import { btree_gist } from "@electric-sql/pglite/contrib/btree_gist";
import ddl from "../sql/001_schedule.sql?raw";
import seed from "../sql/demo.sql?raw";
import type { Store } from "./model";

export async function open(day: string) {
  const db = await PGlite.create({ extensions: { btree_gist } });
  await db.exec(ddl);
  await db.query(seed, [day]);
  async function query<T>(sql: string, params: unknown[]): Promise<T> {
    try {
      const result = await db.query<{ data: T }>(sql, params);
      return result.rows[0].data;
    } catch (e) {
      const err = e as { code?: string; constraint?: string };
      if (err.code === "23P01")
        throw new Error(
          err.constraint === "truck_busy" ? "truck_busy" : "gate_busy",
        );
      const codes: Record<string, string> = {
        RB001: "missing",
        RB002: "stale",
        RB003: "incompatible_gate",
      };
      throw new Error(codes[err.code ?? ""] ?? "invalid_request", { cause: e });
    }
  }
  const store: Store = {
    board: (day) => query("select ramp.board($1) as data", [day]),
    options: (body) =>
      query("select ramp.options($1) as data", [JSON.stringify(body)]),
    write: (op, id, body) =>
      query("select ramp.write_slot($1,$2,$3) as data", [
        op,
        id,
        JSON.stringify(body),
      ]),
  };
  return { store, close: () => db.close() };
}
