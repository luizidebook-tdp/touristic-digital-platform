import { createFeatureStyleGate } from "../map/feature-styles.js";
import {
  assistantVoiceLocale,
  normalizeAssistantVoiceLanguage,
  type AssistantVoiceDescriptor,
  type AssistantVoiceLanguage,
  type AssistantVoicePreferences,
} from "@touristic/assistant";

import { persistMorroLanguageOverride } from "../runtime/browser-locale.js";
import { getShellPresentationCopy } from "../runtime/shell-v1-i18n.js";
import type { AssistantBrowserVoice } from "./assistant-voice-adapter.js";

export interface AssistantVoiceSettingsOptions {
  readonly document: Document;
  readonly voice: AssistantBrowserVoice | null;
  readonly languageOnly?: boolean;
  readonly voices?: () => readonly AssistantVoiceDescriptor[];
}

export interface AssistantVoiceSettingsController {
  refresh(): void;
  destroy(): void;
}

const LANGUAGE_LABELS: Readonly<Record<AssistantVoiceLanguage, string>> =
  Object.freeze({
    pt: "Português",
    en: "English",
    es: "Español",
    he: "עברית",
  });

function getElement<T extends HTMLElement>(
  document: Document,
  id: string,
): T | null {
  const element = document.getElementById(id);
  return element instanceof HTMLElement ? (element as T) : null;
}

function syncSelectedVoice(
  select: HTMLSelectElement,
  preferences: AssistantVoicePreferences,
): void {
  const selected = preferences.selectedVoice;
  if (!selected) {
    select.value = "";
    return;
  }
  const hasOption = Array.from(select.options).some(
    (option) => option.value === selected,
  );
  select.value = hasOption ? selected : "";
}

export function installAssistantVoiceSettings(
  options: AssistantVoiceSettingsOptions,
): AssistantVoiceSettingsController {
  const panel = getElement<HTMLElement>(
    options.document,
    "assistantVoiceSettings",
  );
  const configButton = getElement<HTMLButtonElement>(
    options.document,
    "configButton",
  );
  const closeButton = getElement<HTMLButtonElement>(
    options.document,
    "assistantVoiceSettingsClose",
  );
  const enabled = getElement<HTMLInputElement>(
    options.document,
    "assistantVoiceEnabled",
  );
  const voiceSelect = getElement<HTMLSelectElement>(
    options.document,
    "assistantVoiceSelect",
  );
  const speed = getElement<HTMLInputElement>(
    options.document,
    "assistantVoiceSpeed",
  );
  const speedValue = getElement<HTMLOutputElement>(
    options.document,
    "assistantVoiceSpeedValue",
  );
  const language = getElement<HTMLSelectElement>(
    options.document,
    "assistantVoiceLanguage",
  );

  if (
    !panel ||
    !configButton ||
    !closeButton ||
    !enabled ||
    !voiceSelect ||
    !speed ||
    !speedValue ||
    !language
  ) {
    return Object.freeze({ refresh() {}, destroy() {} });
  }

  let destroyed = false;
  const featureStyles = createFeatureStyleGate(options.document);

  const readVoices = (): readonly AssistantVoiceDescriptor[] =>
    options.voices?.() ?? [];

  const renderVoices = (preferences: AssistantVoicePreferences): void => {
    const voices = readVoices();
    const presentation = getShellPresentationCopy(
      options.document.documentElement.lang,
    );
    voiceSelect.replaceChildren();

    const automatic = options.document.createElement("option");
    automatic.value = "";
    automatic.textContent = presentation.voiceAutomatic;
    voiceSelect.appendChild(automatic);

    for (const voice of voices) {
      const option = options.document.createElement("option");
      option.value = voice.name;
      option.textContent = `${voice.name} (${voice.lang})${
        voice.default ? ` • ${presentation.voiceDefaultSuffix}` : ""
      }`;
      voiceSelect.appendChild(option);
    }
    syncSelectedVoice(voiceSelect, preferences);
  };

  const refresh = (): void => {
    if (destroyed) return;
    const preferences = options.voice?.getPreferences() ?? {
      enabled: false,
      volume: 0.8,
      rate: 1,
      pitch: 1,
      selectedVoice: null,
      language: normalizeAssistantVoiceLanguage(
        options.document.documentElement.lang,
      ),
    };
    enabled.checked = preferences.enabled;
    speed.value = String(preferences.rate);
    speedValue.value = `${preferences.rate.toFixed(2)}×`;
    language.value = preferences.language;
    renderVoices(preferences);

    const supported = options.voice !== null;
    enabled.disabled = !supported;
    voiceSelect.disabled = !supported;
    speed.disabled = !supported;
    language.disabled = !supported && options.languageOnly !== true;
    panel.dataset.voiceSupported = supported ? "true" : "false";
  };

  const update = (patch: Partial<AssistantVoicePreferences>): void => {
    if (!options.voice) return;
    options.voice.updatePreferences(patch);
    refresh();
  };

  const openReady = (): void => {
    if (destroyed) return;
    refresh();
    panel.classList.remove("hidden");
    panel.setAttribute("aria-hidden", "false");
    configButton.setAttribute("aria-expanded", "true");
    closeButton.focus();
  };

  const open = (): void => featureStyles.run(openReady);

  const close = (): void => {
    featureStyles.cancel();
    if (panel.classList.contains("hidden")) return;
    panel.classList.add("hidden");
    panel.setAttribute("aria-hidden", "true");
    configButton.setAttribute("aria-expanded", "false");
    options.document.dispatchEvent(new Event("morro:voice-settings-closed"));
    const { activeElement, body } = options.document;
    if (
      !destroyed &&
      (activeElement === body || panel.contains(activeElement))
    ) {
      const target = configButton.closest(
        '[aria-hidden="true"], [hidden], .hidden',
      )
        ? options.document.getElementById("home-profile-button")
        : configButton;
      target?.focus({ preventScroll: true });
    }
  };

  const onConfigClick = (): void => {
    if (panel.classList.contains("hidden")) open();
    else close();
  };
  const onCloseClick = (): void => close();
  const onEnabledChange = (): void => update({ enabled: enabled.checked });
  const onVoiceChange = (): void =>
    update({ selectedVoice: voiceSelect.value || null });
  const onSpeedInput = (): void => {
    const rate = Number(speed.value);
    speedValue.value = `${rate.toFixed(2)}×`;
    update({ rate });
  };
  const onLanguageChange = (): void => {
    const next = normalizeAssistantVoiceLanguage(language.value);
    persistMorroLanguageOverride(options.document, assistantVoiceLocale(next));
    update({ language: next, selectedVoice: null });
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || panel.classList.contains("hidden")) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  };

  configButton.setAttribute("aria-controls", "assistantVoiceSettings");
  configButton.setAttribute("aria-expanded", "false");
  configButton.addEventListener("click", onConfigClick);
  closeButton.addEventListener("click", onCloseClick);
  enabled.addEventListener("change", onEnabledChange);
  voiceSelect.addEventListener("change", onVoiceChange);
  speed.addEventListener("input", onSpeedInput);
  language.addEventListener("change", onLanguageChange);
  options.document.addEventListener("keydown", onKeyDown, true);
  refresh();

  return Object.freeze({
    refresh,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      if (options.languageOnly) {
        close();
        language.disabled = true;
        configButton.removeAttribute("aria-controls");
        configButton.removeAttribute("aria-expanded");
      } else featureStyles.cancel();
      configButton.removeEventListener("click", onConfigClick);
      closeButton.removeEventListener("click", onCloseClick);
      enabled.removeEventListener("change", onEnabledChange);
      voiceSelect.removeEventListener("change", onVoiceChange);
      speed.removeEventListener("input", onSpeedInput);
      language.removeEventListener("change", onLanguageChange);
      options.document.removeEventListener("keydown", onKeyDown, true);
    },
  });
}

export { LANGUAGE_LABELS };
