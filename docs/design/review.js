// Только локальная галерея: административные действия и сбои сети имитируются.
import { appState, store, showGlobalLoader, hideGlobalLoader } from "../../src/storage.js";
import * as ui from "../../src/ui.js";
import { openStoreMode } from "../../src/storeMode.js";
import { openSupportModal } from "../../src/smartTools.js";
import { dismissNiko, showNikoMoment, showNikoSpotlight } from "../../src/mascot.js";
import { confirmSheet } from "../../src/design/states.js";

const q = (selector, root = document) => root.querySelector(selector);
const demoToast = text => ui.showToast("Демо · " + text);

function serviceReview(state) {
  ui.switchTab("profile");
  const owner = q("#admin-modal"), db = q("#db-modal"), worker = q("#worker-modal");
  const button = (fn, root = owner) => q('[onclick^="' + fn + '(' + '"]', root);
  const write = (selector, text) => { q(selector).textContent = text; };
  const display = modal => modal.classList.remove("hidden");
  const refresh = () => {
    ui.updateDbStatusBadge();
    write("#adm-online", "38");
    write("#adm-total-users", "1 246");
    write("#adm-worker-ping", "84 мс");
    write("#adm-log-box", "Демо · вымышленные данные\nОтклик: 84 мс\nОнлайн: 38 · Всего: 1 246\nРецептов: " + store.MASTER_RECIPES_DB.length + "\nCloudStorage: отключено");
  };
  const showDb = () => { ui.updateDbStatusBadge(); display(db); };
  const showWorker = () => {
    q("#worker-url-input").value = "https://api.example.org";
    display(worker);
  };
  const reset = async () => {
    if (await confirmSheet("Сбросить локальные данные NutriX на этом устройстве?", "Сбросить", true)) demoToast("Данные не изменены");
  };
  refresh();
  write("#adm-pro-status", "PRO для всех выключен · демо");
  button("refreshAdminStats").onclick = refresh;
  button("openDbModal").onclick = showDb;
  button("openWorkerModal").onclick = showWorker;
  button("inspectCloudStorageAdmin").onclick = () => write("#adm-log-box", "Демо · Telegram CloudStorage отключён");
  button("simulateCheckInPromptAdmin").onclick = () => demoToast("Напоминание о замере · пример");
  button("resetAllAppStateAdmin").onclick = reset;
  for (const [action, label] of [["setAdminGlobalPro", "Общий доступ"], ["setAdminUserPro", "Индивидуальный доступ"]]) {
    for (const btn of owner.querySelectorAll('[onclick^="' + action + '(' + '"]')) {
      const enabled = btn.getAttribute("onclick").includes("(true)");
      btn.onclick = () => {
        if (action === "setAdminUserPro" && !/^[1-9]\d{0,15}$/.test(q("#adm-pro-user").value.trim())) {
          write("#adm-pro-status", "Укажите корректный числовой Telegram ID.");
          return;
        }
        write("#adm-pro-status", label + (enabled ? " включён" : " выключен") + " · демо");
        demoToast("Реальный доступ не изменён");
      };
    }
  }
  q("#db-file-input").onchange = () => demoToast("Файл не импортирован");
  button("tryAutoFetchMasterDb", db).onclick = () => demoToast("База не изменена");
  button("saveWorkerUrl", worker).onclick = () => { worker.classList.add("hidden"); demoToast("Адрес не изменён"); };
  display(owner);
  if (state === "access") {
    button("setAdminGlobalPro").closest("details").open = true;
    q("#adm-pro-user").closest("details").open = true;
    requestAnimationFrame(() => q("#adm-pro-user").closest("details").scrollIntoView({block:"end"}));
  }
  if (state === "diagnostics") q("#adm-log-box").closest("details").open = true;
  if (state === "db") showDb();
  if (state === "worker") showWorker();
  if (state === "reset") { q(".dt-service-local").closest("details").open = true; void reset(); }
}

function reviewCatalog(state) {
  ui.switchTab("nutrition", "recipes");
  if (state === "empty") {
    const input = q("#catalog-search-input");
    input.value = "zz_no_such_food_2026";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }
  const safeFetch = window.fetch;
  let first = true;
  window.fetch = async (input, init) => {
    if (first && String(typeof input === "string" ? input : input.url).includes("nutrix_catalog_6500.json")) {
      first = false;
      window.fetch = safeFetch;
      await new Promise(resolve => setTimeout(resolve, state === "catalog-loading" ? 4500 : 400));
      if (state === "retry") return new Response("", { status: 503 });
    }
    return safeFetch(input, init);
  };
  ui.setCatalogFilter("retail", q('#catalog-filter-chips [onclick*="retail"]'));
}

export async function openDesignReview(state = "toast") {
  if (!appState.demoOnly) return;
  dismissNiko();
  if (["owner", "access", "diagnostics", "db", "worker", "reset"].includes(state)) {
    serviceReview(state);
  } else if (["empty", "retry", "catalog-loading"].includes(state)) {
    reviewCatalog(state);
  } else if (state === "offline" || state === "undo") {
    ui.switchTab("nutrition", "groceries");
    openStoreMode();
    if (state === "offline") q("#store-offline-bar").classList.remove("hidden");
    else q("#store-items-list .store-item-row")?.click();
  } else if (state === "confirm") {
    ui.switchTab("nutrition", "diary");
    void confirmSheet("Заменить блюдо только на выбранную дату? Закрепление для остальных дней сохранится.", "Заменить")
      .then(accepted => { if (accepted) demoToast("Закрепление не изменено"); });
  } else if (state === "field-error") {
    ui.switchTab("profile");
    openSupportModal();
    q("#nx-sup-submit").click();
  } else if (state === "niko") {
    ui.switchTab("nutrition", "groceries");
    showNikoSpotlight({ pose:"shop", badge:"Нико · Покупки", title:"Корзина уже в пачках и штуках",
      text:"Нажми «Я в магазине» — экран не погаснет, строки станут крупными, а купленное уедет в тележку.",
      selectors:[".store-launch-cta"], ctaLabel:"Понятно", interaction:"tap-target", padding:6 });
  } else if (state === "reaction") {
    ui.switchTab("profile");
    showNikoMoment("family_joined", { force:true });
  } else {
    ui.switchTab("home");
    if (state === "loader") {
      showGlobalLoader("Подбираем рацион…");
      setTimeout(hideGlobalLoader, 6000);
    } else ui.showToast("Меню обновлено. Закреплённые блюда и записи дневника сохранены.");
  }
}
