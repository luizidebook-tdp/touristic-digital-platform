import { describe, expect, it, vi } from "vitest";

import {
  installAssistantVoiceSettings,
  LANGUAGE_LABELS,
} from "./assistant-voice-settings.js";

describe("assistant voice settings", () => {
  it.each([false, true])(
    "keeps voice unavailable with languageOnly=%s",
    (languageOnly) => {
      class Control extends EventTarget {
        disabled = true;
        value = "";
        dataset = {};
        classList = { contains: () => true };
        replaceChildren() {}
        appendChild() {}
        setAttribute() {}
        removeAttribute() {}
      }
      const controls = new Map<string, Control>();
      const getElementById = (id: string) => {
        const element = controls.get(id) ?? new Control();
        controls.set(id, element);
        return element;
      };
      const documentElement = { lang: "pt-BR", dir: "ltr" };
      const setItem = vi.fn();
      const document = Object.assign(new EventTarget(), {
        documentElement,
        defaultView: { localStorage: { setItem } },
        getElementById,
        createElement: () => new Control(),
      });
      vi.stubGlobal("HTMLElement", Control);
      try {
        const settings = installAssistantVoiceSettings({
          document: document as unknown as Document,
          voice: null,
          ...(languageOnly ? { languageOnly: true } : {}),
        });
        for (const id of ["Enabled", "Select", "Speed"])
          expect(getElementById("assistantVoice" + id).disabled).toBe(true);
        const language = getElementById("assistantVoiceLanguage");
        expect(language.disabled).toBe(!languageOnly);
        if (languageOnly) {
          language.value = "he";
          language.dispatchEvent(new Event("change"));
          expect(documentElement).toEqual({ lang: "he-IL", dir: "rtl" });
          expect(setItem).toHaveBeenCalledWith(
            "morro-digital-language",
            "he-IL",
          );
        }
        settings.destroy();
        expect(language.disabled).toBe(true);
        language.value = "es";
        language.dispatchEvent(new Event("change"));
        expect(setItem).toHaveBeenCalledTimes(Number(languageOnly));
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it.each(["hidden", "visible", "redirected"])(
    "returns focus after closing language settings with a %s trigger",
    (mode) => {
      class Control extends EventTarget {
        hidden = false;
        dataset = {};
        classList = {
          contains: () => this.hidden,
          add: () => {
            this.hidden = true;
          },
        };
        closest(): Control | null {
          return mode === "visible" ? null : profile;
        }
        contains(node: unknown) {
          return node === close;
        }
        focus() {
          document.activeElement = this;
        }
        replaceChildren() {}
        appendChild() {}
        setAttribute() {}
        removeAttribute() {}
      }
      const controls = new Map<string, Control>();
      const getElementById = (id: string): Control => {
        const element = controls.get(id) ?? new Control();
        controls.set(id, element);
        return element;
      };
      const profile = getElementById("home-profile-button");
      const config = getElementById("configButton");
      const close = getElementById("assistantVoiceSettingsClose");
      const other = new Control();
      const document = Object.assign(new EventTarget(), {
        documentElement: { lang: "he-IL", dir: "rtl" },
        body: new Control(),
        activeElement: close,
        getElementById,
        createElement: () => new Control(),
      });
      document.addEventListener("morro:voice-settings-closed", () => {
        if (mode === "redirected") other.focus();
        else if (mode === "hidden") document.activeElement = document.body;
      });
      vi.stubGlobal("HTMLElement", Control);
      try {
        const settings = installAssistantVoiceSettings({
          document: document as unknown as Document,
          voice: null,
          languageOnly: true,
        });
        close.dispatchEvent(new Event("click"));
        expect(document.activeElement).toBe(
          mode === "redirected" ? other : mode === "hidden" ? profile : config,
        );
        settings.destroy();
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );
  it("preserves the four supported language labels", () => {
    expect(LANGUAGE_LABELS).toEqual({
      pt: "Português",
      en: "English",
      es: "Español",
      he: "עברית",
    });
  });
});
