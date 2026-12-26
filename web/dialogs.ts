import type { Action, Board, Draft, Gate, Kind, Slot, Store } from "./model";
import {
  cargoNames,
  clock,
  dateLabel,
  equipment,
  esc,
  kinds,
  message,
  period,
  ticket,
  z,
} from "./model";
import { $, icon } from "./views";

const sheet = $("#sheet") as HTMLDialogElement;
let saving = false;
sheet.addEventListener("cancel", (e) => {
  if (saving) e.preventDefault();
});

function open(title: string, content: string) {
  sheet.innerHTML = `<div class="sheet-title"><h2 id="dialog-title">${title}</h2><button aria-label="Закрыть" class="square" id="close">${icon("close")}</button></div>${content}`;
  $("#close").onclick = () => {
    if (!saving) sheet.close();
  };
  if (!sheet.open) sheet.showModal();
}
export function help(demo: boolean) {
  open(
    "Как работает «Рампа»",
    `<div class="guide"><h3>${demo ? "Демо в этой вкладке" : "Локальный сервер"}</h3>
  <p>${demo ? "Пример работает в памяти браузера на PostgreSQL (PGlite). Изменения видны только вам. Перезагрузите страницу, чтобы вернуть исходный пример." : "Рейсы сохраняются в PostgreSQL. Изменения в другой вкладке обновляют расписание, не закрывая форму."}</p>
  <h3>Смена с 08:00 до 20:00 · МСК</h3>
  <p>Нажмите на свободное место шкалы или на «Новый рейс». Система предложит ближайшие окна с учётом машины, груза и уже занятых ворот.</p>
  <p>Перетащите рейс на новое время или выберите «Изменить». Перед переносом можно проверить детали. Для одной машины нельзя оформить два одновременных заезда.</p>
  <p>Стрелка внутрь обозначает приёмку, наружу — отгрузку. Штриховка закрывает время обслуживания. Фильтр приглушает остальные записи: эти места по-прежнему заняты.</p>
  <p><kbd>/</kbd> — поиск, <kbd>N</kbd> — новый рейс, <kbd>Esc</kbd> — закрыть форму. В журнале можно вернуть отменённый рейс, если место по-прежнему свободно.</p></div>`,
  );
}

export type Saved = (s: Slot, op: Action) => void;
function bind(
  store: Store,
  op: Action,
  id: number,
  body: () => Partial<Slot>,
  saved: Saved,
) {
  const form = sheet.querySelector("form")!;
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (saving) return;
    const submit = form.querySelector<HTMLButtonElement>("[type=submit]")!;
    const problem = $("#problem");
    try {
      const payload = body();
      saving = true;
      submit.disabled = true;
      problem.textContent = "";
      const result = await store.write(op, id, payload);
      sheet.close();
      saved(result, op);
    } catch (e) {
      problem.textContent = message(e);
    } finally {
      saving = false;
      submit.disabled = false;
    }
  };
}

export function confirmChange(
  store: Store,
  s: Slot,
  op: "cancel" | "restore",
  saved: Saved,
) {
  const cancel = op === "cancel";
  open(
    `${cancel ? "Отменить" : "Вернуть"} запись № ${ticket(s.id)}?`,
    `<form><p><b>${esc(s.carrier)} ${s.plate}</b><br />${dateLabel(s.day, true)} · ${period(s)} · ворота ${z(s.gate)}</p>
    <p>${cancel ? "Окно освободится. Запись останется в журнале." : "Расписание заново проверит занятость машины и ворот."}</p><p id="problem" role="alert"></p>
    <div class="buttons"><button type="button" class="bordered" id="back">Назад</button><button type="submit" class="solid ${cancel ? "danger" : ""}">${cancel ? "Освободить окно" : "Вернуть в расписание"}</button></div></form>`,
  );
  $("#back").onclick = () => {
    if (!saving) sheet.close();
  };
  bind(store, op, s.id, () => ({ version: s.version }), saved);
}

function gateOptions(gates: Gate[]) {
  return gates
    .map(
      (g) =>
        `<option value="${g.id}">${z(g.id)} · ${equipment[g.equipment]}</option>`,
    )
    .join("");
}
const options = (n: number, first: number, label: (v: number) => string) =>
  Array.from({ length: n }, (_, i) => {
    const v = first + i * 15;
    return `<option value="${v}">${label(v)}</option>`;
  }).join("");

export function editor(
  store: Store,
  board: Board,
  saved: Saved,
  original?: Slot,
  gate?: number,
  start?: number,
) {
  const edit = !!original;
  const s: Draft = {
    day: board.day,
    kind: "in",
    cargo: "dry",
    minutes: 90,
    carrier: "",
    plate: "",
    ...original,
    gate: gate ?? original?.gate ?? 1,
    start: start ?? original?.start ?? 480,
  };
  open(
    edit ? `Рейс № ${ticket(original!.id)}` : "Новый рейс",
    `<form id="edit">
    <fieldset class="kinds"><legend>Операция</legend>${(["in", "out", "service"] as Kind[]).map((kind) => `<label><input type="radio" name="kind" value="${kind}" ${s.kind === kind ? "checked" : ""} /><span>${icon(kind)}${kinds[kind]}</span></label>`).join("")}</fieldset>
    <label><span id="name-label">Перевозчик</span><input name="carrier" required maxlength="55" value="${esc(s.carrier)}" placeholder="Название компании" autocomplete="off" /></label>
    <div class="pair" id="vehicle">
      <label>Номер машины<input name="plate" required maxlength="18" value="${s.plate}" placeholder="А123ВС77" autocomplete="off" /></label>
      <label>Груз<select name="cargo">${Object.entries(cargoNames)
        .map(([key, text]) => `<option value="${key}">${text}</option>`)
        .join("")}</select></label>
    </div>
    <div class="pair">
      <label>День<input name="day" type="date" min="2000-01-01" max="2099-12-31" required value="${s.day}" /></label>
      <label>Ворота<select name="gate">${gateOptions(board.gates)}</select></label>
    </div>
    <div class="pair">
      <label>Начало · МСК<select name="start">${options(47, 480, clock)}</select></label>
      <label>Длительность<select name="minutes">${options(15, 30, (v) => `${v} мин`)}</select></label>
    </div>
    <div class="advice"><span id="availability" role="status"></span><div id="choices"></div></div>
    <p id="problem" role="alert"></p>
    <div class="buttons"><button type="button" id="back" class="bordered">Назад</button><button type="submit" class="solid">${icon("ok")}${edit ? "Сохранить" : "Добавить в расписание"}</button></div>
  </form>`,
  );
  const form = $("#edit") as HTMLFormElement;
  const field = (name: string) =>
    form.elements.namedItem(name) as HTMLInputElement;
  for (const key of ["gate", "start", "minutes", "cargo"] as const)
    field(key).value = String(s[key]);
  $("#back").onclick = () => {
    if (!saving) sheet.close();
  };
  const data = (): Draft & { version?: number } => ({
    kind: field("kind").value as Kind,
    carrier: field("carrier").value.trim(),
    plate: field("plate").value,
    day: field("day").value,
    gate: +field("gate").value,
    cargo: field("cargo").value as Draft["cargo"],
    minutes: +field("minutes").value,
    start: +field("start").value,
    version: original?.version,
  });
  let serial = 0;
  const advise = async (choose = false) => {
    const request = ++serial;
    const draft = data(),
      service = draft.kind === "service";
    $("#vehicle").hidden = service;
    field("plate").required = !service;
    $("#name-label").textContent = service ? "Вид работ" : "Перевозчик";
    field("carrier").placeholder = service
      ? "Например, осмотр платформы"
      : "Название компании";
    const info = $("#availability"),
      choices = $("#choices");
    choices.innerHTML = "";
    info.className = "";
    info.textContent = "Проверяем окна…";
    try {
      const slots = await store.options({ ...draft, id: original?.id });
      if (request !== serial || !form.isConnected) return;
      if (choose && slots.length) {
        field("gate").value = String(slots[0].gate);
        field("start").value = String(slots[0].start);
        Object.assign(draft, slots[0]);
      }
      const fits = slots.some(
        (x) => x.gate === draft.gate && x.start === draft.start,
      );
      info.className = fits ? "free" : "busy";
      info.textContent = fits
        ? `Свободно · ${period(draft)} · ворота ${z(draft.gate)}`
        : slots.length
          ? "Окно не подходит. Ближайшие варианты:"
          : "Нет подходящих окон. Измените день или длительность.";
      const rest = slots
        .filter((x) => x.gate !== draft.gate || x.start !== draft.start)
        .slice(0, 3);
      for (const opt of rest) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = `${clock(opt.start)} · № ${z(opt.gate)}`;
        b.onclick = () => {
          field("gate").value = String(opt.gate);
          field("start").value = String(opt.start);
          $("#problem").textContent = "";
          void advise();
        };
        choices.append(b);
      }
    } catch (error) {
      if (request === serial) info.textContent = message(error);
    }
  };
  form.oninput = (e) => {
    $("#problem").textContent = "";
    if (e.target !== field("carrier")) void advise();
  };
  void advise(!edit && start === undefined);
  bind(store, edit ? "edit" : "create", original?.id ?? 0, data, saved);
  field("carrier").focus();
}
