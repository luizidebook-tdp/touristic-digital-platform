import type {
  ExploreSearchResult,
  registeredWhatsAppUrl,
  publicPlaceShareUrl,
  resolvePlaceDetailGallery,
} from "./explore-locations-control.js";
import {
  previewAdmissionCart,
  publishedAdmissionSessions,
} from "@touristic/business";
import type {
  AdmissionPreviewOwner,
  PublicOfferSummary,
  PublicPlaceCommerceProjection,
  PublicPlaceDetail,
  PublicPlaceMediaImage,
} from "@touristic/business";
import type { AssistantLocale } from "@touristic/assistant";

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
  clock?: Intl.DateTimeFormat,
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
  const dateTime =
    clock &&
    new Intl.DateTimeFormat(localeTag, {
      timeZone: clock.resolvedOptions().timeZone,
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
        !dateTime || start === undefined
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
  offerCards?: readonly PublicCatalogCard[],
  scheduleTitle?: string,
): string {
  const labels = copy[locale];
  if (kind === "products" || kind === "offers") {
    // Keep the spoken and visible schedules identical, including grouped lots.
    const cards =
      kind === "offers" && offerCards
        ? offerCards.filter((card) =>
            commerce?.offers.some(
              (offer) =>
                offer.id === card.id && offer.productId === card.productId,
            ),
          )
        : publicPlaceCatalogCards(kind, commerce, locale);
    return cards.length
      ? [
          scheduleTitle ?? labels[kind],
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
    locale: AssistantLocale;
    hasContactContext: boolean;
    guideCurrent: () => boolean;
    hasDescription: boolean;
    visible: (value: string) => boolean;
    href: () => string;
    revoke: (location: ExploreSearchResult) => void;
    inScope: (location: ExploreSearchResult) => boolean;
    registeredWhatsAppUrl: typeof registeredWhatsAppUrl;
    resolvePlaceDetailGallery: typeof resolvePlaceDetailGallery;
    publicPlaceShareUrl: typeof publicPlaceShareUrl;
    contactAuthorization: { url: string } | undefined;
    currentContact: (row: ExploreSearchResult) => boolean;
    marketplace: () => boolean | undefined;
    authorizedContact: Action | undefined;
    currentOfferCatalog: (raw: Catalog) => Catalog | null | undefined;
  },
) {
  const { category, inquiryOwner, stayOwner } = context;
  const { guideCurrent, contactAuthorization, locale } = context;
  const contactAction = context.authorizedContact;
  const isAttraction = detail.profile.categoryId === "attractions";
  const canonicalPlaceId = detail.profile.id;
  const hours = detail.profile.openingHours;
  const restaurantOwner = category === "restaurants" ? inquiryOwner : undefined;
  const listedActions = () => [
    detail.actions.primaryAction,
    ...detail.actions.secondaryActions,
  ];
  const actionsReady = () =>
    Number.isSafeInteger(detail.revision.number) &&
    detail.partial?.actions === "ready";
  const hasCapability = (id: string) =>
    Array.isArray(detail.profile.capabilities) &&
    detail.profile.capabilities.includes(id);
  const list = (value: unknown): boolean => Array.isArray(value);
  const nonblank = (value: unknown) =>
    typeof value === "string" && value.trim();
  // Render published local wall times as supplied. Do not infer
  // opening status, fill missing days or consult the device clock.
  const visitLines: string[] = [];
  const diningHours = new Map<number, string>();
  const published = detail.profile.location;
  const zone = typeof hours?.timezone === "string" ? hours.timezone.trim() : "";
  const note = typeof hours?.note === "string" ? hours.note.trim() : "";
  if (typeof published.address === "string" && published.address.trim())
    visitLines.push(published.address.trim());

  if (hours && list(hours.days)) {
    const days =
      "monday tuesday wednesday thursday friday saturday sunday".split(" ");
    const weekday = new Intl.DateTimeFormat(locale, {
      weekday: "long",
      timeZone: "UTC",
    });
    const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
    for (const day of hours.days) {
      const index = days.indexOf(day?.day);
      if (index < 0 || typeof day.closed !== "boolean") continue;
      const closed = {
        pt: "Fechado",
        en: "Closed",
        es: "Cerrado",
        he: "סגור",
      }[locale];
      const periods: string[] = [];
      if (!day.closed && list(day.periods)) {
        for (const period of day.periods) {
          if (
            typeof period?.opensAt === "string" &&
            typeof period.closesAt === "string" &&
            validTime.test(period.opensAt) &&
            validTime.test(period.closesAt)
          )
            periods.push(period.opensAt + "–" + period.closesAt);
        }
      }
      const times = day.closed ? closed : periods.join(", ");
      // 1 January 2024 was Monday. Only the weekday is displayed.
      if (times) {
        const line =
          weekday.format(Date.UTC(2024, 0, index + 1)) + " · " + times;
        visitLines.push(line);
        diningHours.set((index + 1) % 7, line);
      }
    }
  }
  if (note) visitLines.push(note);
  if (isAttraction && diningHours.size && zone) {
    const title = {
      pt: "Fuso horário",
      en: "Time zone",
      es: "Zona horaria",
      he: "אזור זמן",
    }[locale];
    visitLines.push(title + " · " + zone);
  }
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
          hours: diningHours,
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
    (category === "shops" && (context.hasContactContext || !!detail.commerce));
  const shopContactContext = () =>
    isShop &&
    category === "shops" &&
    detail.profile.categoryId === "shops" &&
    context.currentContact(publishedLocation) &&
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
  // A published office is not a departure. Neither tickets nor general
  // catalog offers establish an itinerary or a fare per passenger.
  const isTransport =
    detail.profile.categoryId === "transport" ||
    (category === "transport" &&
      (context.hasContactContext || !!detail.commerce));
  const transport = () =>
    category === "transport" &&
    detail.profile.categoryId === "transport" &&
    context.currentContact(publishedLocation) &&
    actionsReady() &&
    !!detail.actions.businessId?.trim() &&
    hasCapability("whatsapp") &&
    !!contactAuthorization &&
    contactAction?.disabled === false &&
    contactAction.availability === "available" &&
    listedActions().filter((a) => a?.id === "whatsapp").length === 1;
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
  // Public visits are informational. The registry only authorizes
  // actions for this exact revision, point and destination.
  const guideGrant = (action: Action) => {
    if (
      !action ||
      !guideCurrent() ||
      detail.actions.businessId !== publishedLocation.businessId ||
      detail.partial?.actions !== "ready" ||
      action.disabled !== false ||
      action.availability !== "available" ||
      listedActions().filter((a) => a?.id === action.id).length !== 1
    )
      return false;
    if (action.id === "whatsapp")
      return (
        action === contactAction &&
        !!contactAuthorization &&
        hasCapability("whatsapp") &&
        context.inScope(publishedLocation) &&
        context.registeredWhatsAppUrl(
          detail.profile.contact?.whatsapp,
          action.value,
        ) === contactAuthorization.url
      );
    const token = "place-action:" + action.id + ":" + canonicalPlaceId;
    if (action.id === "save")
      return (
        action.value === token + ":add" || action.value === token + ":remove"
      );
    if (action.value !== token) return false;
    if (action.id === "share")
      return !!context.publicPlaceShareUrl(context.href(), publishedLocation);
    if (action.id === "info") return context.hasDescription;
    if (action.id !== "directions" && action.id !== "photos") return false;
    if (!hasCapability(action.id)) return false;
    if (action.id === "photos")
      return (
        detail.partial.media === "ready" &&
        detail.media?.placeId === canonicalPlaceId &&
        context.resolvePlaceDetailGallery(
          detail.media,
          canonicalPlaceId,
          detail.profile.name,
        ).length > 0
      );
    const { latitude, longitude } = publishedLocation;
    return (
      Number.isFinite(latitude) &&
      Math.abs(latitude) <= 90 &&
      Number.isFinite(longitude) &&
      Math.abs(longitude) <= 180 &&
      context.inScope(publishedLocation)
    );
  };
  const guide = isAttraction
    ? {
        current: guideCurrent,
        allows: (value: string) =>
          context.visible(value) &&
          listedActions().some(
            (action) =>
              action &&
              guideGrant(action) &&
              (action.id === "save"
                ? value.startsWith(`place-action:save:${canonicalPlaceId}:`)
                : action.value === value),
          ),
        revoke: () => context.revoke(publishedLocation),
      }
    : undefined;
  const catalogAction = (action: typeof detail.actions.primaryAction) => {
    if (isAttraction) return guideGrant(action);
    if (action && isTransport) {
      if (action.id === "whatsapp")
        return action === contactAction && transport();
      return [
        "info",
        "photos",
        "directions",
        "call",
        "website",
        "share",
        "save",
      ].includes(action.id);
    }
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
  // No public "service" category exists. A visitor may ask about hours
  // for a published product, never infer an appointment from a name.
  const inquiryForItem = () => {
    if (!isShop || !shopData || !contactAuthorization) return;
    const actions = listedActions();
    const products = actions.filter((a) => a?.id === "products");
    if (
      products.length !== 1 ||
      !products[0] ||
      !catalogAction(products[0]) ||
      actions.filter((a) => a?.id === "whatsapp").length !== 1 ||
      !catalogAction(contactAction ?? null)
    )
      return;
    const revision = detail.revision.id;
    const number = detail.revision.number;
    let clock: Intl.DateTimeFormat | undefined;
    if (zone && hours?.timezone) {
      try {
        clock = new Intl.DateTimeFormat("sv-SE", {
          timeZone: hours.timezone,
        });
      } catch {
        /* A period preference does not need a civil date. */
      }
    }
    return {
      clock,
      hours: [...diningHours.values(), ...(note ? [note] : [])],
      valid: () =>
        shop() &&
        detail.revision.id === revision &&
        detail.revision.number === number &&
        detail.actions.placeId === publishedLocation.placeId &&
        detail.actions.businessId === publishedLocation.businessId &&
        detail.actions.destinationId === publishedLocation.destinationId &&
        catalogAction(products[0] ?? null) &&
        catalogAction(contactAction ?? null) &&
        context.registeredWhatsAppUrl(
          detail.profile.contact?.whatsapp,
          contactAction?.value,
        ) === contactAuthorization.url,
    };
  };
  const itemInquiry = inquiryForItem();
  return {
    publishedLocation,
    allowAdmission: !(isTransport || isAttraction || isShop || isTour),
    isTransport,
    isShop,
    isTour,
    menu,
    catalogAction,
    inquiry: {
      visitLines,
      ...(guide ? { attraction: guide } : {}),
      ...(isTransport ? { transport } : {}),
      ...(itemInquiry ? { itemInquiry } : {}),
      ...(tourOwner ? { tourOwner } : {}),
      ...(isShop ? { shop, shopContactContext } : {}),
      ...(dining ? { dining } : {}),
    },
    commerce:
      isTransport || isAttraction
        ? null
        : isShop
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
  hotel: {
    pt: {
      guest: "hóspede",
      past: "Escolha hoje ou uma data futura para a entrada.",
      order: "A saída deve ser depois da entrada.",
      expired: "A consulta expirou. Volte à ficha para começar outra.",
      ask: "Que quarto você prefere?",
      options: ["Casal", "Duas camas", "Família"],
      action: "Escolher datas e hóspedes",
      when: "Quando você vem?",
      arrival: "Entrada",
      departure: "Saída",
      guests: "Hóspedes",
      fewer: "Menos hóspedes",
      more: "Mais hóspedes",
      room: "Preferência de quarto",
      optional: "Opcional",
      note: "A pousada confirma as opções de quarto, a disponibilidade e as tarifas.",
      review: "Revisar mensagem",
      edit: "Editar consulta",
      copy: "Copiar mensagem",
      copied: "Mensagem copiada",
      manual: "Selecione e copie o texto.",
      help: "Copie a mensagem e cole no WhatsApp. Somente a pousada pode confirmar a reserva.",
      back: "Voltar",
      nights: ["noite", "noites"],
      question:
        "Olá! Poderiam informar a disponibilidade e as tarifas para esta estadia?",
    },
    en: {
      guest: "guest",
      past: "Choose today or a later check-in date.",
      order: "Check-out must be after check-in.",
      expired: "This inquiry expired. Reopen the place to start again.",
      ask: "Which room would you prefer?",
      options: ["Double", "Twin", "Family"],
      action: "Choose dates and guests",
      when: "When will you visit?",
      arrival: "Check-in",
      departure: "Check-out",
      guests: "Guests",
      fewer: "Fewer guests",
      more: "More guests",
      room: "Room preference",
      optional: "Optional",
      note: "The property confirms room types, availability and rates.",
      review: "Review message",
      edit: "Edit inquiry",
      copy: "Copy message",
      copied: "Message copied",
      manual: "Select and copy the text.",
      help: "Copy and paste the message into WhatsApp. Only the property can confirm your booking.",
      back: "Back",
      nights: ["night", "nights"],
      question: "Hello! Could you share availability and rates for this stay?",
    },
    es: {
      guest: "huésped",
      past: "Elige hoy o una fecha posterior para la entrada.",
      order: "La salida debe ser posterior a la entrada.",
      expired: "La consulta ha caducado. Vuelve a la ficha para empezar otra.",
      ask: "¿Qué habitación prefieres?",
      options: ["Doble", "Dos camas", "Familiar"],
      action: "Elegir fechas y huéspedes",
      when: "¿Cuándo vienes?",
      arrival: "Entrada",
      departure: "Salida",
      guests: "Huéspedes",
      fewer: "Menos huéspedes",
      more: "Más huéspedes",
      room: "Preferencia de habitación",
      optional: "Opcional",
      note: "El alojamiento confirma tipos de habitación, disponibilidad y tarifas.",
      review: "Revisar mensaje",
      edit: "Editar consulta",
      copy: "Copiar mensaje",
      copied: "Mensaje copiado",
      manual: "Selecciona y copia el texto.",
      help: "Copia el mensaje y pégalo en WhatsApp. Solo el alojamiento puede confirmar la reserva.",
      back: "Volver",
      nights: ["noche", "noches"],
      question:
        "¡Hola! ¿Podrían indicarme la disponibilidad y las tarifas para esta estancia?",
    },
    he: {
      guest: "אורח",
      past: "יש לבחור את היום או תאריך מאוחר יותר.",
      order: "תאריך העזיבה חייב להיות אחרי תאריך ההגעה.",
      expired: "הבקשה פגה. חזרו לעמוד מקום האירוח כדי להתחיל מחדש.",
      ask: "איזה חדר מתאים לכם?",
      options: ["זוגי", "שתי מיטות", "משפחתי"],
      action: "בחירת תאריכים ואורחים",
      when: "מתי תגיעו?",
      arrival: "הגעה",
      departure: "עזיבה",
      guests: "אורחים",
      fewer: "פחות אורחים",
      more: "יותר אורחים",
      room: "העדפת חדר",
      optional: "לא חובה",
      note: "מקום האירוח יאשר את סוגי החדרים, הזמינות והמחירים.",
      review: "בדיקת ההודעה",
      edit: "עריכת הבקשה",
      copy: "העתקת ההודעה",
      copied: "ההודעה הועתקה",
      manual: "יש לבחור את הטקסט ולהעתיק אותו.",
      help: "העתיקו את ההודעה והדביקו אותה בוואטסאפ. רק מקום האירוח יכול לאשר הזמנה.",
      back: "חזרה",
      nights: ["לילה", "לילות"],
      question: "שלום! האם תוכלו לפרט את הזמינות והמחירים לשהייה הזאת?",
    },
  },
  travel: {
    pt: {
      action: "Consultar trajeto",
      when: "Como você quer viajar?",
      one: "Só ida",
      round: "Ida e volta",
      swap: "Inverter origem e chegada",
      from: "Origem",
      to: "Chegada",
      placeholder: "Cidade ou terminal",
      arrival: "Ida",
      departure: "Volta",
      guests: "Passageiros",
      guest: "passageiro",
      fewer: "Menos passageiros",
      more: "Mais passageiros",
      service: "Preferência",
      unknown: "A confirmar",
      direct: "Direto",
      mixed: "Semiterrestre",
      invalid: "Informe dois locais diferentes, sem dados de contato.",
      past: "Escolha hoje ou uma data futura.",
      order: "A volta deve ser no dia da ida ou depois.",
      review: "Revisar consulta",
      note: "Horários, embarque e tarifa dependem de confirmação do operador.",
      question:
        "Olá! Podem confirmar o trajeto, a modalidade, os horários, o embarque e a tarifa?",
      help: "Consulta ainda não enviada. Copie a mensagem e cole no WhatsApp da unidade. Aguarde confirmação do operador.",
    },
    en: {
      action: "Ask about a route",
      when: "How would you like to travel?",
      one: "One way",
      round: "Round trip",
      swap: "Swap origin and arrival",
      from: "From",
      to: "To",
      placeholder: "City or terminal",
      arrival: "Outbound",
      departure: "Return",
      guests: "Passengers",
      guest: "passenger",
      fewer: "Fewer passengers",
      more: "More passengers",
      service: "Preference",
      unknown: "To be confirmed",
      direct: "Direct",
      mixed: "Land and sea",
      invalid: "Enter two different places without contact details.",
      past: "Choose today or a future date.",
      order: "Return on or after the outbound date.",
      review: "Review inquiry",
      note: "The operator must confirm times, boarding and fares.",
      question:
        "Hello! Could you confirm the route, service type, times, boarding point and fare?",
      help: "Not sent. Copy the message into the location’s WhatsApp chat. Wait for operator confirmation.",
    },
    es: {
      action: "Consultar trayecto",
      when: "¿Cómo quieres viajar?",
      one: "Solo ida",
      round: "Ida y vuelta",
      swap: "Intercambiar origen y llegada",
      from: "Origen",
      to: "Llegada",
      placeholder: "Ciudad o terminal",
      arrival: "Ida",
      departure: "Vuelta",
      guests: "Pasajeros",
      guest: "pasajero",
      fewer: "Menos pasajeros",
      more: "Más pasajeros",
      service: "Preferencia",
      unknown: "Por confirmar",
      direct: "Directo",
      mixed: "Terrestre y marítimo",
      invalid: "Indica dos lugares distintos sin datos de contacto.",
      past: "Elige hoy o una fecha futura.",
      order: "La vuelta debe ser el día de ida o después.",
      review: "Revisar consulta",
      note: "El operador debe confirmar horarios, embarque y tarifa.",
      question:
        "¡Hola! ¿Pueden confirmar el trayecto, la modalidad, los horarios, el embarque y la tarifa?",
      help: "Consulta sin enviar. Copia el mensaje en el WhatsApp del establecimiento. Espera a que el operador confirme.",
    },
    he: {
      action: "בירור מסלול",
      when: "איך תרצו לנסוע?",
      one: "כיוון אחד",
      round: "הלוך וחזור",
      swap: "החלפת מוצא ויעד",
      from: "מוצא",
      to: "יעד הנסיעה",
      placeholder: "עיר או מסוף",
      arrival: "הלוך",
      departure: "חזור",
      guests: "נוסעים",
      guest: "נוסע",
      fewer: "פחות נוסעים",
      more: "יותר נוסעים",
      service: "העדפה",
      unknown: "טעון אישור",
      direct: "ישיר",
      mixed: "יבשה וים",
      invalid: "יש להזין שני מקומות שונים ללא פרטי קשר.",
      past: "יש לבחור היום או תאריך עתידי.",
      order: "תאריך החזרה אינו יכול להקדים את תאריך היציאה.",
      review: "בדיקת הפנייה",
      note: "יש לברר עם המפעיל את השעות, נקודת העלייה והתעריף.",
      question:
        "שלום! אפשר לאשר את המסלול, סוג השירות, השעות, נקודת העלייה והתעריף?",
      help: "הפנייה טרם נשלחה. יש להעתיק את הטקסט לוואטסאפ של העסק ולהמתין לאישור המפעיל.",
    },
  },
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
    itemInquiry:
      | {
          valid: () => boolean;
          hours: readonly string[];
          clock: Intl.DateTimeFormat | undefined;
        }
      | undefined;
    hasPublishedProduct: () => boolean | undefined;
    discardStaleEstimate: () => void;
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
      const inquiry = view.itemInquiry;
      const hoursAllowed = () =>
        !!inquiry?.valid() && view.hasPublishedProduct();
      const copyHours = {
        pt: {
          open: "Consultar horário",
          unit: "Funcionamento da unidade",
          day: "Data de preferência",
          optional: "Opcional",
          period: "Qual período você prefere?",
          options: ["Indiferente", "Manhã", "Tarde", "Noite"],
          pending:
            "A unidade precisa confirmar o atendimento. Nenhum horário reservado.",
          ask: "Revisar consulta",
          help: "Consulta ainda não enviada. Copie o texto para o WhatsApp da unidade.",
          request: "Olá! Gostaria de consultar",
          confirm:
            "Podem confirmar o horário de atendimento, a disponibilidade e o valor?",
          invalid:
            "Escolha uma data válida a partir de hoje ou deixe em branco.",
        },
        en: {
          open: "Ask about times",
          unit: "Business hours",
          day: "Preferred date",
          optional: "Optional",
          period: "Which part of the day?",
          options: ["Any time", "Morning", "Afternoon", "Evening"],
          pending: "The business needs to confirm. No time has been booked.",
          ask: "Review inquiry",
          help: "Not sent yet. Copy the draft to the business’s WhatsApp.",
          request: "Hello! I’d like to ask about",
          confirm: "Could you confirm business hours, availability and price?",
          invalid: "Choose today or a later date, or leave the field blank.",
        },
        es: {
          open: "Consultar horario",
          unit: "Horario del establecimiento",
          day: "Fecha de preferencia",
          optional: "Opcional",
          period: "¿Qué momento prefieres?",
          options: ["Indiferente", "Mañana", "Tarde", "Noche"],
          pending:
            "El establecimiento debe confirmar la atención. No se ha reservado ninguna hora.",
          ask: "Revisar consulta",
          help: "Consulta sin enviar. Copia el texto en el WhatsApp del establecimiento.",
          request: "¡Hola! Quisiera consultar sobre",
          confirm:
            "¿Podrían confirmar el horario de atención, la disponibilidad y el precio?",
          invalid: "Elige una fecha a partir de hoy o deja el campo vacío.",
        },
        he: {
          open: "בירור שעות",
          unit: "שעות פעילות העסק",
          day: "תאריך מועדף",
          optional: "לא חובה",
          period: "מתי נוח לכם?",
          options: ["לא משנה", "בוקר", "אחר הצהריים", "ערב"],
          pending: "נדרש אישור של העסק. לא נקבע תור.",
          ask: "בדיקת הפנייה",
          help: "הפנייה עדיין לא נשלחה. ניתן להעתיק אותה לוואטסאפ של העסק.",
          request: "שלום! אשמח לברר על",
          confirm: "אפשר לאשר שעות פעילות, זמינות ומחיר?",
          invalid: "בחרו היום או תאריך מאוחר יותר, או השאירו את השדה ריק.",
        },
      }[locale];
      let readInquiry: (() => string | undefined) | undefined;
      const focusStart = (target: HTMLElement) => {
        target.focus({ preventScroll: true });
        area.scrollTo({ top: 0, behavior: "instant" });
        // The shell anchors new content at the end of the message.
        if (readInquiry)
          document.defaultView?.requestAnimationFrame?.(() => {
            if (
              live() &&
              document.activeElement === target &&
              panel.contains(target)
            )
              area.scrollTo({ top: 0, behavior: "instant" });
          });
      };
      if (inquiry && hoursAllowed()) {
        const choose = button(group, "hours", copyHours.open);
        Object.assign(choose.style, {
          borderRadius: "99px",
          color: "#344b26",
          background: "#eff4e6",
          borderColor: "#b9c9a9",
          fontSize: "0.875rem",
          padding: "0.5rem 0.75rem",
        });
        choose.addEventListener("click", () => {
          if (
            !check() ||
            !form.contains(choose) ||
            form.hidden ||
            !seller() ||
            !hoursAllowed()
          )
            return;
          // Selecting the subject discards any estimate, including its signal.
          form.replaceChildren();
          view.discardStaleEstimate();
          error.textContent = "";
          const green = "#465f30";
          const narrow =
            document.defaultView?.matchMedia?.("(max-height:660px)")?.matches;
          if (narrow) back.style.position = "static";
          Object.assign(panel.style, {
            color: "#24361c",
            gap: narrow ? "0.75rem" : "1.25rem",
            fontSize: narrow ? "0.9375rem" : "1rem",
          });
          Object.assign(form.style, {
            color: "inherit",
            gap: narrow ? "0.625rem" : "1.25rem",
          });
          Object.assign(identity.style, {
            background: "#f4f6ed",
            color: "inherit",
            padding: narrow ? "0.75rem" : "1.125rem",
            gap: narrow ? "0.25rem" : "0.55rem",
          });
          Object.assign(store.style, {
            color: green,
            display: "flex",
            alignItems: "center",
            gap: "0.5rem",
          });
          if (!narrow && document.createElementNS) {
            const mark = document.createElementNS(
              "http://www.w3.org/2000/svg",
              "svg",
            );
            mark.setAttribute("viewBox", "0 0 24 24");
            mark.setAttribute("aria-hidden", "true");
            Object.assign(mark.style, {
              width: "36px",
              height: "36px",
              flex: "none",
              borderRadius: "50%",
              padding: "6px",
              background: "#e1ebd0",
            });
            const path = document.createElementNS(mark.namespaceURI, "path");
            path.setAttribute(
              "d",
              "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M12 6v6l4 2",
            );
            path.setAttribute("stroke", "currentColor");
            path.setAttribute("stroke-width", "1.6");
            path.setAttribute("stroke-linecap", "round");
            path.setAttribute("fill", "none");
            mark.appendChild(path);
            store.prepend(mark);
          }
          Object.assign(title.style, {
            fontFamily: "inherit",
            fontWeight: "700",
            letterSpacing: "-0.025em",
          });
          if (inquiry.hours.length) {
            const lines = node(identity, "details", "");
            const summary = node(lines, "summary", copyHours.unit, "unit");
            Object.assign(summary.style, {
              cursor: "pointer",
              lineHeight: "44px",
              minHeight: "44px",
              color: green,
              fontWeight: "600",
            });
            for (const line of inquiry.hours)
              node(lines, "div", line, "hoursLine").dir = "auto";
          }
          const clock = inquiry.clock;
          const dateField = () => {
            const label = node(form, "label", copyHours.day);
            label.style.fontWeight = "650";
            const optional = node(label, "small", copyHours.optional);
            Object.assign(optional.style, {
              marginInlineStart: "0.5rem",
              fontWeight: "400",
              color: "#586950",
            });
            const field = node(label, "input", "", "day");
            field.type = "date";
            field.autocomplete = "off";
            field.value = "";
            Object.assign(field.style, {
              display: "block",
              marginBlockStart: "0.5rem",
              boxSizing: "border-box",
              width: "100%",
              minWidth: "0",
              minHeight: "48px",
              background: "white",
              color: "#25361d",
              border: "1px solid #aab99c",
              fontSize: "1rem",
              paddingInline: "0.75rem",
              borderRadius: "12px",
            });
            return field;
          };
          const day = clock ? dateField() : undefined;
          const parts = node(form, "div", "");
          node(parts, "strong", copyHours.period);
          const periods = node(parts, "div", "");
          Object.assign(periods.style, {
            display: "flex",
            gap: "0.375rem",
            flexWrap: "wrap",
            marginBlockStart: "0.5rem",
          });
          periods.setAttribute("role", "group");
          periods.setAttribute("aria-label", copyHours.period);
          let period = 0;
          const choices = copyHours.options.map((label, i) => {
            const option = button(periods, "period", label);
            Object.assign(option.style, {
              flex: "1 1 auto",
              borderRadius: "99px",
              paddingInline: "0.55rem",
              fontWeight: "500",
              fontSize: "0.875rem",
              borderColor: "#b7c8a6",
            });
            option.addEventListener("click", () => {
              if (!check() || !hoursAllowed() || form.hidden) return;
              period = i;
              sync();
            });
            return option;
          });
          const sync = () => {
            choices.forEach((option, i) => {
              option.setAttribute("aria-pressed", String(i === period));
              option.style.color = i === period ? "#fff" : "#25361d";
              option.style.background = i === period ? green : "white";
            });
            if (!day || !clock) return true;
            day.min = clock.format(Date.now());
            const value = day.value;
            const valid =
              !day.validity?.badInput &&
              (!value ||
                (/^\d{4}-\d\d-\d\d$/u.test(value) &&
                  value >= day.min &&
                  Number.isFinite(Date.parse(value)) &&
                  new Date(value).toISOString().slice(0, 10) === value));
            day.setAttribute("aria-invalid", String(!valid));
            error.textContent = valid ? "" : copyHours.invalid;
            query.disabled = !valid;
            return valid;
          };
          day?.addEventListener("input", sync);
          query.textContent = copyHours.ask;
          Object.assign(query.style, {
            background: green,
            borderColor: green,
            borderRadius: "99px",
            minHeight: "48px",
            fontSize: "1rem",
          });
          form.appendChild(query);
          Object.assign(node(form, "small", copyHours.pending).style, {
            color: "#4a6040",
            fontSize: "0.875rem",
          });
          form.appendChild(error);
          sync();
          readInquiry = () => {
            if (!hoursAllowed() || !sync()) return;
            return [
              copyHours.request + " " + card.name + " · " + view.name,
              day?.value
                ? copyHours.day +
                  " · " +
                  new Intl.DateTimeFormat(locale === "pt" ? "pt-BR" : locale, {
                    timeZone: "UTC",
                    dateStyle: "medium",
                  }).format(Date.parse(day.value))
                : "",
              period ? copyHours.options[period] : "",
              copyHours.confirm,
            ]
              .filter(Boolean)
              .join("\n");
          };
          focusStart(title);
        });
      }
      query.addEventListener("click", () => {
        if (!check() || !seller() || form.hidden) return;
        const count = readInquiry ? undefined : quantity?.value;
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
        const text = readInquiry
          ? readInquiry()
          : [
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
        if (!text) return;
        const review = node(panel, "div", "");
        Object.assign(review.style, grid);
        if (readInquiry)
          Object.assign(review.style, {
            color: "inherit",
            lineHeight: "1.5",
          });
        const draft = node(review, "p", text, "draft");
        draft.dir = "auto";
        draft.tabIndex = -1;
        Object.assign(draft.style, {
          whiteSpace: "pre-line",
          userSelect: "text",
          margin: "0",
        });
        const notice = node(
          review,
          "small",
          readInquiry ? copyHours.help : help,
        );
        if (readInquiry) notice.style.fontSize = "0.875rem";
        const valid = () => {
          if (!check() || !seller() || !panel.contains(review)) return false;
          if (readInquiry && readInquiry() !== text) {
            discard();
            back.focus({ preventScroll: true });
            return false;
          }
          return (
            !estimate ||
            (!estimate.signal.aborted &&
              view.readLocalEstimate()?.signal === estimate.signal)
          );
        };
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
        const contact = button(review, "contact", "WhatsApp", true);
        if (readInquiry)
          Object.assign(contact.style, {
            background: "#465f30",
            borderColor: "#465f30",
            borderRadius: "99px",
          });
        contact.addEventListener("click", () => {
          if (valid()) view.handlePlaceAction(auth);
        });
        const editDraft = button(review, "edit", edit);
        if (readInquiry)
          for (const ctrl of [copyText, editDraft])
            Object.assign(ctrl.style, {
              color: "#344b26",
              borderColor: "#b9c9a9",
              borderRadius: "99px",
            });
        editDraft.addEventListener("click", () => {
          if (!check() || !panel.contains(review)) return;
          review.remove();
          form.hidden = false;
          form.style.display = "grid";
          query.focus({ preventScroll: true });
          query.scrollIntoView?.({ block: "nearest" });
        });
        form.hidden = true;
        form.style.display = "none";
        focusStart(draft);
      });
    }
    title.focus({ preventScroll: true });
    area.scrollTo({ top: 0, behavior: "instant" });
  });
}

// Typed places are preferences only. Never use the map destination
// or the agency's address as an endpoint or a boarding point.

export function renderTravelRoute(
  dates: HTMLElement,
  view: Pick<
    Parameters<typeof renderDiningMenu>[2],
    "node" | "button" | "compact"
  > & {
    travel: (typeof inquiryCopy.travel)[AssistantLocale];
    ink: string;
    tint: string;
    line: string;
    update: () => void;
    read: () => {
      range: HTMLElement;
      arrival: HTMLInputElement;
      departure: HTMLInputElement | undefined;
      duration: HTMLElement;
      guests: number;
    };
  },
) {
  const { travel, compact, node, button, line, ink, tint, update, read } = view;
  const modes = node(dates, "div");
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", travel.when);
  Object.assign(modes.style, {
    display: "grid",
    gridTemplateColumns: "repeat(2,minmax(0,1fr))",
    background: "#eaf3fb",
    padding: "4px",
    borderRadius: "16px",
  });
  const one = button(modes, "one", travel.one, () => setTrip(false));
  const round = button(modes, "round", travel.round, () => setTrip(true));
  const ports = node(dates, "div");
  Object.assign(ports.style, {
    display: "grid",
    gridTemplateColumns: "minmax(0,1fr) 44px",
    alignItems: "center",
    columnGap: "0.625rem",
    border: line,
    borderRadius: "16px",
    padding: "0.25rem 0.75rem",
  });
  const endpoint = (label: string, key: string) => {
    const field = node(ports, "label", label);
    Object.assign(field.style, {
      gridColumn: "1",
      color: "#446179",
      fontSize: "0.8125rem",
      fontWeight: "600",
      paddingBlockStart: "0.35rem",
      borderBlockEnd: key === "from" ? line : "none",
    });
    const input = node(field, "input", "", key);
    input.type = "text";
    input.required = true;
    input.autocomplete = "off";
    input.dir = "auto";
    input.maxLength = 72;
    input.placeholder = travel.placeholder;
    Object.assign(input.style, {
      display: "block",
      background: "transparent",
      border: "none",
      padding: "0",
      width: "100%",
      minWidth: "0",
      fontSize: "1rem",
      fontWeight: "600",
      minHeight: "44px",
      color: ink,
      scrollMarginBlock: "5rem",
    });
    return input;
  };
  const from = endpoint(travel.from, "from"),
    to = endpoint(travel.to, "to");
  const swap = button(ports, "swap", "⇄", () => {
    [from.value, to.value] = [to.value, from.value];
    preference.value = "";
    update();
  });
  swap.setAttribute("aria-label", travel.swap);
  Object.assign(swap.style, {
    gridColumn: "2",
    gridRow: "1/3",
    width: "44px",
    borderRadius: "50%",
    background: tint,
    fontSize: "1.25rem",
  });
  let returning = false;
  const setTrip = (both: boolean) => {
    returning = both;
    for (const control of [one, round]) {
      const active = both === (control === round);
      control.setAttribute("aria-pressed", String(active));
      Object.assign(control.style, {
        background: active ? "#154d7f" : "transparent",
        color: active ? "white" : "#36536a",
        border: "none",
        borderRadius: "12px",
      });
    }
    const { range, departure } = read();
    if (!departure?.parentElement) return;
    departure.disabled = !both;
    departure.required = both;
    departure.parentElement.hidden = !both;
    if (!both) departure.value = "";
    range.style.gridTemplateColumns = both
      ? "repeat(2,minmax(0,1fr))"
      : "minmax(0,1fr)";
    update();
  };
  const service = node(dates, "label", travel.service);
  Object.assign(service.style, {
    fontSize: "0.875rem",
    fontWeight: "600",
    color: "#446179",
  });
  if (compact)
    Object.assign(service.style, {
      display: "grid",
      gridTemplateColumns: "auto minmax(0,1fr)",
      gap: "0.5rem",
      alignItems: "center",
    });
  const preference = node(service, "select", "", "preference");
  Object.assign(preference.style, {
    display: "block",
    marginBlockStart: compact ? "0" : "4px",
    minWidth: "0",
    width: "100%",
    minHeight: "44px",
    fontSize: "1rem",
    color: ink,
    background: "white",
    border: line,
    borderRadius: "12px",
    paddingInline: "0.625rem",
  });
  for (const [value, label] of [
    ["", travel.unknown],
    ["direct", travel.direct],
    ["mixed", travel.mixed],
  ] as const)
    node(preference, "option", label).value = value;
  preference.value = "";
  const clean = (s: string) =>
    (s || "").normalize("NFC").trim().replace(/\s+/gu, " ");
  const normalized = (s: string) =>
    s
      .normalize("NFD")
      .replace(/[\p{M}\s.'’-]/gu, "")
      .toLowerCase();
  const placeName = (s: string) =>
    /^[\p{L}\p{M}\d '’.-]{1,72}$/u.test(s) &&
    /\p{L}/u.test(s) &&
    !/\p{L}\.\p{L}{2}/u.test(s) &&
    s.replace(/\D/gu, "").length <= 4;
  const route = () => [clean(from.value), clean(to.value)] as const;
  const method = () =>
    preference.value === "direct"
      ? travel.direct
      : preference.value === "mixed"
        ? travel.mixed
        : "";
  const describe = () => {
    const [a, b] = route();
    return [
      travel.from + " · " + a,
      travel.to + " · " + b,
      ...(method() ? [travel.service + " · " + method()] : []),
    ];
  };
  const valid = (day: string) =>
    /^\d{4}-\d\d-\d\d$/u.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day;
  const validate = () => {
    const [a, b] = route();
    const { arrival, departure, duration } = read();
    const out = arrival.value || "",
      back = departure?.value || "";
    // Local civil date picker, no departure time or origin time zone implied.
    arrival.min = new Intl.DateTimeFormat("sv-SE").format(Date.now());
    const invalidOrigin = !!a && !placeName(a);
    const invalidArrival =
      !!b && (!placeName(b) || normalized(a) === normalized(b));
    const invalid = invalidOrigin || invalidArrival;
    const past = !!out && (!valid(out) || out < arrival.min);
    const wrongOrder =
      returning && !!back && (!valid(back) || back < (out || arrival.min));
    if (departure) departure.min = out || arrival.min;
    from.setAttribute("aria-invalid", String(invalidOrigin));
    to.setAttribute("aria-invalid", String(invalidArrival));
    arrival.setAttribute("aria-invalid", String(past));
    departure?.setAttribute("aria-invalid", String(wrongOrder));
    duration.textContent = invalid
      ? travel.invalid
      : past
        ? travel.past
        : wrongOrder
          ? travel.order
          : "";
    duration.hidden = !duration.textContent;
    return (
      !!a &&
      !!b &&
      !invalid &&
      !!out &&
      !past &&
      (!returning || (!!back && !wrongOrder)) &&
      (!preference.value || !!method())
    );
  };
  const snapshot = () => {
    const { arrival, departure, guests } = read();
    return JSON.stringify([
      ...describe(),
      arrival.value,
      returning,
      departure?.value,
      guests,
    ]);
  };
  from.addEventListener("input", () => {
    preference.value = "";
    update();
  });
  to.addEventListener("input", () => {
    preference.value = "";
    update();
  });
  preference.addEventListener("change", () => update());
  return { setTrip, describe, validate, snapshot };
}

export type AdmissionState = {
  publication: PublicPlaceDetail;
  owner: AdmissionPreviewOwner;
  quantities: Map<PublicOfferSummary, number>;
  controls: Map<HTMLButtonElement, PublicOfferSummary>;
  dispose?: () => void;
  repaint?: () => void;
  closed?: boolean;
  review?: AbortController;

  read(signal: AbortSignal): Promise<PublicPlaceDetail | null>;
  syncCards?: () => void;
  addRefresh?: (parent: HTMLElement, offer: PublicOfferSummary) => void;
};

// A stock observation may change. A refresh cannot switch the published
// identity, add new lots or carry a previous quantity onto a new price.
function renewedPublication(
  state: AdmissionState,
  target: PublicOfferSummary,
  next: PublicPlaceDetail,
) {
  const { publication, owner } = state;
  const commerce = publication.commerce;
  if (
    !commerce ||
    next.profile.id !== publication.profile.id ||
    next.profile.categoryId !== publication.profile.categoryId ||
    next.actions.businessId !== publication.actions.businessId ||
    next.revision.id !== publication.revision.id ||
    next.revision.number !== publication.revision.number
  )
    return;
  const fresh = publishedAdmissionSessions(next, owner);
  const expired = expiredLots(state, target);
  let changed = false;
  const offers = commerce.offers.map((offer) => {
    if (!expired.includes(offer)) return offer;
    const match = fresh.find(
      (s) =>
        s.price &&
        s.offer.id === offer.id &&
        s.offer.productId === offer.productId &&
        s.subtype === offer.admission?.subtype &&
        s.ticketType === offer.admission.ticketType &&
        s.tierLabel === offer.admission.tierLabel &&
        s.experienceStartsAt === offer.experienceStartsAt &&
        s.experienceEndsAt === offer.experienceEndsAt &&
        s.offer.salesEndsAt === offer.salesEndsAt,
    );
    if (!match?.offer.admission) return offer;
    changed = true;
    return { ...offer, admission: match.offer.admission };
  });
  if (changed) return { ...publication, commerce: { ...commerce, offers } };
}

function expiredLots(state: AdmissionState, target: PublicOfferSummary) {
  return publishedAdmissionSessions(state.publication, state.owner)
    .filter(
      (s) =>
        s.offer.productId === target.productId &&
        s.subtype === target.admission?.subtype &&
        s.offer.admission?.availability === "available" &&
        Date.parse(s.offer.admission.expiresAt) <= Date.now(),
    )
    .map((s) => s.offer);
}

// One local deadline for the open publication. Only a visitor gesture
// performs a GET; timers and visibility changes just withdraw stale values.
export function watchAdmissionAvailability(
  state: AdmissionState,
  document: Document,
  locale: AssistantLocale,
  hooks: {
    message(): HTMLElement | null;
    current(): boolean;
    leave: () => void;
    discardStaleEstimate(): void;
  },
) {
  const [refresh, unavailable, retry, loading] = (
    {
      pt: [
        "Atualizar disponibilidade",
        "Indisponível",
        "Tentar atualizar novamente",
        "Atualizando…",
      ],
      en: [
        "Refresh availability",
        "Unavailable",
        "Try refreshing again",
        "Refreshing…",
      ],
      es: [
        "Actualizar disponibilidad",
        "No disponible",
        "Volver a intentar",
        "Actualizando…",
      ],
      he: ["עדכון זמינות", "לא זמין", "ניסיון נוסף", "מעדכן…"],
    } as const
  )[locale];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: AbortController | undefined;
  const labels = new WeakMap<HTMLButtonElement, string>();
  const viewDates = {
    pt: "Ver datas",
    en: "View dates",
    es: "Ver fechas",
    he: "צפייה בתאריכים",
  }[locale];
  const addRefresh = (parent: HTMLElement, offer: PublicOfferSummary) => {
    if (
      !hooks.current() ||
      !expiredLots(state, offer).length ||
      parent.querySelector(".md-place-catalog-refresh")
    )
      return;
    const compact = parent.closest(".md-place-catalog-overview");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "md-button md-place-catalog-refresh";
    Object.assign(button.style, {
      minHeight: "44px",
      minWidth: "0",
      maxWidth: "100%",
      whiteSpace: "normal",
      overflowWrap: "anywhere",
    });
    button.setAttribute("aria-live", "polite");
    if (compact) {
      button.style.paddingInline = "0.375rem";
      button.setAttribute("aria-label", refresh);
      button.textContent = {
        pt: "Atualizar",
        en: "Refresh",
        es: "Actualizar",
        he: "עדכון",
      }[locale];
    } else button.textContent = refresh;
    const update = async () => {
      const message = hooks.message();
      const turn = message?.dataset.conversationTurnId;
      const active = () =>
        hooks.current() &&
        message?.dataset.conversationTurnId === turn &&
        message?.isConnected &&
        message === hooks.message() &&
        message.contains(button);
      if (!active() || pending || !expiredLots(state, offer).length) return;
      const request = new AbortController();
      pending = request;
      button.setAttribute("aria-disabled", "true");
      button.removeAttribute("aria-label");
      button.textContent = loading;
      let renewed: PublicPlaceDetail | undefined;
      try {
        const next = await state.read(request.signal);
        if (next && active() && !request.signal.aborted)
          renewed = renewedPublication(state, offer, next);
      } catch {
        // Failed or malformed reads never restore availability.
      } finally {
        pending = undefined;
      }
      if (request.signal.aborted) return;
      button.removeAttribute("aria-disabled");
      if (!renewed) {
        button.textContent = compact
          ? {
              pt: "Tentar de novo",
              en: "Retry",
              es: "Reintentar",
              he: "ניסיון נוסף",
            }[locale]
          : retry;
        return;
      }
      const focus = document.activeElement === button;
      state.publication = renewed;
      state.quantities.clear();
      button.remove();
      reconcile();
      if (focus)
        (
          parent.querySelector<HTMLElement>(".md-place-catalog-open") ?? message
        )?.focus({ preventScroll: true });
    };
    button.addEventListener("click", () => {
      void update();
    });
    parent.appendChild(button);
  };
  state.addRefresh = addRefresh;
  state.syncCards = () => {
    const sessions = publishedAdmissionSessions(state.publication, state.owner);
    for (const [button, offer] of state.controls) {
      const parent = button.parentElement;
      if (!parent) continue;
      const available = sessions.some(
        (s) =>
          s.price &&
          s.offer.productId === offer.productId &&
          s.subtype === offer.admission?.subtype,
      );
      const label = parent.querySelector<HTMLElement>(
        ".md-place-catalog-schedule",
      );
      if (label && !labels.has(button))
        labels.set(
          button,
          label.textContent === unavailable
            ? viewDates
            : (label.textContent ?? ""),
        );
      button.hidden = button.disabled = !available;
      if (available) {
        parent.querySelector(".md-place-catalog-refresh")?.remove();
        if (label) label.textContent = labels.get(button) ?? "";
        const title = button.getAttribute("aria-label");
        if (title?.endsWith(" · " + unavailable))
          button.setAttribute(
            "aria-label",
            title.slice(0, -unavailable.length) + viewDates,
          );
      } else {
        if (document.activeElement === button)
          hooks.message()?.focus({ preventScroll: true });
        if (label) label.textContent = unavailable;
        addRefresh(parent, offer);
      }
    }
  };
  const reconcile = () => {
    clearTimeout(timer);
    if (!hooks.current()) {
      state.dispose?.();
      return hooks.leave();
    }
    state.syncCards?.();
    if (
      state.quantities.size &&
      !previewAdmissionCart(state.publication, state.owner, state.quantities)
    )
      state.quantities.clear();
    hooks.discardStaleEstimate();
    state.repaint?.();
    let deadline = Infinity;
    for (const session of publishedAdmissionSessions(
      state.publication,
      state.owner,
    )) {
      if (session.expiresAt)
        deadline = Math.min(deadline, Date.parse(session.expiresAt));
    }
    if (Number.isFinite(deadline))
      timer = setTimeout(reconcile, Math.max(1, deadline - Date.now()));
  };
  state.dispose = () => {
    clearTimeout(timer);
    pending?.abort();
    for (const button of state.controls.keys())
      button.parentElement
        ?.querySelector(".md-place-catalog-refresh")
        ?.remove();
    document.removeEventListener?.("visibilitychange", reconcile);
    document.defaultView?.removeEventListener?.("pagehide", hooks.leave);
  };
  document.addEventListener("visibilitychange", reconcile);
  document.defaultView?.addEventListener?.("pagehide", hooks.leave);
  reconcile();
}
