import fs from "fs";
import path from "path";

const langs = path.resolve(__dirname, "../../public/static/langs");

export const translations = (lng: string): Record<string, string> =>
  JSON.parse(fs.readFileSync(path.join(langs, `${lng}.json`), "utf8"));

// Serves the translation files the way the server does: existing files as is,
// index.html for everything else.
export const mockTranslationServer = () => {
  const requests: string[] = [];
  const fetchMock = async (input: any) => {
    const url = new URL(String(input?.url ?? input), "http://localhost");
    requests.push(url.pathname);
    const file = path.join(langs, path.basename(url.pathname));
    const found =
      url.pathname.startsWith("/static/langs/") && fs.existsSync(file);
    const body = found ? fs.readFileSync(file, "utf8") : "<!doctype html>";
    return {
      ok: true,
      status: 200,
      statusText: "OK",
      headers: { get: () => null },
      text: async () => body,
      json: async () => JSON.parse(body),
    };
  };
  (global as any).fetch = fetchMock;
  (window as any).fetch = fetchMock;
  return requests;
};
