export function registeredWhatsAppUrl(
  contact: unknown,
  value: unknown,
): string | null {
  if (typeof contact !== "string" || typeof value !== "string") return null;
  const normalize = (raw: string): string | null => {
    const trimmed = raw.trim();
    if (!/^\+[1-9][0-9 ().-]*$/u.test(trimmed)) return null;
    const digits = trimmed.replace(/[+ ().-]/gu, "");
    return /^[1-9][0-9]{7,14}$/u.test(digits) ? digits : null;
  };
  const number = normalize(contact);
  if (!number || !value.startsWith("whatsapp:")) return null;
  if (normalize(value.slice("whatsapp:".length)) !== number) return null;
  return "https://wa.me/" + number;
}
export function contactAttendantLabel(
  locale: "pt" | "en" | "es" | "he",
): string {
  return {
    pt: "Falar com atendente",
    en: "Contact staff",
    es: "Hablar con un representante",
    he: "לדבר עם נציג",
  }[locale];
}
export function projectMapContactAction<
  T extends { id: string; label: string; value: string; disabled: boolean },
>(action: T, contact: unknown, locale: "pt" | "en" | "es" | "he"): T | null {
  if (action.id !== "whatsapp") return action;
  if (!registeredWhatsAppUrl(contact, action.value)) return null;
  return { ...action, label: contactAttendantLabel(locale) };
}
