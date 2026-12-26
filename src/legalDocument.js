import { fetchWithTimeout } from "./network.js";

// The exact legal document stays available in an offline-cached lazy chunk.
export async function showLegalDocument(hash) {
    const html = typeof __NUTRIX_LEGAL_HTML__ !== "undefined" ? __NUTRIX_LEGAL_HTML__ :
        await fetchWithTimeout("./legal.html").then(response => {
            if (!response.ok) throw new Error("Document unavailable");
            return response.text();
        });
    const dialog = document.createElement("dialog");
    dialog.id = "nx-legal-dialog";
    dialog.setAttribute("aria-label", "Условия NutriX");
    dialog.style.cssText = "width:min(96vw,780px);height:90vh;height:90dvh;padding:0;border:0;border-radius:16px;overflow:hidden";
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Закрыть документы";
    close.style.cssText = "display:block;width:100%;height:48px;background:#234a37;color:white;font:16px system-ui";
    close.onclick = () => dialog.close();
    dialog.onclose = () => dialog.remove();
    const frame = document.createElement("iframe");
    frame.title = "Документы NutriX";
    frame.style.cssText = "display:block;width:100%;height:calc(100% - 48px);border:0";
    frame.onload = () => frame.contentDocument?.getElementById(hash.slice(1))?.scrollIntoView();
    frame.srcdoc = html;
    dialog.append(close, frame);
    document.body.append(dialog);
    dialog.showModal();
}
