export type Kind = "in" | "out" | "service";
export type Cargo = "dry" | "cold" | "wide";
export type Gate = { id: number; equipment: Cargo };
export type Option = { gate: number; start: number };
export type Draft = Option & {
  day: string;
  minutes: number;
  kind: Kind;
  cargo: Cargo;
  carrier: string;
  plate: string;
};
export type Slot = Draft & { id: number; version: number; cancelled: boolean };
export type Action = "create" | "edit" | "cancel" | "restore";
export type Change = {
  seq: number;
  at: string;
  action: "created" | "edited" | "cancelled" | "restored";
  slot: Slot;
  previous: Slot | null;
};
export type Board = {
  day: string;
  gates: Gate[];
  slots: Slot[];
  history: Change[];
};
export interface Store {
  board(day: string): Promise<Board>;
  write(op: Action, id: number, body: Partial<Slot>): Promise<Slot>;
  options(body: Partial<Slot>): Promise<Option[]>;
}
export const kinds = {
  in: "Приёмка",
  out: "Отгрузка",
  service: "Обслуживание",
};
export const equipment = { dry: "Стандарт", cold: "Холод", wide: "Негабарит" };
export const cargoNames = {
  dry: "Обычный",
  cold: "Охлаждённый",
  wide: "Негабаритный",
};
export const z = (n: number) => String(n).padStart(2, "0");
export const ticket = (n: number) => String(n).padStart(5, "0");
export const clock = (n: number) => `${z(Math.floor(n / 60))}:${z(n % 60)}`;
export const period = (s: Pick<Draft, "start" | "minutes">) =>
  `${clock(s.start)}–${clock(s.start + s.minutes)}`;
export const today = (now = Date.now()) =>
  new Date(now + 3 * 3600000).toISOString().slice(0, 10);
export const shiftDay = (day: string, n: number) =>
  new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
export function dateLabel(day: string, year = false) {
  const d = new Date(day);
  return d.toLocaleDateString("ru-RU", {
    timeZone: "UTC",
    day: "numeric",
    month: "long",
    year: year ? "numeric" : undefined,
  });
}
export function isMatch(s: Slot, term: string) {
  const key = term.trim().toLowerCase();
  const normalized = key
    .replace(/[ -]/g, "")
    .replace(
      /[авекмнорстух]/g,
      (letter) => "abekmhopctyx"["авекмнорстух".indexOf(letter)],
    );
  return (
    !key ||
    s.carrier.toLowerCase().includes(key) ||
    (!!normalized && s.plate.toLowerCase().includes(normalized)) ||
    ticket(s.id).includes(key.replace(/^№/, ""))
  );
}
export function esc(s: string) {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
export function snap(fraction: number) {
  return Math.min(1170, Math.max(480, 480 + 15 * Math.floor(fraction * 48)));
}
export function message(error: unknown) {
  const messages: Record<string, string> = {
    gate_busy: "Ворота уже заняты. Выберите другое окно.",
    truck_busy: "У этой машины уже есть рейс в это время.",
    incompatible_gate: "Для этого груза нужны другие ворота.",
    stale: "Запись уже изменилась. Закройте форму и откройте рейс заново.",
    missing: "Рейс не найден. Обновите расписание.",
    retry: "Одновременно изменились несколько записей. Повторите операцию.",
    invalid_request:
      "Проверьте номер машины, время и длительность. Смена заканчивается в 20:00.",
    unavailable:
      "Не удалось связаться с базой. Проверьте расписание перед повтором.",
  };
  return (
    messages[error instanceof Error ? error.message : ""] ??
    "Не удалось выполнить операцию. Обновите расписание и повторите попытку."
  );
}
