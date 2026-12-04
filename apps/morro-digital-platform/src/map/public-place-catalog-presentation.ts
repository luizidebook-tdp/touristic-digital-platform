import type { PublicPlaceCommerceProjection } from "@touristic/business";
import type { AssistantLocale } from "@touristic/assistant";
import { morroDeSaoPauloDestination } from "../config/destination.js";

const copy = {
  pt: {
    products: "Produtos",
    offers: "Ofertas · preços de catálogo",
    menu: "Cardápio",
    unavailable: "Não há itens publicados disponíveis nesta seção.",
    offersUnavailable: "Não há ofertas publicadas.",
  },
  en: {
    products: "Products",
    offers: "Offers · catalog prices",
    menu: "Menu",
    unavailable: "No published items are available in this section.",
    offersUnavailable: "There are no published offers.",
  },
  es: {
    products: "Productos",
    offers: "Ofertas · precios de catálogo",
    menu: "Menú",
    unavailable: "No hay artículos publicados disponibles en esta sección.",
    offersUnavailable: "No hay ofertas publicadas.",
  },
  he: {
    products: "מוצרים",
    offers: "הצעות · מחירי קטלוג",
    menu: "תפריט",
    unavailable: "אין פריטים שפורסמו הזמינים בחלק זה.",
    offersUnavailable: "אין הצעות שפורסמו.",
  },
} as const;

export type PublicCatalogCard = Readonly<{
  id: string;
  productId: string;
  name: string;
  description: string;
  priceLabel: string;
  scheduleLabel?: string;
}>;

function publishedInstant(value: unknown): number | undefined {
  // Require an explicit offset rather than interpreting a naive timestamp
  // in the visitor's timezone.
  if (typeof value !== "string" || !/T.*(?:Z|[+-]\d{2}:\d{2})$/u.test(value))
    return undefined;
  const instant = Date.parse(value);
  return Number.isFinite(instant) ? instant : undefined;
}

/** Read-only cards from the published projection, with no inferred booking authority. */
export function publicPlaceCatalogCards(
  kind: "products" | "offers",
  commerce: PublicPlaceCommerceProjection | null | undefined,
  locale: AssistantLocale,
): readonly PublicCatalogCard[] {
  if (kind === "products") {
    return (commerce?.products ?? []).map((product) => ({
      id: product.id,
      productId: product.id,
      name: product.name,
      description: product.description,
      priceLabel: "",
    }));
  }
  const localeTag = { pt: "pt-BR", en: "en-US", es: "es-ES", he: "he-IL" }[
    locale
  ];
  const dateTime = new Intl.DateTimeFormat(localeTag, {
    timeZone: morroDeSaoPauloDestination.timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  return (commerce?.offers ?? [])
    .map((offer, index) => ({
      offer,
      index,
      start: publishedInstant(offer.experienceStartsAt),
      end: publishedInstant(offer.experienceEndsAt),
    }))
    .sort((a, b) =>
      a.start === b.start
        ? a.index - b.index
        : a.start === undefined
          ? 1
          : b.start === undefined
            ? -1
            : a.start - b.start,
    )
    .map(({ offer, start, end }) => {
      const scheduleLabel =
        start === undefined
          ? ""
          : end !== undefined && end >= start
            ? dateTime.formatRange(start, end)
            : dateTime.format(start);
      return {
        id: offer.id,
        productId: offer.productId,
        name: offer.name,
        description: offer.description,
        priceLabel: offer.price
          ? new Intl.NumberFormat(localeTag, {
              style: "currency",
              currency: offer.price.currency,
            }).format(offer.price.minorUnits / 100)
          : "",
        ...(scheduleLabel ? { scheduleLabel } : {}),
      };
    });
}

/** Display only the server's published projection; never infer catalog from CMS counts. */
export function publicPlaceCatalogText(
  kind: "products" | "offers" | "menu",
  commerce: PublicPlaceCommerceProjection | null | undefined,
  locale: AssistantLocale,
): string {
  const labels = copy[locale];
  if (kind === "products" || kind === "offers") {
    const cards = publicPlaceCatalogCards(kind, commerce, locale);
    return cards.length
      ? [
          labels[kind],
          ...cards.map((card) =>
            [card.name, card.priceLabel, card.scheduleLabel, card.description]
              .filter(Boolean)
              .join(" — "),
          ),
        ].join("\n")
      : kind === "offers"
        ? labels.offersUnavailable
        : labels.unavailable;
  }
  const menu = commerce?.menu;
  if (!menu) return labels.unavailable;
  const localeTag = { pt: "pt-BR", en: "en-US", es: "es-ES", he: "he-IL" }[
    locale
  ];
  const lines = [menu.name || labels.menu, menu.description];
  if (
    !menu.categories.some((category) =>
      category.items.some((item) => item.available),
    )
  ) {
    lines.push(labels.unavailable);
  }
  for (const category of menu.categories) {
    const available = category.items.filter((item) => item.available);
    if (!available.length) continue;
    lines.push(category.name);
    for (const item of available) {
      const price = new Intl.NumberFormat(localeTag, {
        style: "currency",
        currency: item.price.currency,
      }).format(item.price.minorUnits / 100);
      lines.push(
        [item.name, price, item.description].filter(Boolean).join(" — "),
      );
    }
  }
  return lines.filter(Boolean).join("\n");
}
