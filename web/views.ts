import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  ChartNoAxesGantt,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Clock3,
  History,
  List,
  Minus,
  MoveHorizontal,
  Package,
  Pencil,
  Plus,
  Printer,
  Search,
  Snowflake,
  Trash2,
  Undo2,
  Wrench,
  X,
  createElement,
} from "lucide";
import {
  cargoNames,
  clock,
  dateLabel,
  equipment,
  esc,
  isMatch,
  kinds,
  period,
  ticket,
  z,
} from "./model";
import type { Board, Change, Gate, Kind, Slot } from "./model";

const icons = {
  plan: ChartNoAxesGantt,
  history: History,
  calendar: CalendarDays,
  list: List,
  plus: Plus,
  minus: Minus,
  search: Search,
  help: CircleHelp,
  left: ChevronLeft,
  right: ChevronRight,
  in: ArrowDownLeft,
  out: ArrowUpRight,
  service: Wrench,
  dry: Package,
  cold: Snowflake,
  wide: MoveHorizontal,
  edit: Pencil,
  close: X,
  print: Printer,
  cancel: Trash2,
  restore: Undo2,
  time: Clock3,
  ok: Check,
};
export type SymbolName = keyof typeof icons;
const paths = new Map<SymbolName, string>();
export function icon(name: SymbolName) {
  if (!paths.has(name)) {
    const node = createElement(icons[name]);
    node.setAttribute("aria-hidden", "true");
    paths.set(name, node.outerHTML);
  }
  return paths.get(name)!;
}
export function $(selector: string) {
  return document.querySelector<HTMLElement>(selector)!;
}
export function attachIcons() {
  document.querySelectorAll<HTMLElement>("[data-icon]").forEach((node) => {
    node.outerHTML = icon(node.dataset.icon as SymbolName);
  });
}

export type Filter = Kind | "all";
export function filters(slots: Slot[], filter: Filter) {
  return (["all", "in", "out", "service"] as Filter[])
    .map((type) => {
      const n = slots.filter((s) => type === "all" || s.kind === type).length;
      return `<button data-kind="${type}" aria-pressed="${type === filter}">${type === "all" ? "Все" : `<span class="legend ${type}">${icon(type)}</span>${kinds[type]}`} <span class="count">${n}</span></button>`;
    })
    .join("");
}
function gateLabel(g: Gate) {
  return `<div class="gate"><strong>${z(g.id)}</strong><span>${icon(g.equipment)}${equipment[g.equipment]}</span></div>`;
}
function block(s: Slot, dim: boolean, selected: number) {
  const label = `${s.carrier} ${s.plate || period(s)}`;
  const gate = `ворота ${z(s.gate)}`;
  const title = [label, kinds[s.kind], gate, s.plate ? period(s) : ""]
    .filter(Boolean)
    .join(" · ");
  return `<button class="block ${s.kind} ${dim ? "dim" : ""}" data-slot="${s.id}" aria-pressed="${selected === s.id}" title="${esc(title)}" aria-label="${esc(title)}" draggable="true"
    style="left:${(s.start - 480) / 7.2}%;width:calc(${s.minutes / 7.2}% - 4px)">
      <span class="shipment">${icon(s.kind)}<b>${esc(s.carrier)}</b></span>
      <span class="serial">${s.plate || period(s)}</span>
    </button>`;
}
export function grid(
  board: Board,
  matches: Slot[],
  selected: number,
  zoom: number,
) {
  const hits = new Set(matches.map((s) => s.id));
  const hours = Array.from(
    { length: 12 },
    (_, i) => `<span>${clock(480 + i * 60)}</span>`,
  ).join("");
  const lanes = board.gates
    .map((g) => {
      const items = board.slots.filter((s) => s.gate === g.id);
      const used = items.reduce((sum, s) => sum + s.minutes, 0);
      return `<div class="lane">${gateLabel(g)}<div class="track" data-gate="${g.id}">${items.map((s) => block(s, !hits.has(s.id), selected)).join("")}</div>
      <div class="load" title="Занято ${used} из 720 минут">${Math.round(used / 7.2)}%<span><i style="width:${used / 7.2}%"></i></span></div></div>`;
    })
    .join("");
  return `<div class="timetable" style="width:${zoom}%"><div class="axis"><span>ВОРОТА</span><div class="times">${hours}<small>20:00</small></div><span title="Доля занятого времени">Занято</span></div>${lanes}</div>`;
}
export function list(board: Board, matches: Slot[], selected: number) {
  if (!matches.length) return '<p class="empty">Подходящих записей нет.</p>';
  return `<div class="agenda">${board.gates
    .map((g) => {
      const items = matches.filter((s) => s.gate === g.id);
      if (!items.length) return "";
      return `<div class="agenda-group">${gateLabel(g)}${items.map((s) => `<button data-slot="${s.id}" aria-pressed="${s.id === selected}"><span class="legend ${s.kind}">${icon(s.kind)}</span><span>${period(s)}</span><b>${esc(s.carrier)}</b><span class="plate">${s.plate || "Техработы"}</span>${icon("right")}</button>`).join("")}</div>`;
    })
    .join("")}</div>`;
}
export function match(slots: Slot[], term: string, filter: Filter) {
  return slots.filter(
    (s) => isMatch(s, term) && (filter === "all" || filter === s.kind),
  );
}

// Numeric Code 39; bars and spaces alternate, 1 = wide. Start/stop (*) stays off the label.
export function barcode(id: number) {
  const code = [
    "000110100",
    "100100001",
    "001100001",
    "101100000",
    "000110001",
    "100110000",
    "001110000",
    "000100101",
    "100100100",
    "001100100",
    "010010100",
  ];
  let x = 12,
    rects = "";
  for (const digit of [10, ...[...ticket(id)].map(Number), 10]) {
    [...code[digit]].forEach((bit, i) => {
      const width = bit === "1" ? 3 : 1;
      if (i % 2 === 0)
        rects += `<rect x="${x}" y="0" width="${width}" height="32"/>`;
      x += width;
    });
    x++;
  }
  return `<svg class="barcode" aria-hidden="true" viewBox="0 0 ${x + 12} 32" preserveAspectRatio="none">${rects}</svg>`;
}
export function pass(s: Slot) {
  return `<div class="pass ${s.kind}">
    <div class="stub"><span>${s.kind === "service" ? "Заказ" : "Талон"} № ${ticket(s.id)}</span>${barcode(s.id)}</div>
    <div class="pass-info"><div class="entry"><small>${kinds[s.kind]}</small><strong>${esc(s.carrier)}</strong></div>
    ${s.plate ? `<div><small>Машина</small><b class="license">${s.plate}</b></div>` : ""}
    <div><small>Ворота</small><b>${z(s.gate)}</b></div>
    <div><small>${dateLabel(s.day, true)}</small><b>${period(s)}</b></div>
    ${s.kind === "service" ? "" : `<div class="cargo"><small>Груз</small><b>${cargoNames[s.cargo]}</b></div>`}</div>
    <div class="actions"><button data-op="edit" class="bordered">${icon("edit")}Изменить</button>
    <button data-op="print" title="Печать талона" aria-label="Печать талона">${icon("print")}</button>
    <button data-op="cancel" title="Отменить запись" aria-label="Отменить запись">${icon("cancel")}</button></div>
  </div>`;
}

const labels = {
  created: "Создание",
  edited: "Изменение",
  cancelled: "Отмена",
  restored: "Возврат",
};
function details(s: Slot) {
  return `<span>${dateLabel(s.day)} · ${period(s)} · ворота ${z(s.gate)}</span> <span>${kinds[s.kind]} · ${esc(s.carrier)} ${s.plate} ${s.kind === "service" ? "" : "· " + cargoNames[s.cargo]}</span>`;
}
export function journal(board: Board, term: string) {
  const last = new Set<number>();
  const rows = board.history
    .map((change: Change) => {
      const s = change.slot,
        first = !last.has(s.id);
      last.add(s.id);
      if (
        !isMatch(s, term) &&
        (!change.previous || !isMatch(change.previous, term))
      )
        return "";
      const time = new Date(change.at).toLocaleString("ru-RU", {
        timeZone: "Europe/Moscow",
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
      });
      return `<article><time>${time}</time><div><b>${labels[change.action]}</b><small>№ ${ticket(s.id)} / v${s.version}</small></div>
      <div class="history-detail">${change.action === "edited" && change.previous ? `<del>${details(change.previous)}</del>` : ""}${details(s)}</div>
      ${first && s.cancelled ? `<button class="bordered" data-restore="${s.id}">${icon("restore")}Вернуть</button>` : ""}</article>`;
    })
    .join("");
  return `<h2>История изменений</h2><p>До 100 последних операций с рейсами выбранного дня. Время указано по Москве.</p>${rows || '<p class="empty">Записей нет.</p>'}`;
}
