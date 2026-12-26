import { mockTranslationServer, translations } from "../testing/translations";

const languageKey = "setting.language";

// I18n initialises on import, so every test loads a fresh copy.
const load = async () => {
  jest.resetModules();
  const requests = mockTranslationServer();
  const i18n = require("./I18n").default;
  if (!i18n.isInitialized) {
    await new Promise((resolve) => i18n.on("initialized", resolve));
  }
  return { i18n, requests };
};

const setBrowserLanguages = (...languages: string[]) => {
  jest.spyOn(window.navigator, "languages", "get").mockReturnValue(languages);
  jest.spyOn(window.navigator, "language", "get").mockReturnValue(languages[0]);
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.cookie = "i18next=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
  setBrowserLanguages("en-US");
});

afterEach(() => jest.restoreAllMocks());

test.each(["en", "nl"])("loads every %s translation", async (lng) => {
  localStorage.setItem(languageKey, lng);
  const { i18n, requests } = await load();

  expect(i18n.language).toBe(lng);
  expect(requests).toContain(`/static/langs/${lng}.json`);
  for (const [key, value] of Object.entries(translations(lng))) {
    // Skip interpolation to compare with the raw file.
    expect(i18n.t(key, { skipInterpolation: true })).toBe(value);
  }
});

test("detects the browser language, including regional variants", async () => {
  setBrowserLanguages("nl-BE");
  const { i18n } = await load();

  expect(i18n.t("settings_language")).toBe("Taal");
});

test("prefers the stored language over the browser language", async () => {
  setBrowserLanguages("en-US");
  localStorage.setItem(languageKey, "nl");
  const { i18n } = await load();

  expect(i18n.t("settings_language")).toBe("Taal");
});

test("falls back to english, then to the key", async () => {
  localStorage.setItem(languageKey, "nl");
  const { i18n } = await load();

  expect(translations("nl")).not.toHaveProperty("profile_token");
  expect(i18n.t("profile_token")).toBe("Token dump");
  expect(i18n.t("does_not_exist")).toBe("does_not_exist");
});

test("falls back to english for an unsupported browser language", async () => {
  setBrowserLanguages("fr-FR");
  const { i18n } = await load();

  expect(i18n.t("settings_language")).toBe("Language");
});

test("interpolates without escaping", async () => {
  const { i18n } = await load();

  expect(i18n.t("app_error", { error: "a/b <c> & 'd'" })).toBe(
    "Oops... a/b <c> & 'd'"
  );
});

test("resolves keys for the namespace used by App", async () => {
  const { i18n } = await load();
  await i18n.loadNamespaces("aa");

  expect(i18n.getFixedT(null, "aa")("app_loading")).toBe("Loading...");
});

test("switches language and remembers the choice", async () => {
  const { i18n } = await load();
  expect(i18n.t("settings_language")).toBe("Language");

  await i18n.changeLanguage("nl");

  expect(i18n.t("settings_language")).toBe("Taal");
  expect(localStorage.getItem(languageKey)).toBe("nl");
});
