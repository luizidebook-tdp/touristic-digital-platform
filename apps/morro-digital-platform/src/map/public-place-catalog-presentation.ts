import type {
  ExploreSearchResult,
  resolvePlaceDetailGallery,
} from "./explore-locations-control.js";
import type {
  PublicPlaceCommerceProjection,
  PublicPlaceDetail,
  PublicPlaceMediaImage,
} from "@touristic/business";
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

type Owner = { id: string; clock: Intl.DateTimeFormat };
type Catalog = PublicPlaceCommerceProjection;
type Action = PublicPlaceDetail["actions"]["primaryAction"];

// Resolve the publication once. Recheck the live destination and its flags
// whenever the controller revalidates a shop action or a displayed offer.
export function projectInquiryCatalog(
  detail: PublicPlaceDetail,
  context: {
    category: string;
    inquiryOwner: Owner | undefined;
    stayOwner: Owner | undefined;
    diningHours: ReadonlyMap<number, string>;
    hasShopContext: boolean;
    currentShop: (row: ExploreSearchResult) => boolean;
    marketplace: () => boolean | undefined;
    authorizedContact: Action | undefined;
    currentOfferCatalog: (raw: Catalog) => Catalog | null | undefined;
  },
) {
  const { category, inquiryOwner, stayOwner } = context;
  const canonicalPlaceId = detail.profile.id;
  const hours = detail.profile.openingHours;
  const restaurantOwner = category === "restaurants" ? inquiryOwner : undefined;
  const actionsReady = () =>
    Number.isSafeInteger(detail.revision.number) &&
    detail.partial?.actions === "ready";
  const list = (value: unknown): boolean => Array.isArray(value);
  const nonblank = (value: unknown) =>
    typeof value === "string" && value.trim();
  // Hours are editorial guidance only. Neither the menu nor a WhatsApp
  // action is authority to allocate a table or to advertise slots.
  let localDay = stayOwner?.clock;
  if (restaurantOwner && hours?.timezone) {
    try {
      localDay = new Intl.DateTimeFormat("sv-SE", {
        timeZone: hours.timezone,
      });
    } catch {
      localDay = undefined;
    }
  }
  const dining =
    detail.profile.categoryId === "restaurants" &&
    stayOwner &&
    restaurantOwner === stayOwner &&
    detail.profile.destinationId === stayOwner.id &&
    actionsReady()
      ? {
          owner: stayOwner,
          hours: context.diningHours,
          clock: localDay,
          mediaReady: detail.partial.media === "ready",
        }
      : undefined;
  const sourceMenu = detail.commerce?.menu;
  let menu: PublicPlaceCommerceProjection["menu"] = null;
  if (
    dining &&
    typeof context.marketplace() === "boolean" &&
    detail.partial?.commerce === "ready" &&
    Array.isArray(detail.profile.capabilities) &&
    detail.profile.capabilities.includes("menu") &&
    [detail.actions.primaryAction, ...detail.actions.secondaryActions].some(
      (a) =>
        a?.id === "menu" &&
        a.value === "place-action:menu:" + canonicalPlaceId &&
        a.disabled === false &&
        a.availability === "available",
    ) &&
    sourceMenu &&
    nonblank(sourceMenu.id) &&
    list(sourceMenu.categories)
  ) {
    const categories = sourceMenu.categories.flatMap((category) => {
      if (
        !nonblank(category?.id) ||
        !nonblank(category.name) ||
        !list(category.items)
      )
        return [];
      const items = category.items.filter(
        (item) =>
          item?.available === true &&
          nonblank(item.id) &&
          nonblank(item.name) &&
          typeof item.description === "string" &&
          Number.isSafeInteger(item.price?.minorUnits) &&
          item.price.minorUnits >= 0 &&
          typeof item.price.currency === "string" &&
          /^[A-Z]{3}$/u.test(item.price.currency),
      );
      return items.length ? [{ ...category, items }] : [];
    });
    if (categories.length) menu = { ...sourceMenu, categories };
  }
  const publishedLocation = Object.freeze({
    name: detail.profile.name,
    category: detail.profile.categoryId,
    latitude: detail.profile.location.latitude,
    longitude: detail.profile.location.longitude,
    area: detail.profile.location.area,
    placeId: canonicalPlaceId,
    source: "canonical",
    destinationId: detail.profile.destinationId,
    businessId: detail.actions.businessId,
  });
  // Shop prices require the scoped Commerce projection. A legacy
  // response cannot prove an individual sale window from its DTO.
  // A discovery category alone cannot replace the published profile.
  // Keep registered contact-only records outside the commerce flow.
  const isShop =
    detail.profile.categoryId === "shops" ||
    (category === "shops" && (context.hasShopContext || !!detail.commerce));
  const shopContactContext = () =>
    isShop &&
    category === "shops" &&
    detail.profile.categoryId === "shops" &&
    context.currentShop(publishedLocation) &&
    actionsReady() &&
    !!detail.actions.businessId?.trim();
  const shop = () =>
    shopContactContext() &&
    context.marketplace() === true &&
    detail.partial?.commerce === "ready" &&
    !!detail.commerce;
  const validPrice = (
    price: Catalog["offers"][number]["price"],
    limit = Infinity,
  ) =>
    price &&
    Number.isSafeInteger(price.minorUnits) &&
    price.minorUnits >= 0 &&
    price.minorUnits < limit &&
    /^[A-Z]{3}$/u.test(price.currency)
      ? price
      : null;
  const shopCatalog = () => {
    if (!shop() || !detail.commerce) return null;
    const raw = detail.commerce;
    const products = (raw.products ?? []).filter(
      (p) =>
        nonblank(p.id) &&
        nonblank(p.name) &&
        typeof p.description === "string" &&
        raw.products?.filter((r) => r.id === p.id).length === 1,
    );
    const catalog = context.currentOfferCatalog({ ...raw, products });
    const offers = (catalog?.offers ?? []).flatMap((o) => {
      const product = products.find((p) => p.id === o.productId);
      if (
        !product ||
        o.admission ||
        o.experienceStartsAt != null ||
        o.experienceEndsAt != null
      )
        return [];
      if (
        o.salesEndsAt !== null &&
        !/T.*(?:Z|[+-]\d\d:\d\d)$/u.test(o.salesEndsAt)
      )
        return [];
      const price = validPrice(o.price, 2 ** 52);
      const { name, description } = product;
      return [{ ...o, name, description, price }];
    });
    return { products, offers, menu: null };
  };
  const shopData = isShop ? shopCatalog() : null;
  const isTour = detail.profile.categoryId === "tours";
  const tourOwner =
    isTour &&
    category === "tours" &&
    inquiryOwner &&
    inquiryOwner === stayOwner &&
    detail.profile.destinationId === inquiryOwner.id &&
    actionsReady() &&
    detail.actions.businessId?.trim()
      ? inquiryOwner
      : undefined;
  const catalogAction = (action: typeof detail.actions.primaryAction) => {
    if (!action || (!isTour && !isShop)) return true;
    if (isShop && action.id === "offers" && !shopData?.offers.length)
      return false;
    if (isShop && action.id === "products" && !shopData?.products.length)
      return false;
    if (["tickets", "tourBooking", "menu"].includes(action.id)) return false;
    if (!["whatsapp", "offers", "products"].includes(action.id)) return true;
    if (
      (isShop ? !shopContactContext() : !tourOwner) ||
      !Array.isArray(detail.profile.capabilities) ||
      !detail.profile.capabilities.includes(action.id) ||
      action.disabled !== false ||
      action.availability !== "available"
    )
      return false;
    if (action.id === "whatsapp") return action === context.authorizedContact;
    return (
      context.marketplace() === true &&
      detail.partial?.commerce === "ready" &&
      action.value === "place-action:" + action.id + ":" + canonicalPlaceId
    );
  };
  // A tour inquiry references published options, never admission stock or a cart.
  const tourCatalog = () => {
    if (
      !tourOwner ||
      context.marketplace() !== true ||
      detail.partial?.commerce !== "ready" ||
      !detail.commerce
    )
      return null;
    const catalog = context.currentOfferCatalog(detail.commerce);
    if (!catalog) return null;
    const instant = (value: unknown) => {
      if (
        typeof value !== "string" ||
        !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-]\d\d:[0-5]\d)$/u.test(
          value,
        )
      )
        return NaN;
      const day = value.slice(0, 10);
      const civil = Date.parse(day + "T00:00:00Z");
      return Number.isFinite(civil) &&
        new Date(civil).toISOString().startsWith(day)
        ? Date.parse(value)
        : NaN;
    };
    const offers = catalog.offers
      .filter(
        (o) =>
          !o.admission &&
          o.name?.trim() &&
          (o.salesEndsAt === null || instant(o.salesEndsAt) > Date.now()),
      )
      .map((o) => {
        const start = instant(o.experienceStartsAt);
        const valid =
          start > Date.now() &&
          (o.experienceEndsAt == null || instant(o.experienceEndsAt) > start);
        const price = validPrice(o.price);
        return {
          ...o,
          price,
          experienceStartsAt: valid ? (o.experienceStartsAt ?? null) : null,
          experienceEndsAt: valid ? (o.experienceEndsAt ?? null) : null,
        };
      });
    return { ...catalog, offers };
  };
  return {
    publishedLocation,
    isShop,
    isTour,
    menu,
    catalogAction,
    inquiry: {
      ...(tourOwner ? { tourOwner } : {}),
      ...(isShop ? { shop, shopContactContext } : {}),
      ...(dining ? { dining } : {}),
    },
    commerce: isShop
      ? shopData
      : isTour
        ? tourCatalog()
        : restaurantOwner &&
            detail.profile.categoryId === "restaurants" &&
            detail.commerce
          ? { ...detail.commerce, menu }
          : detail.commerce,
  };
}

export const inquiryCopy = {
  restaurant: {
    pt: {
      menu: "Cardápio",
      allergens: "Alérgenos",
      unknown: "Horário a confirmar",
      ask: "Incluir na consulta",
      selected: "Na consulta",
      dish: "Perguntar sobre",
      action: "Solicitar mesa",
      when: "Quando você vem?",
      arrival: "Data desejada",
      departure: "Hora local",
      guests: "Pessoas",
      guest: "pessoa",
      fewer: "Menos pessoas",
      more: "Mais pessoas",
      past: "Escolha uma data e hora futuras no destino.",
      note: "O restaurante precisa confirmar a mesa e o horário.",
      help: "Consulta ainda não enviada. Copie e cole no WhatsApp. O restaurante precisa confirmar.",
      question: "Olá! Teriam uma mesa disponível para esta visita?",
    },
    en: {
      menu: "Menu",
      allergens: "Allergens",
      unknown: "Confirm opening hours",
      ask: "Include in inquiry",
      selected: "In inquiry",
      dish: "Ask about",
      action: "Request a table",
      when: "When will you visit?",
      arrival: "Visit date",
      departure: "Local time",
      guests: "People",
      guest: "person",
      fewer: "Fewer people",
      more: "More people",
      past: "Choose a future date and time at the destination.",
      note: "The restaurant needs to confirm your table and time.",
      help: "Not sent yet. Copy and paste into WhatsApp. The restaurant must confirm.",
      question: "Hello! Would you have a table available for this visit?",
    },
    es: {
      menu: "Carta",
      allergens: "Alérgenos",
      unknown: "Horario por confirmar",
      ask: "Incluir en consulta",
      selected: "En la consulta",
      dish: "Preguntar por",
      action: "Solicitar mesa",
      when: "¿Cuándo vienes?",
      arrival: "Fecha deseada",
      departure: "Hora local",
      guests: "Personas",
      guest: "persona",
      fewer: "Menos personas",
      more: "Más personas",
      past: "Elige una fecha y hora futuras en el destino.",
      note: "El restaurante debe confirmar la mesa y la hora.",
      help: "Consulta sin enviar. Copia el mensaje en WhatsApp y espera la confirmación del restaurante.",
      question: "¡Hola! ¿Tendrían una mesa disponible para esta visita?",
    },
    he: {
      menu: "תפריט",
      allergens: "אלרגנים",
      unknown: "יש לברר שעות פתיחה",
      ask: "הוספה לבקשה",
      selected: "בבקשה",
      dish: "לשאול על",
      action: "בקשה לשולחן",
      when: "מתי תגיעו?",
      arrival: "תאריך מבוקש",
      departure: "שעה מקומית",
      guests: "סועדים",
      guest: "סועד",
      fewer: "פחות סועדים",
      more: "יותר סועדים",
      past: "בחרו תאריך ושעה עתידיים לפי השעון המקומי.",
      note: "יש להמתין לאישור השולחן והשעה מהמסעדה.",
      help: "טרם נשלח. העתיקו לוואטסאפ והמתינו לאישור מהמסעדה.",
      question: "שלום! האם יש שולחן פנוי לביקור הבא?",
    },
  },
  excursion: {
    pt: {
      action: "Consultar passeio",
      when: "Quando você quer ir?",
      arrival: "Data de interesse",
      optional: "Opção de interesse",
      past: "Escolha hoje ou uma data futura no destino.",
      note: "O operador confirma saída, embarque, condições de maré e vagas.",
      help: "Consulta ainda não enviada. Copie o texto para o WhatsApp e aguarde a confirmação do operador.",
      question:
        "Olá! Poderiam confirmar vagas, horário, embarque, condições de maré, duração e valor do passeio?",
    },
    en: {
      action: "Ask about this tour",
      when: "When would you like to go?",
      arrival: "Preferred date",
      optional: "Preferred option",
      past: "Choose today or a later date at the destination.",
      note: "The operator confirms departure, boarding, tides and spaces.",
      help: "Not sent yet. Copy this into WhatsApp and wait for the operator to confirm.",
      question:
        "Hi! Could you confirm availability, departure time, boarding point, tides, duration and price for this tour?",
    },
    es: {
      action: "Consultar excursión",
      when: "¿Cuándo quieres ir?",
      arrival: "Fecha de interés",
      optional: "Opción de interés",
      past: "Elige hoy o una fecha posterior en el destino.",
      note: "El operador confirma la salida, el embarque, la marea y las plazas.",
      help: "Consulta sin enviar. Copia el texto en WhatsApp y espera la confirmación del operador.",
      question:
        "¡Hola! ¿Podrían confirmar plazas, horario, embarque, marea, duración y precio de la excursión?",
    },
    he: {
      action: "בירור על הסיור",
      when: "מתי תרצו לצאת?",
      arrival: "תאריך מועדף",
      optional: "אפשרות מועדפת",
      past: "יש לבחור את היום או תאריך מאוחר יותר ביעד.",
      note: "המפעיל יאשר את שעת היציאה, נקודת המפגש, תנאי הגאות והשפל ומספר המקומות.",
      help: "הפנייה טרם נשלחה. יש להעתיק את הטקסט לוואטסאפ ולהמתין לאישור המפעיל.",
      question:
        "שלום! אפשר לברר לגבי מקומות פנויים, שעת יציאה, נקודת מפגש, תנאי גאות ושפל, משך הסיור ומחיר?",
    },
  },
} as const;

export function renderDiningMenu(
  overview: HTMLElement,
  menu: NonNullable<Catalog["menu"]>,
  view: {
    locale: AssistantLocale;
    compact: boolean | undefined;
    contact: boolean;
    node: <K extends keyof HTMLElementTagNameMap>(
      parent: HTMLElement,
      tag: K,
      text?: string,
      key?: string,
    ) => HTMLElementTagNameMap[K];
    button: (
      parent: HTMLElement,
      key: string,
      label: string,
      action: () => void,
    ) => HTMLButtonElement;
    note: (parent: HTMLElement, text: string) => HTMLElement;
    resolvePlaceDetailGallery: typeof resolvePlaceDetailGallery;
    placeId: string;
    media: PublicPlaceDetail["media"] | undefined;
    mediaReady: boolean;
    select: (name: string | undefined) => void;
  },
) {
  const { locale, button, node, note } = view;
  const restaurant = inquiryCopy.restaurant[locale];
  Object.assign(overview.style, { marginBlock: "0.375rem", gap: "0.5rem" });
  const head = node(overview, "strong", restaurant.menu);
  head.style.fontSize = "1.125rem";
  const groups = node(overview, "div");
  groups.setAttribute("role", "group");
  groups.setAttribute("aria-label", restaurant.menu);
  const rail = node(overview, "div");
  rail.setAttribute("role", "region");
  rail.tabIndex = 0;
  for (const strip of [groups, rail])
    Object.assign(strip.style, {
      display: "flex",
      gap: "0.625rem",
      overflowX: "auto",
      scrollSnapType: "x proximity",
      overscrollBehaviorInline: "contain",
      padding: "2px",
    });
  const selectGroup = (index: number) => {
    const category = menu.categories[index];
    if (!category) return;
    if (controls[index]?.getAttribute("aria-pressed") === "true") return;
    view.select(undefined);
    controls.forEach((el, i) => {
      el.setAttribute("aria-pressed", String(i === index));
      el.style.background = i === index ? "#ffe8eb" : "white";
      el.style.borderColor = i === index ? "#c7294e" : "#f2dce2";
    });
    rail.replaceChildren();
    rail.scrollLeft = 0;
    rail.setAttribute("aria-label", category.name);
    const choices: { card: HTMLButtonElement; label: HTMLElement }[] = [];
    for (const item of category.items) {
      const ask = view.contact
        ? button(rail, "ask", "", () => {
            if (!ask) return;
            const select = ask.getAttribute("aria-pressed") !== "true";
            view.select(select ? item.name : undefined);
            for (const choice of choices) {
              const active = select && choice.card === ask;
              choice.card.setAttribute("aria-pressed", String(active));
              choice.label.textContent = active
                ? "✓ " + restaurant.selected
                : restaurant.ask;
              choice.card.style.background = active ? "#ffdce2" : "#fff5f4";
            }
          })
        : undefined;
      const card = ask ?? node(rail, "article");
      Object.assign(card.style, {
        display: "flex",
        flexDirection: "column",
        gap: "0.1875rem",
        padding: "0.625rem",
        textAlign: "start",
        alignItems: "stretch",
        justifyContent: "start",
        fontWeight: "400",
        lineHeight: "1.25",
        border: "none",
        borderRadius: "16px",
        background: "#fff5f4",
        flex: "0 0 max(8.25rem, calc((100% - 0.625rem) / 2))",
        scrollSnapAlign: "start",
        overflowWrap: "anywhere",
        boxSizing: "border-box",
      });
      const media = view.media;
      if (
        view.mediaReady &&
        typeof item.mediaId === "string" &&
        item.mediaId.trim() &&
        media?.placeId === view.placeId &&
        Array.isArray(media.gallery)
      ) {
        const gallery: readonly PublicPlaceMediaImage[] = media.gallery;
        const photo = gallery.find((image) => image?.mediaId === item.mediaId);
        if (photo) {
          const src = view.resolvePlaceDetailGallery(
            { ...media, coverImage: null, gallery: [photo] },
            view.placeId,
            item.name,
          )[0]?.src;
          if (src?.startsWith("/images/")) {
            const img = node(card, "img");
            img.src = src;
            img.alt = "";
            img.loading = "lazy";
            Object.assign(img.style, {
              width: "100%",
              aspectRatio: "16/9",
              objectFit: "cover",
              borderRadius: "10px",
            });
          }
        }
      }
      node(card, "strong", item.name, "dish").dir = "auto";
      if (item.description) note(card, item.description).dir = "auto";
      const allergens = Array.isArray(item.allergens)
        ? item.allergens.filter(
            (a: unknown) => typeof a === "string" && a.trim(),
          )
        : [];
      if (allergens.length)
        note(card, restaurant.allergens + " · " + allergens.join(", ")).dir =
          "auto";
      const price = new Intl.NumberFormat(locale === "pt" ? "pt-BR" : locale, {
        style: "currency",
        currency: item.price.currency,
      }).format(item.price.minorUnits / 100);
      const amount = node(card, "strong", price, "price");
      Object.assign(amount.style, {
        marginBlockStart: "auto",
        fontSize: "0.9375rem",
      });
      if (!ask) continue;
      ask.setAttribute("aria-pressed", "false");
      const label = node(card, "span", restaurant.ask);
      Object.assign(label.style, {
        color: "#9c163b",
        fontSize: view.compact ? "0.75rem" : "0.8125rem",
        fontWeight: "650",
      });
      choices.push({ card: ask, label });
    }
  };
  const controls = menu.categories.map((category, i) => {
    const b = button(groups, "group", category.name, () => selectGroup(i));
    Object.assign(b.style, {
      paddingInline: "clamp(0.5rem,calc(10vw - 1.5rem),0.875rem)",
      flex: "none",
      maxWidth: "100%",
      overflowWrap: "anywhere",
      borderRadius: "99px",
      scrollSnapAlign: "start",
    });
    return b;
  });
  selectGroup(0);
}

// The renderer owns only the local inquiry. The controller retains the
// conversation, publication lifetime, and authority to dispatch contact.
export function renderShopCard(
  message: HTMLElement,
  area: HTMLElement,
  item: HTMLElement,
  card: PublicCatalogCard,
  view: {
    document: Document;
    locale: AssistantLocale;
    name: string;
    offer: boolean;
    overview: boolean;
    current: () => boolean | undefined;
    eligible: () => boolean | undefined;
    generation: () => number;
    catalogCleanups: Set<() => void>;
    overviewOfferEnds: WeakMap<Element, number>;
    clearCatalogControls: () => void;
    observeCatalogTrack: (message: HTMLElement) => void;
    catalogDeadline: (card: PublicCatalogCard) => number;
    appendCatalogEstimate: (
      form: HTMLElement,
      card: PublicCatalogCard,
    ) => HTMLInputElement | undefined;
    readLocalEstimate: () => { signal: AbortSignal } | undefined;
    contact: string | undefined;
    canContact: (value: string) => boolean;
    handlePlaceAction: (value: string) => void;
  },
) {
  const { document, locale, offer, overview } = view;
  const [
    open,
    backLabel,
    question,
    topics,
    ask,
    edit,
    copy,
    copied,
    help,
    expired,
    interest,
    units,
  ] = (
    {
      pt: [
        "Ver produto",
        "Voltar",
        "O que você quer consultar?",
        ["Preço e disponibilidade", "Medidas", "Retirada ou entrega"],
        "Consultar vendedor",
        "Editar consulta",
        "Copiar mensagem",
        "Mensagem copiada",
        "Rascunho local. Copie o texto para o WhatsApp. A loja confirma as condições.",
        "Esta opção não está mais disponível. Volte à vitrine.",
        "Olá! Tenho interesse em",
        "Quantidade desejada",
      ],
      en: [
        "View product",
        "Back",
        "What would you like to ask?",
        ["Price and availability", "Measurements", "Pickup or delivery"],
        "Ask the seller",
        "Edit inquiry",
        "Copy message",
        "Message copied",
        "Local draft. Copy into WhatsApp. The shop confirms the terms.",
        "This option has expired. Return to the store.",
        "Hello! I’m interested in",
        "Desired quantity",
      ],
      es: [
        "Ver producto",
        "Volver",
        "¿Qué quieres consultar?",
        ["Precio y disponibilidad", "Medidas", "Recogida o entrega"],
        "Consultar al vendedor",
        "Editar consulta",
        "Copiar mensaje",
        "Mensaje copiado",
        "Borrador local. Copia el texto en WhatsApp. La tienda confirma las condiciones.",
        "Esta opción ya no está disponible. Vuelve a la tienda.",
        "¡Hola! Me interesa",
        "Cantidad deseada",
      ],
      he: [
        "לצפייה במוצר",
        "חזרה",
        "מה תרצו לברר?",
        ["מחיר וזמינות", "מידות", "איסוף או משלוח"],
        "פנייה למוכר",
        "עריכת הפנייה",
        "העתקת הודעה",
        "ההודעה הועתקה",
        "טיוטה בלבד. יש להעתיק לוואטסאפ. החנות תאשר את התנאים.",
        "הצעה זו אינה זמינה עוד. יש לחזור לחנות.",
        "שלום! אשמח לברר לגבי",
        "כמות רצויה",
      ],
    } as const
  )[locale];
  const node = <T extends keyof HTMLElementTagNameMap>(
    parent: HTMLElement,
    tag: T,
    text: string,
    key?: string,
  ) => {
    const e = document.createElement(tag);
    e.textContent = text;
    if (key) e.dataset.shop = key;
    parent.appendChild(e);
    return e;
  };
  const ink = "#402619",
    copper = "#914226";
  const button = (
    parent: HTMLElement,
    key: string,
    label: string,
    primary = false,
  ) => {
    const b = node(parent, "button", label, key);
    b.type = "button";
    Object.assign(b.style, {
      minWidth: "44px",
      minHeight: "44px",
      padding: "0.625rem 0.875rem",
      borderRadius: "14px",
      fontSize: "0.9375rem",
      fontWeight: "600",
      lineHeight: "1.25",
      whiteSpace: "normal",
      color: primary ? "white" : ink,
      background: primary ? ink : "white",
      border: "1px solid " + (primary ? ink : "#dac9b9"),
    });
    return b;
  };
  Object.assign(item.style, {
    position: "relative",
    background: "linear-gradient(135deg,#fffaf2,#f9eee1)",
    color: ink,
    border: "1px solid #eddfce",
    overflowWrap: "anywhere",
  });
  if (overview) {
    Object.assign(item.style, {
      flexBasis: "47%",
      minHeight: "104px",
      alignContent: "start",
    });
    const title = item.querySelector<HTMLElement>(".md-place-catalog-name");
    if (title)
      Object.assign(title.style, {
        fontFamily: "Georgia,serif",
        fontWeight: "600",
        color: ink,
      });
  }
  const trigger = button(item, "open", "");
  trigger.setAttribute(
    "aria-label",
    [open, card.name, card.priceLabel].filter(Boolean).join(" · "),
  );
  Object.assign(trigger.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    background: "transparent",
    border: "0",
    borderRadius: "inherit",
    cursor: "pointer",
    outlineOffset: "-3px",
  });
  const arrow = node(item, "span", locale === "he" ? "←" : "→");
  arrow.setAttribute("aria-hidden", "true");
  Object.assign(arrow.style, {
    color: copper,
    ...(overview
      ? { position: "absolute", insetInlineEnd: "0.875rem", top: "0.875rem" }
      : { order: "2" }),
    fontSize: "1.125rem",
    justifySelf: "end",
    lineHeight: "1",
    pointerEvents: "none",
  });
  trigger.addEventListener("click", () => {
    if (!message.contains(trigger) || !view.eligible()) return;
    const turn = message.dataset.conversationTurnId;
    const generation = view.generation();
    const origin = Array.from(message.childNodes),
      top = area.scrollTop;
    const track = message.querySelector<HTMLElement>(".md-place-catalog-track"),
      left = track?.scrollLeft;
    const panel = document.createElement("section");
    const grid = {
      display: "grid",
      gridTemplateColumns: "minmax(0,1fr)",
      gap: "0.75rem",
      whiteSpace: "normal",
      textAlign: "start",
      color: ink,
      overflowWrap: "anywhere",
      lineHeight: "1.45",
    };
    Object.assign(panel.style, grid);
    const identity = node(panel, "div", "");
    Object.assign(identity.style, {
      ...grid,
      background: "#faf1e5",
      borderRadius: "18px",
      padding: "1rem",
      gap: "0.375rem",
    });
    const store = node(identity, "strong", view.name);
    Object.assign(store.style, {
      color: copper,
      fontSize: "0.8125rem",
      letterSpacing: "0.04em",
    });
    const title = node(identity, "h3", card.name, "title");
    title.tabIndex = -1;
    title.dir = "auto";
    Object.assign(title.style, {
      fontFamily: "Georgia,serif",
      fontWeight: "500",
      fontSize: "1.625rem",
      lineHeight: "1.16",
      margin: "0",
    });
    if (card.description) node(identity, "span", card.description).dir = "auto";
    if (card.priceLabel)
      node(
        identity,
        "strong",
        card.priceLabel +
          " · " +
          {
            pt: "Preço de catálogo",
            en: "Catalog price",
            es: "Precio de catálogo",
            he: "מחיר קטלוגי",
          }[locale],
      );
    const form = node(panel, "div", "");
    Object.assign(form.style, grid);
    const back = document.createElement("button");
    back.type = "button";
    back.textContent = backLabel;
    back.dataset.shop = "return";
    back.className = "md-button md-button--secondary md-place-section-return";
    const same = () =>
      view.current() &&
      generation === view.generation() &&
      message.dataset.conversationTurnId === turn;
    let disposed = false;
    const attached = () =>
      same() && message.contains(back) && message.contains(panel);
    const live = () => !disposed && attached();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const discard = () => {
      disposed = true;
      if (timer !== undefined) clearTimeout(timer);
      view.catalogCleanups.delete(discard);
      if (message.contains(panel)) {
        panel.replaceChildren();
        const status = node(panel, "p", expired);
        status.setAttribute("role", "status");
      }
    };
    back.addEventListener("click", () => {
      if (!attached()) return;
      message.replaceChildren(...origin);
      if (!overview)
        for (const row of Array.from(
          message.querySelectorAll(".md-place-catalog-card"),
        )) {
          if ((view.overviewOfferEnds.get(row) ?? Infinity) <= Date.now())
            row.remove();
        }
      view.clearCatalogControls();
      if (overview) {
        message.dataset.placeDetailVisual = "true";
        view.observeCatalogTrack(message);
      }
      queueMicrotask(() => {
        if (!same() || !origin[0] || !message.contains(origin[0])) return;
        if (message.contains(trigger) && view.eligible())
          trigger.focus({ preventScroll: true });
        else {
          message.tabIndex = -1;
          message.focus({ preventScroll: true });
        }
        if (track && left !== undefined) track.scrollLeft = left;
        area.scrollTo({ top, behavior: "instant" });
      });
    });
    view.clearCatalogControls();
    view.catalogCleanups.add(discard);
    delete message.dataset.placeDetailVisual;
    message.replaceChildren(panel, back);
    const deadline = offer ? view.catalogDeadline(card) : Infinity;
    const check = () => {
      if (!live()) return false;
      if (view.eligible()) return true;
      view.clearCatalogControls();
      back.focus({ preventScroll: true });
      return false;
    };
    const expire = () => {
      if (check() && Number.isFinite(deadline))
        timer = setTimeout(
          expire,
          Math.min(Math.max(1, deadline - Date.now()), 2147483647),
        );
    };
    expire();
    form.dataset.catalogItemId = card.id;
    form.dataset.catalogProductId = card.productId;
    const quantity =
      offer && card.priceLabel
        ? view.appendCatalogEstimate(form, card)
        : undefined;
    const auth = view.contact;
    const seller = () => !!auth && view.canContact(auth);
    if (auth && seller()) {
      node(form, "strong", question);
      const group = node(form, "div", "");
      Object.assign(group.style, {
        display: "flex",
        flexWrap: "wrap",
        gap: "0.375rem",
      });
      group.setAttribute("role", "group");
      group.setAttribute("aria-label", question);
      let topic = 0;
      const chips = topics.map((label, i) => {
        const chip = button(group, "topic", label);
        Object.assign(chip.style, {
          borderRadius: "99px",
          fontWeight: "500",
          fontSize: "0.875rem",
          padding: "0.5rem 0.75rem",
        });
        chip.addEventListener("click", () => {
          if (!check()) return;
          topic = i;
          paint();
        });
        return chip;
      });
      const paint = () =>
        chips.forEach((chip, i) => {
          chip.setAttribute("aria-pressed", String(i === topic));
          chip.style.background = i === topic ? copper : "white";
          chip.style.color = i === topic ? "white" : ink;
        });
      paint();
      const query = button(form, "ask", ask, true);
      const error = node(form, "small", "");
      error.setAttribute("role", "status");
      query.addEventListener("click", () => {
        if (!check() || !seller() || form.hidden) return;
        const count = quantity?.value;
        const estimate = count ? view.readLocalEstimate() : undefined;
        if (count && !estimate) {
          error.textContent = {
            pt: "Informe uma quantidade inteira positiva.",
            en: "Enter a positive whole quantity.",
            es: "Indica un entero positivo.",
            he: "יש להזין מספר שלם חיובי.",
          }[locale];
          quantity?.focus();
          return;
        }
        error.textContent = "";
        const text = [
          interest + " " + card.name + " · " + view.name,
          count ? units + " · " + count : "",
          {
            pt: "Pode informar sobre ",
            en: "Could you tell me about ",
            es: "¿Puede informarme sobre ",
            he: "אפשר לקבל מידע על ",
          }[locale] +
            topics[topic]!.toLocaleLowerCase(locale) +
            "?",
        ]
          .filter(Boolean)
          .join("\n");
        const review = node(panel, "div", "");
        Object.assign(review.style, grid);
        const draft = node(review, "p", text, "draft");
        draft.dir = "auto";
        draft.tabIndex = -1;
        Object.assign(draft.style, {
          whiteSpace: "pre-line",
          userSelect: "text",
          margin: "0",
        });
        node(review, "small", help);
        const valid = () =>
          check() &&
          seller() &&
          panel.contains(review) &&
          (!estimate ||
            (!estimate.signal.aborted &&
              view.readLocalEstimate()?.signal === estimate.signal));
        const copyText = button(review, "copy", copy);
        const copyDraft = async () => {
          if (!valid()) return;
          const clipboard = document.defaultView?.navigator?.clipboard;
          if (!clipboard) return draft.focus();
          try {
            await clipboard.writeText(text);
            if (valid()) copyText.textContent = copied;
          } catch {
            if (valid()) draft.focus();
          }
        };
        copyText.addEventListener("click", () => void copyDraft());
        button(review, "contact", "WhatsApp", true).addEventListener(
          "click",
          () => {
            if (valid()) view.handlePlaceAction(auth);
          },
        );
        button(review, "edit", edit).addEventListener("click", () => {
          if (!check() || !panel.contains(review)) return;
          review.remove();
          form.hidden = false;
          form.style.display = "grid";
          query.focus({ preventScroll: true });
          query.scrollIntoView?.({ block: "nearest" });
        });
        form.hidden = true;
        form.style.display = "none";
        draft.focus({ preventScroll: true });
        area.scrollTo({ top: 0, behavior: "instant" });
      });
    }
    title.focus({ preventScroll: true });
    area.scrollTo({ top: 0, behavior: "instant" });
  });
}
