import "@fontsource-variable/golos-text";
import "@fontsource-variable/oswald";
import "@fontsource/ibm-plex-mono/400.css";
import "./style.css";
import type { Board, Slot, Store } from "./model";
import {
  clock,
  dateLabel,
  kinds,
  message,
  shiftDay,
  snap,
  ticket,
  today,
  z,
} from "./model";
import type { Filter } from "./views";
import {
  $,
  attachIcons,
  filters,
  grid,
  journal,
  list,
  match,
  pass,
} from "./views";
import type { Saved } from "./dialogs";
import { confirmChange, editor, help } from "./dialogs";

const playground = import.meta.env.MODE === "playground";
const compact = matchMedia("(max-width: 760px)");
const date = $("#date") as HTMLInputElement,
  search = $("#search") as HTMLInputElement;
let store: Store, board: Board;
let day = today(),
  view = "plan",
  layout = compact.matches ? "list" : "grid",
  filter: Filter = "all";
let zoom = 100,
  selected = 0,
  generation = 0,
  noticeTimer = 0;
let dragging: Slot | undefined;
let disconnected = false;
const byID = (id: number) => board.slots.find((s) => s.id === id);
const action = (event: Event) =>
  (event.target as Element).closest<HTMLButtonElement>("button");
function notify(text: string) {
  clearTimeout(noticeTimer);
  $("#notice").hidden = false;
  $("#notice").textContent = text;
  noticeTimer = window.setTimeout(() => {
    $("#notice").hidden = true;
  }, 4000);
}
function showPass(s: Slot | undefined) {
  selected = s?.id ?? 0;
  for (const node of document.querySelectorAll<HTMLElement>("[data-slot]"))
    node.setAttribute(
      "aria-pressed",
      String(Number(node.dataset.slot) === selected),
    );
  $("#below").innerHTML = s
    ? pass(s)
    : `<p class="empty">${board.slots.length ? "Ничего не найдено. Измените условия поиска." : "На этот день рейсов пока нет. Нажмите на свободное время, чтобы добавить первый."}</p>`;
}
function render() {
  if (!board) return;
  date.value = board.day;
  const weekday = new Date(board.day).toLocaleDateString("ru-RU", {
    timeZone: "UTC",
    weekday: "short",
  });
  $("#day").textContent =
    `${dateLabel(board.day, board.day.slice(0, 4) !== today().slice(0, 4))}, ${weekday}`;
  for (const node of document.querySelectorAll<HTMLButtonElement>(
    "[data-step]",
  ))
    node.disabled =
      node.dataset.step === "-1"
        ? board.day === date.min
        : board.day === date.max;
  $("#today").classList.toggle("is-today", board.day === today());
  for (const node of document.querySelectorAll<HTMLElement>("[data-view]"))
    node.setAttribute("aria-pressed", String(node.dataset.view === view));
  $("#schedule").hidden = view !== "plan";
  $("#log").hidden = view !== "history";
  if (view === "history") {
    $("#log").innerHTML = journal(board, search.value);
    $("#hint").textContent =
      "При переносе на другую дату изменение видно в обоих днях.";
    return;
  }
  $("#filters").innerHTML = filters(board.slots, filter);
  $("#mobile-filter").innerHTML = (["all", "in", "out", "service"] as Filter[])
    .map(
      (type) =>
        `<option value="${type}" ${type === filter ? "selected" : ""}>${type === "all" ? "Все операции" : kinds[type]} · ${board.slots.filter((s) => type === "all" || s.kind === type).length}</option>`,
    )
    .join("");
  for (const node of document.querySelectorAll<HTMLElement>("[data-layout]"))
    node.setAttribute("aria-pressed", String(node.dataset.layout === layout));
  $(".zoom").hidden = layout === "list";
  $("#scale").textContent = `${zoom}%`;
  ($("#less") as HTMLButtonElement).disabled = zoom === 100;
  ($("#more") as HTMLButtonElement).disabled = zoom === 200;
  const hits = match(board.slots, search.value, filter);
  const s = hits.find((item) => item.id === selected) ?? hits[0];
  $("#board").innerHTML =
    layout === "grid"
      ? grid(board, hits, selected, zoom)
      : list(board, hits, selected);
  showPass(s);
  $("#hint").textContent =
    layout === "grid"
      ? "МСК · Нажмите на свободное время для записи. Перетащите рейс для переноса."
      : "МСК · Выберите запись, чтобы изменить её или распечатать талон.";
}
function connection(text = "") {
  const msg =
    text ||
    (disconnected ? "Нет связи с сервером. Восстанавливаем подключение…" : "");
  $("#connection").hidden = !msg;
  $("#connection").textContent = msg;
}
async function reload() {
  const n = ++generation;
  try {
    const next = await store.board(day);
    if (n !== generation) return;
    board = next;
    connection();
    render();
    $("#loading").hidden = true;
    $("#app").hidden = false;
  } catch (e) {
    if (n !== generation) return;
    if (!board) throw e;
    day = board.day;
    date.value = day;
    connection(message(e));
  }
}
function setDay(value: string) {
  if (value < date.min || value > date.max || value.length !== 10) {
    date.value = board.day;
    return;
  }
  day = value;
  selected = 0;
  search.value = "";
  filter = "all";
  void reload();
}
const saved: Saved = (s, op) => {
  if (op !== "cancel") {
    day = s.day;
    view = "plan";
    selected = s.id;
    search.value = "";
    filter = "all";
  }
  notify(
    op === "cancel"
      ? `Запись № ${ticket(s.id)} отменена. Её можно вернуть в журнале.`
      : `Записано · ${clock(s.start)} · ворота ${z(s.gate)}`,
  );
  void reload();
};
const create = () => editor(store, board, saved);
function wire() {
  document.querySelector("nav")!.onclick = (e) => {
    const v = action(e)?.dataset.view;
    if (v) {
      view = v;
      render();
    }
  };
  $(".datebox").onclick = (e) => {
    const button = action(e);
    if (!button) return;
    if (button.dataset.step) setDay(shiftDay(day, +button.dataset.step));
    if (button.id === "today") setDay(today());
  };
  date.onchange = () => setDay(date.value);
  date.onclick = () => {
    try {
      date.showPicker();
    } catch {
      /* Native date input remains usable. */
    }
  };
  search.oninput = render;
  $("#mobile-filter").onchange = (e) => {
    filter = (e.target as HTMLSelectElement).value as Filter;
    render();
  };
  $("#add").onclick = create;
  $(".tools").onclick = (e) => {
    const b = action(e);
    if (!b) return;
    if (b.dataset.kind)
      filter = filter === b.dataset.kind ? "all" : (b.dataset.kind as Filter);
    if (b.dataset.layout) layout = b.dataset.layout;
    if (b.id === "more") zoom += 25;
    if (b.id === "less") zoom -= 25;
    render();
    if (b.dataset.kind)
      $(`[data-kind="${b.dataset.kind}"]`).focus({ preventScroll: true });
  };
  const pos = (e: MouseEvent, track: HTMLElement) =>
    snap((e.clientX - track.getBoundingClientRect().left) / track.clientWidth);
  const canvas = $("#board");
  canvas.onclick = (e) => {
    const id = action(e)?.dataset.slot;
    if (id) {
      const s = byID(+id)!;
      showPass(s);
      if (compact.matches) {
        const sheet = $("#sheet") as HTMLDialogElement;
        sheet.innerHTML = `<div class="sheet-title"><h2 id="dialog-title">Запись № ${ticket(s.id)}</h2><button id="dismiss" aria-label="Закрыть" class="square">×</button></div>${pass(s)}`;
        sheet.showModal();
        $("#dismiss").onclick = () => sheet.close();
        sheet.querySelectorAll<HTMLButtonElement>("[data-op]").forEach(
          (b) =>
            (b.onclick = () => {
              sheet.close();
              $(`#below [data-op=${b.dataset.op}]`).click();
            }),
        );
      }
      return;
    }
    const track = (e.target as Element).closest<HTMLElement>(".track");
    if (track)
      editor(
        store,
        board,
        saved,
        undefined,
        +track.dataset.gate!,
        pos(e, track),
      );
  };
  canvas.ondragstart = (e) => {
    const id = action(e)?.dataset.slot;
    if (id && e.dataTransfer) {
      dragging = byID(+id);
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", `№ ${ticket(+id)}`);
    }
  };
  canvas.ondragover = (e) => {
    const track = (e.target as Element).closest<HTMLElement>(".track");
    if (!dragging || !track) return;
    e.preventDefault();
    track.classList.add("over");
    const start = pos(e, track);
    track.dataset.hover = clock(start);
    track.style.setProperty("--place", `${(start - 480) / 7.2}%`);
  };
  canvas.ondragleave = (e) => {
    (e.target as Element).closest(".track")?.classList.remove("over");
  };
  canvas.ondragend = () => {
    dragging = undefined;
    canvas.querySelectorAll(".over").forEach((n) => n.classList.remove("over"));
  };
  canvas.ondrop = (e) => {
    const track = (e.target as Element).closest<HTMLElement>(".track");
    if (!dragging || !track) return;
    e.preventDefault();
    track.classList.remove("over");
    editor(store, board, saved, dragging, +track.dataset.gate!, pos(e, track));
    dragging = undefined;
  };
  $("#below").onclick = (e) => {
    const s = byID(selected);
    if (!s) return;
    const op = action(e)?.dataset.op;
    if (op === "edit") editor(store, board, saved, s);
    if (op === "cancel") confirmChange(store, s, "cancel", saved);
    if (op === "print") {
      $("#print").innerHTML =
        `<h2>РАМПА / Терминал «Север»</h2>${pass(s)}<p>Московское время · Версия ${s.version}${playground ? " · ДЕМО" : ""}</p>`;
      window.print();
    }
  };
  $("#log").onclick = (e) => {
    const id = action(e)?.dataset.restore,
      s = board.history.find((c) => c.slot.id === Number(id))?.slot;
    if (s) confirmChange(store, s, "restore", saved);
  };
  document.addEventListener("keydown", (e) => {
    if (
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      document.querySelector("dialog[open]") ||
      e.target instanceof HTMLInputElement
    )
      return;
    if (e.key === "/") {
      e.preventDefault();
      search.focus();
    }
    if (e.code === "KeyN") {
      e.preventDefault();
      create();
    }
  });
  compact.onchange = () => {
    layout = compact.matches ? "list" : "grid";
    render();
  };
}
async function boot() {
  attachIcons();
  $("#mode-text").textContent = playground
    ? "Демо в браузере"
    : "Локальный сервер";
  $("#mode").setAttribute(
    "aria-label",
    $("#mode-text").textContent + " · Справка",
  );
  $("#mode").onclick = () => help(playground);
  if (import.meta.env.MODE === "playground") {
    $("#loading p").textContent = "Запускаем PostgreSQL в этой вкладке…";
    store = (await (await import("./playground")).open(day)).store;
  } else store = (await import("./http")).store;
  await reload();
  wire();
  if (!playground) {
    const events = new EventSource("./api/changes");
    events.onmessage = () => {
      disconnected = false;
      void reload();
    };
    events.onerror = () => {
      disconnected = true;
      connection();
    };
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void reload();
    });
  }
}
boot().catch((e) => {
  console.error(e);
  $("#loading").innerHTML =
    '<p>Не удалось открыть расписание. Проверьте подключение и обновите страницу.</p><button class="solid">Обновить</button>';
  $("#loading button").onclick = () => location.reload();
});
