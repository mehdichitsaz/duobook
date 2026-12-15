// The browser page's messages in this page's language. tools/languages.py puts them in the page
// (<script id="words">); the English page has none, so the English in the code shows.
const words = JSON.parse(document.getElementById("words")?.textContent || "{}");

/** `t("The connection to {mac} ended.", { mac })` */
export const t = (english, values = {}) => (words[english] || english).replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
