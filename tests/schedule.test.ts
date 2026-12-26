import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  clock,
  esc,
  isMatch,
  period,
  shiftDay,
  snap,
  today,
} from "../web/model";
import type { Draft, Slot, Store } from "../web/model";
import { open } from "../web/playground";

const day = "2026-02-10";
const empty = "2026-02-11";
const body: Draft = {
  day: empty,
  gate: 1,
  start: 480,
  minutes: 120,
  plate: "Т 111 АА-77",
  kind: "in",
  cargo: "dry",
  carrier: "Снег",
};
let db: Store, close: () => Promise<void>;
beforeAll(async () => {
  const conn = await open(day);
  db = conn.store;
  close = conn.close;
});
afterAll(async () => {
  await close?.();
});
describe("Часы терминала", () => {
  it("начинает новый день в 21:00 UTC", () => {
    expect(today(Date.parse("2026-01-31T21:00Z"))).toBe("2026-02-01");
    expect(today(Date.parse("2026-01-31T20:59Z"))).toBe("2026-01-31");
  });
  it("учитывает високосный день", () =>
    expect(shiftDay("2024-03-01", -1)).toBe("2024-02-29"));
  it("привязывает курсор к сетке", () =>
    expect([-0.01, 0, 0.25, 0.501, 1].map(snap)).toEqual([
      480, 480, 660, 840, 1170,
    ]));
  it("форматирует границы смены", () => {
    expect(clock(1200)).toBe("20:00");
    expect(period(body)).toBe("08:00–10:00");
  });
  it("экранирует пользовательские названия в атрибутах и тексте", () =>
    expect(esc(`<>&"'`)).toBe("&lt;&gt;&amp;&quot;&#39;"));
});
describe("PostgreSQL в браузере", () => {
  it("загружает 21 запись в 6 полосах, включая техобслуживание", async () => {
    const b = await db.board(day);
    expect(b.slots).toHaveLength(21);
    expect(b.history).toHaveLength(21);
    expect(b.gates).toHaveLength(6);
    expect(b.slots.filter((s) => s.kind === "service")).toHaveLength(3);
  });
  it("подбирает окна только для нужного оборудования", async () => {
    const options = await db.options({
      ...body,
      day,
      cargo: "cold",
      minutes: 90,
    });
    expect(options[0]).toEqual({ gate: 5, start: 480 });
    expect(options.every((o) => o.gate === 4 || o.gate === 5)).toBe(true);
    await expect(
      db.write("create", 0, { ...body, cargo: "wide" }),
    ).rejects.toThrow("incompatible_gate");
  });
  it("считает совпадающие границы допустимыми и проверяет обе оси конфликта", async () => {
    const slot = await db.write("create", 0, body);
    expect(slot.plate).toBe("T111AA77");
    expect(isMatch(slot, "т 111 аа")).toBe(true);
    expect(isMatch(slot, "t111aa")).toBe(true);
    await expect(
      db.write("create", 0, { ...body, plate: "A999PP50", start: 585 }),
    ).rejects.toThrow("gate_busy");
    await expect(
      db.write("create", 0, { ...body, gate: 5, plate: "t111aa77" }),
    ).rejects.toThrow("truck_busy");
    const adjacent = await db.write("create", 0, { ...body, start: 600 });
    expect(adjacent.version).toBe(1);
    const options = await db.options({ ...body, gate: 6 });
    expect(options[0]).toEqual({ gate: 6, start: 720 });
    expect((await db.options({ ...body, id: slot.id }))[0]).toEqual({
      gate: 1,
      start: 480,
    });
    expect((await db.board(empty)).history).toHaveLength(2);
  });
  it("не теряет данные при попытке вернуть уже занятое окно", async () => {
    const draft = { ...body, day: "2026-02-12" };
    const s = await db.write("create", 0, draft);
    const cancelled = await db.write("cancel", s.id, { version: s.version });
    const next = await db.write("create", 0, { ...draft, plate: "C510XO62" });
    await expect(
      db.write("restore", s.id, { version: cancelled.version }),
    ).rejects.toThrow("gate_busy");
    const b = await db.board(draft.day);
    expect(b.slots.map((x) => x.id)).toEqual([next.id]);
    expect(b.history).toHaveLength(3);
    await db.write("cancel", next.id, { version: 1 });
    const restored = await db.write("restore", s.id, { version: 2 });
    expect(restored.version).toBe(3);
    await expect(
      db.write("edit", s.id, { ...draft, version: 1 }),
    ).rejects.toThrow("stale");
  });
  it("строит предложения как полный перебор допустимых мест", async () => {
    const board = await db.board(day);
    for (const gate of board.gates)
      for (const minutes of [30, 60, 90, 150, 240]) {
        const draft = {
          ...body,
          day,
          gate: gate.id,
          minutes,
          start: 480 + gate.id * 75,
          cargo: gate.equipment,
          plate: "T324MK77",
        };
        const brute: { gate: number; start: number; special: boolean }[] = [];
        for (const g of board.gates) {
          if (draft.cargo !== "dry" && g.equipment !== draft.cargo) continue;
          for (let start = 480; start <= 1200 - minutes; start += 15) {
            if (
              board.slots.some(
                (s) =>
                  (s.gate === g.id || s.plate === draft.plate) &&
                  s.start < start + minutes &&
                  start < s.start + s.minutes,
              )
            )
              continue;
            brute.push({ gate: g.id, start, special: g.equipment !== "dry" });
          }
        }
        brute.sort(
          (a, b) =>
            Math.abs(a.start - draft.start) - Math.abs(b.start - draft.start) ||
            b.start - a.start ||
            Number(b.gate === draft.gate) - Number(a.gate === draft.gate) ||
            Number(a.special) - Number(b.special) ||
            a.gate - b.gate,
        );
        expect(await db.options(draft)).toEqual(
          brute.slice(0, 5).map(({ gate, start }) => ({ gate, start })),
        );
      }
  });
  it("применяет пределы сетки и длительности", async () => {
    for (const bad of [
      { start: 479 },
      { start: 490 },
      { minutes: 15 },
      { minutes: 245 },
      { start: 1185, minutes: 30 },
      { day: "2026-02-30" },
      { plate: "!" },
      { carrier: "   " },
    ]) {
      await expect(db.write("create", 0, { ...body, ...bad })).rejects.toThrow(
        "invalid_request",
      );
    }
  });
  it("не резервирует вымышленную машину на время разных ремонтов", async () => {
    const service: Partial<Slot> = {
      ...body,
      day: "2026-04-07",
      kind: "service",
      cargo: "wide",
    };
    const s = await db.write("create", 0, service);
    expect(s.plate).toBe("");
    await db.write("create", 0, { ...service, gate: 2 });
    await expect(
      db.write("create", 0, { ...body, day: service.day }),
    ).rejects.toThrow("gate_busy");
  });
});
