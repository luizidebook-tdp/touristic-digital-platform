import type { DiscoveryOption } from "./explore-locations-control.js";
import * as canonicalIdentity from "./explore-canonical-identity.js";
import { createPublicPlaceMapClient } from "./public-place-map-client-v2.js";
import {
  previewAdmissionCart,
  publishedAdmissionSessions,
  type PublicPlaceMediaProjection,
} from "@touristic/business";
import { activeMorroDestination } from "../assistant/assistant-domain-adapter.js";
import { photosCopy } from "../assistant/assistant-domain-copy.js";
import {
  projectInquiryCatalog,
  renderShopCard,
  watchAdmissionAvailability,
  renderDiningMenu,
  inquiryCopy,
  renderTravelRoute,
  publicPlaceCatalogText,
  publicPlaceCatalogCards,
} from "./public-place-catalog-presentation.js";
import { readFileSync } from "node:fs";
import { compileFunction } from "node:vm";
import ts from "typescript";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import {
  readSavedPlaces,
  createAssistantContextManager,
  analyzeAssistantIntent,
  normalizeAssistantText,
  createAssistantDialogController,
  getAssistantMainMenu,
  normalizeAssistantVoiceLanguage,
  type AssistantDialogResponse,
} from "@touristic/assistant";
import {
  getAssistantConversationOrchestrator,
  type AssistantConversationOrchestrator,
} from "../assistant/assistant-conversation-orchestrator.js";
import {
  normalizeAssistantContextualLanguage,
  resolveAssistantContextualCategoryLabel,
  resolveAssistantContextualCopy,
  resolveExploreContextualState,
  resolveExploreLocationCount,
} from "../assistant/assistant-contextual-state.js";
import { composeConversationResponse } from "../assistant/assistant-conversation-response-composer.js";
import { composeConversationVoice } from "../assistant/assistant-conversation-voice-composer.js";
import { evaluateConversationPolicy } from "../assistant/assistant-conversation-policy.js";
import { morroV1SearchCatalog, normalizeSearchText } from "@touristic/search";
import {
  executeAssistantV1ResidualCommand,
  resolveAssistantV1ResidualCommand,
} from "../assistant/assistant-v1-residual-command-adapter.js";
import { readAssistantResponseOptions } from "../assistant/assistant-dom-view.js";
import { assistantUiStateStatus } from "../assistant/assistant-ui-state.js";
import {
  resolveAssistantMenuCommand,
  resolveAssistantRuntimeAction,
} from "../assistant/assistant-menu-command-router.js";
import {
  getV1ExploreSubcategoryOptions,
  scopedDiscovery,
  mergeDiscovery,
  selectedDiscovery,
  discoveryOptionsForRail,
  filterNotice,
  restoreListFocus,
  discoveryMatches,
  resolveCategorySelection,
  type V1ExploreOption,
} from "./explore-locations-v1-flow.js";

import {
  registeredWhatsAppUrl,
  projectMapContactAction,
  createExploreCameraReturn,
  createPlaceDetailMedia,
  normalizePlaceDetailImageSource,
  resolvePlaceDetailMedia,
  resolvePlaceDetailGallery,
  isExploreLocationVisible,
  selectedLocationMapPadding,
  appliedMapFilterSummary,
  createExploreLocationDetailsCommand,
  type ExternalTourMapPreparation,
  type ExploreMapLocation,
  type ExploreLocationsCommand,
  type ExploreSearchResult,
  getAssistantCategoryButtonId,
  getExploreLocationsCategories,
  getExploreLocationsForCategory,
  resolveExploreLocationByName,
  publicPlaceShareUrl,
  readPublicPlaceShareId,
} from "./explore-locations-control.js";
import { createDetailViewportRestorer } from "./detail-viewport-restorer.js";
import { createDetailSurfaceLifecycle } from "./detail-surface-lifecycle.js";
import {
  capturePlaceSectionOrigin,
  createPlaceSectionReturn,
} from "./place-section-return.js";
import { groupProjectedMarkers } from "./explore-marker-grouping.js";
import { getV1ExplorePlaceActionOptions } from "./explore-location-actions-v1.js";
import { getV1ExploreLabel, getV1ExploreUiCopy } from "./explore-v1-i18n.js";

const {
  resolveExplorePlaceIdentity,
  mergeExplorePlaceCatalog,
  uniqueExplorePlaceIdentities,
} = canonicalIdentity;

const EXPECTED_CATEGORY_COUNTS = Object.freeze({
  beaches: 8,
  restaurants: 45,
  hotels: 35,
  shops: 12,
  transport: 8,
  attractions: 8,
  tours: 6,
  nightlife: 5,
  emergencies: 4,
});

describe("V1 explore locations control", () => {
  it("exposes the nine frozen location categories in canonical menu order", () => {
    const categories = getExploreLocationsCategories();

    expect(categories.map(({ value }) => value)).toEqual([
      "beaches",
      "tours",
      "attractions",
      "restaurants",
      "hotels",
      "nightlife",
      "shops",
      "transport",
      "emergencies",
    ]);
    expect(categories.map(({ label }) => label)).toEqual([
      "Praias",
      "Passeios",
      "Atrações",
      "Restaurantes",
      "Pousadas",
      "Vida Noturna",
      "Lojas",
      "Transporte",
      "Emergências",
    ]);
  });

  it("preserves the exact V1 POI counts without synthesizing locations", () => {
    const categories = getExploreLocationsCategories();

    expect(
      Object.fromEntries(categories.map(({ value, count }) => [value, count])),
    ).toEqual(EXPECTED_CATEGORY_COUNTS);

    const total = categories.reduce((sum, category) => sum + category.count, 0);
    expect(total).toBe(131);
  });

  it("returns only frozen catalog entries for the selected category", () => {
    const beaches = getExploreLocationsForCategory("beaches");

    expect(beaches).toHaveLength(8);
    expect(beaches.map(({ name }) => name)).toContain("Primeira Praia");
    expect(
      beaches.every(
        ({ category, latitude, longitude }) =>
          category === "beaches" &&
          Number.isFinite(latitude) &&
          Number.isFinite(longitude),
      ),
    ).toBe(true);
  });

  it("binds categories to stable ids on the existing assistant buttons", () => {
    expect(getAssistantCategoryButtonId("beaches")).toBe(
      "assistant-category-beaches",
    );
    expect(getAssistantCategoryButtonId("restaurants")).toBe(
      "assistant-category-restaurants",
    );
  });

  it("reuses the localized Search-to-Details command contract", () => {
    expect(createExploreLocationDetailsCommand("Toca do Morcego")).toBe(
      "Fale sobre Toca do Morcego",
    );
  });
});

describe("discovery grouping across the actual catalog", () => {
  it("retains every source record and category at dense and separated camera scales", () => {
    const locations = morroV1SearchCatalog;
    const members = locations.map((location, index) => ({
      ...location,
      key: `catalog:${index}`,
      location,
    }));
    for (const scale of [1, 100_000]) {
      const groups = groupProjectedMarkers(members, ([x, y]) => ({
        x: x * scale,
        y: y * scale,
      }));
      const represented = groups.flatMap(({ members }) =>
        members.map(({ location }) => location),
      );
      expect(represented).toHaveLength(locations.length);
      expect(new Set(represented)).toEqual(new Set(locations));
      expect(new Set(represented.map(({ category }) => category)).size).toBe(9);
      for (const group of groups) expect(group.members).toContain(group.anchor);
    }
  });
});

// Execute the actual producer functions together: the fixture supplies only
// browser/queue boundaries, never an alternative implementation of geometry.
type Actions = Record<"publish" | "regroup" | "clear" | "dispose", () => void>;

function actualDatasetProducer() {
  const sourcePath = new URL("./explore-locations-control.ts", import.meta.url);
  const ast = ts.createSourceFile(
    sourcePath.pathname,
    readFileSync(sourcePath, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const names = new Set([
    "clearDatasetGeometry",
    "publishDatasetGeometry",
    "syncLocationCounts",
    "getDiscoveryMembers",
    "getDiscoverySelection",
    "locationCount",
    "refreshableCategory",
    "discoveryFor",
    "installDataset",
    "updateMapState",
    "loadHybridGlobalMarkers",
    "restoreCategoryRail",
    "renderMapOnlyLocations",
  ]);
  const methods = ["prepareExternalTour", "setGeospatialEngine"];
  const actual = (name: string, kind: ts.SyntaxKind): string => {
    const matches: ts.Node[] = [];
    const visit = (node: ts.Node): void => {
      if (node.kind === kind) {
        const declaration = node as ts.NamedDeclaration;
        if (declaration.name?.getText(ast) === name) matches.push(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);
    if (matches.length !== 1)
      throw Error(`Expected one ${name}; found ${matches.length}`);
    return matches[0]!.getText(ast);
  };
  const declarations = [...names].map(
    (name) => `const ${actual(name, ts.SyntaxKind.VariableDeclaration)};`,
  );
  const body = `
    let discoveryOptions=[],nearbyOrder;
    let destroyed=false, datasetGeometryGeneration=0, datasetGeneration=0, interactionGeneration=0, renderGeneration=0;
    let externalTourOwnsMap=false, visibleLocations=[], activeMarkerMembers, retainedMenuContext=false, datasetCategory="places", datasetCriteria=[], placeReturnCriteria=[];
    let activeStage="menu", activeCategory, activeCategoryButton, activePlace, activePlaceLocation;
    let activePlaceActionValues=[], activeSearchQuery="", placeReturnLocations=[], placeReturnMessage="", placeReturnIsSearch=false;
    let closeMarkerList,refreshMarkerList,returnToMarkerList,restoreCurrentFlow;
    let markerQueue=Promise.resolve();
    const markerRegistry=new Map(), initialRegistry=new Map(), attributes=new Map();
    const geometryElement={setAttribute:(k,v)=>attributes.set(k,v),removeAttribute:k=>attributes.delete(k),get dataset(){return {exploreState:attributes.get("data-explore-state")}}};
    const document={getElementById:()=>geometryElement};
    const placeCamera={invalidate(){}};
    const removeAssistantFlowResults=()=>{}, resetCategoryTriggerState=()=>{},showMainMenu=()=>{},clearExploreRuntimeStatus=()=>{},emitStateChange=()=>{syncLocationCounts();};
    const exploreFlowBottomSheet={hide(){},hideContextualControls(){}},immersiveTourController={destroy(){}};
    let contextualRailEpoch=0;
    const currentCategories=()=>[{value:"beaches"},{value:"restaurants"}];
    const categoryRailTemplate={childNodes:[]},contextualRailBack=null;
    const contextualRail={dataset:{},removeAttribute(){},setAttribute(){}};
    const pressed=new Map();
    const contextualRailScroll={
      replaceChildren(){pressed.clear();},
      querySelector(selector){
        const value=selector.split('"')[1];
        return {querySelector(){},setAttribute(key,state){if(key==="aria-pressed")pressed.set(value,state);}};
      }
    };
    let geospatialEngine={initialized:true,replaceMarkers:async()=>{}};
    let destination, published=[];
    const canonicalPlaceRuntimeAvailable=()=>true, loadPublishedLocations=async()=>{};
    const context=()=>destination, runtimeLocations=()=>published;
    const clearTourPresentation=()=>{},renderAppliedFilters=()=>{};
    const renderLocationsOnMap=async(locations,category,_open,_camera,criteria=category?[{kind:"category",value:category}]:[])=>{installDataset(locations,category,criteria);updateMapState(locations.length,category,"ready");};
    ${actual("categoryBounds", ts.SyntaxKind.FunctionDeclaration)}
    ${declarations.join("\n")}
    const producer={${methods.map((name) => actual(name, ts.SyntaxKind.MethodDeclaration)).join(",")}};
    return {install:(records,category,criteria=[])=>installDataset(records,category,criteria),publish:publishDatasetGeometry,prepare:()=>producer.prepareExternalTour(),mapOnly:renderMapOnlyLocations,
      initial:(id,records)=>{destination=id;published=records;return loadHybridGlobalMarkers();},
      restoreRail:restoreCategoryRail,pressed:value=>pressed.get(value),
      regroup:()=>updateMapState(visibleLocations.length,datasetCategory,"ready"),
      recover:async()=>{producer.setGeospatialEngine({initialized:true,replaceMarkers:async()=>{}});await markerQueue;},
      subset:members=>{activeMarkerMembers=members;syncLocationCounts();},
      clear:clearDatasetGeometry, dispose:()=>{destroyed=true;publishDatasetGeometry();},
      hold:()=>{let release;markerQueue=new Promise(r=>release=r);return release;},
      attribute:name=>attributes.get(name),
      snapshot:()=>({attributes:Object.fromEntries(attributes),generation:datasetGeometryGeneration,external:externalTourOwnsMap,criteria:datasetCriteria})};
  `;
  const javascript = ts.transpileModule(body, {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const execute = compileFunction(javascript, [
    "mergeDiscovery",
    "activeDestinationContext",
  ]) as (
    merge: typeof mergeDiscovery,
    current: () => boolean,
  ) => Actions & {
    install(
      records: readonly object[],
      category: string,
      criteria?: readonly object[],
    ): void;
    initial(id: string | undefined, records: readonly object[]): Promise<void>;
    restoreRail(): void;
    pressed(category: string): string | undefined;
    mapOnly(records: readonly object[], category?: string): Promise<boolean>;
    recover(): Promise<void>;
    prepare(): Promise<ExternalTourMapPreparation | null>;
    attribute(name: string): string | undefined;
    subset(records: readonly object[] | undefined): void;
    hold(): () => void;
    snapshot(): {
      attributes: Record<string, string>;
      generation: number;
      external: boolean;
      criteria: readonly object[];
    };
  };
  return execute(mergeDiscovery, () => true);
}

describe("actual dataset geometry and external ownership lifecycle", () => {
  const BOUNDS = "data-explore-dataset-bounds";
  const GENERATION = "data-explore-dataset-generation";
  const records = Object.freeze([
    { name: "West", latitude: -13, longitude: -39 },
    { name: "East", latitude: -12, longitude: -38 },
  ]);
  it("keeps editorial discovery visible when the governed menu has no business places", async () => {
    const empty = actualDatasetProducer();
    await empty.initial("itacare", []);
    expect(empty.attribute("data-explore-stage")).toBe("menu");
    expect(empty.attribute("data-map-marker-count")).toBe("0");
    expect(empty.attribute("data-explore-category")).toBeUndefined();
    const populated = actualDatasetProducer();
    await populated.initial("itacare", records);
    expect(populated.attribute("data-explore-category")).toBe("places");
    const legacy = actualDatasetProducer();
    await legacy.initial(undefined, []);
    expect(legacy.attribute("data-explore-category")).toBe("places");
  });
  it("reflects the retained category alone when the menu rail returns", async () => {
    const producer = actualDatasetProducer();
    const criteria = [
      { kind: "category", value: "beaches" },
      { kind: "search", value: "restaurants" },
    ];
    producer.install(records, "search", criteria);
    producer.restoreRail();
    expect(producer.pressed("beaches")).toBe("true");
    expect(producer.pressed("restaurants")).toBe("false");
    expect(producer.snapshot().criteria).toEqual(criteria);
    await producer.mapOnly(records);
    expect(producer.pressed("beaches")).toBe("false");
  });
  it("preserves the absent show-all category through regroup and subset return without losing an explicit map filter", async () => {
    const producer = actualDatasetProducer();
    expect(await producer.mapOnly(records, "beaches")).toBe(true);
    expect(producer.attribute("data-explore-category")).toBe("beaches");
    expect(await producer.mapOnly(records)).toBe(true);
    const full = producer.snapshot();
    expect(full.attributes["data-explore-stage"]).toBe("menu");
    expect(full.attributes["data-explore-category"]).toBeUndefined();
    producer.subset(records.slice(0, 1));
    producer.regroup();
    expect(producer.attribute("data-explore-category")).toBeUndefined();
    expect(producer.attribute("data-map-member-count")).toBe("2");
    producer.subset(undefined);
    producer.regroup();
    expect(producer.attribute("data-explore-category")).toBeUndefined();
    expect(producer.snapshot().generation).toBe(full.generation);
    expect(producer.attribute(BOUNDS)).toBe(full.attributes[BOUNDS]);
    expect(await producer.mapOnly(records, "beaches")).toBe(true);
    producer.regroup();
    expect(producer.attribute("data-explore-category")).toBe("beaches");
  });
  it("recovers the installed semantic category and complete geometry after an engine replacement", async () => {
    const producer = actualDatasetProducer();
    for (const category of ["beaches", undefined]) {
      await producer.mapOnly(records, category);
      const before = producer.snapshot();
      await producer.recover();
      const after = producer.snapshot();
      expect(after.attributes["data-explore-category"]).toBe(category);
      expect(after.attributes["data-explore-stage"]).toBe("menu");
      expect(after.attributes["data-explore-state"]).toBe("ready");
      expect(after.attributes["data-map-member-count"]).toBe("2");
      expect(after.attributes[BOUNDS]).toBe(before.attributes[BOUNDS]);
    }
  });
  it("keeps full bounds and generation across subset/regroup publication, and clears on a new dataset", () => {
    const producer = actualDatasetProducer();
    const criteria = [{ kind: "category", value: "beaches" }];
    producer.install(records, "beaches", criteria);
    producer.publish();
    const initial = producer.snapshot();
    expect(initial.attributes[BOUNDS]).toBe("[[-39,-13],[-38,-12]]");
    expect(initial.attributes[GENERATION]).toBe("1");
    producer.subset(records.slice(0, 1));
    producer.publish();
    expect(producer.snapshot().attributes).toMatchObject({
      "data-map-member-count": "2",
      "data-explore-location-count": "1",
      [GENERATION]: "1",
      [BOUNDS]: initial.attributes[BOUNDS],
    });
    producer.subset(undefined);
    producer.publish();
    expect(producer.snapshot().generation).toBe(1);
    expect(producer.snapshot().criteria).toEqual(criteria);
    producer.install(records, "beaches");
    expect(producer.attribute(BOUNDS)).toBeUndefined();
    expect(producer.attribute(GENERATION)).toBeUndefined();
    producer.publish();
    expect(producer.attribute(GENERATION)).toBe("2");
    producer.clear();
    expect(producer.attribute(BOUNDS)).toBeUndefined();
    producer.publish();
    producer.dispose();
    expect(producer.attribute(GENERATION)).toBeUndefined();
  });
  it("invalidates a waiting external handoff on reset and prevents a stale selection or geometry publication", async () => {
    const producer = actualDatasetProducer();
    producer.install(records, "beaches");
    producer.publish();
    expect(producer.snapshot().criteria).toEqual([]);
    const release = producer.hold();
    const waiting = producer.prepare();
    expect(producer.snapshot()).toMatchObject({
      external: true,
      generation: 2,
    });
    expect(producer.attribute("data-map-member-count")).toBe("0");
    expect(producer.attribute(BOUNDS)).toBeUndefined();
    producer.install(records, "hotels");
    release();
    expect(await waiting).toBeNull();
    const boundary = await producer.prepare();
    expect(boundary).not.toBeNull();
    expect(boundary!.publishGeometry(records)).toBe(true);
    expect(producer.attribute(GENERATION)).toBe("4");
    producer.install(records, "beaches");
    expect(boundary!.isCurrent()).toBe(false);
    let selected = false;
    expect(
      await boundary!.runSelection(async () => {
        selected = true;
        return 1;
      }),
    ).toBeNull();
    expect(selected).toBe(false);
    expect(boundary!.publishGeometry(records)).toBe(false);
    expect(producer.attribute(BOUNDS)).toBeUndefined();
  });
});

describe("applied map filter projection", () => {
  it("counts committed executor criteria including fine filters, independently of marker or selection count", () => {
    const criteria = [
      { kind: "category", value: "restaurants" },
      { kind: "filter", value: "vegetariano" },
    ];
    expect(
      appliedMapFilterSummary({
        exploreState: "ready",
        exploreCriteria: JSON.stringify(criteria),
      }),
    ).toEqual({ phase: "ready", criteria, count: 2 });
    expect(
      appliedMapFilterSummary({ exploreState: "ready", exploreCriteria: "[]" })
        .count,
    ).toBe(0);
  });
  it("never calls loading or failed clearing zero confirmed filters", () => {
    expect(
      appliedMapFilterSummary({
        exploreState: "loading",
        exploreCriteria: "[]",
      }).count,
    ).toBe(null);
    expect(
      appliedMapFilterSummary({ exploreState: "error", exploreCriteria: "[]" })
        .count,
    ).toBe(null);
  });
});

describe("external tour criteria publication", () => {
  it("clears prior criteria on takeover and confirms zero only at guarded geometry publication", async () => {
    const producer = actualDatasetProducer();
    const records = [{ name: "One", latitude: -13, longitude: -39 }];
    producer.install(records, "restaurants", [
      { kind: "category", value: "restaurants" },
      { kind: "filter", value: "vegetariano" },
    ]);
    const boundary = await producer.prepare();
    expect(producer.snapshot().criteria).toEqual([]);
    expect(
      producer.snapshot().attributes["data-explore-criteria"],
    ).toBeUndefined();
    expect(producer.snapshot().attributes["data-explore-state"]).toBe(
      "loading",
    );
    expect(boundary?.publishGeometry(records)).toBe(true);
    expect(producer.snapshot().attributes["data-explore-criteria"]).toBe("[]");
    expect(producer.snapshot().attributes["data-explore-state"]).toBe("ready");
    producer.install(records, "beaches", [
      { kind: "category", value: "beaches" },
    ]);
    expect(boundary?.publishGeometry(records)).toBe(false);
    expect(producer.snapshot().criteria).toEqual([
      { kind: "category", value: "beaches" },
    ]);
  });
});

interface PlaceDetailConsumer {
  document: Document;
  openCurrentOffers(): boolean;
  readLocalEstimate(): { text: string; signal: AbortSignal } | undefined;
  setOwner(
    owner: Parameters<typeof canonicalIdentity.exploreScope>[0] & {
      modules: Record<string, boolean>;
    },
  ): void;
  conversation: AssistantConversationOrchestrator;
  presenter(): Record<string, string>;
  media(): { state: string; src?: string } | undefined;
  detailOrder(): string[];
  sheetCategory(): string | undefined;
  detailTags(): string[];
  catalogCards(): { id: string; productId: string; text: string }[];
  overviewCards(): { id: string; productId: string; text: string }[];
  descriptionDetails(): { text: string; expanded?: string; label?: string };
  toggleDescription(): void;
  retryDetail(): void;
  setPresenterData(values: Record<string, string>): void;
  setAssistantHidden(hidden: boolean): void;
  setReadingScroll(value: number): void;
  readingScroll(): number;
  simulateHeadingAnchor(): void;
  returnFromSection(): void;
  select(location: ExploreMapLocation): Promise<void>;
  changeLocale(locale: string): void;
  changeDestination(id: string): void;
  execute(
    command: ExploreLocationsCommand,
    onSuperseded?: () => void,
  ): Promise<boolean>;
  getRuntimeStatus(): { kind: string } | undefined;
  setMapInitialized(value: boolean): void;
  failMarkers(): void;
  readRetry(): () => void;
  recoverEngine(): void;
  mapFailureCount(): number;
  holdMarkers(): () => void;
  holdCatalog(): (rows: ExploreSearchResult[]) => void;
  openCategory(value: string): boolean;
  applyFilter(option: V1ExploreOption): Promise<void>;
  holdPosition(): () => void;
  gpsError(mode: "unavailable" | "denied" | "throw"): void;
  listenerCount(type: string): number;
  click(value: string): void;
  clickRail(value: string, rail?: number): void;
  opened: Array<{ url: string; target: string; features: string }>;
  readState(): {
    placeId?: string | null;
    stage: string;
    locationCount: number;
  };
  getDiscoveryMembers(): readonly (ExploreMapLocation | DiscoveryOption)[];
  getDiscoverySelection(): readonly DiscoveryOption[];
  setDiscoveryOptions(options: readonly DiscoveryOption[]): void;
  flowNotice(): string | undefined;
  flow(): Array<{ value: string; label: string }>;
  setFavorites(value: unknown[]): void;
  refreshSaved(): void;
  setLocations(locations: ExploreMapLocation[], initial?: boolean): void;
  getLocations(): ExploreSearchResult[];
  getRenderedLocations(): ExploreSearchResult[];
  getFramedLocations(): ExploreSearchResult[];
  getFramingCalls(): ExploreSearchResult[][];
  getSelectedMarkerIds(): string[];
  setProjectedPoint(x: number, y: number): void;
  setMapMode(mode: string): void;
  search(locations: ExploreSearchResult[]): void;
  back(): void;
  openMembers(locations: (ExploreMapLocation | DiscoveryOption)[]): () => void;
  clickFlow(value: string): void;
  setCamera(longitude: number, latitude: number, zoom: number): void;
  camera(): {
    center: [number, number];
    zoom: number;
    pitch: number;
    bearing: number;
  };
  rails: Array<Array<{ label: string; value: string }>>;
  messages: Array<{ name: string; description: string; lineBreaks: number }>;
  events: Array<{ type: string; detail: Record<string, unknown> }>;
  snapshot(): {
    place: string | undefined;
    stage: string;
    generation: number;
    mapCalls: number;
    detailRequests: number;
    positionRequests: number;
  };
}

function actualPlaceDetailConsumer(
  locale: "pt" | "en" | "es" | "he",
  getDetail: (placeId: string, options: { locale: string }) => unknown,
  styleReady?: Promise<void>,
  contextualEvents = false,
  canonicalRuntime = false,
  destination?: Parameters<typeof canonicalIdentity.exploreScope>[0] & {
    modules: Record<string, boolean>;
    timezone?: string;
  },
): PlaceDetailConsumer {
  const sourcePath = new URL("./explore-locations-control.ts", import.meta.url);
  const ast = ts.createSourceFile(
    sourcePath.pathname,
    readFileSync(sourcePath, "utf8"),
    ts.ScriptTarget.Latest,
  );
  const names = new Set([
    "CANONICAL_MAP_DESTINATION_ID",
    "UNREGISTERED_COMMERCIAL_ACTION_IDS",
    "emitStateChange",
    "renderExploreRuntimeStatus",
    "setExploreRuntimeStatus",
    "stateSnapshot",
    "refreshableCategory",
    "getDiscoveryMembers",
    "getDiscoverySelection",
    "locationCount",
    "discoveryFor",
    "setDiscoveryOptions",
    "renderPlaceDetailMessage",
    "appendCatalogEstimate",
    "bindOfferDetail",
    "bindShopCard",
    "TICKETING_OFFER_ID",
    "createCatalogCard",
    "returnPremiumDetailActions",
    "layoutPremiumDetailActions",
    "readActivePlaceDetail",
    "currentOfferSelection",
    "stayInquiry",
    "refreshAdmissions",
    "clearAdmissions",
    "admissionCards",
    "watchAdmissions",
    "catalogDeadline",
    "currentOfferCatalog",
    "openCurrentOffers",
    "handlePlaceAction",
    "renderPlaceActionsRail",
    "manualClosed",
    "selectLocation",
    "localeObserver",
    "replaceMarkersSerial",
    "installDataset",
    "updateMapState",
    "renderLocationsOnMap",
    "renderMapOnlyLocations",
    "execute",
    "applyFlowOption",
    "openCategory",
    "openCategoryByValue",
    "returningPlaceId",
    "focusPlaceList",
    "placeRailOffset",
    "refreshSearchPage",
    "pendingSearchReturn",
    "renderPlaces",
    "renderSearchPlaces",
    "isSearchLocation",
    "refreshSearchResults",
    "returnFromPlaceDetail",
    "placeCamera",
    "backToMenu",
    "openMarkerMembers",
  ]);
  const declarations: string[] = [];
  const functions: string[] = [];
  let setEngine = "";
  const visit = (node: ts.Node): void => {
    if (
      ts.isMethodDeclaration(node) &&
      node.name.getText(ast) === "setGeospatialEngine"
    )
      setEngine = node.getText(ast);
    if (ts.isVariableDeclaration(node) && names.has(node.name.getText(ast))) {
      const keyword = [
        "placeRailOffset",
        "refreshSearchPage",
        "pendingSearchReturn",
      ].includes(node.name.getText(ast))
        ? "let"
        : "const";
      declarations.push(
        `${keyword} ${node.getText(ast).replace(/^emitStateChange/u, "publishExploreState")};`,
      );
    }
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      [
        "getCurrentPosition",
        "renderFilters",
        "describeExploreError",
        "projectLegacyMapActions",
        "returnFromInvalidatedCluster",
      ].includes(node.name.text)
    ) {
      functions.push(node.getText(ast));
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  if (declarations.length !== names.size || functions.length !== 5)
    throw new Error(
      "Expected the actual place detail consumers and locale observer",
    );

  // Only capture bindings belonging to the installer, never nested detail contexts.
  const installer = ast.statements
    .filter(ts.isFunctionDeclaration)
    .find((fn) => fn.name?.text === "installExploreLocationsControl");
  if (!installer?.body) throw Error("Explore installer missing");
  const bindings = installer.body.statements
    .filter(ts.isVariableStatement)
    .flatMap((statement) => [...statement.declarationList.declarations]);
  const binding = (name: string) => {
    const matches = bindings.filter((node) => node.name.getText(ast) === name);
    if (matches.length !== 1) throw Error(`Expected one Explore ${name}`);
    return matches[0]!.getText(ast);
  };
  const legacy = ast.statements
    .filter(ts.isFunctionDeclaration)
    .find((fn) => fn.name?.text === "legacyPage");
  let destinationBindings = "";
  if (legacy) {
    if (
      typeof Reflect.get(canonicalIdentity, "inScope") !== "function" ||
      !Reflect.get(canonicalIdentity, "morroScope")
    )
      throw Error("Explore identity exports missing");
    destinationBindings = `
      const {inScope,morroScope,exploreScope}=dependencies.canonicalIdentity;
      if(dependencies.destination) Object.assign(document.documentElement.dataset,{destinationId:dependencies.destination.id,destinationSource:"destination-owner"});
      ${legacy.getText(ast).replace(/^export /u, "")}
      let ${binding("scope")};
      const ${binding("context")};
      const ${binding("activeDestinationContext")};
      let ${binding("ticketModules")};
      let ${binding("admissionOwner")};
      let ${binding("stayOwner")};
      let ${binding("catalogEpoch")};
      const ${binding("catalog")};
      const ${binding("onPlaceDestination")};
      if(dependencies.destination)onPlaceDestination(dependencies.destination);
    `;
  } else if (
    ast.statements
      .filter(ts.isImportDeclaration)
      .some(
        (node) =>
          node.moduleSpecifier.getText(ast) ===
            '"./explore-canonical-identity.js"' &&
          node.importClause?.getText(ast).includes("morroScope as scope"),
      )
  ) {
    destinationBindings = `
      const {inScope,morroScope:scope}=dependencies.canonicalIdentity;
    `;
  }

  const source = ast.getFullText();
  const start = source.indexOf("let contextualRailEpoch = 0;");
  const end = source.indexOf("  const restoreCategoryRail =", start);
  if (start < 0 || end <= start) throw Error("Actual lifecycle wiring missing");
  const lifecycle = source.slice(start, end);
  let contextualConsumer = "";
  if (contextualEvents) {
    const runtime = ts.createSourceFile(
      "browser-assistant-runtime.ts",
      readFileSync(
        new URL("../assistant/browser-assistant-runtime.ts", import.meta.url),
        "utf8",
      ),
      ts.ScriptTarget.Latest,
    );
    const visitRuntime = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        node.name.getText(runtime) === "syncExploreContextualMessage"
      )
        contextualConsumer = `const ${node.getText(runtime)};`;
      ts.forEachChild(node, visitRuntime);
    };
    visitRuntime(runtime);
    if (!contextualConsumer)
      throw new Error("Actual contextual consumer missing");
  }

  // Run the production consumers together. Only browser/network boundaries
  // are fixtures; the ID, generation, copy and dispatch decisions are real.
  const javascript = ts.transpileModule(
    `
      const {publicPlaceShareUrl,previewAdmissionCart,publishedAdmissionSessions,readSavedPlaces,canonicalRuntime,resolveExplorePlaceIdentity,mergeExplorePlaceCatalog,uniqueExplorePlaceIdentities,createDetailViewportRestorer,createDetailSurfaceLifecycle,capturePlaceSectionOrigin,createPlaceSectionReturn,registeredWhatsAppUrl,projectMapContactAction,createExploreCameraReturn,createPlaceDetailMedia,resolvePlaceDetailGallery,photosCopy,isExploreLocationVisible,styleReady,projectInquiryCatalog,renderShopCard,watchAdmissionAvailability,renderDiningMenu,inquiryCopy,renderTravelRoute,publicPlaceCatalogText,publicPlaceCatalogCards,locale,getDetail,normalizeSearchText,normalizeAssistantVoiceLanguage,getExploreLocationsCategories,getExploreLocationsForCategory,getAssistantCategoryButtonId,createExploreLocationDetailsCommand,resolveExploreLocationByName,getV1ExploreSubcategoryOptions,scopedDiscovery,mergeDiscovery,selectedDiscovery,discoveryOptionsForRail,filterNotice,restoreListFocus,discoveryMatches,resolveCategorySelection,morroV1SearchCatalog,getV1ExploreLabel,getV1ExploreUiCopy,getV1ExplorePlaceActionOptions,getAssistantConversationOrchestrator,contextualEvents,normalizeAssistantContextualLanguage,resolveAssistantContextualCategoryLabel,resolveAssistantContextualCopy,resolveExploreContextualState,resolveExploreLocationCount,composeConversationResponse,composeConversationVoice,evaluateConversationPolicy}=dependencies;
      const canonicalPlaceRuntimeAvailable=()=>dependencies.destination?activeDestinationContext():canonicalRuntime;let catalogCommandGeneration=0,publishedLocations=[],catalogReady=Promise.resolve();
      const loadPublishedLocations=()=>catalogReady;
      const ${binding("runtimeLocations")};
      let styleGeneration=0;
      let styleCancel;const placeDetailStyles={cancel(){styleGeneration++;const notify=styleCancel;styleCancel=undefined;notify?.();},run(action,onCancel){this.cancel();const generation=++styleGeneration;if(styleReady){styleCancel=onCancel;void styleReady.then(()=>{if(generation===styleGeneration){styleCancel=undefined;action();}}).catch(()=>{if(generation===styleGeneration)this.cancel();});}else action();}};
      const categoryValues=new Set(morroV1SearchCatalog.map(location=>location.category));
      let discoveryOptions=[],nearbyOrder;
      let activePlace,activePlaceLocation,activePlaceDetail,activeCategory,activeStage="menu",interactionGeneration=0;
      let refreshSavedPlaceActions=()=>{};
      let activePlaceActionValues=[],datasetCriteria=[],mapCalls=0,detailRequests=0;
      const messages=[],events=[],rails=[],opened=[],railCallbacks=[];
      const listeners=new Map();
      let positionRequests=0,holdPosition=false,resolvePosition;
      const elements=new Map();
      let anchorOnVisualInsert=false;
      const catalogText=node=>(node.textContent??"")+(node.children??[]).map(catalogText).join("");
      class HTMLElement {
        constructor(){this.dataset={};this.style={};this.textContent="";this.children=[];this.classList={remove(){},add(){},contains(){return false;}};this.isConnected=true;this.hidden=false;this.scrollTop=0;this.listeners=new Map();}
        getAttribute(name){return this[name]??null;}
        setAttribute(name,value){this[name]=value;if(name.startsWith("data-"))this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]=value;}
        removeAttribute(name){delete this[name];if(name.startsWith("data-"))delete this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())];}
        get childNodes(){return this.children;}
        contains(node){return node===this||this.children.some(child=>child===node||child.contains?.(node));}
        closest(){return null;}
        matches(selector){return selector.startsWith(".") && (this.className??"").split(/\\s+/).includes(selector.slice(1));}
        focus(){document.activeElement=this;}
        get parentElement(){return this.parentNode??null;}
        appendChild(node){this.children.push(node);node.parentNode=this;node.isConnected=true;if(node.id)elements.set(node.id,node);}
        prepend(node){this.children.unshift(node);}
        replaceChildren(...nodes){
          this.children=nodes;
          // Both the overview and its inner description own removable published nodes.
          if(this.id===ASSISTANT_FLOW_MESSAGE_ID||this.className==="md-assistant-place-detail-description")for(const node of nodes)if(node instanceof HTMLElement)node.parentNode=this;
          if(this.id==="runtime-status")this.textContent=nodes.map(node=>node.textContent??"").join("");
          if(this.className==="md-assistant-place-detail-description")this.textContent=nodes.map(node=>node.matches?.(".md-place-catalog-card")?catalogText(node):node.textContent).join("");
          if(this.id===ASSISTANT_FLOW_MESSAGE_ID){
            if(anchorOnVisualInsert && this.dataset.placeDetailVisual==="true") queueMicrotask(()=>{area.scrollTop=23;});
            messages.push({name:nodes[0]?.textContent??"",description:nodes.find(n=>n.className==="md-assistant-place-detail-description")?.textContent??"",lineBreaks:nodes.find(n=>n.className==="md-assistant-place-detail-description")?.children.filter(n=>n.tagName==="br").length??0});
          }
        }
        querySelector(selector){
          if(selector.startsWith(".md-place-catalog-"))return this.querySelectorAll("*").find(node=>node.matches?.(selector))??null;
          if(selector===".md-place-section-return")return this.children.find(node=>node.matches?.(selector))??null;
          return selector===":scope > .md-assistant-contextual-copy"?this.children.find(node=>node.className==="md-assistant-contextual-copy")??null:null;}
        querySelectorAll(selector){
          const nodes=this.children.flatMap(child=>[child,...(child.querySelectorAll?.("*")??[])]);
          if(selector==="*")return nodes;
          if(selector==='[data-context-rail-option="true"]')return nodes.filter(node=>node.dataset?.contextRailOption==="true");
          if(selector===".md-place-detail-title-favorite > button, .md-place-detail-secondary-actions > button")return this.children.filter(node=>["md-place-detail-title-favorite","md-place-detail-secondary-actions"].includes(node.className)).flatMap(node=>node.children.filter(child=>child.tagName==="button"));
          return [];
        }
        addEventListener(type,listener){this.listeners.set(type,listener);}
        remove(){if(elements.get(this.id)===this)elements.delete(this.id);if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(node=>node!==this);this.isConnected=false;}
        replaceWith(node){const parent=this.parentNode;if(parent){parent.children=parent.children.map(child=>child===this?node:child);node.parentNode=parent;node.isConnected=true;}this.isConnected=false;if(node.id)elements.set(node.id,node);}
      }
      class HTMLButtonElement extends HTMLElement {}
      class CustomEvent { constructor(type,init) { this.type=type;this.detail=init.detail; } }
      class MutationObserverCtor { constructor(callback) { this.callback=callback; } }
      const ASSISTANT_FLOW_MESSAGE_ID="assistant-category-results-message";
      const ASSISTANT_FLOW_RESULTS_ID="assistant-category-results";
      const area=new HTMLElement();
      area.scrollTo=({top})=>{area.scrollTop=top;};
      const surface=new HTMLElement();surface.id="assistant-messages";surface.setAttribute("aria-hidden","false");surface.appendChild(area);elements.set(surface.id,surface);
      const dock=new HTMLElement();dock.id="unified-assistant-dock";dock.appendChild(surface);elements.set(dock.id,dock);
      dock.getBoundingClientRect=()=>({left:8,top:600,width:374,height:236,right:382,bottom:836});
      const contextualRail=new HTMLElement();contextualRail.id="assistant-category-rail";dock.appendChild(contextualRail);
      const statusElement=new HTMLElement();statusElement.id="runtime-status";elements.set(statusElement.id,statusElement);
      const map=new HTMLElement();map.dataset.exploreState="ready";elements.set("map",map);
      map.getBoundingClientRect=()=>({left:0,top:0,width:390,height:844,right:390,bottom:844});
      let projectedPoint={x:100,y:100};
      let camera={center:[-38.91,-13.38],zoom:14,pitch:20,bearing:35};
      const nativeMap={project:()=>projectedPoint,getCenter:()=>({lng:camera.center[0],lat:camera.center[1]}),getZoom:()=>camera.zoom,getPitch:()=>camera.pitch,getBearing:()=>camera.bearing,stop(){},jumpTo:value=>{camera={...camera,...value};}},currentMap=()=>nativeMap;
      let storedFavorites=[];
      let mapMarkerElements=[];
      const document={body:{dataset:{mdMode:"explore"}},documentElement:{lang:locale,dataset:{destinationId:"morro-de-sao-paulo"},getAttribute(name){return name==="lang"?this.lang:name.startsWith("data-")?this.dataset[name.slice(5).replace(/-([a-z])/g,(_,c)=>c.toUpperCase())]??null:null;}},activeElement:null,
        defaultView:{open:(url,target,features)=>{opened.push({url,target,features});return null;},localStorage:{getItem:key=>key==="morro_user_profile:morro-de-sao-paulo"?JSON.stringify({destinationId:"morro-de-sao-paulo",profile:{favoritePlaces:storedFavorites}}):null},fetch() { throw Error("Unexpected direct network access"); },navigator:{geolocation:{getCurrentPosition(resolve){positionRequests+=1;if(holdPosition)resolvePosition=resolve;else resolve({coords:{latitude:-13.38,longitude:-38.91}});}}}},
        querySelector:()=>null,querySelectorAll:selector=>selector.includes("morro-explore-marker")?mapMarkerElements:selector==="#assistant-category-rail [data-value]"?contextualRail.children:[],
        getElementById:id=>elements.get(id)??null,
        createElement:(tag)=>Object.assign(new HTMLElement(),{tagName:tag}),
        createTextNode:text=>({textContent:text}),
        addEventListener:(type,listener)=>{const current=listeners.get(type)??new Set();current.add(listener);listeners.set(type,current);},
        removeEventListener:(type,listener)=>listeners.get(type)?.delete(listener),
        dispatchEvent:event=>{events.push(event);for(const listener of listeners.get(event.type)??[])listener(event);}};
      for(const category of getExploreLocationsCategories(locale))elements.set(getAssistantCategoryButtonId(category.value),new HTMLButtonElement());
      const assistantMessagesArea=()=>area,hideMainMenu=()=>{};
      const currentLocale=()=>normalizeAssistantVoiceLanguage(document.documentElement.lang);
      const currentCategories=()=>getExploreLocationsCategories(currentLocale());
      let sheetBinding=null, bindingRequest=null;
      const contextualRailScroll=null,exploreFlowBottomSheet={hide(){},setStatus(){},getState(){return null;},
        getContextualState(){return sheetBinding;},setState(state){if(sheetBinding)sheetBinding={...sheetBinding,state};},
        hideContextualControls(){const prior=bindingRequest;bindingRequest=null;sheetBinding=null;prior?.onCancel?.();},
        showContextualControls(request){if(!request.isCurrent())return;bindingRequest=request;sheetBinding={dock:request.dock,contextKey:request.contextKey,state:request.initialState};request.onBound?.();}};
      let detailSheetEpoch=0;
      const sectionOrigins=new WeakMap();
      const removeAssistantFlowResults=()=>{},requestAssistantOpen=()=>{surface.setAttribute("aria-hidden","false");};
      const renderContextualRail=(stage,label,options,onSelect)=>{rails.push(options);railCallbacks.push(onSelect);bindContextualSheet(stage,label,++contextualRailEpoch);return null;};
      const createPublicPlaceMapClient=(_,context)=>({getDetail:(id,options)=>{
        if(!dependencies.destination){detailRequests++;return getDetail(id,options);}
        return dependencies.createPublicPlaceMapClient(async(url,init)=>{
          detailRequests++;
          if(url!=="/d/"+dependencies.destination.id+"/api/places/v1/"+id+"?locale="+options.locale ||
            init.method!=="GET" || init.redirect!=="error") throw Error("Unexpected scope or method");
          return Response.json(await getDetail(id,options));
        },context).getDetail(id,options);
      }});
      let destroyed=false,renderGeneration=0,datasetGeneration=0,datasetGeometryGeneration=0;
      let externalTourOwnsMap=false,retainedMenuContext=false,activeMarkerMembers,datasetCategory,visibleLocations=[],initialLocations=[];
      let activeCategoryButton,activeSearchQuery="",restoreCurrentFlow,closeMarkerList,refreshMarkerList,returnToMarkerList,markerReturn;
      let placeReturnLocations=[],placeReturnCriteria=[],placeReturnMessage="",placeReturnIsSearch=false;
      let markerQueue=Promise.resolve(),markerProviderReady=Promise.resolve();
      let renderedLocations=[],framedLocations=[],framingCalls=[];
      let geospatialEngine={initialized:true,replaceMarkers:(markers)=>{renderedLocations=markers;mapMarkerElements=markers.map(marker=>{const el=new HTMLElement();el.dataset.markerId=marker.id;el.dataset.canonicalPlaceId=marker.placeId;return el;});mapCalls+=1;return markerProviderReady;}};
      const markerRegistry=new Map();
      const clearDatasetGeometry=()=>{},publishDatasetGeometry=()=>{},syncLocationCounts=()=>{};
      const groupedMarkers=(locations,registry)=>{registry.clear();return locations.map((location,index)=>{const id=String(index);registry.set(id,[location]);return {...location,id};});};
      const frameLocationsOnMap=(_document,locations)=>{framedLocations=locations;framingCalls.push(locations);if(locations[0])camera={...camera,center:[locations[0].longitude,locations[0].latitude],zoom:16};},clearTourPresentation=()=>{},resetCategoryTriggerState=()=>{},showMainMenu=()=>{},clearExploreRuntimeStatus=()=>{};
      const discoveryClusterLabel=(count)=>String(count)+" places";
      // Keep other menu boundaries thin; model the group source consumed by the single-message controller.
      let flowOptions=[],flowCallback,flowNotice;const renderFlow=(text,options,onSelect,content,status,statusText,notice)=>{flowNotice=notice;flowOptions=options;flowCallback=onSelect;let message=elements.get(ASSISTANT_FLOW_MESSAGE_ID);if(!message){message=new HTMLElement();message.id=ASSISTANT_FLOW_MESSAGE_ID;area.appendChild(message);}message.dataset.messageType="category-flow";message.dataset.onlyAction=options.length===1?(options[0]?.action??""):"";message.children=[];message.textContent=text;if(activeMarkerMembers){elements.get(ASSISTANT_FLOW_RESULTS_ID)?.remove();const results=new HTMLElement();results.id=ASSISTANT_FLOW_RESULTS_ID;results.setAttribute("aria-label",text);area.appendChild(results);}if(activeStage==="filters"){if(contextualRail.contains(document.activeElement))document.activeElement=null;for(const child of contextualRail.children)child.isConnected=false;contextualRail.replaceChildren(...options.map(option=>{const button=new HTMLButtonElement();button.dataset.value=option.value;button.dataset.contextRailOption="true";return button;}));return contextualRail.children[0]??null;}return null;};
      let mapFailures=0,retryMap,pendingSelectionRetry,focusNextSelection=false;const showMapFailure=retry=>{mapFailures++;retryMap=retry;};
      const emitStateChange=()=>{if(contextualEvents)publishExploreState();};
      const shareActivePlace=()=>{events.push({type:"share-observed",detail:{}});},tourTicketingUrl=()=>null,startImmersiveTour=()=>{},loadHybridGlobalMarkers=()=>{};
      const refreshCategoryPresentation=()=>{},restoreCategoryRail=()=>{};
      let exploreRuntimeStatusDescriptor;const immersiveTourController=null;
      ${functions.join("\n")}
      ${lifecycle}
      ${declarations.join("\n")}
      ${destinationBindings}
      const options={document},conversation=getAssistantConversationOrchestrator(document),readExploreState=stateSnapshot;
      ${contextualConsumer}
      if(contextualEvents)document.addEventListener("morro:explore-state-changed",()=>syncExploreContextualMessage());
      return {document,execute,getDiscoveryMembers,getDiscoverySelection,setDiscoveryOptions,flowNotice:()=>flowNotice,flow:()=>flowOptions,openCurrentOffers,readLocalEstimate,setOwner:onPlaceDestination,openCategory:openCategoryByValue,applyFilter:applyFlowOption,holdCatalog:()=>{let release;catalogReady=new Promise(resolve=>{release=resolve;});return rows=>{publishedLocations=rows;catalogReady=Promise.resolve();release();};},select:selectLocation,click:handlePlaceAction,opened,clickRail:(value,rail=rails.length-1)=>{const option=rails[rail]?.find(option=>option.value===value);if(option)railCallbacks[rail]?.(option);},readState:stateSnapshot,setFavorites:(value)=>{storedFavorites=value;},refreshSaved:()=>refreshSavedPlaceActions(),rails,messages,events,
        search:locations=>renderSearchPlaces(locations,"Resultados","query"),back:returnFromPlaceDetail,
        clickFlow:value=>{const option=flowOptions.find(option=>option.value===value);if(!option)throw Error("Missing flow option "+value);flowCallback?.(option);},
        openMembers:locations=>{openMarkerMembers(locations);const restore=closeMarkerList;return ()=>restore?.();},
        setCamera:(longitude,latitude,zoom)=>{camera={...camera,center:[longitude,latitude],zoom};},camera:()=>({...camera,center:[...camera.center]}),
        setProjectedPoint:(x,y)=>{projectedPoint={x,y};},
        setMapMode:mode=>{document.body.dataset.mdMode=mode;},
        getFramingCalls:()=>framingCalls,
        setLocations:(locations,initial)=>{if(initial)initialLocations=locations;else{visibleLocations=locations;datasetCategory="search";}},getLocations:()=>visibleLocations,getRenderedLocations:()=>renderedLocations,getFramedLocations:()=>framedLocations,getSelectedMarkerIds:()=>mapMarkerElements.filter(el=>el.dataset.selected==="true").map(el=>el.dataset.markerId),
        listenerCount:type=>listeners.get(type)?.size??0,
        getRuntimeStatus:()=>exploreRuntimeStatusDescriptor,
        readRetry:()=>retryMap,
        recoverEngine:()=>{markerProviderReady=Promise.resolve();geospatialEngine.initialized=true;({${setEngine}}).setGeospatialEngine(geospatialEngine);},
        setMapInitialized:value=>{geospatialEngine.initialized=value;},failMarkers:()=>{markerProviderReady=Promise.reject(new Error("provider unavailable"));},mapFailureCount:()=>mapFailures,
        holdMarkers:()=>{let release;markerProviderReady=new Promise(resolve=>{release=resolve;});return ()=>{markerProviderReady=Promise.resolve();release();};},
        gpsError:mode=>{document.defaultView.navigator.geolocation=mode==="unavailable"?undefined:{getCurrentPosition(_ok,fail){if(mode==="throw")throw Error();fail();}};},
        holdPosition:()=>{holdPosition=true;return ()=>{holdPosition=false;resolvePosition?.({coords:{latitude:-13.38,longitude:-38.91}});};},
        changeDestination:id=>{const oldValue=document.documentElement.getAttribute("data-destination-id");document.documentElement.dataset.destinationId=id;localeObserver.callback([{attributeName:"data-destination-id",oldValue}]);},
        changeLocale:locale=>{document.documentElement.lang=locale;localeObserver.callback([{attributeName:"lang"}]);},
        conversation:getAssistantConversationOrchestrator(document),
        presenter:()=>({...elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.dataset}),
        setAssistantHidden:(hidden)=>{let el=elements.get("assistant-messages");if(!el){el=new HTMLElement();elements.set("assistant-messages",el);}el.setAttribute("aria-hidden",String(hidden));},
        setReadingScroll:value=>{area.scrollTop=value;},
        readingScroll:()=>area.scrollTop,
        simulateHeadingAnchor:()=>{anchorOnVisualInsert=true;},
        returnFromSection:()=>{const button=elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className?.includes("md-place-section-return"));if(!button)throw Error("Missing section return");button.listeners.get("click")?.();},
        detailOrder:()=>elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.map(node=>node.className)??[],
        sheetCategory:()=>bindingRequest?.categoryLabel,
        detailTags:()=>elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-assistant-place-detail-meta")?.children.map(n=>n.textContent)??[],
        overviewCards:()=>elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-place-catalog-overview")?.querySelectorAll("*").filter(n=>n.className?.includes("md-place-catalog-card")).map(n=>({id:n.dataset.catalogItemId,productId:n.dataset.catalogProductId,text:catalogText(n)}))??[],
        catalogCards:()=>elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-assistant-place-detail-description")?.children.filter(n=>n.className?.includes("md-place-catalog-card")).map(n=>({id:n.dataset.catalogItemId,productId:n.dataset.catalogProductId,text:catalogText(n)}))??[],
        descriptionDetails:()=>{const body=elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-assistant-place-detail-description");const toggle=body?.children.find(n=>n.className?.includes("md-place-detail-description-toggle"));return {text:toggle?body.children[0].textContent:body?.textContent??"",expanded:toggle?.getAttribute("aria-expanded")??undefined,label:toggle?.textContent};},
        toggleDescription:()=>{const body=elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-assistant-place-detail-description");const toggle=body?.children.find(n=>n.className?.includes("md-place-detail-description-toggle"));if(!toggle)throw Error("Missing description toggle");toggle.listeners.get("click")?.();},
        retryDetail:()=>{const region=elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(n=>n.className==="md-place-detail-load-state");const retry=region?.children.find(n=>n.className?.includes("md-place-detail-retry"));if(!retry)throw Error("Missing detail retry");retry.listeners.get("click")?.();},
        media:()=>{const figure=elements.get(ASSISTANT_FLOW_MESSAGE_ID)?.children.find(node=>node.className==="md-place-detail-media");return figure?{state:figure.dataset.mediaState,src:figure.children.find(node=>node.tagName==="img")?.src}:undefined;},
        setPresenterData:values=>Object.assign(elements.get(ASSISTANT_FLOW_MESSAGE_ID).dataset,values),
        snapshot:()=>({place:activePlace,stage:activeStage,generation:interactionGeneration,mapCalls,detailRequests,positionRequests})};
    `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const dependencies = {
    publicPlaceShareUrl,
    readSavedPlaces,
    canonicalIdentity,
    createPublicPlaceMapClient,
    destination,
    canonicalRuntime,
    resolveExplorePlaceIdentity,
    mergeExplorePlaceCatalog,
    uniqueExplorePlaceIdentities,
    createDetailViewportRestorer,
    createDetailSurfaceLifecycle,
    capturePlaceSectionOrigin,
    createPlaceSectionReturn,
    registeredWhatsAppUrl,
    projectMapContactAction,
    createExploreCameraReturn,
    isExploreLocationVisible,
    styleReady,
    contextualEvents,
    normalizeAssistantContextualLanguage,
    resolveAssistantContextualCategoryLabel,
    resolveAssistantContextualCopy,
    resolveExploreContextualState,
    resolveExploreLocationCount,
    composeConversationResponse,
    composeConversationVoice,
    evaluateConversationPolicy,
    createPlaceDetailMedia,
    resolvePlaceDetailGallery,
    photosCopy,
    projectInquiryCatalog,
    renderShopCard,
    watchAdmissionAvailability,
    renderDiningMenu,
    inquiryCopy,
    renderTravelRoute,
    publicPlaceCatalogText,
    publicPlaceCatalogCards,
    previewAdmissionCart,
    publishedAdmissionSessions,
    locale,
    getDetail,
    normalizeSearchText,
    normalizeAssistantVoiceLanguage,
    getExploreLocationsCategories,
    getExploreLocationsForCategory,
    getAssistantCategoryButtonId,
    createExploreLocationDetailsCommand,
    resolveExploreLocationByName,
    getV1ExploreSubcategoryOptions,
    scopedDiscovery,
    mergeDiscovery,
    selectedDiscovery,
    discoveryOptionsForRail,
    filterNotice,
    restoreListFocus,
    discoveryMatches,
    resolveCategorySelection,
    morroV1SearchCatalog,
    getV1ExploreLabel,
    getV1ExploreUiCopy,
    getV1ExplorePlaceActionOptions,
    getAssistantConversationOrchestrator,
  };
  const execute = compileFunction(javascript, ["dependencies"]) as (
    context: typeof dependencies,
  ) => PlaceDetailConsumer;
  return execute(dependencies);
}

const canonicalLocation = (placeId: string): ExploreSearchResult => ({
  name: "Same place name",
  category: "beaches",
  latitude: -13.38,
  longitude: -38.91,
  source: "canonical",
  placeId,
});

function canonicalDetail(placeId: string, description = "Full place details") {
  return {
    revision: { id: "fixture-revision-" + placeId, number: 1 },
    profile: {
      id: placeId,
      destinationId: "morro-de-sao-paulo",
      categoryId: "beaches",
      location: { latitude: -13.38, longitude: -38.91, area: "", address: "" },
      name: "Same place name",
      description,
      shortDescription: "",
    },
    actions: {
      placeId,
      destinationId: "morro-de-sao-paulo",
      businessId: "fixture-business",
      primaryAction: null,
      secondaryActions: [
        {
          id: "info",
          label: "Saiba mais",
          value: `place-action:info:${placeId}`,
          disabled: false,
        },
        {
          id: "photos",
          label: "Photo channel label",
          value: "ver fotos",
          disabled: false,
        },
      ],
    },
  };
}

describe("hotel inquiry from the published sheet", () => {
  const owner = {
    id: "itacare",
    center: { latitude: -14.28, longitude: -38.99 },
    radiusMeters: 3000,
    timezone: "America/Bahia",
    modules: { map: true, marketplace: false, booking: false, payments: false },
  };
  const hotel = {
    ...canonicalLocation("inn"),
    ...owner.center,
    category: "hotels" as const,
    destinationId: owner.id,
    businessId: "fixture-business",
  };
  type StayElement = HTMLInputElement & { listeners: Map<string, () => void> };
  function setup(mode = "ok") {
    const raw = canonicalDetail("inn");
    const publication = {
      ...raw,
      profile: {
        ...raw.profile,
        name: "Pousada <A>",
        categoryId: mode === "other" ? "beaches" : "hotels",
        destinationId: owner.id,
        location: { ...raw.profile.location, ...owner.center },
        capabilities: ["whatsapp"],
        contact: { whatsapp: "+12025550124" },
      },
      partial: {
        actions: mode === "partial" ? "unavailable" : "ready",
        commerce: "unavailable",
      },
      actions: {
        ...raw.actions,
        destinationId: owner.id,
        secondaryActions: [
          {
            id: "whatsapp",
            value:
              mode === "mismatch"
                ? "whatsapp:+12025550120"
                : "whatsapp:+12025550124",
            availability: mode === "unavailable" ? "unavailable" : "available",
            label: "WhatsApp",
            disabled: false,
          },
        ],
      },
    };
    const c = actualPlaceDetailConsumer(
      "pt",
      () => publication,
      undefined,
      false,
      true,
      owner,
    );
    const find = (key: string) =>
      Array.from(
        c.document
          .getElementById("assistant-category-results-message")!
          .querySelectorAll<StayElement>("*"),
      ).filter((el) => el.dataset?.stay === key);
    const item = (key: string) => find(key)[0]!;
    const click = (key: string) => {
      const el = item(key);
      expect(el, "missing " + key).toBeDefined();
      el.focus();
      el.listeners.get("click")!();
    };
    return { c, find, item, click };
  }
  it("uses destination dates and guest preferences without assuming capacity or booking", async () => {
    const { c, find, item, click } = setup();
    await c.select(hotel);
    const trigger = item("open");
    click("open");
    const arrival = item("arrival"),
      departure = item("departure");
    expect(arrival.value || "").toBe("");
    arrival.value = "2096-02-28";
    departure.value = "2096-02-28";
    arrival.listeners.get("input")!();
    expect(item("review").disabled).toBe(true);
    expect(departure.min).toBe("2096-02-29");
    expect(departure.getAttribute("aria-invalid")).toBe("true");
    departure.value = "2096-03-01";
    departure.listeners.get("input")!();
    expect(item("nights").textContent).toBe("2 noites");
    click("more");
    click("room-1");
    click("review");
    expect(item("draft").textContent).toContain("Duas camas");
    expect(item("draft").textContent).toContain("3 hóspedes");
    expect(item("draft").textContent).not.toMatch(/R\$|pagamento|confirmada/iu);
    expect(c.opened).toEqual([]);
    click("edit");
    expect(item("arrival")).toBe(arrival);
    expect(item("room-1").getAttribute("aria-pressed")).toBe("true");
    click("return");
    await Promise.resolve();
    expect(find("draft")).toEqual([]);
    expect(c.document.activeElement).toBe(trigger);
    expect(c.opened).toEqual([]);
  });
  it.each(["mismatch", "partial", "unavailable", "other"])(
    "does not collect stay preferences on %s",
    async (mode) => {
      const { c, find } = setup(mode);
      await c.select(hotel);
      expect(find("open")).toEqual([]);
      expect(c.opened).toEqual([]);
    },
  );
  it("discards the draft and refuses detached contact after a destination round trip", async () => {
    const { c, find, item, click } = setup();
    await c.select(hotel);
    click("open");
    item("arrival").value = "2099-08-02";
    item("departure").value = "2099-08-03";
    item("arrival").listeners.get("input")!();
    click("review");
    const target = item("contact");
    expect(target).toBeDefined();
    c.changeDestination("other");
    c.changeDestination(owner.id);
    target.listeners.get("click")!();
    expect(c.opened).toEqual([]);
    expect(find("draft")).toEqual([]);
  });
});

function inquiryFixture(
  id: string,
  category: "shops" | "restaurants" | "tours" | "attractions" | "transport",
) {
  const timed = category === "restaurants" || category === "tours";
  const marketplace = category === "shops" || category === "tours";
  const owner = {
    id: "itacare",
    center: timed
      ? { latitude: -14.28, longitude: -38.99 }
      : { latitude: -14.278, longitude: -39 },
    radiusMeters: 3000,
    ...(timed ? { timezone: "America/Bahia", currency: "BRL" } : {}),
    modules: { map: true, marketplace, booking: false, payments: false },
  };
  const place = {
    ...canonicalLocation(id),
    ...owner.center,
    category,
    destinationId: owner.id,
    businessId: "fixture-business",
  };
  const consumer = (read: () => unknown, destination = owner) =>
    actualPlaceDetailConsumer("pt", read, undefined, false, true, destination);
  return { owner, place, consumer };
}

function inquiryControls(
  c: PlaceDetailConsumer,
  scope: "tourInquiry" | "shop" | "table",
) {
  type Control = HTMLInputElement & { listeners: Map<string, () => void> };
  const controls = () => {
    const message = c.document.getElementById(
      "assistant-category-results-message",
    );
    if (!message && scope !== "table") return [];
    return Array.from(message!.querySelectorAll<Control>("*"));
  };
  const all = (key: string) =>
    controls().filter((el) => el.dataset?.[scope] === key);
  const get = (key: string, i = 0) => {
    const el = all(key)[i];
    expect(el, key).toBeDefined();
    return el!;
  };
  const click = (key: string, i = 0) => {
    const el = get(key, i);
    el.focus();
    el.listeners.get("click")!();
  };
  const fill = (key: string, value: string) => {
    const el = get(key);
    el.value = value;
    el.listeners.get("input")!();
  };
  return { c, controls, all, get, click, fill };
}
const contactOption = (mode: string) => ({
  id: "whatsapp",
  value:
    mode === "mismatch" ? "whatsapp:+12025550123" : "whatsapp:+12025550124",
  label: "WhatsApp",
  availability: "available",
  disabled: false,
});

describe("published attraction guide", () => {
  const { owner, place: row } = inquiryFixture("lookout", "attractions");
  const directions = "place-action:directions:lookout";
  const share = "place-action:share:lookout";
  const detail = (mode = "ready") => {
    const raw = canonicalDetail("lookout", "Uma vista sobre a enseada.");
    const actions = [
      "directions",
      "share",
      "info",
      "photos",
      "tickets",
      "offers",
      "menu",
      "products",
    ];
    if (mode === "duplicate") actions.push("share");
    return {
      ...raw,
      profile: {
        ...raw.profile,
        name: "Mirante",
        categoryId: "attractions",
        destinationId: owner.id,
        shortDescription: raw.profile.description,
        location: {
          ...owner.center,
          latitude: mode === "outside" ? -13.9 : -14.279,
          area: "Orla",
          address: "Rua do Mirante",
        },
        capabilities:
          mode === "no-directions"
            ? []
            : ["directions", "photos", "tickets", "menu", "offers", "products"],
        openingHours: {
          timezone: "America/Bahia",
          note: "Consulte a administração.",
          days: [
            {
              day: "monday",
              closed: false,
              periods: [
                { opensAt: "08:00", closesAt: "12:00" },
                { opensAt: "14:00", closesAt: "17:00" },
              ],
            },
            { day: "sunday", closed: true, periods: [] },
          ],
        },
      },
      actions: {
        ...raw.actions,
        businessId: mode === "foreign" ? "another" : row.businessId,
        destinationId: owner.id,
        secondaryActions: actions.map((id) => ({
          id,
          label: id,
          value:
            "place-action:" +
            id +
            ":" +
            (mode === "wrong-value" ? "other" : "lookout"),
          disabled: mode === "disabled",
          availability: mode === "unavailable" ? "unavailable" : "available",
        })),
      },
      partial: {
        media: mode === "partial-media" ? "unavailable" : "ready",
        actions: mode === "partial-actions" ? "unavailable" : "ready",
        commerce: "ready",
      },
      commerce: {
        products: [{ id: "extra", name: "Ingresso", description: "" }],
        offers: [],
        menu: null,
      },
      media: {
        placeId: mode === "foreign-media" ? "another" : "lookout",
        gallery: [
          {
            mediaId: "coast",
            provider: "legacy-static",
            providerReference: "/images/fotos/coast.jpg",
            alt: "Enseada",
            width: 960,
            height: 640,
            mimeType: "image/jpeg",
          },
        ],
      },
    };
  };
  function setup(read: () => unknown = () => detail(), styles?: Promise<void>) {
    const c = actualPlaceDetailConsumer("pt", read, styles, false, true, owner);
    Object.defineProperty(c.document.documentElement, "getAttribute", {
      value: (attr: string) =>
        attr === "data-destination-id"
          ? c.document.documentElement.dataset.destinationId
          : null,
    });
    Object.defineProperty(c.document.defaultView, "location", {
      value: {
        href: "https://example.test/d/itacare/?private=1",
        pathname: "/d/itacare/",
      },
    });
    return c;
  }
  const values = (c: PlaceDetailConsumer) =>
    c.rails.at(-1)?.map((a) => a.value) ?? [];
  describe("registered attraction contact", () => {
    const phone = "+12025550124";
    const value = "whatsapp:" + phone;
    const contact = (mode = "ready") => {
      const d = detail(mode);
      if (mode !== "no-capability") d.profile.capabilities.push("whatsapp");
      const action = {
        id: "whatsapp",
        value: mode === "mismatch" ? "whatsapp:+12025550125" : value,
        label: "WhatsApp",
        disabled: mode === "disabled",
        availability: mode === "unavailable" ? "unavailable" : "available",
      };
      if (mode !== "no-action") d.actions.secondaryActions.push(action);
      if (mode === "duplicate-contact") d.actions.secondaryActions.push(action);
      return {
        ...d,
        profile: {
          ...d.profile,
          contact: mode === "no-contact" ? {} : { whatsapp: phone },
        },
      };
    };
    it("opens only the authorized URL on click without enabling sales", async () => {
      const c = setup(() => contact());
      await c.select(row);
      expect(values(c)).toContain(value);
      expect(values(c).join(" ")).not.toMatch(/tickets|menu|products|offers/u);
      expect(c.overviewCards()).toEqual([]);
      expect(c.openCurrentOffers()).toBe(false);
      expect(c.readLocalEstimate()).toBeUndefined();
      c.click("whatsapp:+12025550125");
      expect(c.opened).toEqual([]);
      c.clickRail(value);
      expect(c.opened).toEqual([
        {
          url: "https://wa.me/12025550124",
          target: "_blank",
          features: "noopener,noreferrer",
        },
      ]);
    });
    it.each([
      "no-contact",
      "no-action",
      "no-capability",
      "mismatch",
      "duplicate-contact",
      "partial-actions",
      "disabled",
      "unavailable",
      "foreign",
      "outside",
    ])("withholds the rail and click on %s", async (mode) => {
      const c = setup(() => contact(mode));
      await c.select(row);
      expect(values(c).some((v) => v.startsWith("whatsapp:"))).toBe(false);
      c.click(value);
      c.click("whatsapp:+12025550125");
      expect(c.opened).toEqual([]);
    });
    it.each(["owner", "round-trip", "locale", "closed"])(
      "rejects an old contact after %s",
      async (mode) => {
        const c = setup(() => contact());
        await c.select(row);
        const rail = c.rails.length - 1;
        expect(values(c)).toContain(value);
        if (mode === "owner")
          expect(() =>
            c.setOwner({ ...owner, modules: { ...owner.modules, map: false } }),
          ).toThrow("EXPLORE_SCOPE_CHANGED");
        if (mode === "locale") c.changeLocale("en");
        if (mode === "closed") c.back();
        if (mode === "round-trip") {
          c.changeDestination("ilheus");
          c.changeDestination(owner.id);
        }
        c.clickRail(value, rail);
        c.click(value);
        expect(c.opened).toEqual([]);
        if (mode === "round-trip") {
          await c.select(row);
          c.clickRail(value, rail);
          expect(c.opened).toEqual([]);
          c.clickRail(value);
          expect(c.opened).toHaveLength(1);
        }
      },
    );
  });
  it("uses the public point and keeps the guide independent of sales", async () => {
    const c = setup();
    await c.select(row);
    expect(c.presenter().placeDetailVisual).toBe("true");
    expect(values(c)).toContain(directions);
    expect(values(c)).toContain(share);
    expect(values(c).join(" ")).not.toMatch(
      /tickets|menu|products|offers|whatsapp/u,
    );
    expect(c.overviewCards()).toEqual([]);
    expect(c.media()?.state).toBe("ready");
    expect(c.descriptionDetails().text).toBe("Uma vista sobre a enseada.");
    const guide = Array.from(
      c.document
        .getElementById("assistant-category-results-message")!
        .querySelectorAll("*"),
    )
      .map((n) => n.textContent)
      .join(" ");
    expect(guide).toContain("America/Bahia");
    expect(guide).toContain("08:00–12:00, 14:00–17:00");
    expect(guide).toContain("domingo · Fechado");
    expect(guide).not.toMatch(/sábado|aberto agora|ingresso|acesso livre/iu);
    c.clickRail(share);
    c.clickRail(directions);
    expect(c.events).toMatchObject([
      { type: "share-observed" },
      {
        type: "morro:navigation-requested",
        detail: {
          destination: { latitude: -14.279, longitude: -39, name: "Mirante" },
        },
      },
    ]);
    expect(c.opened).toEqual([]);
  });
  it.each(["partial-media", "foreign-media"])(
    "keeps the text without %s",
    async (mode) => {
      const c = setup(() => detail(mode));
      await c.select(row);
      expect(c.descriptionDetails().text).toBe("Uma vista sobre a enseada.");
      expect(c.media()?.state).toBe("missing");
      expect(values(c)).not.toContain("place-action:photos:lookout");
    },
  );
  it.each([
    "partial-actions",
    "wrong-value",
    "disabled",
    "unavailable",
    "foreign",
  ])("rejects %s at the rail and dispatcher", async (mode) => {
    const c = setup(() => detail(mode));
    await c.select(row);
    expect(values(c).join(" ")).not.toMatch(/directions|share/u);
    c.click(directions);
    c.click(share);
    expect(c.events).toEqual([]);
  });
  it.each(["outside", "no-directions", "duplicate"])(
    "isolates an invalid grant for %s",
    async (mode) => {
      const c = setup(() => detail(mode));
      await c.select(row);
      expect(values(c)).not.toContain(
        mode === "duplicate" ? share : directions,
      );
      expect(values(c)).toContain(mode === "duplicate" ? directions : share);
    },
  );
  it("revokes a visible guide even when the same destination returns", async () => {
    const c = setup();
    await c.select(row);
    const rail = c.rails.length - 1;
    expect(values(c)).toContain(share);
    c.changeDestination("ilheus");
    c.changeDestination(owner.id);
    c.clickRail(share, rail);
    c.click(directions);
    expect(c.events).toEqual([]);
    expect(values(c)).not.toContain(share);
    expect(c.descriptionDetails().text).toBe("");
    await c.select(row);
    c.clickRail(share, rail);
    c.clickRail(share);
    expect(c.events).toHaveLength(1);
  });
  it("drops a grant on owner revocation and never accepts a label in its place", async () => {
    const c = setup();
    await c.select(row);
    expect(() =>
      c.setOwner({ ...owner, modules: { ...owner.modules, map: false } }),
    ).toThrow("EXPLORE_SCOPE_CHANGED");
    c.click("Como chegar");
    c.click(share);
    c.click(directions);
    expect(c.events).toEqual([]);
    expect(c.descriptionDetails().text).toBe("");
  });
  it("requires the public route for sharing and keeps the scoped point usable", async () => {
    const c = setup();
    c.document.defaultView!.location.href = "https://example.test/d/ilheus/";
    await c.select(row);
    expect(values(c)).not.toContain(share);
    c.click(share);
    c.clickRail(directions);
    expect(c.events).toMatchObject([{ type: "morro:navigation-requested" }]);
  });
  it("does not restore a stale guide while waiting for deferred styles", async () => {
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const c = setup(() => detail(), waiting);
    await c.select(row);
    expect(values(c)).toContain(share);
    c.changeDestination("ilheus");
    c.changeDestination(owner.id);
    release();
    await waiting;
    c.click(directions);
    expect(c.descriptionDetails().text).toBe("");
    expect(c.events).toEqual([]);
  });
  it("drops the first response across a destination round trip", async () => {
    let release!: (value: ReturnType<typeof detail>) => void;
    const pending = new Promise<ReturnType<typeof detail>>((resolve) => {
      release = resolve;
    });
    const c = setup(() => pending);
    const selecting = c.select(row);
    c.changeDestination("ilheus");
    c.changeDestination(owner.id);
    release(detail());
    await selecting;
    expect(c.presenter().placeDetailLoadState).toBe("missing");
    expect(values(c)).not.toContain(directions);
    expect(c.descriptionDetails().text).toBe("");
    c.click(share);
    expect(c.events).toEqual([]);
  });
});

describe("transport inquiry from the published sheet", () => {
  const { owner, place } = inquiryFixture("pier", "transport");
  type Control = HTMLInputElement & { listeners: Map<string, () => void> };
  async function setup(mode = "ready") {
    const raw = canonicalDetail("pier");
    const action = {
      ...contactOption(mode),
      availability: mode === "unavailable" ? "unavailable" : "available",
      disabled: mode === "disabled",
    };
    const d = {
      ...raw,
      profile: {
        ...raw.profile,
        categoryId:
          mode === "wrong-hotel"
            ? "hotels"
            : mode === "wrong-category"
              ? "tours"
              : "transport",
        destinationId: owner.id,
        name: "Agência Litoral",
        location: {
          ...raw.profile.location,
          ...(mode === "outside" ? {} : owner.center),
          address: "Rua da Loja",
        },
        contact: { whatsapp: "+12025550124" },
        capabilities:
          mode === "missing"
            ? []
            : ["whatsapp", "tickets", "offers", "transportBooking"],
      },
      actions: {
        ...raw.actions,
        businessId: mode === "foreign" ? "other" : place.businessId,
        destinationId: owner.id,
        primaryAction: {
          id: "transportBooking",
          value: "place-action:transportBooking:pier",
          availability: "available",
          disabled: false,
        },
        secondaryActions: [
          action,
          ...(mode === "duplicate" ? [action] : []),
          ...["offers", "tickets"].map((id) => ({
            id,
            value: "place-action:" + id + ":pier",
            label: id,
            availability: "available",
            disabled: false,
          })),
        ],
      },
      partial: {
        actions: mode === "partial" ? "unavailable" : "ready",
        commerce: "ready",
      },
      commerce: {
        menu: null,
        products: [{ id: "coast", name: "Direto", description: "" }],
        offers: [
          {
            id: "other",
            productId: "coast",
            name: "Direto",
            description: "",
            price: { currency: "BRL", minorUnits: 2099 },
            experienceStartsAt: "2099-03-06T02:30:00Z",
            salesEndsAt: null,
          },
        ],
      },
    };
    const withTimezone = { ...owner, timezone: "America/Bahia" };
    const c = actualPlaceDetailConsumer(
      "pt",
      () => (mode === "wrong-hotel" ? { ...d, commerce: null } : d),
      undefined,
      false,
      true,
      mode === "wrong-hotel" ? withTimezone : owner,
    );
    const all = (key: string) =>
      Array.from(
        c.document
          .getElementById("assistant-category-results-message")
          ?.querySelectorAll<Control>("*") ?? [],
      ).filter((el) => el.dataset?.trip === key);
    const get = (key: string) => {
      const el = all(key)[0];
      expect(el, key).toBeDefined();
      return el!;
    };
    const click = (key: string) => {
      const el = get(key);
      el.focus();
      el.listeners.get("click")!();
    };
    const set = (key: string, text: string) => {
      const el = get(key);
      el.value = text;
      el.listeners.get(key === "preference" ? "change" : "input")!();
    };
    const fill = () => {
      click("open");
      set("from", "Salvador");
      set("to", "Morro de São Paulo");
      set("arrival", "2099-03-01");
    };
    await c.select(place);
    return { c, all, get, set, click, fill, d };
  }
  it("requests a civil trip independently of the tourist destination and restores the origin", async () => {
    const { c, get, all, click, set } = await setup();
    const origin = get("open");
    c.setReadingScroll(76);
    click("open");
    expect(get("from").value || "").toBe("");
    expect(get("to").value || "").toBe("");
    expect(get("count").textContent).toBe("1");
    expect(get("review").disabled).toBe(true);
    expect(get("less").disabled).toBe(true);
    set("from", "Salvador");
    set("to", "Morro de São Paulo");
    set("arrival", "2099-03-01");
    click("round");
    expect(get("review").disabled).toBe(true);
    set("departure", "2099-02-28");
    expect(get("review").disabled).toBe(true);
    set("departure", "2099-03-02");
    click("more");
    set("preference", "direct");
    click("swap");
    expect(get("from").value).toBe("Morro de São Paulo");
    expect(get("to").value).toBe("Salvador");
    expect(get("preference").value).toBe("");
    click("review");
    const draft = get("draft").textContent;
    expect(draft).toContain("Origem · Morro de São Paulo");
    expect(draft).toContain("Chegada · Salvador");
    expect(draft).toContain("Volta ·");
    expect(draft).toContain("2 passageiros");
    expect(draft).not.toMatch(
      /itacaré|rua da loja|direto|R\$|02:30|confirmada/iu,
    );
    expect(c.opened).toEqual([]);
    expect(c.readLocalEstimate()).toBeUndefined();
    click("edit");
    click("one");
    expect(get("departure").value).toBe("");
    click("review");
    expect(get("draft").textContent).not.toContain("Volta ·");
    click("return");
    await Promise.resolve();
    expect(c.document.activeElement).toBe(origin);
    expect(c.readingScroll()).toBe(76);
    expect(all("draft")).toHaveLength(0);
    expect(c.snapshot().detailRequests).toBe(1);
  });
  it("revises direct to semioverland as a new preference, with boarding still pending", async () => {
    const { c, fill, click, get, set } = await setup();
    fill();
    set("preference", "direct");
    click("review");
    const old = get("contact");
    expect(get("draft").textContent).toContain("Preferência · Direto");
    click("edit");
    set("preference", "mixed");
    click("review");
    const text = get("draft").textContent;
    expect(text).toContain("Preferência · Semiterrestre");
    expect(text).toContain("Salvador");
    expect(text).toContain("Morro de São Paulo");
    expect(text).toMatch(/confirmar.*embarque.*tarifa/u);
    expect(text).not.toMatch(/Direto|R\$|bilhete|assento/u);
    old.listeners.get("click")!();
    expect(c.opened).toEqual([]);
  });
  it("does not interpret a published unit offer as a departure or transport fare", async () => {
    const { c } = await setup();
    expect(c.openCurrentOffers()).toBe(false);
    expect(c.overviewCards()).toEqual([]);
    expect(
      c.rails
        .at(-1)
        ?.some((x) => /transportBooking|tickets|offers/u.test(x.value)),
    ).toBe(false);
  });
  it("rejects impossible dates, equivalent endpoints and pasted contact data", async () => {
    const { fill, set, get } = await setup();
    fill();
    set("arrival", "2099-02-29");
    expect(get("review").disabled).toBe(true);
    set("arrival", "2001-01-01");
    expect(get("review").disabled).toBe(true);
    set("arrival", "2099-03-01");
    set("from", " morro   de sao paulo ");
    expect(get("review").disabled).toBe(true);
    for (const value of [
      "+12025550124",
      "me@example.invalid",
      "www.example.invalid",
      "<img>",
      "Porto 12345678",
      "  ",
    ]) {
      set("from", value);
      expect(get("review").disabled).toBe(true);
    }
  });
  it.each([
    "partial",
    "missing",
    "disabled",
    "unavailable",
    "mismatch",
    "foreign",
    "outside",
    "duplicate",
    "wrong-category",
    "wrong-hotel",
  ])("denies an unauthorized transport inquiry for %s", async (mode) => {
    const { c, all } = await setup(mode);
    expect(all("open")).toEqual([]);
    c.click("whatsapp:+12025550124");
    expect(c.opened).toEqual([]);
  });
  it("drops detached drafts after a new revision and language change", async () => {
    const { c, click, fill, get, all, d } = await setup();
    fill();
    click("review");
    const old = get("contact");
    d.revision = { id: "revision-2", number: 2 };
    await c.select(place);
    old.listeners.get("click")!();
    expect(all("draft")).toEqual([]);
    fill();
    click("review");
    const late = get("contact");
    c.changeLocale("en");
    late.listeners.get("click")!();
    expect(c.opened).toEqual([]);
  });
});

describe("shop window on the published sheet", () => {
  const { owner, place, consumer } = inquiryFixture("pottery", "shops");
  async function setup(mode = "live") {
    const raw = canonicalDetail("pottery");
    const product = {
      id: "piece",
      name: mode === "service" ? "Ritual facial" : "Jarra <Maré>",
      description: "Curvas em terracota",
    };
    const other = {
      id: "vase",
      name: mode === "service" ? "Escalda-pés" : "Vaso Duna",
      description: "Linhas finas",
    };
    const offer = {
      ...product,
      id: "offer",
      productId: product.id,
      price: { minorUnits: 1290, currency: "BRL" },
      salesEndsAt: null,
    };
    const detail = {
      ...raw,
      profile: {
        ...raw.profile,
        name: "Casa Argila",
        categoryId: "shops",
        openingHours:
          mode === "service" || mode === "invalid-zone"
            ? {
                timezone: mode === "service" ? "America/Bahia" : "invalid/time",
                days: [
                  {
                    day: "tuesday",
                    closed: false,
                    periods: [{ opensAt: "09:00", closesAt: "17:00" }],
                  },
                ],
              }
            : null,
        destinationId: owner.id,
        location: {
          ...raw.profile.location,
          ...(mode === "outside" ? {} : owner.center),
        },
        contact: { whatsapp: "+12025550124" },
        capabilities: ["products", "offers", "whatsapp"],
      },
      actions: {
        ...raw.actions,
        destinationId: owner.id,
        businessId: mode === "foreign" ? "other" : place.businessId,
        secondaryActions: ["products", "offers", "whatsapp"].map((id) => ({
          id,
          value:
            id === "whatsapp"
              ? mode === "mismatch"
                ? "whatsapp:+12025550123"
                : "whatsapp:+12025550124"
              : "place-action:" + id + ":pottery",
          availability:
            mode === "denied" && id === "whatsapp"
              ? "unavailable"
              : "available",
          disabled: id === mode,
          label: id,
        })),
      },
      partial: {
        commerce: mode === "partial" ? "unavailable" : "ready",
        actions: "ready",
        media: "unavailable",
      },
      commerce: {
        products:
          mode === "duplicate-product"
            ? [product, product, other]
            : [product, other],
        offers:
          mode === "duplicate"
            ? [offer, offer]
            : mode === "lots"
              ? [
                  offer,
                  {
                    ...offer,
                    id: "second",
                    price: { minorUnits: 1650, currency: "BRL" },
                  },
                ]
              : [
                  {
                    ...offer,
                    price: mode === "unpriced" ? null : offer.price,
                    salesEndsAt:
                      mode === "expired"
                        ? "2000-01-01T00:00:00Z"
                        : mode === "expiring"
                          ? new Date(Date.now() + 5000).toISOString()
                          : null,
                  },
                  { ...offer, id: "orphan", productId: "missing" },
                  {
                    ...offer,
                    id: "unrelated",
                    experienceStartsAt: "2099-01-02T00:00:00Z",
                  },
                ],
      },
    };
    if (mode === "ambiguous-contact")
      detail.actions.secondaryActions.push({
        ...detail.actions.secondaryActions[2]!,
      });
    const c = consumer(
      () => (mode === "empty" ? { ...detail, commerce: null } : detail),
      mode === "off"
        ? { ...owner, modules: { ...owner.modules, marketplace: false } }
        : owner,
    );
    const ui = inquiryControls(c, "shop");
    const enter = (value: string) => {
      const input = ui.controls().find((el) => el.type === "number")!;
      input.value = value;
      input.listeners.get("input")!();
    };
    await c.select(place);
    return { ...ui, enter, detail };
  }
  describe("explicit service hours on a selected product", () => {
    it("keeps local preferences distinct from pricing and unit hours, then restores the card", async () => {
      const { c, all, click, get, enter } = await setup("service");
      const card = get("open");
      c.setReadingScroll(61);
      click("open");
      expect(all("day")).toEqual([]);
      enter("2");
      const estimate = c.readLocalEstimate()!;
      click("hours");
      expect(c.document.activeElement).toBe(get("title"));
      expect(estimate.signal.aborted).toBe(true);
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(all("topic")).toHaveLength(0);
      expect(get("title").textContent).toBe("Ritual facial");
      expect(get("unit").textContent).toBe("Funcionamento da unidade");
      expect(get("hoursLine").textContent).toContain("09:00–17:00");
      expect(get("day").value).toBe("");
      get("day").value = "2099-07-11";
      click("period", 2);
      expect(get("period", 2).getAttribute("aria-pressed")).toBe("true");
      click("ask");
      const text = get("draft").textContent;
      expect(text).toContain("Ritual facial");
      expect(text).toContain("Casa Argila");
      expect(text).toContain("11 de jul. de 2099");
      expect(text).toContain("Tarde");
      expect(text).not.toMatch(
        /R\$|12,90|09:00|17:00|quantidade|agendado|confirmada/iu,
      );
      expect(c.opened).toEqual([]);
      const old = get("contact");
      click("edit");
      expect(get("day").value).toBe("2099-07-11");
      click("period", 1);
      click("ask");
      expect(get("draft").textContent).toContain("Manhã");
      expect(get("draft").textContent).not.toContain("Tarde");
      old.listeners.get("click")!();
      expect(c.opened).toEqual([]);
      click("return");
      await Promise.resolve();
      expect(c.document.activeElement).toBe(card);
      expect(c.readingScroll()).toBe(61);
      expect(all("day")).toEqual([]);
      expect(c.snapshot().detailRequests).toBe(1);
    });

    it("allows a published unpriced item without a date or fabricated schedule", async () => {
      const { all, get, click, c } = await setup("service");
      click("open", 1);
      click("hours");
      click("ask");
      const text = get("draft").textContent;
      expect(text).toContain("Escalda-pés");
      expect(text).not.toMatch(
        /Ritual facial|Tarde|Manhã|Noite|\d|R\$|Indiferente/u,
      );
      expect(all("draft")).toHaveLength(1);
      expect(c.opened).toHaveLength(0);
      click("contact");
      expect(c.opened).toEqual([
        {
          url: "https://wa.me/12025550124",
          target: "_blank",
          features: "noopener,noreferrer",
        },
      ]);
    });

    it("uses the published local day, rejects rollover dates and expires a draft at midnight", async () => {
      const now = vi
        .spyOn(Date, "now")
        .mockReturnValue(Date.parse("2099-07-12T02:30:00Z"));
      try {
        const { get, click, all, c } = await setup("service");
        click("open");
        click("hours");
        expect(get("day").min).toBe("2099-07-11");
        for (const day of [
          "2099-07-10",
          "2099-02-29",
          "2099-07-11T10:00:00Z",
        ]) {
          get("day").value = day;
          click("ask");
          expect(all("draft")).toHaveLength(0);
        }
        get("day").value = "2099-07-11";
        click("ask");
        const button = get("contact");
        now.mockReturnValue(Date.parse("2099-07-12T03:01:00Z"));
        button.listeners.get("click")!();
        expect(c.opened).toEqual([]);
        expect(all("draft")).toHaveLength(0);
      } finally {
        now.mockRestore();
      }
    });

    it("keeps the period optional without inventing a timezone", async () => {
      const { get, click, all } = await setup("invalid-zone");
      click("open");
      click("hours");
      expect(all("day")).toEqual([]);
      click("period", 3);
      click("ask");
      expect(get("draft").textContent).toContain("horário de atendimento");
      expect(get("draft").textContent).not.toMatch(/profissional|duração/u);
      expect(get("draft").textContent).toContain("Noite");
      expect(get("draft").textContent).not.toMatch(/\d/u);
    });
    it.each(["mismatch", "denied", "products", "ambiguous-contact"])(
      "does not offer the inquiry without the exact publication on %s",
      async (mode) => {
        const { click, all } = await setup(mode);
        click("open");
        expect(all("hours")).toEqual([]);
      },
    );
    it.each(["revision", "locale", "owner", "expiry", "change"])(
      "rejects a retained service draft on %s",
      async (mode) => {
        const now = vi.spyOn(Date, "now");
        try {
          const { click, get, c, detail } = await setup(
            mode === "expiry" ? "expiring" : "service",
          );
          click("open");
          click("hours");
          click("ask");
          const action = get("contact");
          if (mode === "revision") {
            detail.revision = { number: 2, id: "next" };
            await c.select(place);
          }
          if (mode === "locale") c.changeLocale("en");
          if (mode === "owner") {
            expect(() =>
              c.setOwner({
                ...owner,
                modules: { ...owner.modules, marketplace: false },
              }),
            ).toThrow("EXPLORE_SCOPE_CHANGED");
            expect(() => c.setOwner(owner)).toThrow("EXPLORE_SCOPE_CHANGED");
          }
          if (mode === "expiry") now.mockReturnValue(Date.now() + 6000);
          if (mode === "change") get("day").value = "2099-07-11";
          action.listeners.get("click")!();
          expect(c.opened).toEqual([]);
        } finally {
          now.mockRestore();
        }
      },
    );
  });
  it("opens a priced item, requests measurements locally, and restores the same card and scroll", async () => {
    const { c, click, get, enter, all, controls } = await setup();
    expect(c.overviewCards().map((o) => o.id)).toEqual(["offer", "vase"]);
    const origin = get("open");
    c.setReadingScroll(57);
    click("open");
    expect(controls().some((el) => el.tagName === "img")).toBe(false);
    expect(get("title").textContent).toBe("Jarra <Maré>");
    enter("0");
    expect(c.readLocalEstimate()).toBeUndefined();
    enter("1.5");
    expect(c.readLocalEstimate()).toBeUndefined();
    enter("9999999999999999999");
    expect(c.readLocalEstimate()).toBeUndefined();
    enter("3");
    const estimate = c.readLocalEstimate()!;
    expect(estimate.text).toContain("38,70");
    expect(estimate.text).toContain("3 ×");
    click("topic", 1);
    click("ask");
    const text = get("draft").textContent;
    expect(text).toContain("Jarra <Maré>");
    expect(text).toContain("medidas");
    expect(text).toContain("3");
    expect(text).not.toMatch(/confirmada|38,70|pagamento|desconto/u);
    expect(c.opened).toEqual([]);
    click("return");
    await Promise.resolve();
    expect(c.document.activeElement).toBe(origin);
    expect(c.readingScroll()).toBe(57);
    expect(estimate.signal.aborted).toBe(true);
    expect(all("draft")).toEqual([]);
    click("open", 1);
    expect(get("title").textContent).toBe("Vaso Duna");
    expect(controls().some((el) => el.type === "number")).toBe(false);
    click("ask");
    expect(get("draft").textContent).not.toMatch(/quantidade|Jarra|R\$/iu);
    expect(c.snapshot().detailRequests).toBe(1);
  });
  it.each(["mismatch", "denied", "whatsapp"])(
    "leaves the shop readable without an authorized seller on %s",
    async (mode) => {
      const { click, all, c } = await setup(mode);
      click("open");
      expect(all("ask")).toEqual([]);
      c.click("whatsapp:+12025550124");
      expect(c.opened).toEqual([]);
    },
  );
  it.each(["duplicate-product", "duplicate", "expired", "offers", "unpriced"])(
    "never estimates a product without its own eligible price on %s",
    async (mode) => {
      const { c, click, controls } = await setup(mode);
      const rows = c.overviewCards();
      expect(rows.length).toBe(mode === "duplicate-product" ? 1 : 2);
      expect(rows.some((o) => o.text.includes("12,90"))).toBe(false);
      click("open");
      expect(controls().some((el) => el.type === "number")).toBe(false);
      expect(c.readLocalEstimate()).toBeUndefined();
    },
  );
  it.each(["partial", "empty", "off"])(
    "allows the registered seller alone without a catalog on %s",
    async (mode) => {
      const { all, c } = await setup(mode);
      for (const key of ["open", "ask", "draft"]) expect(all(key)).toEqual([]);
      expect(c.openCurrentOffers()).toBe(false);
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.overviewCards()).toEqual([]);
      expect(c.opened).toEqual([]);
      c.clickRail("whatsapp:+12025550124");
      expect(c.opened).toEqual([
        {
          url: "https://wa.me/12025550124",
          target: "_blank",
          features: "noopener,noreferrer",
        },
      ]);
    },
  );
  it.each(["revoked", "restored"])(
    "invalidates a catalogless contact when map is %s",
    async (mode) => {
      const { c } = await setup("empty");
      expect(() =>
        c.setOwner({ ...owner, modules: { ...owner.modules, map: false } }),
      ).toThrow("EXPLORE_SCOPE_CHANGED");
      if (mode === "restored")
        expect(() => c.setOwner(owner)).toThrow("EXPLORE_SCOPE_CHANGED");
      c.clickRail("whatsapp:+12025550124");
      c.click("whatsapp:+12025550124");
      expect(c.opened).toEqual([]);
    },
  );
  it.each(["foreign", "outside"])(
    "blocks an unproven shop on %s",
    async (mode) => {
      const { all, c } = await setup(mode);
      expect(all("open")).toEqual([]);
      expect(c.openCurrentOffers()).toBe(false);
      c.clickRail("whatsapp:+12025550124");
      c.click("whatsapp:+12025550124");
      expect(c.opened).toEqual([]);
    },
  );
  it("keeps offers separate without inventing variants and invalidates a stale draft on a module change", async () => {
    const { click, get, c, enter, all } = await setup("lots");
    expect(c.overviewCards().map((o) => o.id)).toEqual([
      "offer",
      "second",
      "vase",
    ]);
    click("open", 1);
    enter("2");
    const estimate = c.readLocalEstimate()!;
    expect(estimate.text).toContain("33,00");
    click("ask");
    const old = get("contact");
    expect(() =>
      c.setOwner({
        ...owner,
        modules: { ...owner.modules, marketplace: false },
      }),
    ).toThrow("EXPLORE_SCOPE_CHANGED");
    expect(() => c.setOwner(owner)).toThrow("EXPLORE_SCOPE_CHANGED");
    old.listeners.get("click")!();
    expect(estimate.signal.aborted).toBe(true);
    expect(c.opened).toEqual([]);
    expect(all("draft")).toEqual([]);
  });
  it("refuses a detached shop contact after a destination round trip", async () => {
    const { c, click, enter, get, all } = await setup();
    click("open");
    enter("2");
    const estimate = c.readLocalEstimate()!;
    click("ask");
    const old = get("contact");
    c.changeDestination("other");
    c.changeDestination(owner.id);
    old.listeners.get("click")!();
    expect(estimate.signal.aborted).toBe(true);
    expect(c.opened).toEqual([]);
    expect(all("draft")).toEqual([]);
  });
  it("discards an expired offer, allows Back and keeps the next unpriced piece readable", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      const { c, click, enter, all, get } = await setup("expiring");
      click("open");
      enter("2");
      const estimate = c.readLocalEstimate()!;
      click("ask");
      const old = get("contact");
      vi.advanceTimersByTime(5010);
      old.listeners.get("click")!();
      expect(estimate.signal.aborted).toBe(true);
      expect(all("contact")).toEqual([]);
      expect(c.opened).toEqual([]);
      click("return");
      await Promise.resolve();
      expect(c.overviewCards().map((o) => o.id)).toEqual(["vase"]);
      click("open");
      expect(get("title").textContent).toBe("Vaso Duna");
    } finally {
      vi.useRealTimers();
    }
  });
  it("revokes estimates when the reviewer changes places, revisions or language", async () => {
    const { c, click, get, enter, detail } = await setup();
    click("open");
    enter("2");
    click("ask");
    const stale = get("contact"),
      estimate = c.readLocalEstimate()!;
    detail.revision = { number: 2, id: "revision-2" };
    await c.select(place);
    stale.listeners.get("click")!();
    expect(estimate.signal.aborted).toBe(true);
    click("open");
    enter("2");
    const next = c.readLocalEstimate()!;
    c.changeLocale("en");
    expect(c.readLocalEstimate()).toBeUndefined();
    expect(next.signal.aborted).toBe(true);
    expect(c.opened).toEqual([]);
  });
});

describe("tour inquiry on a published place", () => {
  const { owner, place, consumer } = inquiryFixture("coast", "tours");
  const scheduled = {
    id: "itinerary",
    productId: "coastal",
    name: "Passeio de teste",
    description: "Informações do operador",
    price: { currency: "BRL", minorUnits: 2345 },
    salesEndsAt: "2099-03-01T11:50:00Z",
    experienceStartsAt: "2099-03-06T02:30:00Z",
    experienceEndsAt: "2099-03-06T06:40:00+02:00",
  };
  async function setup(mode = "ready", offer = scheduled) {
    const raw = canonicalDetail("coast");
    const published = {
      ...raw,
      profile: {
        ...raw.profile,
        categoryId: "tours",
        destinationId: owner.id,
        name: "Volta à ilha",
        location: { ...raw.profile.location, ...owner.center },
        contact: { whatsapp: "+12025550124" },
        capabilities: ["whatsapp", "offers"],
      },
      actions: {
        ...raw.actions,
        destinationId: owner.id,
        businessId: mode === "foreign" ? "another" : place.businessId,
        secondaryActions: [
          {
            id: "offers",
            value: "place-action:offers:coast",
            label: "Ofertas",
            availability: "available",
            disabled: mode === "disabled",
          },
          contactOption(mode),
        ],
      },
      partial: {
        actions: "ready",
        commerce: mode === "partial" ? "unavailable" : "ready",
      },
      commerce: {
        products: [
          {
            id: "coastal",
            name: "Roteiro da costa",
            description: "Mar e ilha",
          },
        ],
        offers:
          mode === "duplicate"
            ? [offer, offer]
            : mode === "second-departure"
              ? [
                  offer,
                  {
                    ...offer,
                    id: "later",
                    salesEndsAt: "2099-03-03T20:00:00Z",
                    experienceStartsAt: "2099-03-07T14:00:00Z",
                    experienceEndsAt: "2099-03-07T18:00:00Z",
                  },
                ]
              : [offer],
      },
    };
    const c = consumer(() => published);
    const ui = inquiryControls(c, "tourInquiry");
    await c.select(place);
    return {
      ...ui,
      day: (value: string) => ui.fill("arrival", value),
      published,
    };
  }
  it("previews only the preferred day and group, keeping the offer optional, and restores focus", async () => {
    const { c, click, get, all, day } = await setup();
    const trigger = get("open");
    click("open");
    expect(all("day")).toHaveLength(5);
    expect(all("time")).toHaveLength(0);
    expect(get("review").disabled).toBe(true);
    day("2099-02-29");
    expect(get("review").disabled).toBe(true);
    day("2000-01-01");
    expect(get("review").disabled).toBe(true);
    click("day");
    expect(get("day").getAttribute("aria-pressed")).toBe("true");
    expect(get("review").disabled).toBe(false);
    day("2099-03-05");
    click("more");
    get("option").value = get("offer").value;
    get("option").listeners.get("change")!();
    click("review");
    const text = get("draft").textContent ?? "";
    for (const word of [
      "Volta à ilha",
      "Passeio de teste",
      "2 pessoas",
      "embarque",
      "maré",
      "vagas",
    ])
      expect(text).toContain(word);
    expect(text).not.toMatch(
      /R\$|11:50|23:30|reserva confirmada|ingresso|noites/iu,
    );
    click("edit");
    expect(get("arrival").value).toBe("2099-03-05");
    click("return");
    await Promise.resolve();
    expect(c.document.activeElement).toBe(trigger);
    expect(c.opened).toEqual([]);
  });
  it("keeps a group quote out of the WhatsApp draft for three people", async () => {
    const { c, click, get, day } = await setup("ready", {
      ...scheduled,
      name: "Volta privativa",
      description: "Preço para o grupo de até quatro pessoas",
      price: { minorUnits: 42000, currency: "BRL" },
    });
    click("open");
    day("2099-03-05");
    click("more");
    click("more");
    get("option").value = get("offer").value;
    get("option").listeners.get("change")!();
    click("review");
    const draft = get("draft").textContent ?? "";
    expect(draft).toContain("3 pessoas");
    expect(draft).toContain("Volta privativa");
    expect(draft).not.toMatch(/420|1\.?260|R\$|por pessoa|total/iu);
    expect(c.readLocalEstimate()).toBeUndefined();
    expect(c.opened).toEqual([]);
  });
  it("keeps a published overnight schedule in the destination zone, separate from sales and estimates", async () => {
    const { c } = await setup();
    c.click("place-action:offers:coast");
    const text = c.messages.at(-1)?.description;
    for (const value of ["05/03/2099", "06/03/2099", "23:30", "01:40", "23,45"])
      expect(text).toContain(value);
    expect(text).not.toMatch(/11:50|08:50|por pessoa/iu);
    expect(c.readLocalEstimate()).toBeUndefined();
    expect(
      Array.from(
        c.document
          .getElementById("assistant-category-results-message")!
          .querySelectorAll("*"),
      ).some((el) => el.className === "md-place-catalog-estimate"),
    ).toBe(false);
    expect(c.opened).toEqual([]);
  });
  it.each([
    "2099-03-06T02:30:00",
    "2099-02-29T02:30:00Z",
    "2099-03-06T06:30:00Z",
  ])("leaves departure unconfirmed for %s", async (experienceStartsAt) => {
    const { c } = await setup("ready", { ...scheduled, experienceStartsAt });
    c.click("place-action:offers:coast");
    const text = c.messages.at(-1)?.description;
    expect(text).toContain("Horário a confirmar");
    expect(text).not.toMatch(/\d\d:\d\d/u);
  });
  it.each(["foreign", "mismatch", "partial", "disabled", "duplicate"])(
    "separates published offers and contact on %s",
    async (mode) => {
      const { all, click, c } = await setup(mode);
      if (mode === "foreign" || mode === "mismatch")
        expect(all("open")).toEqual([]);
      else {
        click("open");
        expect(all("offer")).toEqual([]);
      }
      expect(c.opened).toEqual([]);
    },
  );
  it("invalidates a pending draft on the round trip through another owner", async () => {
    const { c, click, get, day, all } = await setup();
    click("open");
    day("2099-03-05");
    click("review");
    const stale = get("contact");
    c.changeDestination("other");
    c.changeDestination(owner.id);
    stale.listeners.get("click")!();
    expect(all("draft")).toEqual([]);
    expect(c.opened).toEqual([]);
  });
  it("asks about one product across two departures without selecting a slot", async () => {
    const now = vi.spyOn(Date, "now");
    try {
      const { c, all, get, click, day } = await setup("second-departure");
      click("open");
      expect(all("offer")).toHaveLength(1);
      get("option").value = get("offer").value;
      get("option").listeners.get("change")!();
      now.mockReturnValue(Date.parse(scheduled.salesEndsAt));
      day("2099-03-09");
      expect(get("review").disabled).toBe(false);
      click("review");
      expect(get("draft").textContent).toContain(scheduled.name);
      expect(get("draft").textContent).not.toMatch(/\d\d:\d\d|R\$/u);
      expect(c.opened).toEqual([]);
    } finally {
      now.mockRestore();
    }
  });
  it("revokes the selected option at its sale deadline before contact", async () => {
    const now = vi.spyOn(Date, "now");
    try {
      const { click, day, c, get } = await setup();
      click("open");
      get("option").value = get("offer").value;
      get("option").listeners.get("change")!();
      day("2099-03-05");
      click("review");
      now.mockReturnValue(Date.parse(scheduled.salesEndsAt));
      click("contact");
      expect(c.opened).toEqual([]);
      expect(get("draft").textContent).not.toContain("11:50");
    } finally {
      now.mockRestore();
    }
  });
});

describe("restaurant inquiry from the published sheet", () => {
  const { owner, place, consumer } = inquiryFixture("cais", "restaurants");
  async function setup(mode = "ready") {
    const raw = canonicalDetail("cais");
    const item = {
      id: "m1",
      name: "Moqueca <teste>",
      description: "Coentro",
      available: true,
      price: { minorUnits: 9100, currency: "BRL" },
      mediaId: null,
      tags: [],
      allergens: ["Peixe"],
    };
    const published = {
      ...raw,
      profile: {
        ...raw.profile,
        categoryId: mode === "other" ? "beaches" : "restaurants",
        destinationId: owner.id,
        name: "Casa do Cais",
        location: { ...raw.profile.location, ...owner.center },
        contact: { whatsapp: "+12025550124" },
        capabilities: ["whatsapp", "menu"],
        openingHours: {
          timezone: "America/Bahia",
          days: [
            {
              day: "monday",
              closed: false,
              periods: [{ opensAt: "18:00", closesAt: "22:30" }],
            },
          ],
        },
      },
      actions: {
        ...raw.actions,
        destinationId: owner.id,
        secondaryActions: [
          {
            id: "menu",
            value: "place-action:menu:cais",
            label: "Cardápio",
            availability: "available",
            disabled: mode === "disabled",
          },
          contactOption(mode),
        ],
      },
      commerce: {
        offers: [],
        menu: {
          id: "menu-cais",
          name: "Cardápio",
          description: "",
          categories: [
            {
              id: "main",
              name: "Pratos",
              items: [
                item,
                { ...item, id: "no", name: "Ausente", available: false },
                {
                  ...item,
                  id: "corrupt",
                  name: "Inválido",
                  price: { currency: "?", minorUnits: -1 },
                },
              ],
            },
            {
              id: "dessert",
              name: "Sobremesas",
              items: [{ ...item, id: "m2", name: "Cacau" }],
            },
            { id: "none", name: "Vazia", items: [] },
          ],
        },
      },
      partial: {
        actions: "ready",
        commerce: mode === "partial" ? "unavailable" : "ready",
      },
    };
    const legacy = mode === "legacy";
    if (legacy) {
      published.profile.destinationId = published.actions.destinationId =
        "morro-de-sao-paulo";
      Object.assign(published.profile.location, raw.profile.location);
      published.commerce.menu.categories[0]!.items.pop();
    }
    const c = legacy
      ? actualPlaceDetailConsumer("pt", () => published)
      : consumer(() => published);
    await c.select(
      legacy
        ? { ...canonicalLocation("cais"), category: "restaurants" }
        : place,
    );
    return inquiryControls(c, "table");
  }
  it("retains the legacy Morro menu without enabling a table request", async () => {
    const { c, all } = await setup("legacy");
    expect(all("open")).toEqual([]);
    c.click("place-action:menu:cais");
    expect(c.messages.at(-1)?.description).toContain("Moqueca <teste> — R$");
  });
  it("projects only available dishes per published category and allows a local question", async () => {
    const { c, get, click, all } = await setup();
    expect(all("group").map((el) => el.textContent)).toEqual([
      "Pratos",
      "Sobremesas",
    ]);
    expect(all("dish").map((el) => el.textContent)).toEqual([
      "Moqueca <teste>",
    ]);
    expect(get("price").textContent).toContain("91,00");
    all("group")[1]!.listeners.get("click")!();
    expect(get("dish").textContent).toBe("Cacau");
    click("ask");
    expect(get("ask").getAttribute("aria-pressed")).toBe("true");
    expect(c.opened).toEqual([]);
  });
  it("asks for a local day, time and party without promising a slot and restores the trigger", async () => {
    const { c, get, click, fill, all } = await setup();
    const trigger = get("open");
    click("ask");
    click("open");
    expect(get("time").type).toBe("time");
    expect(get("review").disabled).toBe(true);
    fill("arrival", "2000-01-01");
    fill("time", "19:35");
    expect(get("review").disabled).toBe(true);
    fill("arrival", "2099-08-04");
    expect(get("schedule").textContent).toBe("Horário a confirmar");
    fill("arrival", "2099-08-03");
    expect(get("schedule").textContent).toContain("18:00–22:30");
    fill("time", "24:01");
    expect(get("review").disabled).toBe(true);
    fill("time", "19:35");
    click("more");
    click("review");
    const draft = get("draft").textContent ?? "";
    for (const part of [
      "Casa do Cais",
      "19:35",
      "3 pessoas",
      "Moqueca <teste>",
    ])
      expect(draft).toContain(part);
    expect(draft).not.toMatch(/R\$|confirmada|pagamento|noites/iu);
    click("edit");
    expect(get("time").value).toBe("19:35");
    click("return");
    await Promise.resolve();
    expect(c.document.activeElement).toBe(trigger);
    expect(all("draft")).toEqual([]);
    expect(c.opened).toEqual([]);
  });
  it.each(["partial", "disabled", "mismatch", "other"])(
    "keeps menu and table authorities separate on %s",
    async (mode) => {
      const { all, c } = await setup(mode);
      expect(all("open")).toHaveLength(
        ["partial", "disabled"].includes(mode) ? 1 : 0,
      );
      expect(all("dish")).toHaveLength(mode === "mismatch" ? 1 : 0);
      expect(all("ask")).toHaveLength(0);
      expect(c.opened).toEqual([]);
    },
  );
  it("drops the request on a destination round trip before the contact can open", async () => {
    const { c, get, all, click, fill } = await setup();
    click("open");
    fill("arrival", "2099-08-03");
    fill("time", "18:35");
    click("review");
    const pending = get("contact");
    c.changeDestination("other");
    c.changeDestination(owner.id);
    pending.listeners.get("click")!();
    expect(c.opened).toEqual([]);
    expect(all("draft")).toEqual([]);
  });
});

describe("canonical detail keyboard navigation", () => {
  it("preserves focus on the current published heading when loading finishes", async () => {
    const c = actualPlaceDetailConsumer("pt", (id) => canonicalDetail(id));
    await c.select(canonicalLocation("place-a"));
    const heading = c.document.activeElement as HTMLElement;
    expect(heading.className).toBe("md-assistant-place-detail-title");
    expect(heading.tabIndex).toBe(-1);
  });
  it("moves focus off the marker while loading and respects subsequent navigation", async () => {
    const c = actualPlaceDetailConsumer("pt", (id) => canonicalDetail(id));
    const marker = c.document.createElement("button");
    marker.className = "morro-explore-marker";
    marker.dataset.markerId = "place-a";
    marker.focus();
    const pending = c.select(canonicalLocation("place-a"));
    const message = c.document.getElementById(
      "assistant-category-results-message",
    );
    expect(message).not.toBeNull();
    expect(c.document.activeElement).toBe(message);
    expect(message?.tabIndex).toBe(-1);
    const close = c.document.createElement("button");
    close.focus();
    await pending;
    expect(c.document.activeElement).toBe(close);
  });
});

describe("canonical command lookup causality", () => {
  const catalogConsumer = (
    getDetail: Parameters<typeof actualPlaceDetailConsumer>[1] = (id) =>
      canonicalDetail(id),
  ) => actualPlaceDetailConsumer("pt", getDetail, undefined, false, true);
  it("assistant map marker return", async () => {
    const c = catalogConsumer();
    const release = c.holdCatalog();
    const pending = c.execute({ type: "show_all_locations" });
    release([canonicalLocation("place-a")]);
    expect(await pending).toBe(true);
    const marker = () =>
      Array.from(
        c.document.querySelectorAll<HTMLElement>(".morro-explore-marker"),
      ).find((el) => el.dataset.canonicalPlaceId === "place-a")!;
    expect(marker().dataset.canonicalPlaceId).toBe("place-a");
    const original = marker();
    original.focus();
    await c.execute({
      type: "select_place_id",
      placeId: "place-a",
      origin: "marker",
    });
    expect(c.snapshot().detailRequests).toBe(1);
    Object.assign(c.document, { activeElement: c.document.body });
    c.back();
    await vi.waitFor(() => expect(marker()).not.toBe(original));
    await vi.waitFor(() =>
      expect(c.document.activeElement === marker()).toBe(true),
    );
  });
  it.each(["command", "filter"])(
    "preserves a newer cluster over a pending catalog %s",
    async (kind) => {
      const c = catalogConsumer();
      await c.execute({ type: "open_category", category: "beaches" });
      await vi.waitFor(() => expect(c.snapshot().mapCalls).toBeGreaterThan(0));
      const members = [canonicalLocation("a"), canonicalLocation("b")];
      c.setLocations(members);
      const release = c.holdCatalog();
      const pending =
        kind === "command"
          ? c.execute({ type: "show_all_locations" })
          : c.applyFilter(
              getV1ExploreSubcategoryOptions("beaches", "pt").find(
                (row) => row.action === "all",
              )!,
            );
      c.openMembers(members);
      const before = c.snapshot();
      release([canonicalLocation("new")]);
      await pending;
      expect(c.snapshot()).toEqual(before);
      expect(
        c.document
          .getElementById("assistant-category-results")
          ?.getAttribute("aria-label"),
      ).toBe("2 places");
    },
  );
  it("preserves a newer cluster over pending nearby geolocation", async () => {
    const c = catalogConsumer();
    await c.execute({ type: "open_category", category: "beaches" });
    const members = [canonicalLocation("a"), canonicalLocation("b")];
    c.setLocations(members);
    const release = c.holdPosition();
    const pending = c.applyFilter(
      getV1ExploreSubcategoryOptions("beaches", "pt").find(
        (row) => row.action === "nearby",
      )!,
    );
    await vi.waitFor(() => expect(c.snapshot().positionRequests).toBe(1));
    c.openMembers(members);
    const before = c.snapshot();
    release();
    await pending;
    expect(c.snapshot()).toEqual(before);
    expect(
      c.document
        .getElementById("assistant-category-results")
        ?.getAttribute("aria-label"),
    ).toBe("2 places");
  });
  it("resolves shared IDs only from the published destination catalog", async () => {
    const consumer = catalogConsumer();
    const release = consumer.holdCatalog();
    consumer.setLocations([canonicalLocation("place-legacy")], true);
    const pending = consumer.execute({
      type: "select_place_id",
      placeId: "place-legacy",
      origin: "share",
    });
    expect(consumer.snapshot().detailRequests).toBe(0);
    release([
      { ...canonicalLocation("place-legacy"), destinationId: "itacare" },
      {
        ...canonicalLocation("place-public"),
        destinationId: "morro-de-sao-paulo",
      },
    ]);
    expect(await pending).toBe(false);
    expect(consumer.snapshot().detailRequests).toBe(0);
    expect(
      await consumer.execute({
        type: "select_place_id",
        placeId: "place-public",
        origin: "share",
      }),
    ).toBe(true);
    expect(consumer.snapshot().detailRequests).toBe(1);
  });

  it.each([false, true])(
    "preserves discovery for exact ID (initial=%s)",
    async (initial) => {
      const consumer = catalogConsumer();
      const release = consumer.holdCatalog();
      const location = canonicalLocation("place-a");
      consumer.setLocations([location, canonicalLocation("peer")], initial);
      const pending = consumer.execute({
        type: "select_place_id",
        placeId: "place-a",
      });
      expect(consumer.snapshot().detailRequests).toBe(1);
      expect(await pending).toBe(true);
      expect(consumer.getLocations()).toHaveLength(2);
      release([]);
    },
  );
  it("waits for the catalog only when the requested canonical ID is unknown", async () => {
    const consumer = catalogConsumer();
    const release = consumer.holdCatalog();
    const pending = consumer.execute({
      type: "select_place_id",
      placeId: "place-new",
    });
    expect(consumer.snapshot().detailRequests).toBe(0);
    release([canonicalLocation("place-new")]);
    expect(await pending).toBe(true);
    expect(consumer.snapshot().detailRequests).toBe(1);
  });
  it("rebinds Back on a locale change without repeating the empty surf filter", () => {
    const ast = ts.createSourceFile(
      "explore-locations-control.ts",
      readFileSync(
        new URL("./explore-locations-control.ts", import.meta.url),
        "utf8",
      ),
      ts.ScriptTarget.Latest,
    );
    const declarations: string[] = [];
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        [
          "renderContextualRail",
          "refreshableCategory",
          "discoveryFor",
          "renderFlow",
          "renderPlaces",
          "catalogCleanups",
          "clearCatalogControls",
          "localeObserver",
        ].includes(node.name.getText(ast))
      )
        declarations.push(`const ${node.getText(ast)};`);
      if (ts.isFunctionDeclaration(node) && node.name?.text === "renderFilters")
        declarations.push(node.getText(ast));
      ts.forEachChild(node, visit);
    };
    visit(ast);
    const dependencies = {
      normalizeAssistantVoiceLanguage,
      getV1ExploreLabel,
      getV1ExploreUiCopy,
      getV1ExploreSubcategoryOptions,
      mergeDiscovery,
      selectedDiscovery,
      discoveryOptionsForRail,
      filterNotice,
      createExploreLocationDetailsCommand,
    };
    const body = `
    const noop = () => {};
    class Node {
      dataset = {};
      classList = { add: noop, remove: noop };
      isConnected = true;
      children = [];
      setAttribute(name, value) { this[name] = value; }
      removeAttribute(name) { delete this[name]; }
      appendChild(el) { this.children.push(el); }
      replaceChildren(...els) { this.children = els; }
      addEventListener() {}
      querySelector() { return null; }
      focus() {document.activeElement=this;}
    }
    const HTMLElement = Node, area = new Node();
    const document = { documentElement: { lang: "pt-BR" }, createElement: () => new Node(), getElementById: () => null };
    const MutationObserverCtor = class { constructor(cb) { this.change = cb; } };
    const currentLocale = () => normalizeAssistantVoiceLanguage(document.documentElement.lang);
    const discoveryOptions=[],nearbyOrder=undefined;
    const scope = { destinationId: "itacare" };
    const contextualRailBack = new Node(), contextualRailScroll = new Node(), contextualRail = new Node();
    contextualRail.lastElementChild = contextualRailBack;
    const ASSISTANT_FLOW_RESULTS_ID = "results", ASSISTANT_FLOW_MESSAGE_ID = "message";
    const assistantMessagesArea = () => area, runtimeLocations = () => [{tags:["surf","mergulho","sunset","familiar","estrutura"]}];
    const hideMainMenu = noop, clearExploreRuntimeStatus = noop, emitStateChange = noop, focusPlaceList = first=>first?.focus();
    const bindContextualSheet = noop, returnPremiumDetailActions = noop, layoutPremiumDetailActions = noop;
    const refreshCategoryPresentation = noop, destroyed = false;
    const activeCategory = { value: "beaches", label: "Praias" };
    let placeReturnLocations, placeReturnCriteria, placeReturnMessage, placeReturnIsSearch, refreshSearchPage;
    let activeStage, activePlace, activePlaceLocation, activePlaceActionValues, restoreCurrentFlow, markerReturn;
    let contextualRailEpoch = 0, interactionGeneration = 0, refreshMarkerList, exploreRuntimeStatusDescriptor;
    let mapWrites = 0;
    const renderLocationsOnMap = () => { mapWrites++; };
    ${declarations.join("\n")}
    renderPlaces([], "Para surf", [{ kind: "category", value: "beaches" }, { kind: "filter", value: "surf" }]);
    if(document.activeElement!==contextualRailBack)throw Error("Empty results lost Back focus");
    const event = { stopImmediatePropagation: noop };
    const old = contextualRailBack.onclick;
    document.documentElement.lang = "he-IL";
    localeObserver.change([{ attributeName: "lang" }]);
    old(event);
    const before = { stage: activeStage, writes: mapWrites, back: contextualRailBack.title };
    contextualRailBack.onclick(event);
    return { before, stage: activeStage, category: activeCategory.value,
      options: contextualRailScroll.children.map(b => b.dataset.value), writes: mapWrites };`;
    const js = ts.transpileModule(body, {
      compilerOptions: { target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const run = compileFunction(js, Object.keys(dependencies)) as (
      ...values: unknown[]
    ) => unknown;
    expect(run(...Object.values(dependencies))).toEqual({
      before: {
        stage: "places",
        writes: 1,
        back: getV1ExploreLabel("back", "he"),
      },
      stage: "filters",
      category: "beaches",
      options: getV1ExploreSubcategoryOptions("beaches", "he", "itacare")
        .filter(({ action }) => action !== "back-menu")
        .map(({ value }) => value),
      writes: 2,
    });
  });
  it.each(["pt", "en", "es", "he"] as const)(
    "reports an empty governed category only while Back is the sole choice (%s)",
    (locale) => {
      const owner = {
        id: "itacare",
        center: { latitude: -14.28, longitude: -38.99 },
        radiusMeters: 3000,
        modules: { map: true },
      };
      const c = actualPlaceDetailConsumer(
        locale,
        () => null,
        undefined,
        true,
        true,
        owner,
      );
      expect(c.openCategory("nightlife")).toBe(true);
      const message = () =>
        c.document.getElementById("assistant-category-results-message")!;
      expect(c.flow().map((o) => o.value)).toEqual(["voltar_menu"]);
      expect(
        c.document.activeElement?.getAttribute("data-value") ??
          (c.document.activeElement as HTMLElement)?.dataset.value,
      ).toBe("voltar_menu");
      expect(c.presenter().contextualState).toBe("no_results");
      expect(c.presenter().contextualCta).toBeUndefined();
      expect(c.presenter().contextualVoiceCopy).toBe(message().textContent);
      expect(message().textContent).toContain(
        { pt: "no catálogo", en: "catalog", es: "catálogo", he: "בקטלוג" }[
          locale
        ],
      );
      c.setDiscoveryOptions([
        {
          category: "nightlife",
          destinationId: owner.id,
          ...owner.center,
          name: "Ponto",
          sourceReference: "osm:node:901",
          approximate: false,
          positionKind: "node",
          label: "Ponto",
          value: "itacare:osm:node:901",
          action: "source",
          select: vi.fn(),
        },
      ]);
      expect(c.presenter().contextualState).toBe("category_selected");
      expect(c.flow().map((o) => o.value)).toEqual([
        "proximo",
        "ver todos",
        "voltar_menu",
      ]);
      if (locale === "pt") {
        expect(getV1ExploreUiCopy(locale).filtersPrompt("Lojas", 1)).toContain(
          "1 local.",
        );
        expect(
          getV1ExploreUiCopy(locale).filterFound("Lojas", 1, "Roupas"),
        ).toContain("1 opção para");
      }
      c.setDiscoveryOptions([]);
      expect(c.presenter().contextualState).toBe("no_results");
    },
  );
  it("keeps the category count, source-only selection and back navigation aligned when discovery arrives late", async () => {
    const owner = {
      id: "itacare",
      center: { latitude: -14.28, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { map: true },
    };
    const consumer = actualPlaceDetailConsumer(
      "pt",
      () => null,
      undefined,
      true,
      true,
      owner,
    );
    const select = vi.fn();
    const choices = Array.from({ length: 7 }, (_, i) => ({
      category: "beaches",
      destinationId: owner.id,
      ...owner.center,
      name: "Praia " + i,
      sourceReference: "osm:node:" + (i + 1),
      approximate: false,
      positionKind: "node" as const,
      label: "Praia " + i + " · Dados não verificados",
      value: "itacare:osm:node:" + (i + 1),
      action: "source" as const,
      select,
    }));
    consumer.setDiscoveryOptions(choices);
    const closeGroup = consumer.openMembers(choices.slice(0, 2));
    expect(consumer.readState().locationCount).toBe(2);
    expect(consumer.getDiscoveryMembers()).toEqual(choices);
    closeGroup();
    consumer.setDiscoveryOptions([]);
    expect(consumer.openCategory("beaches")).toBe(true);
    await consumer.execute({ type: "show_all" });
    expect(consumer.readState().locationCount).toBe(0);
    consumer.setDiscoveryOptions([
      ...choices,
      { ...choices[0]!, destinationId: "ilheus", value: "ilheus:osm:node:1" },
      { ...choices[0]!, category: "hotels", value: "hotel" },
    ]);
    expect(consumer.readState().locationCount).toBe(7);
    expect(consumer.presenter().contextualState).toBe("results_found");
    expect(
      consumer
        .flow()
        .slice(0, -1)
        .map((x) => x.value),
    ).toEqual(choices.map((x) => x.value));
    consumer.clickFlow(choices[2]!.value);
    expect(select).toHaveBeenCalledOnce();
    expect(consumer.snapshot().detailRequests).toBe(0);
    expect(consumer.getLocations()).toHaveLength(0);
    consumer.clickFlow("voltar_filtros");
    expect(consumer.readState().stage).toBe("filters");
    expect(consumer.readState().locationCount).toBe(7);
    expect(consumer.flow().map((x) => x.value)).toEqual([
      "proximo",
      "ver todos",
      "voltar_menu",
    ]);
    await consumer.applyFilter(
      getV1ExploreSubcategoryOptions("beaches", "pt", owner.id).find(
        (o) => o.action === "filter",
      )!,
    );
    expect(consumer.readState().locationCount).toBe(0);
    expect(consumer.flow().map((x) => x.value)).toEqual(["voltar_filtros"]);
    await consumer.execute({ type: "show_all" });
    expect(consumer.readState().locationCount).toBe(7);
    consumer.setDiscoveryOptions([]);
    expect(consumer.readState().locationCount).toBe(0);
    expect(consumer.flow().map((x) => x.value)).toEqual(["voltar_filtros"]);
    expect(consumer.opened).toEqual([]);
    const morro = actualPlaceDetailConsumer("pt", () => null);
    morro.openCategory("beaches");
    const before = morro.readState().locationCount;
    morro.setDiscoveryOptions(choices);
    expect(morro.readState().locationCount).toBe(before);
  });
  it("retains mixed discovery identities when the canonical result shares a name and coordinates", async () => {
    const owner = {
      id: "itacare",
      center: { latitude: -14.28, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { map: true },
    };
    const consumer = actualPlaceDetailConsumer(
      "pt",
      () => null,
      undefined,
      true,
      true,
      owner,
    );
    const canonical = {
      ...canonicalLocation("place-c"),
      ...owner.center,
      destinationId: owner.id,
      category: "hotels",
      name: "Raisis",
    };
    const release = consumer.holdCatalog();
    release([canonical, canonical]);
    const editorial = {
      destinationId: owner.id,
      category: "hotels",
      ...owner.center,
      locale: "pt-br",
      sourceReference: "osm:node:91",
      approximate: false,
      name: "Raisis",
      value: "editorial:itacare:pt-br:osm:node:91",
      label: "Raisis",
      action: "editorial" as const,
      select: vi.fn(),
    };
    const source = {
      ...editorial,
      sourceReference: "osm:node:94",
      positionKind: "node" as const,
      value: "itacare:osm:node:94",
      action: "source" as const,
      name: "Raisis",
      label: "Raisis · Dados não verificados",
      select: vi.fn(),
    };
    consumer.setDiscoveryOptions([
      {
        ...source,
        sourceReference: editorial.sourceReference,
        value: "itacare:osm:node:91",
      },
      editorial,
      source,
      source,
    ]);
    expect(consumer.openCategory("hotels")).toBe(true);
    await consumer.execute({ type: "show_all" });
    expect(consumer.getLocations()).toEqual([
      expect.objectContaining({ placeId: "place-c" }),
    ]);
    expect(consumer.readState().locationCount).toBe(3);
    expect(consumer.getDiscoveryMembers()).toEqual([
      expect.objectContaining({ placeId: "place-c" }),
      editorial,
      source,
    ]);
    const commands = consumer.flow().map((x) => x.value);
    expect(commands).toEqual([
      createExploreLocationDetailsCommand(canonical.name),
      editorial.value,
      source.value,
      "voltar_filtros",
    ]);
    consumer.clickFlow(editorial.value);
    consumer.clickFlow(source.value);
    expect(editorial.select).toHaveBeenCalledOnce();
    expect(source.select).toHaveBeenCalledOnce();
    expect(consumer.snapshot().detailRequests).toBe(0);
    consumer.setDiscoveryOptions([editorial]);
    await consumer.execute({
      type: "show_search_results",
      query: "RÁISIs",
      category: "hotels",
      results: [canonical],
    });
    expect(consumer.readState().locationCount).toBe(2);
    consumer.setDiscoveryOptions([editorial, source]);
    expect(consumer.readState().locationCount).toBe(3);
    expect(consumer.flow().map((x) => x.value)).toEqual([
      ...commands.slice(0, 3),
      "voltar_menu",
    ]);
    await consumer.execute({
      type: "show_search_results",
      query: "",
      results: [canonical, canonical],
    });
    expect(consumer.readState().locationCount).toBe(3);
    expect(consumer.flow().map((x) => x.value)).toEqual([
      ...commands.slice(0, 3),
      "voltar_menu",
    ]);
    consumer.clickFlow(commands[0]!);
    await vi.waitFor(() => expect(consumer.snapshot().detailRequests).toBe(1));
    expect(consumer.opened).toEqual([]);
  });
  it.each(["allowed", "denied", "unavailable", "throw", "stale"] as const)(
    "shares one local ranking and rejects stale GPS (%s)",
    async (mode) => {
      const owner = {
        id: "itacare",
        center: { latitude: -14.28, longitude: -38.99 },
        radiusMeters: 3000,
        modules: { map: true },
      };
      const c = actualPlaceDetailConsumer(
        "pt",
        () => null,
        undefined,
        true,
        true,
        owner,
      );
      const canonical = {
        ...canonicalLocation("canonical"),
        ...owner.center,
        destinationId: owner.id,
      };
      c.holdCatalog()([canonical]);
      const options = Array.from({ length: 14 }, (_, i) => ({
        destinationId: owner.id,
        category: "beaches",
        name: "Beach " + i,
        label: "Beach " + i,
        ...owner.center,
        latitude: owner.center.latitude + (i === 1 ? 0 : i * 0.0001),
        sourceReference: "osm:node:" + (i + 1),
        approximate: false,
        select: vi.fn(),
        ...(i === 0
          ? {
              action: "editorial" as const,
              locale: "pt-br",
              value: "editorial:itacare:pt-br:osm:node:1",
            }
          : {
              action: "source" as const,
              positionKind: "node" as const,
              value: "itacare:osm:node:" + (i + 1),
            }),
      }));
      const editorial = options[0]!;
      c.setDiscoveryOptions(options);
      expect(c.openCategory("beaches")).toBe(true);
      expect(c.snapshot().positionRequests).toBe(0);
      if (mode === "stale") {
        const release = c.holdPosition();
        const pending = c.execute({ type: "show_nearby" });
        await vi.waitFor(() => expect(c.snapshot().positionRequests).toBe(1));
        c.setDiscoveryOptions([editorial]);
        release();
        await pending;
        expect(c.readState().stage).toBe("filters");
        expect(c.getDiscoverySelection()).toEqual([editorial]);
        return;
      }
      if (mode !== "allowed") c.gpsError(mode);
      expect(await c.execute({ type: "show_nearby" })).toBe(true);
      const rows = c.getDiscoveryMembers();
      const expected =
        mode === "allowed" ? options.slice(2).reverse() : options;
      expect(c.getDiscoverySelection()).toEqual(expected);
      expect(rows).toEqual(
        mode === "allowed"
          ? expected
          : [expect.objectContaining({ placeId: "canonical" }), ...options],
      );
      expect(c.readState().locationCount).toBe(rows.length);
      expect(
        c
          .flow()
          .slice(0, -1)
          .map((x) => x.value),
      ).toEqual(
        rows.map((item) =>
          "action" in item
            ? item.value
            : createExploreLocationDetailsCommand(item.name),
        ),
      );
      expect(c.snapshot().detailRequests).toBe(0);
      expect(c.opened).toEqual([]);
    },
  );
  it("projects reported pizza into the same list, count and discovery geometry without upgrading unknown or duplicate points", async () => {
    const owner = {
      id: "itacare",
      center: { latitude: -14.28, longitude: -38.99 },
      radiusMeters: 3000,
      modules: { map: true },
    };
    const c = actualPlaceDetailConsumer(
      "pt",
      () => null,
      undefined,
      true,
      true,
      owner,
    );
    const base = {
      ...owner.center,
      destinationId: owner.id,
      category: "restaurants",
      action: "source" as const,
      positionKind: "node" as const,
      approximate: false,
      sourceReference: "osm:node:10",
      value: "itacare:osm:node:10",
      name: "Local A",
      label: "Local A · Dados não verificados",
      select: vi.fn(),
    };
    const unknown = {
      ...base,
      sourceReference: "osm:node:11",
      value: "itacare:osm:node:11",
      name: "Pizza",
      label: "Pizza · Dados não verificados",
      select: vi.fn(),
    };
    const editorial = {
      ...base,
      action: "editorial" as const,
      locale: "pt-br",
      value: "editorial:itacare:pt-br:osm:node:12",
      sourceReference: "osm:node:12",
      select: vi.fn(),
    };
    const pizza = { ...base, facts: Object.freeze(["cuisine=pizza"]) };
    const duplicate = {
      ...pizza,
      sourceReference: editorial.sourceReference,
      value: "itacare:osm:node:12",
    };
    c.setDiscoveryOptions([unknown, duplicate, editorial]);
    expect(c.openCategory("restaurants")).toBe(true);
    expect(c.flow().map((x) => x.value)).not.toContain("pizza");
    c.setDiscoveryOptions([unknown, duplicate, editorial, pizza]);
    expect(c.flow().map((x) => x.value)).toContain("pizza");
    expect(await c.execute({ type: "apply_option", value: "pizza" })).toBe(
      true,
    );
    expect(c.getDiscoverySelection()).toEqual([pizza]);
    expect(c.getDiscoveryMembers()).toEqual([pizza]);
    expect(c.readState().locationCount).toBe(1);
    expect(c.flow().map((x) => x.value)).toEqual([
      pizza.value,
      "voltar_filtros",
    ]);
    c.clickFlow(pizza.value);
    expect(base.select).toHaveBeenCalledOnce();
    expect(unknown.select).not.toHaveBeenCalled();
    expect(c.snapshot().detailRequests).toBe(0);
    c.setDiscoveryOptions([unknown, editorial]);
    expect(c.readState().locationCount).toBe(0);
    expect(c.flowNotice()).toContain("atributos informados");
    expect(c.flow().map((x) => x.value)).toEqual(["voltar_filtros"]);
    c.setDiscoveryOptions([unknown, editorial, pizza]);
    expect(c.flow().map((x) => x.value)).toEqual([
      pizza.value,
      "voltar_filtros",
    ]);
    await c.execute({ type: "show_all" });
    expect(c.getDiscoveryMembers()).toEqual([unknown, editorial, pizza]);
    expect(c.opened).toEqual([]);
  });
  it("shares every mapped category with the rail without admitting commercial actions", async () => {
    const owner = {
      id: "ilheus",
      center: { latitude: -14.8, longitude: -39.04 },
      radiusMeters: 2000,
      modules: { map: true },
    };
    const consumer = actualPlaceDetailConsumer(
      "pt",
      () => null,
      undefined,
      true,
      true,
      owner,
    );
    const categories = [
      "beaches",
      "hotels",
      "shops",
      "restaurants",
      "nightlife",
      "transport",
      "attractions",
    ];
    const options = categories.map((category, i) => ({
      category,
      destinationId: owner.id,
      name: "Mesmo nome",
      label: "Mesmo nome",
      value: "ilheus:osm:node:" + (i + 1),
      ...owner.center,
      approximate: false,
      sourceReference: "osm:node:" + (i + 1),
      ...(i === 1
        ? { action: "editorial" as const, locale: "pt-br" }
        : { action: "source" as const, positionKind: "node" as const }),
      select: vi.fn(),
    }));
    consumer.setDiscoveryOptions(options);
    for (const option of options) {
      expect(consumer.openCategory(option.category)).toBe(true);
      await consumer.applyFilter(
        getV1ExploreSubcategoryOptions(option.category, "pt", owner.id).find(
          (o) => o.action === "all",
        )!,
      );
      expect(consumer.readState().locationCount).toBe(1);
      expect(consumer.flow().map((o) => o.value)).toEqual([
        option.value,
        "voltar_filtros",
      ]);
      consumer.clickFlow(option.value);
      expect(option.select).toHaveBeenCalledOnce();
      consumer.clickFlow("voltar_filtros");
    }
    expect(consumer.snapshot().detailRequests).toBe(0);
    expect(consumer.opened).toEqual([]);
  });
  it("applies the native all filter to the completed published catalog", async () => {
    const consumer = catalogConsumer();
    expect(
      await consumer.execute({ type: "open_category", category: "beaches" }),
    ).toBe(true);
    const release = consumer.holdCatalog();
    const option = getV1ExploreSubcategoryOptions("beaches", "pt").find(
      (row) => row.action === "all",
    )!;
    const pending = consumer.applyFilter(option);
    expect(consumer.snapshot().stage).toBe("filters");
    release([canonicalLocation("place-new")]);
    await pending;
    expect(consumer.snapshot().stage).toBe("places");
    expect(consumer.getLocations()).toContainEqual(
      expect.objectContaining({ placeId: "place-new" }),
    );
  });
  it("does not install delayed filter results after a newer menu intent", async () => {
    const consumer = catalogConsumer();
    await consumer.execute({ type: "open_category", category: "beaches" });
    const release = consumer.holdCatalog();
    const option = getV1ExploreSubcategoryOptions("beaches", "pt").find(
      (row) => row.action === "all",
    )!;
    const pending = consumer.applyFilter(option);
    await consumer.execute({ type: "back_to_menu" });
    release([canonicalLocation("place-new")]);
    await pending;
    expect(consumer.snapshot().stage).toBe("menu");
  });
  it("does not cancel pending detail when an unknown canonical command cannot apply", async () => {
    let finish!: (value: ReturnType<typeof canonicalDetail>) => void;
    const detail = new Promise<ReturnType<typeof canonicalDetail>>(
      (resolve) => {
        finish = resolve;
      },
    );
    const consumer = catalogConsumer(() => detail);
    const pending = consumer.select(canonicalLocation("place-a"));
    expect(
      await consumer.execute({ type: "select_place_id", placeId: "missing" }),
    ).toBe(false);
    finish(canonicalDetail("place-a", "Still current"));
    await pending;
    expect(consumer.messages.at(-1)?.description).toBe("Still current");
  });
  it.each(["profile", "actions"] as const)(
    "rejects another destination in %s",
    async (field) => {
      const detail = canonicalDetail("place-a");
      detail[field].destinationId = "itacare";
      const consumer = actualPlaceDetailConsumer("pt", () => detail);
      await consumer.select(canonicalLocation("place-a"));
      expect(consumer.rails.at(-1)?.map((row) => row.value)).toEqual([
        "__back_to_places__",
      ]);
    },
  );
});

describe("canonical place action projection fails closed", () => {
  it("hides inferred actions while the projection is pending and when it is absent", async () => {
    let resolveDetail: (value: unknown) => void = () => {};
    const pendingDetail = new Promise<unknown>((resolve) => {
      resolveDetail = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", () => pendingDetail);
    const selection = consumer.select(canonicalLocation("place-a"));
    const visibleValues = () =>
      consumer.rails.at(-1)?.map(({ value }) => value);

    expect(visibleValues()).toEqual(["__back_to_places__"]);
    resolveDetail(null);
    await selection;
    expect(visibleValues()).toEqual(["__back_to_places__"]);
  });

  it("does not infer actions for a canonical source without a usable identity", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () => null);
    await consumer.select({
      name: "Unidentified canonical place",
      category: "beaches",
      latitude: -13.38,
      longitude: -38.91,
      source: "canonical",
    });

    expect(consumer.rails.at(-1)?.map(({ value }) => value)).toEqual([
      "__back_to_places__",
    ]);
  });

  it("retains the legacy action fallback for non-canonical catalog locations", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () => null);
    const catalogPlace = morroV1SearchCatalog.find(
      (item) => item.name === "Primeira Praia",
    )!;
    await consumer.select(catalogPlace);

    expect(consumer.rails.at(-1)?.map(({ value }) => value)).toContain(
      "como chegar",
    );
  });

  it("keeps unregistered tour actions out of the local learn-more response", async () => {
    const c = actualPlaceDetailConsumer("pt", () => null);
    const tour = morroV1SearchCatalog.find((v) => v.category === "tours")!;
    await c.select(tour);
    const before = c.rails.at(-1)?.map((action) => action.value);
    expect(before).toContain("saiba mais");
    c.clickRail("saiba mais");
    const detail = c.events.find(
      (event) => event.type === "morro:assistant-option-selected",
    )?.detail;
    expect(detail?.value).toBe("saiba mais");
    expect(detail?.suppressOptionValues).toEqual(
      expect.arrayContaining([
        "reservar passeio",
        "ver horários",
        "ponto de encontro",
        "whatsapp",
      ]),
    );
    expect(c.opened).toEqual([]);
    expect(c.snapshot().detailRequests).toBe(0);
  });

  it("keeps unavailable photos out of local learn-more options without moving focus", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () => null);
    const place = morroV1SearchCatalog.find(
      (item) => item.name === "Primeira Praia",
    )!;
    await consumer.select(place);
    const trigger = consumer.document.createElement("button");
    trigger.dataset.value = "saiba mais";
    trigger.focus();
    consumer.clickRail("saiba mais");

    const event = consumer.events.find(
      ({ type }) => type === "morro:assistant-option-selected",
    );
    expect(event?.detail.value).toBe("saiba mais");
    expect(event?.detail.suppressOptionValues).toEqual(
      expect.arrayContaining(["ver fotos"]),
    );
    expect(consumer.document.activeElement).toBe(trigger);
    const actions = consumer.rails.at(-1)?.map(({ value }) => value);
    expect(actions).not.toContain("ver fotos");
    expect(actions).toContain("como chegar");
    expect(actions).toContain("__back_to_places__");
  });
});

describe("selected canonical place detail action", () => {
  it.each(["canonical", "catalog"] as const)(
    "restores the selected %s detail after inspecting a marker group",
    async (source) => {
      const consumer = actualPlaceDetailConsumer("pt", () =>
        canonicalDetail("place-a"),
      );
      const location =
        source === "canonical"
          ? canonicalLocation("place-a")
          : morroV1SearchCatalog.find(
              (item) => item.name === "Primeira Praia",
            )!;
      const members = [location, { ...location, name: "Other member" }];
      consumer.setLocations(members);
      await consumer.select(location);
      const message = consumer.document.getElementById(
        "assistant-category-results-message",
      )!;
      const content = Array.from(message.childNodes);
      const area = message.parentNode as HTMLElement;
      area.scrollTop = 37;
      const before = consumer.snapshot();
      const camera = consumer.camera();
      const close = consumer.openMembers(members);
      expect(consumer.snapshot().stage).toBe("places");
      expect(
        consumer.document.getElementById("assistant-category-results"),
      ).not.toBeNull();
      close();
      expect(consumer.snapshot()).toEqual(before);
      expect(consumer.camera()).toEqual(camera);
      const restored = consumer.document.getElementById(message.id)!;
      expect(restored.dataset.messageType).toBe("place-detail");
      expect(restored).toBe(message);
      expect(Array.from(restored.childNodes)).toEqual(content);
      expect(area.scrollTop).toBe(37);
      expect(
        consumer.document.getElementById("assistant-category-results"),
      ).toBeNull();
      expect(consumer.rails.at(-1)).toContainEqual(
        expect.objectContaining({ value: "__back_to_places__" }),
      );
    },
  );

  it("ignores a stale group return after selecting another place", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const a = canonicalLocation("place-a");
    const b = { ...canonicalLocation("place-b"), name: "Other place" };
    consumer.setLocations([a, b]);
    await consumer.select(a);
    const close = consumer.openMembers([a, b]);
    await consumer.select(b);
    const before = consumer.snapshot();
    const message = consumer.document.getElementById(
      "assistant-category-results-message",
    );
    close();
    expect(consumer.snapshot()).toEqual(before);
    expect(
      consumer.document.getElementById("assistant-category-results-message"),
    ).toBe(message);
  });

  it("resumes an unresolved canonical detail without moving the map", async () => {
    let resolveFirst!: (detail: ReturnType<typeof canonicalDetail>) => void;
    const pending = new Promise<ReturnType<typeof canonicalDetail>>(
      (resolve) => {
        resolveFirst = resolve;
      },
    );
    let requests = 0;
    const consumer = actualPlaceDetailConsumer("pt", () =>
      ++requests === 1
        ? pending
        : canonicalDetail("place-a", "Resolved detail"),
    );
    const a = canonicalLocation("place-a");
    const b = { ...a, name: "Other member" };
    consumer.setLocations([a, b]);
    const selection = consumer.select(a);
    await Promise.resolve();
    const close = consumer.openMembers([a, b]);
    resolveFirst(canonicalDetail("place-a", "Response while group is open"));
    await selection;
    const camera = consumer.camera();
    const mapCalls = consumer.snapshot().mapCalls;
    close();
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(requests).toBe(2);
    expect(consumer.snapshot().stage).toBe("detail");
    expect(consumer.snapshot().mapCalls).toBe(mapCalls);
    expect(consumer.camera()).toEqual(camera);
    expect(consumer.messages.at(-1)?.description).toBe("Resolved detail");
  });

  it("restores detail actions in the language chosen while the group was open", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () => null);
    const a = morroV1SearchCatalog.find(
      (item) => item.name === "Primeira Praia",
    )!;
    const members = [a, { ...a, name: "Other member" }];
    consumer.setLocations(members);
    await consumer.select(a);
    const camera = consumer.camera();
    const mapCalls = consumer.snapshot().mapCalls;
    const close = consumer.openMembers(members);
    consumer.changeLocale("he");
    close();
    await Promise.resolve();
    expect(consumer.snapshot().stage).toBe("detail");
    expect(consumer.snapshot().mapCalls).toBe(mapCalls);
    expect(consumer.camera()).toEqual(camera);
    expect(consumer.rails.at(-1)).toContainEqual(
      expect.objectContaining({
        value: "__back_to_places__",
        label: `⬅️ ${getV1ExploreLabel("back", "he")}`,
      }),
    );
  });

  it("hydrates confirmed details when styles settle while the marker group is open", async () => {
    let releaseStyles!: () => void;
    const styles = new Promise<void>((resolve) => {
      releaseStyles = resolve;
    });
    const consumer = actualPlaceDetailConsumer(
      "pt",
      () => canonicalDetail("place-a"),
      styles,
    );
    const a = canonicalLocation("place-a");
    const members = [a, { ...a, name: "Other member" }];
    consumer.setLocations(members);
    await consumer.select(a);
    expect(consumer.media()).toBeUndefined();
    const close = consumer.openMembers(members);
    releaseStyles();
    await Promise.resolve();
    const camera = consumer.camera();
    const requests = consumer.snapshot().detailRequests;
    close();
    await Promise.resolve();
    expect(consumer.media()).toEqual({ state: "missing", src: undefined });
    expect(consumer.messages.at(-1)?.description).toBe("Full place details");
    expect(consumer.snapshot().detailRequests).toBe(requests);
    expect(consumer.camera()).toEqual(camera);
  });

  it.each([
    ["pt", "Ver detalhes"],
    ["en", "View details"],
    ["es", "Ver detalles"],
    ["he", "הצגת פרטים"],
  ] as const)(
    "labels only the handled canonical rail in %s",
    async (locale, label) => {
      const consumer = actualPlaceDetailConsumer(locale, () => ({
        ...canonicalDetail("place-a"),
        media: {
          placeId: "place-a",
          coverImage: {
            mediaId: "photo-a",
            providerReference: "/images/fotos/toca_do_morcego1.jpg",
            alt: "Published image",
            width: 768,
            height: 506,
            mimeType: "image/jpeg",
            provider: "static",
          },
          gallery: [],
          logo: null,
        },
      }));
      await consumer.select(canonicalLocation("place-a"));
      expect(consumer.rails.at(-1)).toContainEqual(
        expect.objectContaining({ label, value: "place-action:info:place-a" }),
      );
      expect(consumer.rails.at(-1)).toContainEqual(
        expect.objectContaining({
          label: "Photo channel label",
          value: "ver fotos",
        }),
      );
      expect(consumer.rails[0]).toEqual([
        expect.objectContaining({
          label: `⬅️ ${getV1ExploreLabel("back", locale)}`,
          value: "__back_to_places__",
        }),
      ]);
      const before = consumer.snapshot();
      consumer.click("place-action:info:place-a");
      expect(consumer.messages.at(-1)?.description).toBe("Full place details");
      expect(consumer.events).toEqual([
        {
          type: "morro:assistant-place-details-presented",
          detail: {
            turnId: consumer.conversation.snapshot().lastMeaningfulTurn,
          },
        },
      ]);
      expect(consumer.snapshot()).toEqual(before);
    },
  );

  it.each(["profile", "actions"] as const)(
    "rejects a mismatched %s ID without a free-text query",
    async (field) => {
      const detail = canonicalDetail("place-a");
      if (field === "profile") detail.profile.id = "place-b";
      else detail.actions.placeId = "place-b";
      const consumer = actualPlaceDetailConsumer("pt", () => detail);
      await consumer.select(canonicalLocation("place-a"));
      const count = consumer.messages.length;
      consumer.click("place-action:info:place-a");
      consumer.click("place-action:info:place-b");
      expect(consumer.messages).toHaveLength(count);
      expect(consumer.events).toEqual([]);
      expect(
        consumer.rails
          .at(-1)
          ?.some(({ value }) => value.startsWith("place-action:info:")),
      ).toBe(false);
    },
  );

  it("omits details when both descriptions are empty, but accepts a real short description", async () => {
    const empty = canonicalDetail("place-a", "  ");
    const consumer = actualPlaceDetailConsumer("pt", () => empty);
    await consumer.select(canonicalLocation("place-a"));
    expect(
      consumer.rails
        .at(-1)
        ?.some(({ value }) => value.startsWith("place-action:info:")),
    ).toBe(false);
    const count = consumer.messages.length;
    consumer.click("place-action:info:place-a");
    expect(consumer.messages).toHaveLength(count);
    expect(consumer.events).toEqual([]);

    empty.profile.shortDescription = "Short description from the profile";
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    expect(consumer.messages.at(-1)?.description).toBe(
      empty.profile.shortDescription,
    );
  });

  it("ignores a late response for another ID with the same name", async () => {
    let resolveFirst!: (detail: ReturnType<typeof canonicalDetail>) => void;
    const first = new Promise<ReturnType<typeof canonicalDetail>>((resolve) => {
      resolveFirst = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      id === "place-a" ? first : canonicalDetail("place-b", "Details for B"),
    );
    const waiting = consumer.select(canonicalLocation("place-a"));
    await consumer.select(canonicalLocation("place-b"));
    resolveFirst(canonicalDetail("place-a", "Late details for A"));
    await waiting;
    const count = consumer.messages.length;
    consumer.click("place-action:info:place-a");
    expect(consumer.messages).toHaveLength(count);
    consumer.click("place-action:info:place-b");
    expect(consumer.messages.at(-1)?.description).toBe("Details for B");
    expect(consumer.rails.at(-1)).toContainEqual(
      expect.objectContaining({ value: "place-action:info:place-b" }),
    );
    expect(consumer.events).toEqual([
      {
        type: "morro:assistant-place-details-presented",
        detail: { turnId: consumer.conversation.snapshot().lastMeaningfulTurn },
      },
    ]);
  });

  it("routes only an authorized current canonical direction using published coordinates", async () => {
    const c = actualPlaceDetailConsumer("pt", (id) => {
      const detail = canonicalDetail(id);
      detail.profile.location.latitude = -13.39;
      detail.actions.secondaryActions.push({
        id: "directions",
        label: "Como chegar",
        value: `place-action:directions:${id}`,
        disabled: id === "disabled",
      });
      return detail;
    });
    await c.select(canonicalLocation("a"));
    c.click("place-action:directions:b");
    expect(c.events).toEqual([]);
    c.click("place-action:directions:a");
    expect(c.events).toEqual([
      {
        type: "morro:navigation-requested",
        detail: {
          source: "place-v2",
          destination: {
            name: "Same place name",
            category: "beaches",
            latitude: -13.39,
            longitude: -38.91,
          },
        },
      },
    ]);
    await c.select(canonicalLocation("disabled"));
    c.click("place-action:directions:disabled");
    expect(
      c.events.filter((event) => event.type === "morro:navigation-requested"),
    ).toHaveLength(1);
  });
  it("consumes info safely on a failed request and preserves other action channels", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      Promise.reject(new Error("unavailable")),
    );
    await consumer.select(canonicalLocation("place-a"));
    const count = consumer.messages.length;
    consumer.click("place-action:info:place-a");
    expect(consumer.messages).toHaveLength(count);
    expect(consumer.events).toEqual([]);
    consumer.click("saiba mais");
    consumer.click("ver fotos");
    consumer.click("como chegar");
    expect(consumer.events.map(({ type }) => type)).toEqual([
      "morro:assistant-option-selected",
      "morro:assistant-option-selected",
      "morro:navigation-requested",
    ]);
    expect(consumer.events[0]?.detail.value).toBe("saiba mais");
    expect(consumer.events[1]?.detail.value).toBe("ver fotos");
    expect(consumer.events[2]?.detail.destination).toMatchObject({
      name: "Same place name",
      latitude: -13.38,
      longitude: -38.91,
    });
  });
});

describe("confirmed details conversation continuity", () => {
  it.each(["pt", "en", "es", "he"] as const)(
    "records an explicit linked turn and projects it through the actual renderer in %s",
    async (locale) => {
      const consumer = actualPlaceDetailConsumer(locale, () =>
        canonicalDetail("place-a"),
      );
      await consumer.select(canonicalLocation("place-a"));
      const previous = consumer.conversation.transition({
        cause: "place_selected",
        messageKey: "place_selected",
        renderedText: "Selected place A",
        place: "Same place name",
        category: "beaches",
        priority: "contextual",
      });
      consumer.setPresenterData({
        contextualState: "place_selected",
        conversationTurnId: previous.id,
        previousConversationTurnId: "obsolete",
        conversationCause: "place_selected",
        conversationMessageKey: "place_selected",
        conversationPriority: "contextual",
        contextualCta: "Old contextual action",
        contextualVoiceCopy: "Old contextual voice",
        contextualNonBlocking: "true",
      });
      const before = consumer.snapshot();
      consumer.click("place-action:info:place-a");
      const turn = consumer.conversation.recentTurns().at(-1);
      expect(turn).toMatchObject({
        previousTurnId: previous.id,
        cause: "place_details",
        messageKey: "place_details",
        intent: "place_info",
        userAction: "place-action:info:place-a",
        renderedText: "Full place details",
        priority: "explicit",
        entities: { placeId: "place-a" },
      });
      expect(turn?.id).not.toBe(previous.id);
      expect(consumer.conversation.snapshot()).toMatchObject({
        currentPlace: "Same place name",
        currentIntent: "place_info",
        previousAssistantMessage: "Full place details",
        mapContext: { selectedPlaceId: "place-a" },
      });
      expect(consumer.presenter()).toMatchObject({
        conversationTurnId: turn?.id,
        previousConversationTurnId: previous.id,
        conversationCause: "place_details",
        conversationMessageKey: "place_details",
        conversationPriority: turn?.priority,
      });
      expect(consumer.presenter().contextualState).toBeUndefined();
      expect(consumer.presenter().contextualCta).toBeUndefined();
      expect(consumer.presenter().contextualVoiceCopy).toBeUndefined();
      expect(consumer.presenter().contextualNonBlocking).toBeUndefined();
      expect(consumer.messages.at(-1)?.description).toBe(turn?.renderedText);
      expect(consumer.snapshot()).toEqual(before);
      expect(consumer.events).toEqual([
        {
          type: "morro:assistant-place-details-presented",
          detail: { turnId: turn?.id },
        },
      ]);
      consumer.click("place-action:info:place-a");
      expect(consumer.conversation.recentTurns()).toHaveLength(2);
      expect(consumer.presenter().conversationTurnId).toBe(turn?.id);
      expect(consumer.events).toHaveLength(2);
      expect(consumer.events[1]?.detail.turnId).toBe(turn?.id);
    },
  );

  it("clears a stale predecessor when details are the first conversation turn", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      canonicalDetail("place-a"),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.setPresenterData({
      previousConversationTurnId: "obsolete",
      contextualState: "place_selected",
    });
    consumer.click("place-action:info:place-a");
    const turns = consumer.conversation.recentTurns();
    expect(turns).toHaveLength(1);
    expect(turns[0]?.previousTurnId).toBeNull();
    expect(consumer.presenter().previousConversationTurnId).toBeUndefined();
    expect(consumer.presenter().contextualState).toBeUndefined();
    expect(consumer.presenter().conversationTurnId).toBe(turns[0]?.id);
  });

  it("does not retain prior turn metadata when selecting another place", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    const first = consumer.conversation.recentTurns().at(-1);
    expect(first?.cause).toBe("place_details");
    consumer.setPresenterData({
      conversationPriority: "explicit",
      contextualState: "place_selected",
      contextualCta: "Old contextual action",
      contextualVoiceCopy: "Old contextual voice",
      contextualNonBlocking: "true",
    });
    await consumer.select(canonicalLocation("place-b"));
    expect(consumer.presenter().conversationTurnId).toBeUndefined();
    expect(consumer.presenter().conversationCause).toBeUndefined();
    expect(consumer.presenter().conversationMessageKey).toBeUndefined();
    expect(consumer.presenter().conversationPriority).toBeUndefined();
    expect(consumer.presenter().contextualState).toBeUndefined();
    expect(consumer.presenter().contextualCta).toBeUndefined();
    expect(consumer.presenter().contextualVoiceCopy).toBeUndefined();
    expect(consumer.presenter().contextualNonBlocking).toBeUndefined();
    const count = consumer.conversation.recentTurns().length;
    consumer.click("place-action:info:place-a");
    expect(consumer.conversation.recentTurns()).toHaveLength(count);
    consumer.click("place-action:info:place-b");
    expect(consumer.conversation.recentTurns().at(-1)).toMatchObject({
      previousTurnId: first?.id,
      entities: { placeId: "place-b" },
    });
  });

  it("shows recoverable canonical detail failure and retries without reframing", async () => {
    let requests = 0;
    const consumer = actualPlaceDetailConsumer("pt", (id) => {
      requests += 1;
      return requests === 1
        ? Promise.reject(Error("unavailable"))
        : canonicalDetail(id);
    });
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.presenter().placeDetailLoadState).toBe("error");
    expect(
      consumer.rails.at(-1)?.some(({ value }) => value.startsWith("commerce:")),
    ).toBe(false);
    const before = consumer.snapshot();
    const camera = consumer.camera();
    consumer.retryDetail();
    await settleDetailRefresh();
    expect(consumer.presenter().placeDetailLoadState).toBeUndefined();
    expect(consumer.snapshot().detailRequests).toBe(before.detailRequests + 1);
    expect(consumer.snapshot().mapCalls).toBe(before.mapCalls);
    expect(consumer.camera()).toEqual(camera);
  });

  it.each(["profile", "actions", "empty", "error"] as const)(
    "does not invent a conversation turn for %s details",
    async (scenario) => {
      const detail = canonicalDetail("place-a");
      if (scenario === "profile") detail.profile.id = "place-b";
      if (scenario === "actions") detail.actions.placeId = "place-b";
      if (scenario === "empty") detail.profile.description = " ";
      const consumer = actualPlaceDetailConsumer("pt", () =>
        scenario === "error" ? Promise.reject(Error("unavailable")) : detail,
      );
      await consumer.select(canonicalLocation("place-a"));
      consumer.click("place-action:info:place-a");
      consumer.click("place-action:info:place-b");
      expect(consumer.conversation.recentTurns()).toEqual([]);
      expect(consumer.events).toEqual([]);
    },
  );
});

const settleDetailRefresh = () =>
  new Promise<void>((resolve) => setImmediate(resolve));

function deferredDetail() {
  let resolve!: (detail: ReturnType<typeof canonicalDetail>) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ReturnType<typeof canonicalDetail>>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function actualConversationRuntime(
  consumer: PlaceDetailConsumer,
  settings: {
    response?: AssistantDialogResponse;
    executionResult?: "reject" | "false";
    styles?: Promise<void>;
  } = {},
) {
  const source = readFileSync(
    new URL("../assistant/browser-assistant-runtime.ts", import.meta.url),
    "utf8",
  );
  const ast = ts.createSourceFile(
    "runtime.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
  );
  const names = new Set([
    "languageObservers",
    "releaseLanguageObservers",
    "runtimeErrorResponse",
    "withPresentationLanguage",
    "controller",
    "dropStaleResponse",
    "appendStandardMessage",
    "executeInputTurn",
    "processInputTurn",
    "processInput",
    "eventDetail",
    "onPlaceDetailsPresented",
  ]);
  const functionNames = new Set([
    "supersededResponse",
    "assistantRecoveryResponse",
    "snapshotPresentation",
    "readRuntimeAction",
    "isUnknownArray",
    "readDeterministicExploreCommands",
  ]);
  const declarations: string[] = [];
  const subscriptions: string[] = [];
  const cleanups: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && names.has(node.name.getText(ast))) {
      declarations.push(`const ${node.getText(ast)};`);
    }
    if (
      ts.isFunctionDeclaration(node) &&
      node.name &&
      functionNames.has(node.name.text)
    ) {
      declarations.push(node.getText(ast));
    }
    if (
      ts.isExpressionStatement(node) &&
      ts.isCallExpression(node.expression)
    ) {
      const call = node.expression;
      if (
        call.arguments[0] &&
        ts.isStringLiteral(call.arguments[0]) &&
        call.arguments[0].text === "morro:assistant-place-details-presented" &&
        ts.isPropertyAccessExpression(call.expression)
      ) {
        if (call.expression.name.text === "addEventListener")
          subscriptions.push(node.getText(ast));
        if (call.expression.name.text === "removeEventListener")
          cleanups.push(node.getText(ast));
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  const context = createAssistantContextManager();
  context.updateContext({ lastCategory: "beaches" });
  const handler = vi.fn(
    async () => settings.response ?? { text: "Current intentional answer" },
  );
  const execute = vi.fn(
    async (command: ExploreLocationsCommand, onSuperseded?: () => void) => {
      const result = await consumer.execute(command, onSuperseded);
      if (settings.executionResult === "reject")
        throw Error("Injected Explore boundary rejection");
      return settings.executionResult === "false" ? false : result;
    },
  );
  const messages: Array<{ sender: string; html: string }> = [];
  const uiStates: string[] = [];
  const voice = { speak: vi.fn() };
  const morroSnapshot = {
    source: "static-fallback" as const,
    destination: { id: "morro-de-sao-paulo", modules: { assistant: true } },
  };
  const dependencies = {
    activeMorroDestination,
    managerOptions: { currentDestination: () => morroSnapshot },
    resolveExplorePlaceIdentity,
    mergeExplorePlaceCatalog,
    uniqueExplorePlaceIdentities,
    options: {
      document: consumer.document,
      explore: { execute, getState: () => consumer.snapshot() },
    },
    conversation: consumer.conversation,
    photosCopy,
    context,
    createAssistantDialogController,
    profile: { recordInteraction: vi.fn() },
    domainHandlers: { help: handler },
    intelligenceHandlers: {},
    navigationHandlers: {},
    createAssistantLlmHandler: () => async () => null,
    getAssistantMainMenu,
    normalizeAssistantVoiceLanguage,
    assistantUiStateStatus,
    messages: {
      append: (message: { sender: string; html: string }) =>
        messages.push(message),
    },
    ensureFeatureStyles: () => settings.styles ?? null,
    dispatchAssistantUiState: (_document: Document, state: string) =>
      uiStates.push(state),
    syncExploreContext: () => undefined,
    analyzeAssistantIntent,
    normalizeAssistantText,
    commerceCheckoutUrl: () => null,
    resolveAssistantV1ResidualCommand,
    executeAssistantV1ResidualCommand,
    resolveAssistantV1PlaceAction: () => null,
    resolveAssistantMenuCommand,
    resolveAssistantRuntimeAction,
    presentationLanguage: () =>
      normalizeAssistantVoiceLanguage(consumer.document.documentElement.lang),
    voiceLanguage: () =>
      normalizeAssistantVoiceLanguage(consumer.document.documentElement.lang),
    readVisiblePresentation: () => null,
    readExploreState: () => consumer.snapshot(),
    clearAssistantDomOptions: () => undefined,
    removePhotoPresentation: () => undefined,
    readPlaceOwnedActionValues: () => [],
    readAssistantResponseOptions,
    renderAssistantDomOptions: vi.fn(),
    revealLatestAssistantContent: () => undefined,
    readPhotoPresentation: () => null,
    isPhotoResponse: () => false,
    CONTROLLER_OWNED_AWAITING_TYPES: new Set(),
    voice,
    CustomEvent: class {
      constructor(
        readonly type: string,
        readonly init: unknown,
      ) {}
    },
  };
  // The actual subscription, boundary consumers and controller run with the
  // same document as the real Explore queue/selection/locale consumers above.
  const javascript = ts.transpileModule(
    `
    let destroyed=false,requestGeneration=0,assistantUiGeneration=0,currentPresentation=null,legacyMenuRouting=false,navigationActive=false;let inputPhotoAction;
    ${declarations.join("\n")}
    ${subscriptions.join("\n")}
    return {process:processInput,dispose(){destroyed=true;${cleanups.join("\n")}}};
  `,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  ).outputText;
  const create = compileFunction(javascript, Object.keys(dependencies)) as (
    ...values: unknown[]
  ) => {
    process(value: string): Promise<AssistantDialogResponse>;
    dispose(): void;
  };
  return {
    ...create(...Object.values(dependencies)),
    execute,
    handler,
    context,
    voice,
    messages,
    uiStates,
  };
}

describe("selected place viewport visibility", () => {
  const location = canonicalLocation("place-a");
  const rect = { left: 30, top: 50, width: 390, height: 844 };
  const dock = {
    left: 30,
    right: 420,
    top: 650,
    bottom: 894,
    width: 390,
    height: 244,
  };
  const document = {
    getElementById: (id: string) =>
      id === "map"
        ? { getBoundingClientRect: () => rect }
        : id === "unified-assistant-dock"
          ? { getBoundingClientRect: () => dock }
          : null,
  } as unknown as Document;
  const mapAt = (x: number, y: number) => ({ project: () => ({ x, y }) });
  it("checks the projected point against the map and the assistant overlay", () => {
    expect(isExploreLocationVisible(document, location, mapAt(100, 100))).toBe(
      true,
    );
    expect(isExploreLocationVisible(document, location, mapAt(500, 100))).toBe(
      false,
    );
    expect(isExploreLocationVisible(document, location, mapAt(100, 700))).toBe(
      false,
    );
  });
  it("cannot establish visibility from absent, invalid or failed projection", () => {
    expect(isExploreLocationVisible(document, location, undefined)).toBe(false);
    expect(isExploreLocationVisible(document, location, mapAt(NaN, 100))).toBe(
      false,
    );
    const map = {
      project: () => {
        throw new Error("provider not ready");
      },
    };
    expect(isExploreLocationVisible(document, location, map)).toBe(false);
  });
});

describe("selected place camera padding", () => {
  const selected = canonicalLocation("place-a");
  it.each([
    {
      width: 390,
      height: 844,
      dock: { left: 8, top: 200, width: 374, height: 636 },
    },
    {
      width: 390,
      height: 844,
      dock: { left: 8, top: 128, width: 374, height: 708 },
    },
    {
      width: 768,
      height: 1024,
      dock: { left: 24, top: 210, width: 360, height: 802 },
    },
    {
      width: 1440,
      height: 900,
      dock: { left: 24, top: 150, width: 420, height: 738 },
    },
  ])(
    "frames a point outside a large contextual dock ($width x $height)",
    ({ width, height, dock }) => {
      const map = { left: 0, top: 0, width, height };
      const dockRect = {
        ...dock,
        right: dock.left + dock.width,
        bottom: dock.top + dock.height,
      };
      const document = {
        defaultView: { innerWidth: width, innerHeight: height },
        getElementById: (id: string) =>
          id === "map"
            ? { getBoundingClientRect: () => map }
            : id === "unified-assistant-dock"
              ? {
                  getBoundingClientRect: () => dockRect,
                  offsetHeight: dock.height,
                }
              : null,
      } as unknown as Document;
      const padding = selectedLocationMapPadding(document);
      const x = (width + padding.left - padding.right) / 2;
      const y = (height + padding.top - padding.bottom) / 2;
      expect(padding.left + padding.right).toBeLessThan(width);
      expect(padding.top + padding.bottom).toBeLessThan(height);
      expect(
        isExploreLocationVisible(document, selected, {
          project: () => ({ x, y }),
        }),
      ).toBe(true);
      if (width === 390) {
        const oldY =
          (height + 120 - Math.min(height * 0.58, dock.height + 40)) / 2;
        expect(
          isExploreLocationVisible(document, selected, {
            project: () => ({ x: width / 2, y: oldY }),
          }),
        ).toBe(false);
      }
    },
  );
  it("avoids a shell control covering the midpoint of the measured mobile strip", () => {
    const rect = { left: 0, top: 0, width: 390, height: 844 };
    const dock = {
      left: 8,
      top: 128,
      width: 374,
      height: 708,
      right: 382,
      bottom: 836,
    };
    const canvas = { closest: () => null };
    const overlay = { closest: () => null };
    const mapElement = {
      getBoundingClientRect: () => rect,
      contains: (hit: unknown) => hit === canvas,
    };
    const document = {
      defaultView: { innerWidth: 390, innerHeight: 844 },
      getElementById: (id: string) =>
        id === "map"
          ? mapElement
          : id === "unified-assistant-dock"
            ? { getBoundingClientRect: () => dock, offsetHeight: dock.height }
            : null,
      elementFromPoint: (_x: number, y: number) => (y < 80 ? overlay : canvas),
    } as unknown as Document;
    const padding = selectedLocationMapPadding(document);
    const x = (390 + padding.left - padding.right) / 2;
    const y = (844 + padding.top - padding.bottom) / 2;
    expect(y).toBeGreaterThanOrEqual(80);
    expect(
      isExploreLocationVisible(document, selected, {
        project: () => ({ x, y }),
      }),
    ).toBe(true);
  });
});

describe("camera return ownership", () => {
  function cameraFixture() {
    const jumpTo = vi.fn(),
      stop = vi.fn();
    const map = {
      getCenter: () => ({ lng: -38.92, lat: -13.39 }),
      getZoom: () => 13,
      jumpTo,
      stop,
    };
    const state = {
      map,
      dataset: 1,
      interaction: 1,
      detail: false,
      blocked: false,
      destroyed: false,
    };
    let changed: MutationCallback = () => {};
    const attributes = new Map<string, string>();
    const element = {
      dataset: {
        get exploreCameraOwner() {
          return attributes.get("data-explore-camera-owner");
        },
      },
      setAttribute: (key: string, value: string) => attributes.set(key, value),
      removeAttribute: (key: string) => attributes.delete(key),
    };
    const document = {
      body: { dataset: { mdMode: "explore" } },
      getElementById: () => element,
      defaultView: {
        MutationObserver: class {
          constructor(callback: MutationCallback) {
            changed = callback;
          }
          observe() {}
          disconnect() {}
        },
      },
    } as unknown as Document;
    const camera = createExploreCameraReturn({
      document,
      read: () => state as never,
    });
    return {
      camera,
      state,
      map,
      jumpTo,
      stop,
      document,
      changed: (oldValue: string) =>
        changed([{ oldValue } as MutationRecord], {} as MutationObserver),
    };
  }
  it("restores nested discovery once without consuming the underlying place camera", async () => {
    const f = cameraFixture();
    f.camera.select(false);
    f.state.detail = true;
    f.map.getZoom = () => 15;
    const frame = vi.fn();
    const release = f.camera.overlay(frame)!;
    expect(frame).toHaveBeenCalledOnce();
    release(true);
    release(true);
    expect(f.jumpTo).toHaveBeenCalledOnce();
    expect(f.jumpTo).toHaveBeenCalledWith(
      expect.objectContaining({ zoom: 15 }),
    );
    f.state.detail = false;
    expect(await f.camera.restore(Promise.resolve())).toBe(true);
    expect(f.jumpTo).toHaveBeenLastCalledWith(
      expect.objectContaining({ zoom: 13 }),
    );
  });
  it.each([
    "blocked",
    "dataset",
    "interaction",
    "gesture",
    "replace",
    "cancel",
  ])("drops discovery return after %s", (change) => {
    const f = cameraFixture();
    const release = f.camera.overlay(vi.fn())!;
    if (change === "blocked") f.state.blocked = true;
    if (change === "dataset") f.state.dataset++;
    if (change === "interaction") f.state.interaction++;
    if (change === "gesture")
      f.document
        .getElementById("map")!
        .setAttribute("data-explore-camera-owner", "source-manual");
    if (change === "replace") f.camera.select(false);
    release(change !== "cancel");
    expect(f.jumpTo).not.toHaveBeenCalled();
  });
  it("restores the original provider padding together with center and zoom", async () => {
    const f = cameraFixture();
    const padding = { top: 120, bottom: 260, left: 56, right: 56 };
    Object.assign(f.map, { getPadding: () => padding });
    f.camera.select(false);
    padding.bottom = 780;
    expect(await f.camera.restore(Promise.resolve())).toBe(true);
    expect(f.jumpTo).toHaveBeenCalledWith({
      center: [-38.92, -13.39],
      zoom: 13,
      padding: { top: 120, bottom: 260, left: 56, right: 56 },
    });
  });
  it.each([
    "dataset",
    "map",
    "interaction",
    "destroyed",
    "blocked",
    "detail",
  ] as const)("rejects a pending return after %s changes", async (field) => {
    const f = cameraFixture();
    f.camera.select(false);
    let release!: () => void;
    const returning = f.camera.restore(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    if (field === "map") f.state.map = { ...f.map };
    else if (field === "dataset" || field === "interaction") f.state[field]++;
    else f.state[field] = true;
    release();
    expect(await returning).toBe(false);
    expect(f.jumpTo).not.toHaveBeenCalled();
    expect(f.stop).not.toHaveBeenCalled();
  });
  it.each(["navigation", "tour"])(
    "invalidates a snapshot even when %s starts and ends in one mutation batch",
    async (mode) => {
      const f = cameraFixture();
      f.camera.select(false);
      f.changed(mode);
      expect(await f.camera.restore(Promise.resolve())).toBe(false);
      expect(f.jumpTo).not.toHaveBeenCalled();
    },
  );
  it("does not restore after disposal or failed marker replacement", async () => {
    const f = cameraFixture();
    f.camera.select(false);
    expect(
      await f.camera.restore(Promise.reject(Error("provider unavailable"))),
    ).toBe(false);
    f.camera.destroy();
    expect(await f.camera.restore(Promise.resolve())).toBe(false);
    expect(f.jumpTo).not.toHaveBeenCalled();
  });
});

describe("explicit details across actual runtime async boundaries", () => {
  it.each(["uninitialized", "replace"])(
    "enriches canonical detail despite map failure: %s",
    async (failure) => {
      const c = actualPlaceDetailConsumer(
        "pt",
        (id) => canonicalDetail(id),
        undefined,
        true,
      );
      if (failure === "uninitialized") c.setMapInitialized(false);
      else c.failMarkers();
      await c.select(canonicalLocation("place-a"));
      expect(c.getRuntimeStatus()?.kind).toBe("map-error");
      expect(c.presenter().placeDetailVisual).toBe("true");
      expect(c.messages.at(-1)?.description).toBe("Full place details");
    },
  );
  it.each(["replace", "uninitialized"])(
    "recovers explicit focus once after %s failure",
    async (failure) => {
      const c = actualPlaceDetailConsumer("pt", (id) => canonicalDetail(id));
      const first = canonicalLocation("place-a"),
        second = canonicalLocation("place-b");
      c.setLocations([first, second]);
      if (failure === "replace") c.failMarkers();
      else c.setMapInitialized(false);
      await c.select(second);
      expect(c.getFramingCalls()).toEqual([]);
      const retry = c.readRetry();
      c.recoverEngine();
      await vi.waitFor(() => expect(c.getFramingCalls()).toEqual([[second]]));
      retry();
      await settleDetailRefresh();
      expect(c.getFramingCalls()).toEqual([[second]]);
      expect(c.camera().zoom).toBe(16);
    },
  );
  it.each(["close", "new selection"])(
    "drops a failed selection retry after %s",
    async (change) => {
      const c = actualPlaceDetailConsumer("pt", (id) => canonicalDetail(id));
      const first = canonicalLocation("place-a"),
        second = canonicalLocation("place-b");
      c.setLocations([first, second]);
      c.setMapInitialized(false);
      await c.select(first);
      const retry = c.readRetry();
      c.setMapInitialized(true);
      if (change === "close") c.back();
      else await c.select(second);
      await settleDetailRefresh();
      const frames = c.getFramingCalls().length,
        camera = c.camera();
      retry();
      await settleDetailRefresh();
      expect(c.getFramingCalls()).toHaveLength(frames);
      expect(c.camera()).toEqual(camera);
      expect(c.getRenderedLocations()).toHaveLength(2);
    },
  );
  it("owns native filter admission before an older reply completes", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      true,
      true,
    );
    await c.execute({ type: "open_category", category: "beaches" });
    await settleDetailRefresh();
    const runtime = actualConversationRuntime(c);
    let reply!: (response: AssistantDialogResponse) => void;
    runtime.handler.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const old = runtime.process("ajuda");
    await vi.waitFor(() => expect(runtime.handler).toHaveBeenCalledOnce());
    const release = c.holdCatalog();
    c.clickFlow("ver todos");
    reply({ text: "Old reply" });
    expect((await old).metadata?.state).toBe("superseded");
    release([canonicalLocation("new")]);
    await settleDetailRefresh();
    expect(c.readState().stage).toBe("places");
  });
  it("admits a Discover category click before an older reply completes", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      true,
      true,
    );
    const runtime = actualConversationRuntime(c);
    let reply!: (response: AssistantDialogResponse) => void;
    runtime.handler.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          reply = resolve;
        }),
    );
    const old = runtime.process("ajuda");
    await vi.waitFor(() => expect(runtime.handler).toHaveBeenCalledOnce());
    const release = c.holdCatalog();
    const pending = c.execute({ type: "open_category", category: "beaches" });
    reply({ text: "Old reply" });
    expect((await old).metadata?.state).toBe("superseded");
    release([canonicalLocation("new")]);
    expect(await pending).toBe(true);
    expect(c.readState().stage).toBe("filters");
  });
  it("rejects an unknown category without cancelling an older reply", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      true,
      true,
    );
    const sequence = c.conversation.issueSequence();
    const release = c.holdCatalog();
    const pending = c.execute({ type: "open_category", category: "unknown" });
    release([]);
    expect(await pending).toBe(false);
    expect(c.conversation.isCurrentSequence(sequence)).toBe(true);
  });
  it.each(["composer", "filter"] as const)(
    "preserves %s focus during background category refresh",
    async (kind) => {
      const c = actualPlaceDetailConsumer(
        "pt",
        (id) => canonicalDetail(id),
        undefined,
        true,
        true,
      );
      const release = c.holdCatalog();
      expect(c.openCategory("beaches")).toBe(true);
      const filters = Array.from(
        c.document.querySelectorAll<HTMLElement>(
          "#assistant-category-rail [data-value]",
        ),
      );
      const focused =
        kind === "composer" ? c.document.createElement("input") : filters[1]!;
      expect(focused).toBeDefined();
      focused.focus();
      const oldValue = focused.dataset.value;
      release([canonicalLocation("new")]);
      await settleDetailRefresh();
      expect(c.document.activeElement).not.toBeNull();
      if (kind === "composer") expect(c.document.activeElement).toBe(focused);
      else {
        expect(c.document.activeElement).not.toBe(focused);
        expect((c.document.activeElement as HTMLElement).dataset.value).toBe(
          oldValue,
        );
      }
    },
  );

  it("does not refresh a native category over a newer assistant answer", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      true,
      true,
    );
    const runtime = actualConversationRuntime(c);
    const release = c.holdCatalog();
    expect(c.openCategory("beaches")).toBe(true);
    await runtime.process("ajuda");
    const before = c.snapshot();
    release([canonicalLocation("new")]);
    await settleDetailRefresh();
    expect(c.snapshot()).toEqual(before);
  });

  it("lets canonical selection supersede an older reply before its detail resolves", async () => {
    let releaseDetail!: (detail: ReturnType<typeof canonicalDetail>) => void;
    const c = actualPlaceDetailConsumer(
      "pt",
      () =>
        new Promise((resolve) => {
          releaseDetail = resolve;
        }),
      undefined,
      true,
    );
    const runtime = actualConversationRuntime(c);
    let releaseReply!: (reply: AssistantDialogResponse) => void;
    runtime.handler.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          releaseReply = resolve;
        }),
    );
    const old = runtime.process("ajuda");
    await vi.waitFor(() => expect(runtime.handler).toHaveBeenCalledOnce());
    const selected = c.select(canonicalLocation("place-a"));
    await vi.waitFor(() => expect(c.snapshot().detailRequests).toBe(1));
    releaseReply({ text: "Old reply" });
    expect((await old).metadata?.state).toBe("superseded");
    releaseDetail(canonicalDetail("place-a"));
    await selected;
    expect(c.presenter()).toMatchObject({
      contextualState: "place_selected",
      placeDetailVisual: "true",
    });
    expect(c.messages.at(-1)?.description).toBe("Full place details");
    expect(runtime.voice.speak).not.toHaveBeenCalled();
  });
  it("does not apply a held category after a newer assistant input", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      false,
      true,
    );
    const runtime = actualConversationRuntime(c);
    const release = c.holdCatalog();
    const old = runtime.process("praias");
    await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledOnce());
    await runtime.process("ajuda");
    const before = c.snapshot();
    release([canonicalLocation("new")]);
    expect((await old).metadata?.state).toBe("superseded");
    expect(c.snapshot()).toEqual(before);
  });
  it("does not retry a cancelled show-all after a newer cluster", async () => {
    const c = actualPlaceDetailConsumer(
      "pt",
      (id) => canonicalDetail(id),
      undefined,
      false,
      true,
    );
    await c.execute({ type: "open_category", category: "beaches" });
    await settleDetailRefresh();
    const members = [canonicalLocation("a"), canonicalLocation("b")];
    c.setLocations(members);
    const runtime = actualConversationRuntime(c);
    const release = c.holdCatalog();
    const old = runtime.process("ver todos");
    await vi.waitFor(() => expect(runtime.execute).toHaveBeenCalledOnce());
    c.openMembers(members);
    const before = c.snapshot();
    release([canonicalLocation("new")]);
    expect((await old).metadata?.state).toBe("superseded");
    expect(runtime.execute).toHaveBeenCalledOnce();
    expect(c.snapshot()).toEqual(before);
  });

  it("restores a direct selection's origin when returning to the menu without prior search results", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    consumer.setCamera(-38.93, -13.4, 11);
    const origin = consumer.camera();
    consumer.setProjectedPoint(500, 100);
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.camera()).not.toEqual(origin);
    consumer.back();
    await vi.waitFor(() => expect(consumer.camera()).toEqual(origin));
    expect(consumer.readState().stage).toBe("menu");
  });
  it.each([false, true])(
    "coalesces repeated returns and commits only for the current search (superseded: %s)",
    async (superseded) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      const selected = canonicalLocation("removed");
      const remaining = canonicalLocation("remaining");
      const newer = canonicalLocation("newer");
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const commit = vi.fn(() => [remaining]);
      const refreshOnReturn = vi.fn(async () => {
        await pending;
        return commit;
      });
      await consumer.execute({
        type: "show_search_results",
        query: "original",
        results: [selected, remaining],
        refreshOnReturn,
      });
      consumer.setCamera(-38.925, -13.39, 12);
      const origin = consumer.camera();
      consumer.setProjectedPoint(500, 100);
      await consumer.select(selected);
      const first = consumer.execute({ type: "back_from_place" });
      const second = consumer.execute({ type: "back_from_place" });
      if (superseded) {
        await consumer.execute({
          type: "show_search_results",
          query: "new",
          results: [newer],
        });
      }
      release();
      await Promise.all([first, second]);
      expect(refreshOnReturn).toHaveBeenCalledTimes(1);
      expect(commit).toHaveBeenCalledTimes(superseded ? 0 : 1);
      expect(consumer.getLocations()).toEqual([superseded ? newer : remaining]);
      await vi.waitFor(() => {
        expect(
          consumer.getRenderedLocations().map((row) => row.placeId),
        ).toEqual([superseded ? newer.placeId : remaining.placeId]);
        if (!superseded) expect(consumer.camera()).toEqual(origin);
      });
    },
  );
  it("restores the manual camera after returning to the original canonical search results", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const results = [
      canonicalLocation("place-a"),
      canonicalLocation("place-b"),
    ];
    consumer.search(results);
    await vi.waitFor(() =>
      expect(consumer.getRenderedLocations()).toHaveLength(2),
    );
    consumer.setCamera(-38.925, -13.39, 12);
    const origin = consumer.camera();
    consumer.setProjectedPoint(500, 100);
    await consumer.select(canonicalLocation("place-outside"));
    expect(consumer.camera()).not.toEqual(origin);
    const fits = consumer.getFramingCalls().length;
    consumer.back();
    await vi.waitFor(() => expect(consumer.camera()).toEqual(origin));
    expect(consumer.getLocations()).toEqual(results);
    expect(consumer.getRenderedLocations().map((item) => item.placeId)).toEqual(
      ["place-a", "place-b"],
    );
    expect(consumer.getFramingCalls()).toHaveLength(fits);
  });
  it("keeps the pre-detail origin through rapid selection and locale changes", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const results = [
      canonicalLocation("place-a"),
      canonicalLocation("place-b"),
    ];
    consumer.search(results);
    await vi.waitFor(() =>
      expect(consumer.getRenderedLocations()).toHaveLength(2),
    );
    consumer.setCamera(-38.93, -13.4, 11);
    const origin = consumer.camera();
    consumer.setProjectedPoint(500, 100);
    await consumer.select(results[0]!);
    await consumer.select(results[1]!);
    consumer.changeLocale("en");
    consumer.back();
    await vi.waitFor(() => expect(consumer.camera()).toEqual(origin));
  });
  it("does not restore an older return after another place takes over its pending marker queue", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const results = [
      canonicalLocation("place-a"),
      canonicalLocation("place-b"),
    ];
    consumer.search(results);
    await vi.waitFor(() =>
      expect(consumer.getRenderedLocations()).toHaveLength(2),
    );
    consumer.setCamera(-38.93, -13.4, 11);
    consumer.setProjectedPoint(500, 100);
    await consumer.select(results[0]!);
    const release = consumer.holdMarkers();
    consumer.back();
    const selecting = consumer.select(results[1]!);
    release();
    await selecting;
    expect(consumer.camera().center).toEqual([
      results[1]!.longitude,
      results[1]!.latitude,
    ]);
    expect(consumer.readState().placeId).toBe("place-b");
  });
  it.each(["navigation", "tour"])(
    "leaves the camera to %s when returning with pending markers",
    async (mode) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      const results = [canonicalLocation("place-a")];
      consumer.search(results);
      await vi.waitFor(() =>
        expect(consumer.getRenderedLocations()).toHaveLength(1),
      );
      consumer.setCamera(-38.93, -13.4, 11);
      await consumer.select(results[0]!);
      const release = consumer.holdMarkers();
      consumer.back();
      consumer.setMapMode(mode);
      consumer.setCamera(-38.95, -13.5, 18);
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(consumer.camera().center).toEqual([-38.95, -13.5]);
    },
  );
  it("frames only the current selection after rapid switching with a pending provider", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const first = canonicalLocation("place-a");
    const second = canonicalLocation("place-b");
    consumer.setLocations([first, second]);
    consumer.setProjectedPoint(500, 100);
    const release = consumer.holdMarkers();
    const selectingA = consumer.select(first);
    const selectingB = consumer.select(second);
    release();
    await Promise.all([selectingA, selectingB]);
    expect(consumer.getFramingCalls()).toEqual([[second]]);
    expect(consumer.readState().placeId).toBe("place-b");
  });
  it.each(["navigation", "tour"])(
    "does not move the camera after %s takes ownership during marker replacement",
    async (mode) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      const first = canonicalLocation("place-a");
      consumer.setLocations([first]);
      consumer.setProjectedPoint(500, 100);
      const release = consumer.holdMarkers();
      const selecting = consumer.select(first);
      consumer.setMapMode(mode);
      release();
      await selecting;
      expect(consumer.getFramedLocations()).toEqual([]);
    },
  );
  it("frames a selected member that has moved outside the viewport without changing the filter", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const first = canonicalLocation("place-a");
    const second = canonicalLocation("place-b");
    consumer.setLocations([first, second]);
    consumer.setProjectedPoint(500, 100);
    await consumer.select(first);
    expect(consumer.getFramedLocations()).toEqual([first]);
    expect(consumer.getLocations()).toEqual([first, second]);
    expect(consumer.getRenderedLocations()).toHaveLength(2);
  });
  it("waits for published classification without changing the discovery category", async () => {
    const pending = deferredDetail();
    const consumer = actualPlaceDetailConsumer("pt", () => pending.promise);
    const selection = consumer.select({
      name: "Toca do Morcego",
      category: "attractions",
      area: "praia",
      latitude: -13.3766787,
      longitude: -38.9172057,
      source: "local",
    });
    expect(consumer.presenter().placeDetailLoadState).toBe("loading");
    expect(consumer.sheetCategory()).toBe("");
    expect(consumer.detailOrder()).not.toContain(
      "md-assistant-place-detail-meta",
    );

    const detail = canonicalDetail("place-toca-do-morcego");
    detail.profile.name = "Toca do Morcego";
    detail.profile.categoryId = "nightlife";
    detail.actions.businessId = "toca-do-morcego";
    pending.resolve(detail);
    await selection;
    const label = getExploreLocationsCategories("pt").find(
      (row) => row.value === "nightlife",
    )!.label;
    expect(consumer.sheetCategory()).toBe(label);
    expect(consumer.detailTags()).toEqual([label]);
    expect(consumer.presenter().category).toBe("attractions");
  });
  it("keeps manual search focus through the intermediate category filters", () => {
    const c = actualPlaceDetailConsumer("pt", () => null);
    const panel = c.document.createElement("section");
    panel.id = "home-manual-panel";
    panel.hidden = false;
    c.document.getElementById("assistant-messages")!.appendChild(panel);
    const result = c.document.createElement("button");
    panel.appendChild(result);
    result.focus();
    expect(c.openCategory("attractions")).toBe(true);
    expect(c.document.activeElement).toBe(result);
    panel.hidden = true;
    expect(c.openCategory("nightlife")).toBe(true);
    expect(c.document.activeElement).not.toBe(result);
  });
  it("keeps a mapped local search identity unique and restores its cluster", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const toca: ExploreSearchResult = {
      name: "Toca do Morcego",
      category: "nightlife",
      latitude: -13.3766787,
      longitude: -38.9172057,
      source: "local",
    };
    const peer = canonicalLocation("place-peer");
    consumer.search([toca, { ...toca, category: "attractions" }, peer]);
    await vi.waitFor(() =>
      expect(consumer.getRenderedLocations()).toHaveLength(2),
    );
    await consumer.select(toca);
    expect(consumer.getRenderedLocations()).toHaveLength(2);
    expect(consumer.readState().placeId).toBe("place-toca-do-morcego");
    consumer.back();
    consumer.openMembers([toca, peer]);
    consumer.clickFlow("member:0");
    await vi.waitFor(() =>
      expect(consumer.readState().placeId).toBe("place-toca-do-morcego"),
    );
    consumer.back();
    expect(consumer.readState().stage).toBe("places");
    expect(
      consumer.document
        .getElementById("assistant-category-results")
        ?.getAttribute("aria-label"),
    ).toBe("2 places");
  });
  it("retains the visible legacy search singleton during an unfinished camera flight", async () => {
    const c = actualPlaceDetailConsumer("pt", () => null);
    const { name, category, latitude, longitude } = morroV1SearchCatalog.find(
      (row) => row.name === "Primeira Praia",
    )!;
    const point: ExploreSearchResult = {
      name,
      category,
      latitude,
      longitude,
      source: "local",
    };
    c.search([point]);
    await vi.waitFor(() => expect(c.getFramingCalls()).toHaveLength(1));
    c.setCamera(point.longitude, point.latitude - 0.0003, 15.867);
    c.setProjectedPoint(195, 250);
    const origin = c.camera();
    await c.select(point);
    expect(c.readState().stage).toBe("detail");
    expect(c.getFramingCalls()).toHaveLength(1);
    expect(c.camera()).toEqual(origin);
    c.setCamera(point.longitude, point.latitude, 16);
    c.back();
    await vi.waitFor(() => expect(c.camera()).toEqual(origin));
  });

  it.each([
    { zoom: 16, y: 250, frames: 0 },
    { zoom: 15, y: 250, frames: 1 },
    { zoom: 16, y: 700, frames: 1 },
  ])(
    "keeps a visible singleton at detail zoom and restores its origin ($zoom, $y)",
    async ({ zoom, y, frames }) => {
      const c = actualPlaceDetailConsumer("pt", (id) => canonicalDetail(id));
      const point = canonicalLocation("place-a");
      c.search([point]);
      await vi.waitFor(() => expect(c.getRenderedLocations()).toHaveLength(1));
      c.setCamera(point.longitude, point.latitude - 0.0005, zoom);
      c.setProjectedPoint(195, y);
      const origin = c.camera();
      const count = c.getFramingCalls().length;
      await c.select(point);
      expect(c.getFramingCalls()).toHaveLength(count + frames);
      expect(c.camera().zoom).toBe(16);
      if (!frames) expect(c.camera()).toEqual(origin);
      c.back();
      await vi.waitFor(() => expect(c.camera()).toEqual(origin));
    },
  );

  it("retains the visible search dataset when selecting one place", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const first = canonicalLocation("place-a");
    const second = canonicalLocation("place-b");
    consumer.setLocations([first, second]);
    await consumer.select(first);
    expect(consumer.getLocations()).toEqual([first, second]);
    expect(consumer.readState().placeId).toBe("place-a");
    expect(consumer.getRenderedLocations()).toHaveLength(2);
    expect(consumer.getSelectedMarkerIds()).toEqual(["0"]);
    expect(consumer.getFramingCalls()).toEqual([[first]]);
    await consumer.select(second);
    expect(consumer.getFramingCalls()).toEqual([[first], [second]]);
  });

  it("temporarily shows an out-of-filter selection without replacing search results or conflating same names", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    const first = canonicalLocation("place-a");
    const second = canonicalLocation("place-b");
    const outside = canonicalLocation("place-c");
    consumer.setLocations([first, second]);
    consumer.setProjectedPoint(500, 100);
    await consumer.select(outside);
    expect(consumer.getLocations()).toEqual([first, second]);
    expect(consumer.getRenderedLocations().map((item) => item.placeId)).toEqual(
      ["place-a", "place-b", "place-c"],
    );
    expect(consumer.readState().placeId).toBe("place-c");
    expect(consumer.getSelectedMarkerIds()).toEqual(["2"]);
    expect(consumer.getFramedLocations()).toEqual([outside]);
  });
  it.each([
    ["mostrar só praias", undefined],
    ["mostrar todos os locais", undefined],
    ["mostrar só praias", "reject"],
  ] as const)(
    "supersedes residual %s (%s) after selection and locale complete before the marker queue",
    async (input, executionResult) => {
      const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
        canonicalDetail(id, `Confirmed ${locale} details`),
      );
      const runtime = actualConversationRuntime(consumer, {
        ...(executionResult ? { executionResult } : {}),
      });
      const releaseMap = consumer.holdMarkers();
      const old = runtime.process(input).then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await settleDetailRefresh();
      expect(consumer.snapshot()).toMatchObject({ stage: "menu", mapCalls: 1 });
      const selected = consumer.select(canonicalLocation("place-b"));
      await settleDetailRefresh();
      consumer.click("place-action:info:place-b");
      expect(consumer.conversation.recentTurns()).toEqual([]);
      consumer.changeLocale("en");
      await settleDetailRefresh();
      consumer.click("place-action:info:place-b");
      const details = consumer.conversation.recentTurns().at(-1)!;
      expect(details.cause).toBe("place_details");
      expect(consumer.snapshot().mapCalls).toBe(1);
      releaseMap();
      await selected;
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        details.id,
      );
      expect(
        runtime.messages.filter((message) => message.sender === "assistant"),
      ).toEqual([]);
      expect(runtime.context.getContext().history).toEqual([]);
      expect(runtime.voice.speak).not.toHaveBeenCalled();
      expect(runtime.uiStates.at(-1)).not.toBe("loading");
      expect(runtime.uiStates).not.toContain("error");
    },
  );

  it.each([undefined, "false", "reject"] as const)(
    "supersedes a real nearby menu command (%s) before fallback, answer or error",
    async (executionResult) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      await consumer.execute({ type: "open_category", category: "beaches" });
      const releasePosition = consumer.holdPosition();
      const runtime = actualConversationRuntime(consumer, {
        ...(executionResult ? { executionResult } : {}),
      });
      const old = runtime.process("próximo").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await settleDetailRefresh();
      expect(consumer.snapshot().positionRequests).toBe(1);
      await consumer.select(canonicalLocation("place-b"));
      consumer.click("place-action:info:place-b");
      const details = consumer.conversation.recentTurns().at(-1)!;
      releasePosition();
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(runtime.execute).toHaveBeenCalledOnce();
      expect(runtime.handler).not.toHaveBeenCalled();
      expect(runtime.voice.speak).not.toHaveBeenCalled();
      expect(runtime.context.getContext().history).toEqual([]);
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        details.id,
      );
      expect(runtime.uiStates).not.toContain("error");
    },
  );

  it.each([undefined, "reject"] as const)(
    "stops the next deterministic command and late voice after a real nearby action (%s)",
    async (executionResult) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      await consumer.execute({ type: "open_category", category: "beaches" });
      const releasePosition = consumer.holdPosition();
      const runtime = actualConversationRuntime(consumer, {
        ...(executionResult ? { executionResult } : {}),
        response: {
          text: "Finding nearby places",
          metadata: {
            deterministic: true,
            exploreCommands: [
              { type: "show_nearby" },
              { type: "select_place", place: "Primeira Praia" },
            ],
          },
        },
      });
      const old = runtime.process("ajuda").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await settleDetailRefresh();
      expect(consumer.snapshot().positionRequests).toBe(1);
      await consumer.select(canonicalLocation("place-b"));
      consumer.click("place-action:info:place-b");
      const details = consumer.conversation.recentTurns().at(-1)!;
      const messagesBeforeCompletion = [...runtime.messages];
      releasePosition();
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(runtime.execute).toHaveBeenCalledOnce();
      expect(runtime.messages).toEqual(messagesBeforeCompletion);
      expect(runtime.voice.speak).not.toHaveBeenCalled();
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        details.id,
      );
      expect(runtime.uiStates).not.toContain("error");
    },
  );

  it.each([undefined, "reject"] as const)(
    "stops late voice or error from a mapped show_place action (%s)",
    async (executionResult) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      await consumer.execute({ type: "open_category", category: "beaches" });
      await settleDetailRefresh();
      const releaseMap = consumer.holdMarkers();
      const runtime = actualConversationRuntime(consumer, {
        ...(executionResult ? { executionResult } : {}),
        response: {
          text: "Showing the requested beach",
          metadata: { action: "show_place:Primeira Praia" },
        },
      });
      const old = runtime.process("ajuda").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      await settleDetailRefresh();
      expect(runtime.execute).toHaveBeenCalledWith(
        {
          type: "select_place",
          place: "Primeira Praia",
        },
        expect.any(Function),
      );
      const selected = consumer.select(canonicalLocation("place-b"));
      consumer.changeLocale("en");
      await settleDetailRefresh();
      consumer.click("place-action:info:place-b");
      const details = consumer.conversation.recentTurns().at(-1)!;
      const messagesBeforeCompletion = [...runtime.messages];
      releaseMap();
      await selected;
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(runtime.messages).toEqual(messagesBeforeCompletion);
      expect(runtime.voice.speak).not.toHaveBeenCalled();
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        details.id,
      );
      expect(runtime.uiStates).not.toContain("error");
    },
  );

  it.each([
    [false, "resolve"],
    [false, "reject"],
    [true, "resolve"],
    [true, "reject"],
  ] as const)(
    "does not begin a request superseded by details (already open: %s) while styles %s",
    async (alreadyOpen, outcome) => {
      let resolve!: () => void;
      let reject!: (error: Error) => void;
      const styles = new Promise<void>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      await consumer.select(canonicalLocation("place-b"));
      if (alreadyOpen) consumer.click("place-action:info:place-b");
      const runtime = actualConversationRuntime(consumer, { styles });
      const old = runtime.process("ajuda").then(
        (value) => ({ value }),
        (error: unknown) => ({ error }),
      );
      consumer.click("place-action:info:place-b");
      const details = consumer.conversation.recentTurns().at(-1)!;
      if (outcome === "resolve") resolve();
      else reject(Error("Injected stylesheet failure"));
      expect(await old).toMatchObject({
        value: { metadata: { state: "superseded" } },
      });
      expect(runtime.handler).not.toHaveBeenCalled();
      expect(runtime.execute).not.toHaveBeenCalled();
      expect(runtime.voice.speak).not.toHaveBeenCalled();
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        details.id,
      );
      expect(runtime.uiStates).not.toContain("loading");
      expect(runtime.uiStates).not.toContain("error");
    },
  );

  it("invalidates a waiting request when an open detail is reprojected in a new locale", async () => {
    let releaseStyles!: () => void;
    const styles = new Promise<void>((resolve) => {
      releaseStyles = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
      canonicalDetail(id, `Confirmed ${locale} details`),
    );
    await consumer.select(canonicalLocation("place-b"));
    consumer.click("place-action:info:place-b");
    const runtime = actualConversationRuntime(consumer, { styles });
    const old = runtime.process("ajuda");
    consumer.changeLocale("en");
    await settleDetailRefresh();
    const translated = consumer.conversation.recentTurns().at(-1)!;
    expect(translated.renderedText).toBe("Confirmed en details");
    releaseStyles();
    expect((await old).metadata?.state).toBe("superseded");
    expect(runtime.handler).not.toHaveBeenCalled();
    expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
      translated.id,
    );
    expect(runtime.uiStates).toEqual(["idle"]);
  });

  it("validates details notifications against the current turn and removes its listener", async () => {
    let releaseStyles!: () => void;
    const styles = new Promise<void>((resolve) => {
      releaseStyles = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    await consumer.select(canonicalLocation("place-b"));
    consumer.click("place-action:info:place-b");
    const eventName = "morro:assistant-place-details-presented";
    expect(consumer.listenerCount(eventName)).toBe(0);
    const runtime = actualConversationRuntime(consumer, { styles });
    expect(consumer.listenerCount(eventName)).toBe(1);
    const pending = runtime.process("ajuda");
    consumer.document.dispatchEvent(
      new CustomEvent(eventName, { detail: { turnId: "unrelated-turn" } }),
    );
    releaseStyles();
    expect((await pending).text).toBe("Current intentional answer");
    expect(runtime.handler).toHaveBeenCalledOnce();
    runtime.dispose();
    expect(consumer.listenerCount(eventName)).toBe(0);
  });

  it.each(["mostrar só praias", "mostrar todos os locais", "próximo", "ajuda"])(
    "keeps current residual/menu/response-owned operations valid: %s",
    async (input) => {
      const consumer = actualPlaceDetailConsumer("pt", (id) =>
        canonicalDetail(id),
      );
      await consumer.execute({ type: "open_category", category: "beaches" });
      await consumer.select(canonicalLocation("place-b"));
      consumer.click("place-action:info:place-b");
      const runtime = actualConversationRuntime(consumer, {
        response: {
          text: "Current mapped action",
          metadata: { action: "show_place:Primeira Praia" },
        },
      });
      const response = await runtime.process(input);
      expect(response.metadata?.state).not.toBe("superseded");
      expect(runtime.voice.speak).toHaveBeenCalledExactlyOnceWith(
        response.text,
        "pt",
      );
      expect(runtime.execute).toHaveBeenCalledOnce();
      expect(runtime.uiStates.at(-1)).toBe("success");
    },
  );
});

describe("confirmed details locale refresh", () => {
  it("keeps the opened description while loading and links the translated details without selecting again", async () => {
    const english = deferredDetail();
    const requested: string[] = [];
    const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) => {
      requested.push(locale);
      return locale === "pt"
        ? canonicalDetail(id, "Detalhes confirmados")
        : english.promise;
    });
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    const previous = consumer.conversation.recentTurns().at(-1)!;
    consumer.changeLocale("en");
    expect(consumer.messages.at(-1)?.description).toBe("Detalhes confirmados");
    expect(consumer.presenter().conversationTurnId).toBe(previous.id);
    english.resolve(canonicalDetail("place-a", "Confirmed English details"));
    await settleDetailRefresh();
    const translated = consumer.conversation.recentTurns().at(-1)!;
    expect(translated).toMatchObject({
      previousTurnId: previous.id,
      cause: "place_details",
      messageKey: "place_details",
      priority: "explicit",
      renderedText: "Confirmed English details",
      entities: { placeId: "place-a" },
    });
    expect(consumer.presenter()).toMatchObject({
      conversationTurnId: translated.id,
      previousConversationTurnId: previous.id,
      conversationCause: "place_details",
      conversationPriority: "explicit",
    });
    expect(consumer.messages.at(-1)?.description).toBe(
      "Confirmed English details",
    );
    expect(requested).toEqual(["pt", "en"]);
    expect(consumer.snapshot().mapCalls).toBe(1);
    consumer.click("place-action:info:place-a");
    expect(consumer.conversation.recentTurns()).toHaveLength(2);
    expect(consumer.presenter().conversationTurnId).toBe(translated.id);
  });

  it("keeps the latest locale when PT, EN and HE details complete out of order", async () => {
    const english = deferredDetail();
    const hebrew = deferredDetail();
    const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
      locale === "pt"
        ? canonicalDetail(id, "Descrição em português")
        : locale === "en"
          ? english.promise
          : hebrew.promise,
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    const previous = consumer.conversation.recentTurns().at(-1)!;
    consumer.changeLocale("en");
    consumer.changeLocale("he");
    hebrew.resolve(canonicalDetail("place-a", "פרטים מאומתים"));
    await settleDetailRefresh();
    expect(consumer.messages.at(-1)?.description).toBe("פרטים מאומתים");
    const current = consumer.conversation.recentTurns().at(-1)!;
    expect(current.previousTurnId).toBe(previous.id);
    english.resolve(canonicalDetail("place-a", "Outdated English details"));
    await settleDetailRefresh();
    consumer.click("place-action:info:place-a");
    expect(consumer.messages.at(-1)?.description).toBe("פרטים מאומתים");
    expect(consumer.presenter().conversationTurnId).toBe(current.id);
    expect(consumer.conversation.recentTurns()).toHaveLength(2);
  });

  it("does not restore place A after selecting same-named place B during locale loading", async () => {
    const englishA = deferredDetail();
    const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
      locale === "en" && id === "place-a"
        ? englishA.promise
        : canonicalDetail(id, `Details for ${id}`),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    consumer.changeLocale("en");
    await consumer.select(canonicalLocation("place-b"));
    englishA.resolve(canonicalDetail("place-a", "Obsolete A details"));
    await settleDetailRefresh();
    expect(consumer.messages.at(-1)?.description).toBe("Details for place-b");
    expect(consumer.presenter().conversationTurnId).toBeUndefined();
    consumer.click("place-action:info:place-a");
    expect(consumer.conversation.recentTurns()).toHaveLength(1);
    consumer.click("place-action:info:place-b");
    expect(consumer.messages.at(-1)?.description).toBe("Details for place-b");
    expect(consumer.conversation.recentTurns().at(-1)?.entities.placeId).toBe(
      "place-b",
    );
  });

  it("does not inherit opened details when the same ID is selected anew", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    await consumer.select(canonicalLocation("place-a"));
    consumer.changeLocale("en");
    await settleDetailRefresh();
    expect(consumer.messages.at(-1)?.description).toBe("Full place details");
    expect(consumer.presenter().conversationTurnId).toBeUndefined();
    expect(consumer.conversation.recentTurns()).toHaveLength(1);
  });

  it.each(["profile", "actions", "empty", "error"] as const)(
    "preserves confirmed text without inventing a translated turn for %s details",
    async (scenario) => {
      const english = deferredDetail();
      const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
        locale === "pt"
          ? canonicalDetail(id, "Texto confirmado")
          : english.promise,
      );
      await consumer.select(canonicalLocation("place-a"));
      consumer.click("place-action:info:place-a");
      const previous = consumer.conversation.recentTurns().at(-1)!;
      consumer.changeLocale("en");
      const invalid = canonicalDetail("place-a");
      if (scenario === "profile") invalid.profile.id = "place-b";
      if (scenario === "actions") invalid.actions.placeId = "place-b";
      if (scenario === "empty") invalid.profile.description = " ";
      if (scenario === "error")
        english.reject(Error("translation unavailable"));
      else english.resolve(invalid);
      await settleDetailRefresh();
      consumer.click("place-action:info:place-a");
      expect(consumer.messages.at(-1)?.description).toBe("Texto confirmado");
      expect(consumer.presenter().conversationTurnId).toBe(previous.id);
      expect(consumer.conversation.recentTurns()).toHaveLength(1);
    },
  );

  it.each(["pending request", "completed turn"])(
    "does not reopen translated details over a newer assistant %s",
    async (scenario) => {
      const english = deferredDetail();
      const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) =>
        locale === "pt"
          ? canonicalDetail(id, "Texto confirmado")
          : english.promise,
      );
      await consumer.select(canonicalLocation("place-a"));
      consumer.click("place-action:info:place-a");
      consumer.changeLocale("en");
      consumer.conversation.issueSequence();
      if (scenario === "completed turn") {
        consumer.conversation.transition({
          cause: "assistant_response",
          messageKey: "assistant_response",
          renderedText: "A newer intentional answer",
          priority: "explicit",
        });
      }
      const current = consumer.conversation.recentTurns().at(-1)!;
      const turnCount = consumer.conversation.recentTurns().length;
      english.resolve(canonicalDetail("place-a", "Confirmed English details"));
      await settleDetailRefresh();
      expect(consumer.conversation.snapshot().lastMeaningfulTurn).toBe(
        current.id,
      );
      expect(consumer.conversation.recentTurns()).toHaveLength(turnCount);
      expect(consumer.messages.at(-1)?.description).toBe("Texto confirmado");
      consumer.click("place-action:info:place-a");
      expect(consumer.messages.at(-1)?.description).toBe(
        "Confirmed English details",
      );
      expect(consumer.conversation.recentTurns().at(-1)?.previousTurnId).toBe(
        current.id,
      );
    },
  );
});

describe("public place sharing URL boundary", () => {
  function shareConsumer(
    href: string,
    options: {
      nativeShare?: boolean;
      abort?: boolean;
      missingPlace?: boolean;
      missingView?: boolean;
      published?: ExploreSearchResult;
      activeDestination?: string;
      stale?: boolean;
    } = {},
  ) {
    const source = readFileSync(
      new URL("./explore-locations-control.ts", import.meta.url),
      "utf8",
    );
    const start = source.indexOf("  const shareActivePlace = (): void => {");
    const end = source.indexOf("  const readActivePlaceDetail =", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const compiled = ts.transpileModule(
      `${source.slice(start, end)}\nreturn shareActivePlace;`,
      {
        compilerOptions: {
          module: ts.ModuleKind.None,
          target: ts.ScriptTarget.ES2022,
        },
      },
    ).outputText;
    const payloads: ShareData[] = [];
    const copied: string[] = [];
    const navigator = {
      ...(options.nativeShare !== false
        ? {
            share: async (payload: ShareData) => {
              payloads.push(payload);
              if (options.abort)
                throw new DOMException("Cancelled", "AbortError");
            },
          }
        : {}),
      clipboard: {
        writeText: async (text: string) => {
          copied.push(text);
        },
      },
    };
    const document = {
      defaultView: options.missingView
        ? null
        : { location: { href }, navigator },
    };
    const location = options.missingPlace
      ? undefined
      : { name: "Primeira Praia", area: "Morro de São Paulo" };
    const detail = options.published
      ? {
          location: options.stale ? {} : location,
          locale: "pt",
          revisionId: "published-revision",
          placeId: options.published.placeId,
          publishedLocation: options.published,
        }
      : undefined;
    const createShare = compileFunction(compiled, [
      "document",
      "activePlaceLocation",
      "activePlaceDetail",
      "DOMException",
      "URL",
      "currentLocale",
      "scope",
      "canonicalPlaceRuntimeAvailable",
      "publicPlaceShareUrl",
    ]) as (...args: unknown[]) => () => void;
    const share = createShare(
      document,
      location,
      detail,
      DOMException,
      URL,
      () => "pt",
      { destinationId: options.activeDestination },
      () => true,
      publicPlaceShareUrl,
    );
    return { share, payloads, copied };
  }

  it.each([
    "https://morro.example/?session=sentinel-test-only&return=%2Fprivate",
    "https://morro.example/#transient-state",
  ])("shares a public URL without transient query or fragment: %s", (href) => {
    const consumer = shareConsumer(href);
    consumer.share();
    expect(consumer.payloads).toEqual([
      {
        title: "Primeira Praia",
        text: "Primeira Praia · Morro de São Paulo",
        url: "https://morro.example/",
      },
    ]);
    expect(consumer.copied).toEqual([]);
  });

  it.each([
    "https://morro.example/?session=sentinel-test-only&return=%2Fprivate",
    "https://morro.example/#transient-state",
  ])("copies only the public URL in the clipboard fallback: %s", (href) => {
    const consumer = shareConsumer(href, { nativeShare: false });
    consumer.share();
    expect(consumer.copied).toEqual([
      "Primeira Praia · Morro de São Paulo\nhttps://morro.example/",
    ]);
    expect(consumer.payloads).toEqual([]);
  });

  it("preserves the public origin, port, encoded path and current place copy", () => {
    const consumer = shareConsumer(
      "https://morro.example:8443/pt/lugares%20publicos/",
    );
    consumer.share();
    expect(consumer.payloads[0]).toEqual({
      title: "Primeira Praia",
      text: "Primeira Praia · Morro de São Paulo",
      url: "https://morro.example:8443/pt/lugares%20publicos/",
    });
  });

  it("does not copy another payload after the native share is cancelled", async () => {
    const consumer = shareConsumer("https://morro.example/", { abort: true });
    consumer.share();
    await Promise.resolve();
    await Promise.resolve();
    expect(consumer.payloads).toHaveLength(1);
    expect(consumer.copied).toEqual([]);
  });

  it.each(["not a URL", "javascript:sentinel-test-only"])(
    "omits a non-public URL while retaining the selected place: %s",
    (href) => {
      const consumer = shareConsumer(href);
      consumer.share();
      expect(consumer.payloads).toEqual([
        {
          title: "Primeira Praia",
          text: "Primeira Praia · Morro de São Paulo",
        },
      ]);
    },
  );

  it.each([
    ["morro-de-sao-paulo", "/", "https://morro.example/?placeId=place-a"],
    [
      "itacare",
      "/d/itacare",
      "https://morro.example/d/itacare?placeId=place-a",
    ],
  ])(
    "shares a published canonical ID in %s",
    (destinationId, path, expected) => {
      const published = { ...canonicalLocation("place-a"), destinationId };
      const consumer = shareConsumer(
        `https://morro.example${path}?token=private&return=%2Fprivate#fragment`,
        { published, activeDestination: destinationId },
      );
      consumer.share();
      expect(consumer.payloads[0]?.url).toBe(expected);
      expect(readPublicPlaceShareId(expected, destinationId)).toBe("place-a");
      const clipboard = shareConsumer(`https://morro.example${path}`, {
        published,
        activeDestination: destinationId,
        nativeShare: false,
      });
      clipboard.share();
      expect(clipboard.copied[0]).toContain(expected);
    },
  );

  it("shares the published place and area rather than a provisional map label", () => {
    const consumer = shareConsumer("https://morro.example/", {
      activeDestination: "morro-de-sao-paulo",
      published: {
        ...canonicalLocation("place-a"),
        name: "Mirante",
        area: "Centro",
        destinationId: "morro-de-sao-paulo",
      },
    });
    consumer.share();
    expect(consumer.payloads).toEqual([
      {
        title: "Mirante",
        text: "Mirante · Centro",
        url: "https://morro.example/?placeId=place-a",
      },
    ]);
  });

  it("does not share an ID from a stale or cross-destination detail", () => {
    const published = {
      ...canonicalLocation("place-a"),
      destinationId: "itacare",
    };
    for (const options of [
      { published, activeDestination: "itacare", stale: true },
      { published, activeDestination: "morro-de-sao-paulo" },
    ]) {
      const consumer = shareConsumer(
        "https://morro.example/d/itacare",
        options,
      );
      consumer.share();
      expect(consumer.payloads[0]?.url).toBe("https://morro.example/d/itacare");
    }
  });

  it.each(["", "private?token=x", "../place-a", "PLACE-A", "a".repeat(161)])(
    "rejects an invalid canonical share ID: %s",
    (placeId) => {
      expect(
        publicPlaceShareUrl("https://morro.example/d/itacare", {
          ...canonicalLocation(placeId),
          destinationId: "itacare",
        }),
      ).toBeUndefined();
    },
  );

  it("omits the URL for published IDs on non-public paths", () => {
    expect(
      publicPlaceShareUrl("https://morro.example/dashboard", {
        ...canonicalLocation("place-a"),
        destinationId: "itacare",
      }),
    ).toBeUndefined();
  });

  it.each([
    "https://morro.example/d/other?placeId=place-a",
    "https://morro.example/dashboard?placeId=place-a",
    "https://morro.example/d/itacare?placeId=place-a&token=private",
    "https://morro.example/d/itacare?placeId=place-a&placeId=place-b",
    "https://morro.example/d/itacare?placeId=..%2Fplace-a",
    "https://morro.example/d/itacare?placeId=place-a#fragment",
    "https://user:pass@morro.example/d/itacare?placeId=place-a",
  ])("rejects a non-public link: %s", (href) => {
    expect(readPublicPlaceShareId(href, "itacare")).toBeUndefined();
  });

  it.each([{ missingPlace: true }, { missingView: true }])(
    "does nothing without a selected place or a view: %j",
    (options) => {
      const consumer = shareConsumer("https://morro.example/", options);
      consumer.share();
      expect(consumer.payloads).toEqual([]);
      expect(consumer.copied).toEqual([]);
    },
  );
});

describe("canonical saved/share action routing", () => {
  it("exposes the published name only for the currently authorized selection", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => {
      const detail = canonicalDetail(id);
      detail.profile.name =
        id === "place-a" ? "Toca publicada" : "Outro publicado";
      if (id === "place-c") detail.profile.id = "wrong-id";
      return detail;
    });
    await consumer.select({
      ...canonicalLocation("place-a"),
      name: "Toca do Morcego",
    });
    expect(consumer.readState()).toMatchObject({
      place: "Toca do Morcego",
      publishedPlaceName: "Toca publicada",
      placeId: "place-a",
    });
    await consumer.select({
      ...canonicalLocation("place-b"),
      name: "Outro local",
    });
    expect(consumer.readState()).toMatchObject({
      place: "Outro local",
      publishedPlaceName: "Outro publicado",
      placeId: "place-b",
    });
    await consumer.select(canonicalLocation("place-c"));
    expect(consumer.readState()).not.toHaveProperty("publishedPlaceName");
  });
  it("binds the selected canonical place ID in the runtime snapshot", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      canonicalDetail("place-a"),
    );
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.readState()).toMatchObject({
      stage: "detail",
      placeId: "place-a",
      destinationId: "morro-de-sao-paulo",
    });
  });
  it("refreshes save to remove and back by canonical identity", async () => {
    const detail = canonicalDetail("place-a");
    detail.actions.secondaryActions.push({
      id: "save",
      label: "Salvar",
      value: "place-action:save:place-a:add",
      disabled: false,
    });
    const consumer = actualPlaceDetailConsumer("pt", () => detail);
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.rails.at(-1)).toContainEqual(
      expect.objectContaining({ value: "place-action:save:place-a:add" }),
    );
    consumer.setFavorites([
      {
        name: "Renamed",
        placeId: "place-a",
        destinationId: "morro-de-sao-paulo",
      },
    ]);
    consumer.refreshSaved();
    expect(consumer.rails.at(-1)).toContainEqual(
      expect.objectContaining({
        value: "place-action:save:place-a:remove",
        label: "Remover dos salvos",
      }),
    );
    consumer.setFavorites([
      { name: "Renamed", placeId: "place-a", destinationId: "itacare" },
    ]);
    consumer.refreshSaved();
    expect(consumer.rails.at(-1)).toContainEqual(
      expect.objectContaining({ value: "place-action:save:place-a:add" }),
    );
  });
  it("routes an issued canonical share token without treating it as search", async () => {
    const detail = canonicalDetail("place-a");
    detail.actions.secondaryActions.push({
      id: "share",
      label: "Compartilhar",
      value: "place-action:share:place-a",
      disabled: false,
    });
    const consumer = actualPlaceDetailConsumer("pt", () => detail);
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:share:place-a");
    expect(
      consumer.events.filter((e) => e.type === "share-observed"),
    ).toHaveLength(1);
    expect(
      consumer.events.some((e) => e.type === "morro:assistant-option-selected"),
    ).toBe(false);
  });
  it("discards canonical share tokens for another place or not issued in the active rail", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      canonicalDetail("place-a"),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:share:place-b");
    consumer.click("place-action:share:place-a");
    expect(consumer.events).toEqual([]);
  });
});

describe("published catalog actions on the selected place", () => {
  it.each([
    "nightlife",
    "restaurants",
    "hotels",
    "shops",
    "transport",
    "emergencies",
    "tours",
    "attractions",
    "beaches",
  ] as const)(
    "does not invent media or operational facts for an unlinked %s",
    async (category) => {
      const consumer = actualPlaceDetailConsumer("pt", () => null);
      await consumer.select({
        name: "Unlinked local place",
        category,
        latitude: -13.38,
        longitude: -38.91,
      });
      const actions = consumer.rails.at(-1) ?? [];
      expect(
        actions.some(({ value }) =>
          /fotos|horários|encontro|embarque|whatsapp|reservar|ingressos/iu.test(
            value,
          ),
        ),
      ).toBe(false);
      expect(consumer.snapshot().detailRequests).toBe(0);
    },
  );

  describe("local catalog estimate", () => {
    const destination = {
      id: "itacare",
      center: { latitude: -14.278, longitude: -39 },
      radiusMeters: 35000,
      modules: {
        map: true,
        marketplace: true,
        booking: false,
        payments: false,
      },
    };
    const location = {
      ...canonicalLocation("place-a"),
      ...destination.center,
      category: "restaurants" as const,
      destinationId: destination.id,
    };
    const action = "place-action:offers:place-a";
    const fixture = () => {
      const detail = canonicalDetail("place-a");
      return {
        ...detail,
        profile: {
          ...detail.profile,
          destinationId: destination.id,
          categoryId: location.category,
          location: { ...detail.profile.location, ...destination.center },
        },
        partial: { actions: "ready", commerce: "ready" },
        actions: {
          ...detail.actions,
          destinationId: destination.id,
          secondaryActions: [
            {
              id: "offers",
              value: action,
              label: "Offers",
              availability: "available",
              disabled: false,
            },
          ],
        },
        commerce: {
          products: [{ id: "p", name: "Menu", description: "" }],
          offers: [
            {
              id: "o",
              productId: "p",
              name: "Menu",
              description: "",
              price: { minorUnits: 1290, currency: "BRL" },
              salesEndsAt: null as string | null,
            },
          ],
          menu: null,
        },
      };
    };
    function catalogOverview(c: PlaceDetailConsumer) {
      const message = c.document.getElementById(
        "assistant-category-results-message",
      )!;
      const track = message.querySelector<HTMLElement>(
        ".md-place-catalog-track",
      );
      const button = message.querySelector<
        HTMLButtonElement & { listeners: Map<string, () => void> }
      >(".md-place-catalog-view-all");
      return {
        message,
        track,
        button,
        open: () => button!.listeners.get("click")!(),
      };
    }

    const sessionOwner = {
      ...destination,
      timezone: "America/Bahia",
      currency: "BRL",
    };

    function ticketFixture(soldOut = false) {
      const d = fixture();
      const now = Date.now();
      const lot = (id: string, day: number, minorUnits: number) => ({
        id,
        productId: "live",
        name: "Apresentação",
        description: "",
        experienceStartsAt: new Date(
          Date.UTC(2099, 6, day, 1, 30),
        ).toISOString(),
        experienceEndsAt: new Date(Date.UTC(2099, 6, day, 2, 30)).toISOString(),
        salesEndsAt: new Date(now + 600_000).toISOString(),
        price: null,
        admission: {
          productKind: "business_experience",
          subtype: "event",
          businessId: d.actions.businessId,
          placeId: d.profile.id,
          destinationId: d.profile.destinationId,
          publishedRevision: d.revision.number,
          ticketType: "Geral",
          tierLabel: id,
          displayOrder: 0,
          ...(soldOut
            ? { availability: "sold_out" }
            : {
                availability: "available",
                price: { currency: sessionOwner.currency, minorUnits },
                maxQuantity: 2,
                observedAt: new Date(now - 1000).toISOString(),
                expiresAt: new Date(now + 50_000).toISOString(),
              }),
        },
      });
      // The storefront has a menu and a programme, but no checkout grant.
      const first = lot("first", 5, 123);
      const second = lot("second", 6, 456);
      const menu = {
        ...d.commerce.offers[0]!,
        name: "Sunset experience",
        salesEndsAt: "2099-07-08T17:00:00Z",
      };
      return {
        ...d,
        profile: { ...d.profile, capabilities: ["tickets"] },
        commerce: {
          ...d.commerce,
          products: [
            { id: "live", name: first.name, description: "" },
            { id: menu.productId, name: menu.name, description: "" },
          ],
          offers: [first, second, ...(soldOut ? [] : [menu])],
        },
      };
    }

    type SessionButton = HTMLButtonElement & {
      listeners: Map<string, () => void>;
    };
    const sessionControls = (node: Element, kind: string) =>
      Array.from(node.querySelectorAll<SessionButton>("*")).filter((button) =>
        button.matches?.(".md-place-catalog-" + kind),
      );
    const press = async (button: SessionButton) => {
      expect(button.disabled).not.toBe(true);
      button.focus();
      button.listeners.get("click")!();
      await Promise.resolve();
    };
    const visit = async (d = ticketFixture(), owner = sessionOwner) => {
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
        owner,
      );
      await c.select(location);
      return c;
    };

    it("uses published local days and restores the exact card without a checkout grant", async () => {
      const c = await visit();
      const { message, track } = catalogOverview(c);
      const initial = c.snapshot();
      const controls = sessionControls(track!, "open");
      expect(controls.length).toBeGreaterThan(0);
      const menu = Array.from(track!.children).find(
        (card) => (card as HTMLElement).dataset.catalogItemId === "o",
      );
      expect(sessionControls(menu!, "open")).toHaveLength(0);
      track!.scrollLeft = -37;
      c.setReadingScroll(51);
      await press(controls[0]!);
      const days = sessionControls(message, "day");
      expect(days.map((day) => day.dataset.day)).toEqual([
        "2099-07-04",
        "2099-07-05",
      ]);
      expect(sessionControls(message, "slot").length).toBeGreaterThan(0);
      c.returnFromSection();
      await Promise.resolve();
      expect(catalogOverview(c).track).toBe(track);
      expect(track!.scrollLeft).toBe(-37);
      expect(c.readingScroll()).toBe(51);
      expect(c.document.activeElement).toBe(controls[0]);
      expect(c.snapshot()).toEqual(initial);
      expect(c.opened).toEqual([]);
      expect(
        c.events.some((e) => e.type === "morro:commerce-cta-activated"),
      ).toBe(false);
    });

    it("lists an admission with neither offers nor tickets actions and never opens checkout", async () => {
      const d = ticketFixture();
      d.actions.secondaryActions = [];
      const c = await visit(d);
      const { message } = catalogOverview(c);
      const open = sessionControls(message, "open")[0];
      expect(open).toBeDefined();
      await press(open!);
      await press(sessionControls(message, "plus")[0]!);
      expect(c.readLocalEstimate()?.text).toContain("1,23");
      expect(c.opened).toEqual([]);
      expect(
        c.events.some((e) => e.type === "morro:commerce-cta-activated"),
      ).toBe(false);
    });

    it("keeps sold-out lots informational without price or transaction grants", async () => {
      const d = ticketFixture(true);
      d.actions.secondaryActions = [];
      const c = await visit(d);
      const { message } = catalogOverview(c);
      expect(c.overviewCards().length).toBeGreaterThan(0);
      expect(c.overviewCards().some((card) => card.text.includes("R$"))).toBe(
        false,
      );
      for (const kind of ["open", "plus"])
        expect(
          sessionControls(message, kind).some((button) => !button.disabled),
        ).toBe(false);
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.opened).toEqual([]);
    });

    it("opens the offers list and updates a bounded demo cart across dates without a purchase", async () => {
      const c = await visit();
      expect(c.openCurrentOffers()).toBe(true);
      const { message } = catalogOverview(c);
      const controls = (kind: string) => sessionControls(message, kind);
      const plus = (id: string) =>
        controls("plus").find((button) => button.dataset.offerId === id)!;
      await press(controls("open")[0]!);
      expect(c.readLocalEstimate()).toBeUndefined();
      await press(plus("first"));
      await press(plus("first"));
      expect(plus("first").disabled).toBe(true);
      expect(c.readLocalEstimate()?.text).toContain("2,46");
      await press(controls("minus")[0]!);
      expect(c.readLocalEstimate()?.text).toContain("1,23");
      await press(controls("day").find((d) => d.dataset.day === "2099-07-05")!);
      await press(plus("second"));
      expect(controls("subtotal")[0]!.textContent).toContain("5,79");
      const estimate = c.readLocalEstimate()!;
      expect(estimate.text).toContain("5,79");
      expect(estimate.text).toContain("Simulação");
      await press(controls("remove")[0]!);
      expect(estimate.signal.aborted).toBe(true);
      expect(c.readLocalEstimate()?.text).not.toContain("5,79");
      expect(c.readLocalEstimate()).toBeDefined();
      c.back();
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.opened).toEqual([]);
      expect(
        c.events.some((e) => e.type === "morro:commerce-cta-activated"),
      ).toBe(false);
    });

    it.each([
      "revision",
      "place",
      "destination",
      "payments",
      "capability",
    ] as const)(
      "refuses to simulate an admission outside its published scope: %s",
      async (reason) => {
        const d = ticketFixture();
        if (reason === "revision") d.revision.number++;
        if (reason === "capability") d.profile.capabilities = [];
        for (const offer of d.commerce.offers) {
          if (!("admission" in offer)) continue;
          if (reason === "place") offer.admission.placeId = "place-b";
          if (reason === "destination")
            offer.admission.destinationId = "morro-de-sao-paulo";
        }
        const c = await visit(d, {
          ...sessionOwner,
          modules: { ...sessionOwner.modules, payments: reason === "payments" },
        });
        const { message } = catalogOverview(c);
        expect(c.overviewCards().length).toBeGreaterThan(0);
        expect(sessionControls(message, "open")).toHaveLength(0);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(c.opened).toEqual([]);
      },
    );

    it("opens the scoped schedule without authorizing the ordinary offers action", async () => {
      const d = ticketFixture();
      d.actions.secondaryActions = [];
      const c = await visit(d);
      const { message } = catalogOverview(c);
      expect(c.openCurrentOffers()).toBe(false);
      await press(sessionControls(message, "schedule-tab")[0]!);
      expect(sessionControls(message, "open")).toHaveLength(1);
      expect(message.querySelector(".md-place-catalog-links")).toBeNull();
      expect(c.opened).toEqual([]);
    });

    it("retains a later published slot after its representative sale closes", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const d = ticketFixture();
        const first = d.commerce.offers[0]!;
        if (!("admission" in first)) throw Error("missing fixture");
        first.salesEndsAt = new Date(Date.now() + 1000).toISOString();
        if (!("expiresAt" in first.admission)) throw Error("missing expiry");
        first.admission.expiresAt = first.salesEndsAt;
        const c = await visit(d);
        const { message } = catalogOverview(c);
        vi.advanceTimersByTime(1100);
        await press(sessionControls(message, "open")[0]!);
        expect(
          sessionControls(message, "day").map((b) => b.dataset.day),
        ).toEqual(["2099-07-05"]);
        await press(sessionControls(message, "plus")[0]!);
        expect(c.readLocalEstimate()?.text).toContain("4,56");
      } finally {
        vi.useRealTimers();
      }
    });

    it("clears the mixed subtotal when one of two different admissions expires", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const d = ticketFixture();
        const [first, second] = d.commerce.offers;
        if (
          !first ||
          !second ||
          !("admission" in first) ||
          !("admission" in second)
        )
          throw Error("missing fixture");
        first.admission.subtype = "sunset";
        second.admission.subtype = "party";
        if (!("expiresAt" in first.admission)) throw Error("missing expiry");
        first.admission.expiresAt = new Date(Date.now() + 1000).toISOString();
        const c = await visit(d);
        const { message } = catalogOverview(c);
        const controls = (kind: string) => sessionControls(message, kind);
        await press(controls("open")[0]!);
        await press(controls("plus")[0]!);
        c.returnFromSection();
        await Promise.resolve();
        await press(controls("open")[1]!);
        await press(controls("plus")[0]!);
        expect(c.readLocalEstimate()?.text).toContain("5,79");
        vi.advanceTimersByTime(1100);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(controls("subtotal")).toHaveLength(0);
        expect(controls("plus")[0]!.disabled).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    });

    it("keeps a rejected admission price out of the ordinary catalog and conversation", async () => {
      const d = ticketFixture();
      const conflict = d.commerce.offers[0]!;
      d.commerce.offers = [conflict];
      Object.assign(conflict, {
        name: "Conflicting price",
        price: { currency: "BRL", minorUnits: 77777 },
      });
      const c = await visit(d);
      c.openCurrentOffers();
      expect(c.catalogCards()).toEqual([]);
      expect(c.messages.map((row) => row.description).join(" ")).not.toMatch(
        /Conflicting price|777,77/u,
      );
      expect(c.readLocalEstimate()).toBeUndefined();
    });
    it("revokes an open demo on a payments policy change", async () => {
      const owner = { ...sessionOwner, modules: { ...sessionOwner.modules } };
      const c = await visit(ticketFixture(), owner);
      const { message } = catalogOverview(c);
      await press(sessionControls(message, "open")[0]!);
      await press(sessionControls(message, "plus")[0]!);
      const first = c.readLocalEstimate()!;
      owner.modules.payments = true;
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(first.signal.aborted).toBe(true);
    });
    it("drops a stale stock observation before the sale closes", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const c = await visit();
        const { message } = catalogOverview(c);
        await press(sessionControls(message, "open")[0]!);
        await press(sessionControls(message, "plus")[0]!);
        const preview = c.readLocalEstimate()!;
        expect(preview.signal.aborted).toBe(false);
        vi.advanceTimersByTime(50_000);
        await Promise.resolve();
        expect(preview.signal.aborted).toBe(true);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(sessionControls(message, "plus").some((b) => !b.disabled)).toBe(
          false,
        );
        expect(c.opened).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    describe("admission refresh", () => {
      const setup = async () => {
        const detail = ticketFixture();
        const next = structuredClone(detail);
        const read = vi
          .fn<() => unknown>()
          .mockReturnValueOnce(detail)
          .mockReturnValue(next);
        const c = actualPlaceDetailConsumer(
          "pt",
          read,
          undefined,
          false,
          true,
          sessionOwner,
        );
        await c.select(location);
        const { message, track } = catalogOverview(c);
        const buttons = (kind: string) => sessionControls(message, kind);
        const expire = () => {
          vi.advanceTimersByTime(50_001);
          for (const offer of next.commerce.offers) {
            if ("admission" in offer && "expiresAt" in offer.admission) {
              offer.admission.observedAt = new Date().toISOString();
              offer.admission.expiresAt = new Date(
                Date.now() + 30_000,
              ).toISOString();
              offer.admission.price.minorUnits = 789;
            }
          }
          expect(read).toHaveBeenCalledTimes(1);
          expect(buttons("refresh")).toHaveLength(1);
        };
        return { c, next, read, message, track, buttons, expire };
      };
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      });
      afterEach(() => {
        vi.useRealTimers();
      });
      it("reads only on demand, drops the old subtotal and keeps the same sheet", async () => {
        const { c, buttons, expire, read, track } = await setup();
        const before = c.snapshot();
        await press(buttons("open")[0]!);
        await press(buttons("plus")[0]!);
        const old = c.readLocalEstimate()!;
        expire();
        expect(old.signal.aborted).toBe(true);
        const refresh = buttons("refresh")[0]!;
        await press(refresh);
        refresh.listeners.get("click")!();
        await settleDetailRefresh();
        expect(read).toHaveBeenCalledTimes(2);
        expect(buttons("refresh")).toHaveLength(0);
        expect(buttons("subtotal")).toHaveLength(0);
        await press(buttons("plus")[0]!);
        expect(c.readLocalEstimate()?.text).toContain("7,89");
        c.returnFromSection();
        await Promise.resolve();
        expect(catalogOverview(c).track).toBe(track);
        expect(c.snapshot()).toEqual({
          ...before,
          detailRequests: before.detailRequests + 1,
        });
        expect(c.opened).toEqual([]);
        expect(
          c.events.some((e) => e.type === "morro:commerce-cta-activated"),
        ).toBe(false);
        vi.advanceTimersByTime(30_001);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(buttons("refresh")).toHaveLength(1);
        expect(read).toHaveBeenCalledTimes(2);
      });
      it.each([
        "empty",
        "unit",
        "revision",
        "offer",
        "product",
        "slot",
        "destination",
        "stale",
        "outage",
      ])(
        "rejects %s on the expired card and lets the reader retry",
        async (reason) => {
          const { c, next, buttons, read, expire, track } = await setup();
          const stale = structuredClone(next);
          expire();
          const bad = structuredClone(next);
          if (reason === "empty") bad.commerce.offers = [];
          if (reason === "unit") bad.actions.businessId = "other";
          if (reason === "revision") bad.revision.id = "other";
          if (reason === "destination")
            bad.profile.destinationId = bad.actions.destinationId =
              "morro-de-sao-paulo";
          for (const offer of bad.commerce.offers) {
            if (reason === "offer") offer.id += "-other";
            if ("admission" in offer) {
              if (reason === "product")
                offer.productId = bad.commerce.products[1]!.id;
              if (reason === "slot")
                offer.experienceStartsAt = offer.experienceStartsAt.replace(
                  "01:30",
                  "01:45",
                );
              offer.admission.businessId = bad.actions.businessId;
              offer.admission.destinationId = bad.profile.destinationId;
            }
          }
          if (reason === "outage")
            read.mockImplementationOnce(() => {
              throw Error("offline");
            });
          else read.mockReturnValueOnce(reason === "stale" ? stale : bad);
          await press(buttons("refresh")[0]!);
          await settleDetailRefresh();
          expect(buttons("open").filter((b) => !b.disabled)).toHaveLength(0);
          expect(c.readLocalEstimate()).toBeUndefined();
          expect(catalogOverview(c).track).toBe(track);
          await press(buttons("refresh")[0]!);
          await settleDetailRefresh();
          await press(buttons("open")[0]!);
          await press(buttons("plus")[0]!);
          expect(c.readLocalEstimate()?.text).toContain("7,89");
          expect(c.opened).toEqual([]);
        },
      );
      it("expires in the schedule and restores only a verified published slot", async () => {
        const { c, buttons, next, expire } = await setup();
        expire();
        await press(buttons("schedule-tab")[0]!);
        const refresh = buttons("refresh")[0]!;
        expect(refresh.textContent).toBe("Atualizar disponibilidade");
        next.commerce.offers = next.commerce.offers.slice(0, 1);
        await press(refresh);
        await settleDetailRefresh();
        const trigger = buttons("open")[0]!;
        expect(c.document.activeElement).toBe(trigger);
        expect(trigger.getAttribute("aria-label")).not.toContain(
          "Indisponível",
        );
        await press(trigger);
        await press(buttons("plus")[0]!);
        expect(c.readLocalEstimate()?.text).toContain("7,89");
        await press(buttons("day")[1]!);
        expect(buttons("plus").some((b) => !b.disabled)).toBe(false);
      });
      it("ignores a late read after leaving the detail", async () => {
        const { c, next, buttons, expire, read } = await setup();
        expire();
        let complete!: () => void;
        read.mockReturnValueOnce(
          new Promise((resolve) => {
            complete = () => resolve(next);
          }),
        );
        await press(buttons("refresh")[0]!);
        c.back();
        await settleDetailRefresh();
        const left = c.snapshot();
        complete();
        await settleDetailRefresh();
        expect(c.snapshot()).toEqual(left);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(c.opened).toEqual([]);
      });
    });

    it("withdraws the storefront shortcuts on expiry without removing other products", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const d = fixture();
        d.actions.secondaryActions.push({
          ...d.actions.secondaryActions[0]!,
          id: "products",
          label: "Products",
          value: "place-action:products:place-a",
        });
        d.commerce.products.push({
          id: "another",
          name: "Other",
          description: "",
        });
        d.commerce.offers[0]!.salesEndsAt = new Date(
          Date.now() + 1000,
        ).toISOString();
        const c = actualPlaceDetailConsumer(
          "en",
          () => d,
          undefined,
          false,
          true,
          destination,
        );
        await c.select(location);
        const { message } = catalogOverview(c);
        const links = () => message.querySelector(".md-place-catalog-links");
        expect(Array.from(links()!.children, (n) => n.textContent)).toEqual([
          "Information",
          "Offers",
          "Products",
        ]);
        vi.advanceTimersByTime(1000);
        expect(links()).toBeNull();
        expect(c.overviewCards().map((card) => card.id)).toEqual(["another"]);
        expect(c.opened).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("invalidates an open cart before reading after a detail closes", async () => {
      const c = actualPlaceDetailConsumer(
        "pt",
        fixture,
        undefined,
        false,
        true,
        destination,
      );
      await c.select(location);
      expect(c.openCurrentOffers()).toBe(true);
      control(c).enter("2");
      const p = c.readLocalEstimate()!;
      const onAbort = vi.fn();
      p.signal.addEventListener("abort", onAbort);
      c.back();
      expect(c.readState().stage).toBe("menu");
      expect(p.signal.aborted).toBe(true);
      expect(onAbort).toHaveBeenCalledOnce();
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.opened).toEqual([]);
    });
    function expectNoCatalog(c: PlaceDetailConsumer, rail: number) {
      const assertHidden = () => {
        expect(c.overviewCards()).toEqual([]);
        expect(c.catalogCards()).toEqual([]);
        expect(control(c).copy).not.toContain("12,90");
      };
      assertHidden();
      c.clickRail(action, rail);
      c.click(action);
      assertHidden();
      expect(c.openCurrentOffers()).toBe(false);
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.opened).toEqual([]);
    }

    it.each(["restaurants", "nightlife"] as const)(
      "hides a single published %s price and both actions with marketplace off",
      async (category) => {
        const owner = {
          ...destination,
          id: "ilheus",
          modules: { ...destination.modules, marketplace: false },
        };
        const d = fixture();
        d.profile.destinationId = d.actions.destinationId = owner.id;
        Object.assign(d.profile, { categoryId: category });
        const products = "place-action:products:place-a";
        const directions = "place-action:directions:place-a";
        Object.assign(d.actions, {
          primaryAction: {
            ...d.actions.secondaryActions[0],
            id: "products",
            label: "Products",
            value: products,
          },
        });
        d.actions.secondaryActions.push({
          id: "directions",
          label: "Directions",
          value: directions,
          disabled: false,
          availability: "available",
        });
        const c = actualPlaceDetailConsumer(
          "pt",
          () => d,
          undefined,
          false,
          true,
          owner,
        );
        await c.select({ ...location, category, destinationId: owner.id });
        const rail = c.rails.at(-1)!.map(({ value }) => value);
        expect(rail).toContain(directions);
        expect(rail).not.toContain(products);
        expect(rail).not.toContain(action);
        c.click(products);
        expectNoCatalog(c, c.rails.length - 1);
      },
    );

    it.each(["pending", "overview", "section"] as const)(
      "revokes a canonical price and stale callbacks during %s without changing scope",
      async (stage) => {
        const pending = deferredDetail();
        const c = actualPlaceDetailConsumer(
          "pt",
          () => pending.promise,
          undefined,
          false,
          true,
          destination,
        );
        const selection = c.select(location);
        expect(c.snapshot().detailRequests).toBe(1);
        if (stage !== "pending") {
          pending.resolve(fixture());
          await selection;
          expect(c.overviewCards()).toHaveLength(1);
          if (stage === "section") {
            c.clickRail(action);
            expect(c.catalogCards()).toHaveLength(1);
          }
          expect(control(c).copy).toContain("12,90");
        }
        const rail = c.rails.length - 1;
        const before = c.camera();
        expect(() =>
          c.setOwner({
            ...destination,
            modules: { ...destination.modules, marketplace: false },
          }),
        ).toThrow("EXPLORE_SCOPE_CHANGED");
        expect(c.camera()).toEqual(before);
        if (stage === "pending") {
          pending.resolve(fixture());
          await selection;
          expect(c.camera().center).toEqual([
            location.longitude,
            location.latitude,
          ]);
        }
        const selected = c.camera();
        expectNoCatalog(c, rail);
        expect(c.camera()).toEqual(selected);
        expect(c.snapshot().detailRequests).toBe(1);
      },
    );

    it.each(["resolve", "reject"] as const)(
      "clears the price while a locale refresh is pending and after %s",
      async (result) => {
        const owner = { ...destination, id: "morro-de-sao-paulo" };
        const detail = fixture();
        detail.profile.destinationId = detail.actions.destinationId = owner.id;
        const pending = deferredDetail();
        const c = actualPlaceDetailConsumer(
          "pt",
          (_, { locale }) => (locale === "pt" ? detail : pending.promise),
          undefined,
          false,
          true,
        );
        c.setOwner(owner);
        c.document.documentElement.dataset.destinationSource =
          "destination-owner";
        await c.select({
          ...canonicalLocation("place-a"),
          destinationId: owner.id,
          category: location.category,
        });
        const rail = c.rails.length - 1;
        c.clickRail(action);
        expect(control(c).copy).toContain("12,90");
        c.changeLocale("en");
        expect(c.snapshot().detailRequests).toBe(2);
        c.setOwner({
          ...owner,
          modules: { ...owner.modules, marketplace: false },
        });
        const visible = c.catalogCards();
        if (result === "resolve") pending.resolve(detail);
        else pending.reject(Error("offline"));
        await settleDetailRefresh();
        expect(visible).toEqual([]);
        expectNoCatalog(c, rail);
      },
    );
    it("drops an open cart when marketplace authority is withdrawn", async () => {
      const owner = { ...destination, id: "morro-de-sao-paulo" };
      const d = fixture();
      d.profile.destinationId = d.actions.destinationId = owner.id;
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
      );
      c.setOwner(owner);
      c.document.documentElement.dataset.destinationSource =
        "destination-owner";
      await c.select({
        ...canonicalLocation("place-a"),
        destinationId: owner.id,
        category: location.category,
      });
      expect(c.openCurrentOffers()).toBe(true);
      control(c).enter("2");
      const p = c.readLocalEstimate()!;
      c.setOwner({
        ...owner,
        modules: { ...owner.modules, marketplace: false },
      });
      expect(p.signal.aborted).toBe(true);
      c.setOwner(owner);
      expect(c.readLocalEstimate()).toBeUndefined();
    });
    it("keeps expired, ambiguous and foreign offers out of mixed promotions", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const d = fixture();
        const a = d.commerce.offers[0]!;
        const old = {
          ...a,
          name: "Antiga",
          price: { minorUnits: 12345, currency: "BRL" },
        };
        d.commerce.offers.push(
          {
            ...old,
            id: "end",
            salesEndsAt: new Date(Date.now() + 1000).toISOString(),
          },
          {
            ...old,
            id: "duplicated",
            salesEndsAt: new Date(Date.now() - 1).toISOString(),
          },
          { ...old, id: "duplicated" },
          { ...old, id: "foreign", productId: "missing" },
        );
        const c = actualPlaceDetailConsumer(
          "pt",
          () => d,
          undefined,
          false,
          true,
          destination,
        );
        await c.select(location);
        expect(c.overviewCards().map((card) => card.id)).toEqual(["o", "end"]);
        expect(c.openCurrentOffers()).toBe(true);
        expect(c.catalogCards().map((card) => card.id)).toEqual(["o", "end"]);
        vi.advanceTimersByTime(1000);
        expect(c.catalogCards().map((card) => card.id)).toEqual(["o"]);
        expect(c.openCurrentOffers()).toBe(true);
        expect(c.catalogCards().map((card) => card.id)).toEqual(["o"]);
        expect(c.messages.at(-1)?.description).toContain("12,90");
        expect(c.messages.at(-1)?.description).not.toMatch(/Antiga|123,45/u);
        expect(c.snapshot().detailRequests).toBe(1);
        expect(c.opened).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it.each(["visible", "return", "single", "focused"])(
      "expires the overview offer without losing products or position (%s)",
      async (mode) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
        try {
          const d = fixture();
          d.commerce.offers[0]!.salesEndsAt = new Date(
            Date.now() + 1000,
          ).toISOString();
          if (mode === "focused")
            d.commerce.offers.push({ ...d.commerce.offers[0]!, id: "second" });
          else if (mode !== "single") {
            d.actions.secondaryActions.push({
              ...d.actions.secondaryActions[0]!,
              id: "products",
              value: "place-action:products:place-a",
              label: "Products",
            });
            // The product and the expiring offer share an ID, not an identity.
            d.commerce.products.push({
              id: "o",
              name: "Other",
              description: "",
            });
          }
          const c = actualPlaceDetailConsumer(
            "pt",
            () => d,
            undefined,
            false,
            true,
            destination,
          );
          await c.select(location);
          c.setReadingScroll(37);
          const before = c.snapshot();
          const { message, track } = catalogOverview(c);
          const product = track?.children[1];
          if (mode === "focused") track!.focus();
          vi.advanceTimersByTime(999);
          expect(c.overviewCards()[0]?.text).toContain("12,90");
          if (mode === "return") {
            expect(c.openCurrentOffers()).toBe(true);
            // Cross the deadline while detached, without firing a timer.
            vi.setSystemTime(Date.now() + 1);
            c.returnFromSection();
            expect(c.document.activeElement).toBe(message);
          } else vi.advanceTimersByTime(1);
          if (mode === "focused")
            expect(c.document.activeElement).toBe(message);
          if (mode === "single" || mode === "focused")
            expect(c.overviewCards()).toEqual([]);
          else {
            expect(c.overviewCards()).toEqual([
              { id: "o", productId: "o", text: "Other" },
            ]);
            expect(catalogOverview(c).track).toBe(track);
            expect(track!.children[0]).toBe(product);
          }
          expect(c.readingScroll()).toBe(37);
          expect(c.snapshot()).toEqual(before);
          expect(c.opened).toEqual([]);
        } finally {
          vi.useRealTimers();
        }
      },
    );

    function manyOffers() {
      const d = fixture();
      d.commerce.offers = ["first", "second", "third"].map((id) => ({
        ...d.commerce.offers[0]!,
        id,
      }));
      return d;
    }

    it.each([
      ["pt", "Ver todas"],
      ["en", "View all"],
      ["es", "Ver todas"],
      ["he", "הצגת כל ההצעות"],
    ] as const)(
      "exposes all offers only for a measured overflowing overview in %s",
      async (locale, label) => {
        const c = actualPlaceDetailConsumer(
          locale,
          manyOffers,
          undefined,
          false,
          true,
          destination,
        );
        let resize: (() => void) | undefined;
        Object.assign(c.document.defaultView!, {
          ResizeObserver: class {
            constructor(callback: () => void) {
              resize = callback;
            }
            observe() {}
            disconnect() {
              resize = undefined;
            }
          },
        });
        await c.select(location);
        const before = c.snapshot();
        const selected = c.getSelectedMarkerIds();
        const { track, button, open, message } = catalogOverview(c);
        expect(track!.getAttribute("role")).toBe("region");
        expect(track!.getAttribute("aria-label")).toBeTruthy();
        expect(track!.children).toHaveLength(3);
        const ids = ["first", "second", "third"];
        expect(c.overviewCards().map((card) => card.id)).toEqual(ids);
        expect(button!.textContent).toBe(label);
        expect(button!.type).toBe("button");
        expect(button!.parentElement!.hidden).toBe(true);
        Object.assign(track!, { clientWidth: 600, scrollWidth: 600 });
        resize!();
        expect(track!.tabIndex).toBe(-1);
        expect(button!.parentElement!.hidden).toBe(true);
        open();
        expect(c.catalogCards()).toEqual([]);
        Object.assign(track!, { clientWidth: 310 });
        resize!();
        expect(track!.tabIndex).toBe(0);
        expect(button!.parentElement!.hidden).toBe(false);
        c.setReadingScroll(37);
        button!.focus();
        // The shell observes the new message before the list settles.
        queueMicrotask(() => c.setReadingScroll(900));
        open();
        await Promise.resolve();
        expect(c.readingScroll()).toBe(0);
        expect(c.document.activeElement).toBe(message);
        expect(c.conversation.recentTurns().at(-1)?.userAction).toBe(action);
        expect(catalogOverview(c).track).toBeNull();
        expect(resize).toBeUndefined();
        expect(c.catalogCards().map((card) => card.id)).toEqual(ids);
        expect(control(c).input).toBeDefined();
        Object.assign(track!, { clientWidth: 600 });
        c.returnFromSection();
        expect(c.readingScroll()).toBe(37);
        expect(catalogOverview(c).track).toBe(track);
        expect(button!.parentElement!.hidden).toBe(true);
        expect(resize).toBeDefined();
        expect(c.snapshot()).toEqual(before);
        expect(c.getSelectedMarkerIds()).toEqual(selected);
        expect(c.opened).toEqual([]);
        expect(
          c.events.some((e) => e.type === "morro:commerce-cta-activated"),
        ).toBe(false);
      },
    );
    it("ignores detached, superseded and foreign catalog shortcuts", async () => {
      const d = manyOffers();
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
        destination,
      );
      let resize: () => void;
      Object.assign(c.document.defaultView!, {
        ResizeObserver: class {
          constructor(callback: () => void) {
            resize = callback;
          }
          observe(node: HTMLElement) {
            Object.assign(node, { clientWidth: 280, scrollWidth: 760 });
            resize();
          }
          disconnect() {}
        },
      });
      await c.select(location);
      const old = catalogOverview(c);
      expect(old.button!.parentElement!.hidden).toBe(false);
      d.revision = { id: "revised", number: 2 };
      await c.select(location);
      const current = catalogOverview(c);
      expect(current.button).not.toBe(old.button);
      old.open();
      expect(c.catalogCards()).toEqual([]);
      c.changeDestination("other");
      current.open();
      expect(c.catalogCards()).toEqual([]);
      expect(c.opened).toEqual([]);
    });
    it("keeps one card full width and skips empty or unauthorized offer controls", async () => {
      const d = fixture();
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
        destination,
      );
      await c.select(location);
      expect(c.overviewCards()).toHaveLength(1);
      expect(catalogOverview(c).track).toBeNull();
      expect(catalogOverview(c).button).toBeNull();
      d.commerce.offers = [];
      await c.select(location);
      expect(c.overviewCards()).toEqual([]);
      expect(catalogOverview(c).button).toBeNull();
      d.commerce.offers = manyOffers().commerce.offers;
      d.actions.secondaryActions[0]!.disabled = true;
      await c.select(location);
      expect(c.overviewCards()).toEqual([]);
      expect(catalogOverview(c).button).toBeNull();
    });
    function control(c: PlaceDetailConsumer) {
      const nodes = Array.from(
        c.document
          .getElementById("assistant-category-results-message")!
          .querySelectorAll<HTMLElement>("*"),
      );
      const input = nodes.find((n) => n.tagName === "input") as
        (HTMLInputElement & { listeners: Map<string, () => void> }) | undefined;
      const output = nodes.find((n) => n.tagName === "output");
      return {
        input,
        output,
        copy: nodes.map((n) => n.textContent).join(" "),
        captions: nodes
          .filter((n) => n.className === "md-place-catalog-price-caption")
          .map((n) => n.textContent),
        fields: nodes
          .filter(
            (n) =>
              n.className?.startsWith("md-place-catalog-") &&
              n.className !== "md-place-catalog-heading",
          )
          .map((n) => n.className),
        enter: (units: string) => {
          input!.value = units;
          input!.listeners.get("input")!();
          return output!.textContent;
        },
      };
    }
    it.each([
      ["pt", "Simulação local", "pt-BR"],
      ["en", "Local estimate", "en-US"],
      ["es", "Simulación local", "es-ES"],
      ["he", "הדמיה מקומית", "he-IL"],
    ] as const)(
      "uses the published price in %s without checkout or extra requests",
      async (locale, copy, tag) => {
        const c = actualPlaceDetailConsumer(
          locale,
          fixture,
          undefined,
          false,
          true,
          destination,
        );
        await c.select(location);
        expect(control(c).input).toBeUndefined();
        c.click(action);
        const form = control(c);
        expect(form.copy).toContain(copy);
        expect(form.captions).toEqual([
          {
            pt: "Preço de catálogo",
            en: "Catalog price",
            es: "Precio de catálogo",
            he: "מחיר קטלוגי",
          }[locale],
        ]);
        expect(form.fields).toContain("md-place-catalog-name");
        expect(form.fields).toContain("md-place-catalog-price");
        expect(form.output?.hidden).toBe(true);
        const before = c.snapshot();
        expect(before.detailRequests).toBe(1);
        expect(form.enter("3")).toContain(
          new Intl.NumberFormat(tag, {
            style: "currency",
            currency: "BRL",
          }).format(38.7),
        );
        expect(form.output?.hidden).toBe(false);
        for (const bad of ["", "0", "-1", "1.5", "1e3", "9007199254740991"]) {
          expect(form.enter(bad)).toBe("");
          expect(form.output?.hidden).toBe(true);
        }
        expect(c.snapshot()).toEqual(before);
        expect(c.opened).toEqual([]);
        expect(
          c.events.some((e) => e.type === "morro:commerce-cta-activated"),
        ).toBe(false);
      },
    );
    it.each(["restaurants", "nightlife"] as const)(
      "marketplace off in a third destination hides %s commerce",
      async (category) => {
        const owner = {
          ...destination,
          id: "ilheus",
          modules: { ...destination.modules, marketplace: false },
        };
        const d = fixture();
        d.profile.destinationId = d.actions.destinationId = owner.id;
        Object.assign(d.profile, { categoryId: category });
        const c = actualPlaceDetailConsumer(
          "pt",
          () => d,
          undefined,
          false,
          true,
          owner,
        );
        await c.select({ ...location, category, destinationId: owner.id });
        expect(c.openCurrentOffers()).toBe(false);
        expect(catalogOverview(c).track).toBeNull();
        expect(c.opened).toEqual([]);
      },
    );
    it.each(["itacare", "morro-de-sao-paulo", "ilheus"])(
      "reviews only the current public offer in %s without booking",
      async (id) => {
        const morro = id === "morro-de-sao-paulo";
        const owner = {
          ...destination,
          id,
          modules: { ...destination.modules },
        };
        const d = fixture();
        d.profile.destinationId = d.actions.destinationId = id;
        const point = morro ? canonicalLocation("place-a") : location;
        Object.assign(d.profile.location, {
          latitude: point.latitude,
          longitude: point.longitude,
        });
        const c = actualPlaceDetailConsumer(
          "pt",
          () => d,
          undefined,
          false,
          true,
          morro ? undefined : owner,
        );
        if (morro) c.setOwner(owner);
        const page = c.document.documentElement.dataset;
        await c.select({
          ...point,
          destinationId: id,
          category: location.category,
        });
        page.destinationSource = "fallback";
        expect(c.openCurrentOffers()).toBe(false);
        page.destinationSource = "destination-owner";
        for (const module of ["marketplace", "map"] as const) {
          owner.modules[module] = false;
          expect(c.openCurrentOffers()).toBe(false);
          owner.modules[module] = true;
        }
        expect(c.openCurrentOffers()).toBe(true);
        expect(c.readLocalEstimate()).toBeUndefined();
        const form = control(c);
        form.enter("2");
        const preview = c.readLocalEstimate()!;
        expect(preview.text).toContain("Menu");
        expect(preview.text).toContain("25,80");
        expect(preview.text).toContain("Sem reserva, pagamento ou ingresso");
        expect(Object.keys(preview)).toEqual(["text", "signal"]);
        expect(preview.signal.aborted).toBe(false);
        form.enter("0");
        expect(preview.signal.aborted).toBe(true);
        expect(c.readLocalEstimate()).toBeUndefined();
        form.enter("3");
        const next = c.readLocalEstimate()!;
        expect(next.text).toContain("38,70");
        c.changeDestination("other");
        expect(next.signal.aborted).toBe(true);
        expect(c.openCurrentOffers()).toBe(false);
        expect(c.readLocalEstimate()).toBeUndefined();
        expect(c.snapshot().detailRequests).toBe(1);
        expect(c.opened).toEqual([]);
        expect(
          c.events.some((e) => e.type === "morro:commerce-cta-activated"),
        ).toBe(false);
      },
    );

    it("rejects expired offers, ambiguous IDs and cross-business promotion shortcuts", async () => {
      let detail = fixture();
      const c = actualPlaceDetailConsumer(
        "pt",
        () => detail,
        undefined,
        false,
        true,
        destination,
      );
      await c.select({ ...location, businessId: "another" });
      expect(c.openCurrentOffers()).toBe(false);
      for (const change of [
        () => {
          detail.commerce.offers[0]!.salesEndsAt = "2022-01-01T00:00:00Z";
        },
        () => {
          detail.commerce.offers.push(detail.commerce.offers[0]!);
        },
        () => {
          detail.commerce.products = [];
        },
        () => {
          detail.actions.secondaryActions[0]!.disabled = true;
        },
        () => {
          detail.profile.destinationId = "other";
        },
      ]) {
        detail = fixture();
        change();
        await c.select(location);
        expect(c.openCurrentOffers()).toBe(false);
        expect(c.readLocalEstimate()).toBeUndefined();
      }
      expect(c.opened).toEqual([]);
    });

    it.each([
      ["pt", "America/Bahia", "01/01/2027", "00:30", "00:50"],
      ["pt", "America/Manaus", "31/12/2026", "23:30", "23:50"],
      ["en", "America/Manaus", "12/31/2026", "23:30", "23:50"],
      ["es", "America/Manaus", "31/12/2026", "23:30", "23:50"],
      ["he", "America/Manaus", "31.12.2026", "23:30", "23:50"],
      ["pt", undefined, "", "", ""],
      ["pt", "Invalid/Local", "", "", ""],
    ] as const)(
      "uses the event destination clock in the overview, section and conversation (%s, %s)",
      async (locale, timezone, day, start, end) => {
        const owner = {
          ...destination,
          id: timezone === "America/Bahia" ? "itacare" : "synthetic-manaus",
          ...(timezone ? { timezone } : {}),
        };
        const detail = fixture();
        detail.profile.destinationId = detail.actions.destinationId = owner.id;
        const c = actualPlaceDetailConsumer(
          locale,
          () => ({
            ...detail,
            profile: { ...detail.profile, categoryId: "nightlife" },
            commerce: {
              ...detail.commerce,
              offers: [
                {
                  ...detail.commerce.offers[0],
                  name: "Evento local",
                  price: null,
                  experienceStartsAt: "2027-01-01T03:30:00Z",
                  experienceEndsAt: "2027-01-01T03:50:00Z",
                },
              ],
            },
          }),
          undefined,
          false,
          true,
          owner,
        );
        await c.select({
          ...location,
          category: "nightlife",
          destinationId: owner.id,
        });
        const overview = c.overviewCards()[0]?.text;
        c.click(action);
        for (const text of [
          overview,
          c.catalogCards()[0]?.text,
          c.messages.at(-1)?.description,
        ]) {
          expect(text).toContain("Evento local");
          if (day) {
            expect(text).toContain(day);
            expect(text).toContain(start);
            expect(text).toContain(end);
          } else expect(text).not.toMatch(/\d\d:\d\d|202[67]/u);
        }
        expect(c.opened).toEqual([]);
      },
    );
    it("does not multiply a scheduled group offer without a billing unit", async () => {
      const d = fixture();
      const offer = d.commerce.offers[0]!;
      Object.assign(offer, {
        name: "Degustação",
        description: "Preço para o grupo de até quatro pessoas",
        experienceStartsAt: "2099-03-05T22:00:00Z",
        experienceEndsAt: "2099-03-06T00:00:00Z",
        price: { minorUnits: 42000, currency: "BRL" },
      });
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
        { ...destination, timezone: "America/Bahia" },
      );
      await c.select(location);
      c.click(action);
      const form = control(c);
      expect(form.copy).toContain(offer.description);
      expect(form.copy).toContain("420,00");
      expect(form.fields).toContain("md-place-catalog-schedule");
      expect(form.input ? form.enter("3") : "").toBe("");
      expect(form.input).toBeUndefined();
      expect(form.output).toBeUndefined();
      expect(c.readLocalEstimate()).toBeUndefined();
      expect(c.opened).toEqual([]);
    });
    it("keeps the published schedule and description without inventing a missing price", async () => {
      const d = fixture();
      const offer = d.commerce.offers[0]!;
      const c = actualPlaceDetailConsumer(
        "pt",
        () => ({
          ...d,
          commerce: {
            ...d.commerce,
            offers: [
              {
                ...offer,
                price: null,
                description: "Menu do dia",
                experienceStartsAt: "2027-03-21T18:00:00Z",
              },
            ],
          },
        }),
        undefined,
        false,
        true,
        { ...destination, timezone: "America/Bahia" },
      );
      await c.select(location);
      c.click(action);
      const form = control(c);
      expect(form.fields).toEqual([
        "md-place-catalog-name",
        "md-place-catalog-schedule",
        "md-place-catalog-description",
      ]);
      expect(form.copy).toContain("Menu do dia");
      expect(form.captions).toEqual([]);
      expect(form.input).toBeUndefined();
      expect(form.output).toBeUndefined();
      expect(c.opened).toEqual([]);
    });
    it("drops a timed price even without input and rejects imprecise totals", async () => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      try {
        const d = fixture();
        const offer = d.commerce.offers[0]!;
        offer.salesEndsAt = new Date(Date.now() + 1000).toISOString();
        offer.price.minorUnits = 1;
        const c = actualPlaceDetailConsumer(
          "pt",
          () => d,
          undefined,
          false,
          true,
          destination,
        );
        await c.select(location);
        c.click(action);
        const form = control(c);
        expect(form.enter("9007199254740991")).toBe("");
        expect(form.enter("2")).toContain("0,02");
        form.input!.focus();
        vi.advanceTimersByTime(1000);
        expect(control(c).input).toBeUndefined();
        expect(
          c.document.activeElement?.matches(".md-place-section-return"),
        ).toBe(true);
        expect(form.output?.textContent).toBe("");
      } finally {
        vi.useRealTimers();
      }
    });
    it("invalidates changed revisions, language, destination and detached inputs", async () => {
      let detail = fixture();
      const c = actualPlaceDetailConsumer(
        "pt",
        () => detail,
        undefined,
        false,
        true,
        destination,
      );
      await c.select(location);
      c.click(action);
      const before = control(c);
      expect(before.enter("2")).toContain("25,80");
      detail = fixture();
      detail.revision = { id: "new", number: 2 };
      detail.commerce.offers[0]!.price.minorUnits = 750;
      await c.select(location);
      c.click(action);
      expect(before.enter("2")).toBe("");
      const fresh = control(c);
      expect(fresh.output?.textContent).toBe("");
      expect(fresh.enter("2")).toContain("15,00");
      c.changeLocale("en");
      expect(control(c).input).toBeUndefined();
      expect(fresh.enter("1")).toBe("");
      await c.select(location);
      c.click(action);
      const current = control(c);
      expect(current.enter("2")).toContain("15.00");
      c.changeDestination("other");
      expect(control(c).input).toBeUndefined();
      expect(current.enter("3")).toBe("");
    });
    it("requires owner, map, marketplace, exact scope, enabled action and unique published pair", async () => {
      const owner = { ...destination, modules: { ...destination.modules } };
      let d = fixture();
      const c = actualPlaceDetailConsumer(
        "pt",
        () => d,
        undefined,
        false,
        true,
        owner,
      );
      const show = async (row: ExploreSearchResult = location) => {
        await c.select(row);
        c.click(action);
        return control(c).input;
      };
      expect(await show()).toBeDefined();
      for (const flag of ["map", "marketplace"] as const) {
        owner.modules[flag] = false;
        expect(await show()).toBeUndefined();
        owner.modules[flag] = true;
      }
      c.document.documentElement.dataset.destinationSource = "fallback";
      expect(await show()).toBeUndefined();
      c.document.documentElement.dataset.destinationSource =
        "destination-owner";
      expect(
        await show({ ...location, businessId: "foreign" }),
      ).toBeUndefined();
      expect(await show({ ...location, businessId: "" })).toBeUndefined();
      for (const invalidate of [
        () => {
          d.actions.businessId = "";
        },
        () => {
          d.actions.placeId = "other";
        },
        () => {
          d.profile.destinationId = "other";
        },
        () => {
          d.revision.number = 0;
        },
        () => {
          d.partial.commerce = "unavailable";
        },
        () => {
          d.actions.secondaryActions[0]!.disabled = true;
        },
        () => {
          d.actions.secondaryActions[0]!.availability = "sold_out";
        },
        () => {
          d.commerce.products = [];
        },
        () => {
          d.commerce.offers[0]!.productId = "foreign";
        },
        () => {
          d.commerce.offers[0]!.salesEndsAt = "2020-01-01T00:00:00Z";
        },
        () => {
          d.commerce.offers.push(d.commerce.offers[0]!);
        },
        () => {
          d.commerce.offers = [];
        },
      ]) {
        d = fixture();
        invalidate();
        expect(await show()).toBeUndefined();
      }
    });
  });
  it.each([
    ["pt", "Informações para a visita"],
    ["en", "Plan your visit"],
    ["es", "Prepara tu visita"],
    ["he", "מידע לביקור"],
  ] as const)(
    "discloses only the current published visit details in %s",
    async (locale, label) => {
      const c = actualPlaceDetailConsumer(locale, (id) => {
        const d = canonicalDetail(id);
        return id !== "place-a"
          ? d
          : {
              ...d,
              profile: {
                ...d.profile,
                location: {
                  ...d.profile.location,
                  address: "Rua de teste, 12",
                },
                openingHours: {
                  days: [
                    {
                      day: "monday",
                      closed: false,
                      periods: [{ opensAt: "08:00", closesAt: "16:00" }],
                    },
                  ],
                  note: null,
                },
              },
            };
      });
      await c.select(canonicalLocation("place-a"));
      const visit = () =>
        Array.from(
          c.document.getElementById("assistant-category-results-message")!
            .children,
        ).find((node) => node.className === "md-place-visit");
      const children = Array.from(visit()!.children).map(
        (node) => node.textContent,
      );
      expect(children[0]).toBe(label);
      expect(children[1]).toBe("Rua de teste, 12");
      expect(children[2]).toContain("08:00–16:00");
      expect(c.overviewCards()).toEqual([]);
      await c.select(canonicalLocation("place-b"));
      expect(visit()).toBeUndefined();
      expect(c.opened).toEqual([]);
    },
  );

  it("shows the authorized published catalog directly in the pilot overview and preserves the place", async () => {
    const detailFor = (id: string) => {
      const detail = canonicalDetail(id, "");
      return {
        ...detail,
        profile: { ...detail.profile, categoryId: "nightlife" },
        commerce: {
          products: [
            { id: "product-a", name: "Sunset", description: "Published" },
            { id: "product-b", name: "Other experience", description: "" },
          ],
          offers: [
            {
              id: "offer-a",
              productId: "product-a",
              name: "Sunset offer",
              description: "Published",
              price: { minorUnits: 4500, currency: "BRL" },
              salesEndsAt: null,
            },
          ],
          menu: null,
        },
        actions: {
          ...detail.actions,
          secondaryActions: [
            ...detail.actions.secondaryActions,
            ...["products", "offers"].map((kind) => ({
              id: kind,
              label: kind,
              value: "place-action:" + kind + ":" + id,
              disabled: id === "place-b",
            })),
          ],
        },
      };
    };
    const consumer = actualPlaceDetailConsumer("pt", detailFor);
    await consumer.select({
      ...canonicalLocation("place-a"),
      category: "nightlife",
    });
    expect(
      consumer.detailOrder().indexOf("md-place-catalog-overview"),
    ).toBeLessThan(
      consumer.detailOrder().indexOf("md-place-detail-secondary-actions"),
    );
    expect(consumer.overviewCards().map((card) => card.id)).toEqual([
      "offer-a",
      "product-b",
    ]);
    expect(consumer.overviewCards()[0]?.text).toContain("45,00");
    expect(consumer.overviewCards()[0]?.text).toContain("Preço de catálogo");
    expect(consumer.overviewCards()[1]?.text).toBe("Other experience");
    const before = consumer.snapshot();
    const action = consumer.document.createElement("button");
    action.dataset.value = "place-action:offers:place-a";
    action.dataset.contextRailOption = "true";
    action.focus();
    consumer.click("place-action:offers:place-a");
    expect(consumer.document.activeElement).toBe(
      consumer.document.getElementById("assistant-category-results-message"),
    );
    expect(consumer.overviewCards()).toEqual([]);
    consumer.returnFromSection();
    expect(consumer.overviewCards().map((card) => card.id)).toEqual([
      "offer-a",
      "product-b",
    ]);
    expect(consumer.snapshot()).toEqual(before);
    await consumer.select({
      ...canonicalLocation("place-b"),
      category: "restaurants",
    });
    expect(consumer.overviewCards()).toEqual([]);
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.overviewCards().map((card) => card.id)).toEqual([
      "offer-a",
      "product-b",
    ]);
    // Discovery memberships never replace the published business category.
    await consumer.select({
      ...canonicalLocation("place-a"),
      category: "attractions",
    });
    expect(consumer.overviewCards().map((card) => card.id)).toEqual([
      "offer-a",
      "product-b",
    ]);
    expect(
      consumer.events.some(
        (event) => event.type === "morro:commerce-cta-activated",
      ),
    ).toBe(false);
  });

  it("renders server published products and menu without falling through to free-text assistant", async () => {
    const detail = {
      ...canonicalDetail("place-a", ""),
      commerce: {
        products: [
          {
            id: "product-a",
            name: "Sunset",
            description: "Published experience",
          },
        ],
        offers: [
          {
            id: "offer-a",
            productId: "product-a",
            name: "Sunset offer",
            description: "Published offer",
            price: { minorUnits: 4500, currency: "BRL" },
            salesEndsAt: null,
          },
        ],
        menu: {
          id: "menu-a",
          name: "Evening menu",
          description: "",
          fallbackMediaId: null,
          fallbackDocumentUrl: null,
          categories: [
            {
              id: "cat-a",
              name: "Drinks",
              items: [
                {
                  id: "item-a",
                  name: "Juice",
                  description: "Fresh",
                  price: { minorUnits: 1200, currency: "BRL" },
                  available: true,
                  mediaId: null,
                  tags: [],
                  allergens: [],
                },
              ],
            },
          ],
        },
      },
      actions: {
        placeId: "place-a",
        destinationId: "morro-de-sao-paulo",
        businessId: "fixture-business",
        primaryAction: null,
        secondaryActions: ["products", "menu", "offers"].map((id) => ({
          id,
          label: id,
          value: `place-action:${id}:place-a`,
          disabled: false,
        })),
      },
    };
    const consumer = actualPlaceDetailConsumer("pt", () => detail);
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:products:place-a");
    expect(consumer.messages.at(-1)?.description).toContain(
      "Sunset — Published experience",
    );
    expect(consumer.catalogCards()).toEqual([
      {
        id: "product-a",
        productId: "product-a",
        text: "\nSunset — Published experience",
      },
    ]);
    expect(consumer.messages.at(-1)?.lineBreaks).toBe(
      (consumer.messages.at(-1)?.description.match(/\n/g) ?? []).length,
    );
    expect(consumer.messages.at(-1)?.lineBreaks).toBeGreaterThan(0);
    consumer.click("place-action:offers:place-a");
    expect(consumer.messages.at(-1)?.description).toContain(
      "Sunset offer — R$",
    );
    const offerCards = consumer.catalogCards();
    expect(offerCards).toHaveLength(1);
    expect(offerCards[0]?.id).toBe("offer-a");
    expect(offerCards[0]?.productId).toBe("product-a");
    expect(offerCards[0]?.text).toContain("Sunset offer — R$");
    expect(offerCards[0]?.text).toContain("45,00");
    consumer.click("place-action:menu:place-a");
    expect(consumer.messages.at(-1)?.description).toContain("Juice — R$");
    expect(
      consumer.events.some(
        (event) => event.type === "morro:assistant-option-selected",
      ),
    ).toBe(false);
    const count = consumer.messages.length;
    consumer.click("place-action:products:place-b");
    consumer.click("place-action:offers:place-b");
    expect(consumer.messages).toHaveLength(count);
    expect(
      consumer.events.some(
        (event) => event.type === "morro:commerce-cta-activated",
      ),
    ).toBe(false);
  });

  it.each(["pt", "en", "es", "he"] as const)(
    "omits canonical photos without authorized media (%s)",
    async (locale) => {
      const detail = {
        ...canonicalDetail("place-a"),
        actions: {
          placeId: "place-a",
          destinationId: "morro-de-sao-paulo",
          businessId: "fixture-business",
          primaryAction: null,
          secondaryActions: [
            {
              id: "photos",
              label: "Photos",
              value: "place-action:photos:place-a",
              disabled: false,
            },
          ],
        },
      };
      const consumer = actualPlaceDetailConsumer(locale, () => detail);
      await consumer.select(canonicalLocation("place-a"));
      const count = consumer.messages.length;
      expect(
        consumer.rails
          .at(-1)
          ?.some((row) => row.value === "place-action:photos:place-a"),
      ).toBe(false);
      const value = "place-action:photos:place-a";
      expect(await consumer.execute({ type: "apply_option", value })).toBe(
        false,
      );
      consumer.click(value);
      expect(consumer.messages).toHaveLength(count);
      expect(
        consumer.events.some(
          (e) => e.type === "morro:assistant-option-selected",
        ),
      ).toBe(false);
    },
  );

  it.each([false, true])(
    "restores nonzero reading position after shell anchoring unless closed (%s)",
    async (close) => {
      const detail = {
        ...canonicalDetail("place-a"),
        actions: {
          placeId: "place-a",
          destinationId: "morro-de-sao-paulo",
          businessId: "fixture-business",
          primaryAction: null,
          secondaryActions: [
            {
              id: "products",
              label: "Products",
              value: "place-action:products:place-a",
              disabled: false,
            },
          ],
        },
      };
      const consumer = actualPlaceDetailConsumer("pt", () => detail);
      await consumer.select(canonicalLocation("place-a"));
      consumer.setReadingScroll(180);
      consumer.click("place-action:products:place-a");
      consumer.simulateHeadingAnchor();
      consumer.returnFromSection();
      if (close) consumer.setAssistantHidden(true);
      await Promise.resolve();
      expect(consumer.readingScroll()).toBe(close ? 23 : 180);
    },
  );

  it("does not execute unadvertised catalog actions or reuse a previous place catalog", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      canonicalDetail(id),
    );
    await consumer.select(canonicalLocation("place-a"));
    const count = consumer.messages.length;
    consumer.click("place-action:products:place-a");
    consumer.click("place-action:menu:place-a");
    expect(consumer.messages).toHaveLength(count);
    await consumer.select(canonicalLocation("place-b"));
    const after = consumer.messages.length;
    consumer.click("place-action:products:place-a");
    expect(consumer.messages).toHaveLength(after);
  });
});

it("preserves the current catalog section during locale refresh", async () => {
  const consumer = actualPlaceDetailConsumer("pt", (id, { locale }) => ({
    ...canonicalDetail(id, ""),
    commerce: {
      products: [
        { id: "product-a", name: `Product ${locale}`, description: "" },
      ],
      offers: [],
      menu: null,
    },
    actions: {
      placeId: id,
      destinationId: "morro-de-sao-paulo",
      businessId: "fixture-business",
      primaryAction: null,
      secondaryActions: [
        {
          id: "products",
          label: "Products",
          value: `place-action:products:${id}`,
          disabled: false,
        },
      ],
    },
  }));
  await consumer.select(canonicalLocation("place-a"));
  consumer.click("place-action:products:place-a");
  expect(consumer.messages.at(-1)?.description).toContain("Product pt");
  consumer.changeLocale("en");
  await settleDetailRefresh();
  expect(consumer.messages.at(-1)?.description).toContain("Product en");
});

describe("place catalog detail visibility", () => {
  it("keeps the canonical detail id while excluding it from compact clipping", () => {
    const css = readFileSync(
      new URL("../../public/tourist-shell-v2.css", import.meta.url),
      "utf8",
    );
    expect(css).not.toMatch(/#assistant-category-results-message\s*\{/u);
    expect(css).toMatch(
      /#assistant-category-results-message:not\(\.md-assistant-place-detail-message\)\s*\{[^}]*max-height: 3\.25rem;[^}]*overflow: hidden;/u,
    );
    expect(css).toMatch(
      /\.messages-area\.md-assistant-message-scroll\s*\{[^}]*overflow-y: auto;/u,
    );
  });
});

describe("manual visual pilot in the active detail flow", () => {
  const photoDetail = (id: string) => ({
    ...canonicalDetail(id),
    media: {
      placeId: id,
      coverImage: {
        providerReference: `/images/${id}.jpg`,
        alt: `Photo ${id}`,
      },
      gallery: [],
    },
  });

  it.each(["typed", "rail"])(
    "keeps newer %s photos over a pending catalog command",
    async (channel) => {
      const consumer = actualPlaceDetailConsumer(
        "pt",
        (id) => ({
          ...photoDetail(id),
          actions: {
            ...canonicalDetail(id).actions,
            secondaryActions: [
              {
                id: "photos",
                label: "Ver fotos",
                value: `place-action:photos:${id}`,
                disabled: false,
              },
            ],
          },
        }),
        undefined,
        false,
        true,
      );
      await consumer.select(canonicalLocation("place-a"));
      const release = consumer.holdCatalog();
      const pending = consumer.execute({ type: "show_all_locations" });
      const value = "place-action:photos:place-a";
      if (channel === "typed")
        expect(await consumer.execute({ type: "apply_option", value })).toBe(
          true,
        );
      else consumer.clickRail(value);
      expect(consumer.media()?.src).toBe("/images/place-a.jpg");
      const before = consumer.snapshot();
      release([canonicalLocation("other")]);
      expect(await pending).toBe(false);
      expect(consumer.snapshot()).toEqual(before);
      expect(consumer.media()?.src).toBe("/images/place-a.jpg");
    },
  );

  const allDetailActions = (id: string) => ({
    ...photoDetail(id),
    actions: {
      ...canonicalDetail(id).actions,
      secondaryActions: ["info", "photos", "menu", "products", "offers"].map(
        (kind) => ({
          id: kind,
          label: kind,
          value: `place-action:${kind}:${id}`,
          disabled: false,
        }),
      ),
    },
  });

  it.each(["info", "photos", "menu", "products", "offers"])(
    "keeps newer published %s over a pending catalog command",
    async (kind) => {
      const consumer = actualPlaceDetailConsumer(
        "pt",
        allDetailActions,
        undefined,
        false,
        true,
      );
      await consumer.select(canonicalLocation("place-a"));
      const value = `place-action:${kind}:place-a`;
      expect(consumer.rails.at(-1)?.some((row) => row.value === value)).toBe(
        true,
      );
      const release = consumer.holdCatalog();
      const pending = consumer.execute({ type: "show_all_locations" });
      consumer.clickRail(value);
      expect(consumer.snapshot().stage).toBe("detail");
      const before = consumer.snapshot();
      const message = consumer.messages.at(-1);
      release([canonicalLocation("other")]);
      expect(await pending).toBe(false);
      expect(consumer.snapshot()).toEqual(before);
      expect(consumer.messages.at(-1)).toEqual(message);
    },
  );

  it.each(["info", "photos", "menu", "products", "offers"])(
    "keeps newer published %s over a pending category filter",
    async (kind) => {
      const consumer = actualPlaceDetailConsumer(
        "pt",
        allDetailActions,
        undefined,
        false,
        true,
      );
      expect(
        await consumer.execute({ type: "open_category", category: "beaches" }),
      ).toBe(true);
      await consumer.select(canonicalLocation("place-a"));
      const value = `place-action:${kind}:place-a`;
      expect(consumer.rails.at(-1)?.some((row) => row.value === value)).toBe(
        true,
      );
      const release = consumer.holdCatalog();
      const filter = getV1ExploreSubcategoryOptions("beaches", "pt").find(
        (row) => row.action === "all",
      )!;
      const pending = consumer.applyFilter(filter);
      // The filter invalidates the old rail; exercise the accepted detail
      // action itself (photos also has the native typed command route).
      if (kind === "photos") {
        expect(await consumer.execute({ type: "apply_option", value })).toBe(
          true,
        );
      } else {
        consumer.click(value);
      }
      expect(consumer.snapshot().stage).toBe("detail");
      const before = consumer.snapshot();
      const message = consumer.messages.at(-1);
      release([canonicalLocation("other")]);
      await pending;
      expect(consumer.snapshot()).toEqual(before);
      expect(consumer.messages.at(-1)).toEqual(message);
    },
  );

  it("keeps a newer section return over a pending catalog command", async () => {
    const consumer = actualPlaceDetailConsumer(
      "pt",
      allDetailActions,
      undefined,
      false,
      true,
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.clickRail("place-action:photos:place-a");
    const release = consumer.holdCatalog();
    const pending = consumer.execute({ type: "show_all_locations" });
    consumer.returnFromSection();
    const before = consumer.snapshot();
    const message = consumer.messages.at(-1);
    release([canonicalLocation("other")]);
    expect(await pending).toBe(false);
    expect(consumer.snapshot()).toEqual(before);
    expect(consumer.messages.at(-1)).toEqual(message);
  });

  it("does not cancel a valid pending catalog command for a stale place action", async () => {
    const consumer = actualPlaceDetailConsumer(
      "pt",
      allDetailActions,
      undefined,
      false,
      true,
    );
    await consumer.select(canonicalLocation("place-a"));
    const release = consumer.holdCatalog();
    const pending = consumer.execute({ type: "show_all_locations" });
    consumer.click("place-action:info:place-b");
    release([canonicalLocation("other")]);
    expect(await pending).toBe(true);
  });

  it("routes typed photos only through the current published action", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => ({
      ...photoDetail(id),
      actions: {
        ...canonicalDetail(id).actions,
        secondaryActions: [
          {
            id: "photos",
            label: "Ver fotos",
            value: `place-action:photos:${id}`,
            disabled: false,
          },
        ],
      },
    }));
    await consumer.select(canonicalLocation("place-a"));
    const before = consumer.snapshot();
    const apply = (id: string) =>
      consumer.execute({
        type: "apply_option",
        value: `place-action:photos:${id}`,
      });
    expect(await apply("place-b")).toBe(false);
    expect(await apply("place-a")).toBe(true);
    expect(consumer.detailOrder()).toContain(
      "md-button md-button--secondary md-place-section-return",
    );
    expect(consumer.media()?.src).toBe("/images/place-a.jpg");
    expect(consumer.snapshot()).toEqual(before);
    consumer.returnFromSection();
    expect(consumer.snapshot()).toEqual(before);
  });

  it.each(["ready", "deferred", "newer"] as const)(
    "enriches only the current contextual canonical selection (%s)",
    async (mode) => {
      let ready!: () => void;
      const styles =
        mode === "ready"
          ? undefined
          : new Promise<void>((resolve) => {
              ready = resolve;
            });
      const c = actualPlaceDetailConsumer(
        "pt",
        (id) => {
          const detail = photoDetail(id);
          detail.profile.name = "Published place";
          return detail;
        },
        styles,
        true,
      );
      await c.select(canonicalLocation("place-a"));
      const turn = c.conversation.recentTurns().at(-1)!;
      expect(turn.cause).toBe("place_selected");
      if (mode === "newer") c.conversation.issueSequence();
      if (styles) {
        ready();
        await settleDetailRefresh();
      }
      if (mode === "newer") {
        expect(c.media()).toBeUndefined();
        return;
      }
      expect(c.presenter()).toMatchObject({
        conversationTurnId: turn.id,
        contextualState: "place_selected",
        placeDetailVisual: "true",
      });
      expect(c.messages.at(-1)).toMatchObject({
        name: "Published place",
        description: "Full place details",
      });
      expect(c.media()?.src).toBe("/images/place-a.jpg");
      expect(c.conversation.recentTurns().at(-1)?.id).toBe(turn.id);
    },
  );
  it("shows the selected place media and retains it on explicit details without changing the map", async () => {
    const consumer = actualPlaceDetailConsumer("pt", photoDetail);
    await consumer.select(canonicalLocation("place-a"));
    expect(consumer.media()?.src).toBe("/images/place-a.jpg");
    const before = consumer.snapshot();
    consumer.click("place-action:info:place-a");
    expect(consumer.media()).toEqual({
      state: "ready",
      src: "/images/place-a.jpg",
    });
    expect(consumer.presenter().placeDetailVisual).toBe("true");
    expect(consumer.detailOrder()).toEqual([
      "md-assistant-place-detail-title",
      "md-place-detail-title-favorite",
      "md-assistant-place-detail-meta",
      "md-place-detail-media",
      "md-assistant-place-detail-description",
      "md-place-detail-secondary-actions",
    ]);
    expect(consumer.snapshot()).toEqual(before);
    await consumer.select(canonicalLocation("place-b"));
    expect(consumer.media()?.src).toBe("/images/place-b.jpg");
    expect(consumer.presenter().placeDetailVisual).toBe("true");
    consumer.click("place-action:info:place-b");
    expect(consumer.media()?.src).toBe("/images/place-b.jpg");
  });

  it("expands and collapses long published descriptions without changing selection", async () => {
    const description = "Descrição publicada do estabelecimento. "
      .repeat(12)
      .trim();
    const consumer = actualPlaceDetailConsumer("pt", (id) => ({
      ...photoDetail(id),
      profile: { ...photoDetail(id).profile, description },
    }));
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    const before = consumer.snapshot();
    const camera = consumer.camera();
    const initial = consumer.descriptionDetails();
    expect(initial.expanded).toBe("false");
    expect(initial.label).toBe("Ler descrição completa");
    expect(initial.text.endsWith("…")).toBe(true);
    expect(Array.from(initial.text).length).toBeLessThanOrEqual(241);
    consumer.toggleDescription();
    expect(consumer.descriptionDetails()).toEqual({
      text: description,
      expanded: "true",
      label: "Mostrar menos",
    });
    consumer.toggleDescription();
    expect(consumer.descriptionDetails()).toEqual(initial);
    expect(consumer.snapshot()).toEqual(before);
    expect(consumer.camera()).toEqual(camera);
  });

  it("does not add an expansion control to short descriptions", async () => {
    const consumer = actualPlaceDetailConsumer("pt", photoDetail);
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    expect(consumer.descriptionDetails()).toEqual({
      text: "Full place details",
      expanded: undefined,
      label: undefined,
    });
  });

  it.each(["beaches", "restaurants", "nightlife"] as const)(
    "keeps related tours out of the %s place detail",
    async (category) => {
      const consumer = actualPlaceDetailConsumer("pt", photoDetail);
      await consumer.select({ ...canonicalLocation("place-a"), category });
      consumer.click("place-action:info:place-a");
      expect(consumer.detailOrder()).toEqual([
        "md-assistant-place-detail-title",
        "md-place-detail-title-favorite",
        "md-assistant-place-detail-meta",
        "md-place-detail-media",
        "md-assistant-place-detail-description",
        "md-place-detail-secondary-actions",
      ]);
      expect(
        consumer.rails
          .at(-1)
          ?.some(({ label, value }) =>
            /passeios|related tours|tour\./iu.test(`${label} ${value}`),
          ),
      ).toBe(false);
    },
  );

  it("waits for feature CSS before presenting a rich detail", async () => {
    let ready!: () => void;
    const styles = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", photoDetail, styles);
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    expect(consumer.media()).toBeUndefined();
    ready();
    await styles;
    expect(consumer.media()?.src).toBe("/images/place-a.jpg");
  });

  it.each([
    "selection",
    "locale",
    "action",
    "conversation",
    "minimize",
  ] as const)(
    "does not reopen stale details after CSS resolves following a %s change",
    async (change) => {
      let ready!: () => void;
      const styles = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const consumer = actualPlaceDetailConsumer("pt", photoDetail, styles);
      await consumer.select(canonicalLocation("place-a"));
      consumer.click("place-action:info:place-a");
      if (change === "selection")
        await consumer.select(canonicalLocation("place-b"));
      if (change === "locale") consumer.changeLocale("en");
      if (change === "action") consumer.click("ver fotos");
      if (change === "conversation") consumer.conversation.issueSequence();
      if (change === "minimize") consumer.setAssistantHidden(true);
      ready();
      await styles;
      if (change === "selection")
        expect(consumer.media()?.src).toBe("/images/place-b.jpg");
      else expect(consumer.media()).toBeUndefined();
    },
  );

  it.each([false, true])(
    "allows explicit details from a hidden panel (deferred CSS=%s)",
    async (deferred) => {
      let ready!: () => void;
      const styles = deferred
        ? new Promise<void>((resolve) => {
            ready = resolve;
          })
        : undefined;
      const consumer = actualPlaceDetailConsumer("pt", photoDetail, styles);
      await consumer.select(canonicalLocation("place-a"));
      consumer.setAssistantHidden(true);
      consumer.click("place-action:info:place-a");
      if (styles) {
        ready();
        await styles;
      }
      expect(consumer.media()?.src).toBe("/images/place-a.jpg");
    },
  );

  it("does not reopen a hidden panel for another place or for a stale rail", async () => {
    const consumer = actualPlaceDetailConsumer("pt", photoDetail);
    await consumer.select(canonicalLocation("place-a"));
    const beforeMedia = consumer.media();
    consumer.setAssistantHidden(true);
    const before = consumer.messages.length;
    consumer.click("place-action:info:place-b");
    consumer.clickRail("place-action:info:place-a");
    expect(consumer.messages).toHaveLength(before);
    expect(consumer.media()).toEqual(beforeMedia);
    expect(
      consumer.document
        .getElementById("assistant-messages")
        ?.getAttribute("aria-hidden"),
    ).toBe("true");
  });

  it("cancels an explicit hidden-panel request if the panel closes again before CSS", async () => {
    let ready!: () => void;
    const styles = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", photoDetail, styles);
    await consumer.select(canonicalLocation("place-a"));
    consumer.setAssistantHidden(true);
    consumer.click("place-action:info:place-a");
    consumer.setAssistantHidden(true);
    ready();
    await styles;
    await settleDetailRefresh();
    expect(consumer.media()).toBeUndefined();
  });

  it("does not present rich detail when the stylesheet fails", async () => {
    let fail!: () => void;
    const styles = new Promise<void>((_, reject) => {
      fail = () => reject(new Error("styles unavailable"));
    });
    const consumer = actualPlaceDetailConsumer("pt", photoDetail, styles);
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    fail();
    await styles.catch(() => undefined);
    expect(consumer.media()).toBeUndefined();
  });

  it("rejects another place's media and uses a neutral fallback", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => ({
      ...photoDetail(id),
      media: photoDetail("wrong-place").media,
    }));
    await consumer.select(canonicalLocation("place-a"));
    consumer.click("place-action:info:place-a");
    expect(consumer.media()?.state).toBe("missing");
    expect(consumer.media()?.src).toBeUndefined();
  });

  it("ignores stale media when a same-named place is selected while loading", async () => {
    let release!: (value: ReturnType<typeof photoDetail>) => void;
    const waiting = new Promise<ReturnType<typeof photoDetail>>((resolve) => {
      release = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", (id) =>
      id === "place-a" ? waiting : photoDetail(id),
    );
    const first = consumer.select(canonicalLocation("place-a"));
    await consumer.select(canonicalLocation("place-b"));
    release(photoDetail("place-a"));
    await first;
    consumer.click("place-action:info:place-b");
    expect(consumer.media()?.src).toBe("/images/place-b.jpg");
  });
});

describe("local place selection presents its available detail directly", () => {
  const local = (name = "Segunda Praia"): ExploreMapLocation => ({
    name,
    category: "beaches",
    latitude: -13.379,
    longitude: -38.914,
    source: "local",
    description: "Descrição disponível no catálogo local.",
  });
  const unexpectedDetail = (): never => {
    throw new Error("Local places must not be resolved through a canonical ID");
  };

  it("removes only redundant legacy beach classification from the detail tags", async () => {
    const consumer = actualPlaceDetailConsumer("pt", unexpectedDetail);
    await consumer.select({ ...local(), area: "praia" });
    const tags = consumer.detailTags();
    expect(tags).toHaveLength(1);
    await consumer.select({ ...local(), area: "  PRAIAS  " });
    expect(consumer.detailTags()).toEqual(tags);
    await consumer.select({ ...local(), area: "Segunda Praia" });
    expect(consumer.detailTags()).toEqual([...tags, "Segunda Praia"]);
    await consumer.select({
      ...local(),
      category: "restaurants",
      area: "praia",
    });
    expect(consumer.detailTags()).toContain("praia");
  });

  it("preserves canonical geographic area rather than treating it as legacy metadata", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => ({
      ...canonicalDetail(id),
      profile: {
        ...canonicalDetail(id).profile,
        location: {
          ...canonicalDetail(id).profile.location,
          area: id === "place-a" ? "praia" : "Morro de São Paulo",
        },
      },
    }));
    await consumer.select({
      ...canonicalLocation("place-a"),
      area: "old area",
    });
    consumer.click("place-action:info:place-a");
    expect(consumer.detailTags()).toContain("praia");
    await consumer.select({
      ...canonicalLocation("place-b"),
      area: "Morro de São Paulo",
    });
    consumer.click("place-action:info:place-b");
    expect(consumer.detailTags()).toContain("Morro de São Paulo");
  });

  it.each(["pt", "en", "es", "he"] as const)(
    "opens an expanded local detail without invented identity or media (%s)",
    async (locale) => {
      const consumer = actualPlaceDetailConsumer(locale, unexpectedDetail);
      await consumer.select(local());
      expect(consumer.presenter()).toMatchObject({
        place: "Segunda Praia",
        placeDetailVisual: "true",
      });
      expect(consumer.presenter().placeId).toBeUndefined();
      expect(consumer.snapshot()).toMatchObject({
        stage: "detail",
        detailRequests: 0,
      });
      expect(consumer.media()).toEqual({ state: "missing", src: undefined });
      expect(consumer.detailOrder()).toEqual([
        "md-assistant-place-detail-title",
        "md-place-detail-title-favorite",
        "md-assistant-place-detail-meta",
        "md-place-detail-media",
        "md-assistant-place-detail-description",
        "md-place-detail-secondary-actions",
      ]);
    },
  );

  it.each(["selection", "action", "conversation", "minimize"] as const)(
    "does not restore a stale local detail after %s while CSS is pending",
    async (change) => {
      let ready!: () => void;
      const styles = new Promise<void>((resolve) => {
        ready = resolve;
      });
      const consumer = actualPlaceDetailConsumer(
        "pt",
        unexpectedDetail,
        styles,
      );
      await consumer.select(local());
      expect(consumer.media()).toBeUndefined();
      if (change === "selection") await consumer.select(local("Quarta Praia"));
      if (change === "action") consumer.click("como chegar");
      if (change === "conversation") consumer.conversation.issueSequence();
      if (change === "minimize") consumer.setAssistantHidden(true);
      ready();
      await settleDetailRefresh();
      if (change === "selection") {
        expect(consumer.presenter()).toMatchObject({
          place: "Quarta Praia",
          placeDetailVisual: "true",
        });
        expect(consumer.media()?.state).toBe("missing");
      } else expect(consumer.media()).toBeUndefined();
      expect(consumer.snapshot().detailRequests).toBe(0);
    },
  );

  it("refreshes local fallback labels after deferred CSS without moving the map", async () => {
    let ready!: () => void;
    const styles = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const consumer = actualPlaceDetailConsumer("pt", unexpectedDetail, styles);
    await consumer.select(local());
    const mapCalls = consumer.snapshot().mapCalls;
    consumer.changeLocale("en");
    await settleDetailRefresh();
    ready();
    await settleDetailRefresh();
    expect(consumer.presenter()).toMatchObject({
      place: "Segunda Praia",
      placeDetailVisual: "true",
    });
    expect(consumer.media()?.state).toBe("missing");
    expect(consumer.snapshot()).toMatchObject({ mapCalls, detailRequests: 0 });
  });

  it.each([false, true])(
    "preserves an explicit local answer during a locale refresh (visual=%s)",
    async (visual) => {
      const consumer = actualPlaceDetailConsumer("pt", unexpectedDetail);
      await consumer.select(local());
      consumer.setPresenterData({
        placeDetailVisual: visual ? "true" : "",
        conversationTurnId: "explicit-local-answer",
        conversationCause: "place_details",
      });
      const count = consumer.messages.length;
      consumer.changeLocale("en");
      await settleDetailRefresh();
      expect(consumer.messages).toHaveLength(count);
      expect(consumer.presenter().conversationTurnId).toBe(
        "explicit-local-answer",
      );
    },
  );

  it.each([
    ["action", false],
    ["action", true],
    ["conversation", false],
    ["conversation", true],
  ] as const)(
    "does not recover local presentation authority after a newer %s while markers load (deferred CSS=%s)",
    async (change, deferred) => {
      let ready!: () => void;
      const styles = deferred
        ? new Promise<void>((resolve) => {
            ready = resolve;
          })
        : undefined;
      const consumer = actualPlaceDetailConsumer(
        "pt",
        unexpectedDetail,
        styles,
        true,
      );
      const releaseMarkers = consumer.holdMarkers();
      const selection = consumer.select(local());
      await settleDetailRefresh();
      expect(consumer.snapshot().mapCalls).toBe(1);
      let newerSequence: number | undefined;
      if (change === "action") consumer.click("como chegar");
      else newerSequence = consumer.conversation.issueSequence();
      // A ready stylesheet may already show the detail before the map.
      // The old map must not replace the newer answer, with either timing.
      consumer.setPresenterData({
        conversationTurnId: "newer-answer",
        conversationCause: "assistant_response",
      });
      const presentations = consumer.messages.length;
      releaseMarkers();
      await selection;
      if (styles) {
        ready();
        await settleDetailRefresh();
      }
      expect(consumer.messages).toHaveLength(presentations);
      expect(consumer.presenter().conversationTurnId).toBe("newer-answer");
      if (newerSequence !== undefined)
        expect(consumer.conversation.isCurrentSequence(newerSequence)).toBe(
          true,
        );
    },
  );

  it.each([
    ["uninitialized", false],
    ["uninitialized", true],
    ["provider-error", false],
    ["provider-error", true],
  ] as const)(
    "keeps local detail available with real contextual events: %s, deferred CSS=%s",
    async (failure, deferred) => {
      let ready!: () => void;
      const styles = deferred
        ? new Promise<void>((resolve) => {
            ready = resolve;
          })
        : undefined;
      const consumer = actualPlaceDetailConsumer(
        "pt",
        unexpectedDetail,
        styles,
        true,
      );
      if (failure === "uninitialized") consumer.setMapInitialized(false);
      else consumer.failMarkers();
      await consumer.select(local());
      expect(consumer.mapFailureCount()).toBeGreaterThan(0);
      expect(
        consumer.document
          .getElementById("map")
          ?.getAttribute("data-explore-state"),
      ).toBe("error");
      if (styles) {
        ready();
        await settleDetailRefresh();
      }
      expect(consumer.presenter()).toMatchObject({
        place: "Segunda Praia",
        placeDetailVisual: "true",
      });
      expect(consumer.media()?.state).toBe("missing");
      expect(
        consumer.events.filter(
          (event) => event.type === "morro:explore-state-changed",
        ),
      ).toHaveLength(1);
      expect(consumer.getRuntimeStatus()?.kind).toBe("map-error");
      expect(
        consumer.document.getElementById("runtime-status")?.textContent,
      ).not.toBe(getV1ExploreUiCopy("pt").selected("Segunda Praia"));
      consumer.changeLocale("en");
      await settleDetailRefresh();
      expect(consumer.getRuntimeStatus()?.kind).toBe("map-error");
      expect(consumer.presenter().placeDetailVisual).toBe("true");
    },
  );

  it.each([false, true])(
    "preserves the current local selection turn when expanding (deferred CSS=%s)",
    async (deferred) => {
      let ready!: () => void;
      const styles = deferred
        ? new Promise<void>((resolve) => {
            ready = resolve;
          })
        : undefined;
      const consumer = actualPlaceDetailConsumer(
        "pt",
        unexpectedDetail,
        styles,
        true,
      );
      const previous = consumer.conversation.transition({
        cause: "assistant_response",
        messageKey: "assistant_response",
        renderedText: "Prior answer",
        priority: "explicit",
      });
      await consumer.select(local());
      const turn = consumer.conversation.recentTurns().at(-1)!;
      expect(turn.cause).toBe("place_selected");
      expect(turn.previousTurnId).toBe(previous.id);
      if (styles) {
        expect(consumer.presenter().conversationTurnId).toBe(turn.id);
        ready();
        await settleDetailRefresh();
      }
      expect(consumer.presenter()).toMatchObject({
        placeDetailVisual: "true",
        contextualState: "place_selected",
        conversationTurnId: turn.id,
        previousConversationTurnId: previous.id,
        conversationCause: turn.cause,
        conversationMessageKey: turn.messageKey,
        conversationPriority: turn.priority,
        contextualVoiceCopy: turn.voiceText,
      });
      expect(consumer.conversation.recentTurns().at(-1)?.id).toBe(turn.id);
    },
  );

  it("publishes selection before CSS, including a localized replacement, with the actual listener", async () => {
    let ready!: () => void;
    const styles = new Promise<void>((resolve) => {
      ready = resolve;
    });
    const consumer = actualPlaceDetailConsumer(
      "pt",
      unexpectedDetail,
      styles,
      true,
    );
    await consumer.select(local());
    expect(consumer.conversation.recentTurns().at(-1)?.cause).toBe(
      "place_selected",
    );
    consumer.changeLocale("en");
    await settleDetailRefresh();
    ready();
    await settleDetailRefresh();
    expect(consumer.presenter().placeDetailVisual).toBe("true");
    expect(
      consumer.events.filter(
        (event) => event.type === "morro:explore-state-changed",
      ),
    ).toHaveLength(2);
  });

  it("clears an old map error after the current local map recovers", async () => {
    const consumer = actualPlaceDetailConsumer(
      "pt",
      unexpectedDetail,
      undefined,
      true,
    );
    consumer.setMapInitialized(false);
    await consumer.select(local());
    expect(consumer.getRuntimeStatus()?.kind).toBe("map-error");
    consumer.setMapInitialized(true);
    await consumer.select(local("Quarta Praia"));
    expect(
      consumer.document
        .getElementById("map")
        ?.getAttribute("data-explore-state"),
    ).toBe("ready");
    expect(consumer.getRuntimeStatus()?.kind).toBe("selected");
    expect(
      consumer.document.getElementById("runtime-status")?.textContent,
    ).toBe(getV1ExploreUiCopy("pt").selected("Quarta Praia"));
    expect(consumer.presenter()).toMatchObject({
      place: "Quarta Praia",
      placeDetailVisual: "true",
    });
  });

  it("keeps the local presentation unexpanded when feature CSS fails", async () => {
    let fail!: () => void;
    const styles = new Promise<void>((_, reject) => {
      fail = () => reject(new Error("styles unavailable"));
    });
    const consumer = actualPlaceDetailConsumer("pt", unexpectedDetail, styles);
    await consumer.select(local());
    fail();
    await styles.catch(() => undefined);
    expect(consumer.media()).toBeUndefined();
    expect(consumer.snapshot().detailRequests).toBe(0);
  });
});

// Media and layout contracts stay beside their owning active controller.
describe("canonical detail media presentation", () => {
  const media = (
    reference = "/images/toca.jpg",
  ): PublicPlaceMediaProjection => ({
    placeId: "place-toca",
    coverImage: {
      mediaId: "published-photo",
      provider: "cms",
      providerReference: reference,
      mimeType: "image/jpeg",
      width: 350,
      height: 220,
      alt: "Toca do Morcego",
    },
    gallery: [],
    logo: null,
  });

  class ElementFixture {
    className = "";
    textContent = "";
    hidden = false;
    alt = "";
    src = "";
    loading = "";
    decoding = "";
    dataset: Record<string, string> = {};
    attributes: Record<string, string> = {};
    focused = false;
    children: ElementFixture[] = [];
    parent: ElementFixture | undefined;
    listeners = new Map<string, () => void>();
    constructor(readonly tagName: string) {}
    appendChild(child: ElementFixture) {
      child.parent = this;
      this.children.push(child);
    }
    prepend(child: ElementFixture) {
      child.parent = this;
      this.children.unshift(child);
    }
    addEventListener(name: string, callback: () => void) {
      this.listeners.set(name, callback);
    }
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    }
    focus() {
      this.focused = true;
    }
    remove() {
      if (this.parent)
        this.parent.children = this.parent.children.filter(
          (node) => node !== this,
        );
    }
  }
  const dom = () => ({
    document: {
      createElement: (tag: string) => new ElementFixture(tag),
    } as unknown as Document,
    parent: new ElementFixture("div"),
  });

  describe("published place detail media", () => {
    it.each([
      "javascript:alert(1)",
      "data:image/svg+xml,test",
      "http://example.com/photo.jpg",
      "//example.com/photo.jpg",
      "/\\example.com/photo.jpg",
      "https://user:password@example.com/photo.jpg",
      "https://example.com/a\nb.jpg",
      "https://example.com/a b.jpg",
      "relative/photo.jpg",
      "https:example.com/photo.jpg",
      "https:/example.com/photo.jpg",
      "",
      null,
      {},
    ])("rejects unsafe or ambiguous image reference %s", (source) => {
      expect(normalizePlaceDetailImageSource(source)).toBeNull();
    });

    it.each([
      [" /images/toca.jpg ", "/images/toca.jpg"],
      ["https://example.com/a%20b.jpg", "https://example.com/a%20b.jpg"],
    ])("accepts an explicit safe reference %s", (source, normalized) => {
      expect(normalizePlaceDetailImageSource(source)).toBe(normalized);
    });

    it("does not reuse media from a same-named but different place", () => {
      expect(
        resolvePlaceDetailMedia(media(), "place-other", "Toca"),
      ).toBeNull();
      expect(resolvePlaceDetailMedia(media(), "", "Toca")).toBeNull();
    });

    it("uses a published gallery image when the cover reference is unusable", () => {
      const input = media("javascript:alert(1)");
      const galleryImage = { ...media().coverImage!, alt: "" };
      expect(
        resolvePlaceDetailMedia(
          { ...input, gallery: [galleryImage] },
          "place-toca",
          "Toca",
        ),
      ).toEqual({ src: "/images/toca.jpg", alt: "Toca" });
    });

    it("deduplicates published cover and gallery without mixing place identities", () => {
      const input = media();
      const first = input.coverImage!;
      const second = {
        ...first,
        mediaId: "second",
        providerReference: "/images/toca2.jpg",
      };
      const duplicateUrl = { ...second, mediaId: "third" };
      expect(
        resolvePlaceDetailGallery(
          { ...input, gallery: [first, second, duplicateUrl] },
          "place-toca",
          "Toca",
        ),
      ).toEqual([
        { src: "/images/toca.jpg", alt: "Toca do Morcego" },
        { src: "/images/toca2.jpg", alt: "Toca do Morcego" },
      ]);
      expect(
        resolvePlaceDetailGallery(
          { ...input, gallery: [first, second] },
          "other-place",
          "Toca",
        ),
      ).toEqual([]);
    });

    it.each([
      ["/images/toca2.jpg", "/images/toca2.jpg"],
      ["/images/foreign.jpg", "/images/toca.jpg"],
    ])("opens only a published tapped slide: %s", (initial, expected) => {
      const fixture = dom();
      const input = media();
      const figure = createPlaceDetailMedia(
        fixture.document,
        {
          ...input,
          gallery: [
            {
              ...input.coverImage!,
              mediaId: "second",
              providerReference: "/images/toca2.jpg",
            },
          ],
        },
        "place-toca",
        "Toca",
        "pt",
        "Vida Noturna",
        initial,
      ) as unknown as ElementFixture;
      expect(figure.children.find((node) => node.tagName === "img")?.src).toBe(
        expected,
      );
      const count = figure.children.find(
        (node) => node.className === "md-place-detail-gallery-counter",
      )!;
      expect(count.attributes["aria-live"]).toBe("polite");
      expect(count.children[0]?.attributes["aria-hidden"]).toBe("true");
    });
    it("ignores an obsolete image failure after switching photos", () => {
      const fixture = dom();
      const input = media();
      const figure = createPlaceDetailMedia(
        fixture.document,
        {
          ...input,
          gallery: [
            {
              ...input.coverImage!,
              mediaId: "next",
              providerReference: "/images/next.jpg",
            },
          ],
        },
        "place-toca",
        "Toca",
        "pt",
      ) as unknown as ElementFixture;
      const oldImage = figure.children.find((node) => node.tagName === "img")!;
      const next = figure.children.find(
        (node) => node.className === "md-place-detail-gallery-next",
      )!;
      next.listeners.get("click")!();
      oldImage.listeners.get("error")!();
      expect(figure.children.find((node) => node.tagName === "img")?.src).toBe(
        "/images/next.jpg",
      );
      expect(
        figure.children.find(
          (node) => node.className === "md-place-detail-gallery-counter",
        )?.textContent,
      ).toBe("2 de 2");
      expect(figure.dataset.mediaState).toBe("ready");
    });

    it.each(["pt", "he"] as const)(
      "supports horizontal photo gestures without intercepting vertical scrolling (%s)",
      (locale) => {
        const fixture = dom();
        const input = media();
        const figure = createPlaceDetailMedia(
          fixture.document,
          {
            ...input,
            gallery: [
              {
                ...input.coverImage!,
                mediaId: "next",
                providerReference: "/images/next.jpg",
              },
              {
                ...input.coverImage!,
                mediaId: "last",
                providerReference: "/images/last.jpg",
              },
            ],
          },
          "place-toca",
          "Toca",
          locale,
        ) as unknown as ElementFixture;
        const imageSource = () =>
          figure.children.find((node) => node.tagName === "img")?.src;
        const fire = (type: string, event: object) =>
          (figure.listeners.get(type) as unknown as (e: object) => void)(event);
        const start = () =>
          fire("touchstart", { touches: [{ clientX: 160, clientY: 100 }] });
        const end = (clientX: number, clientY: number) =>
          fire("touchend", {
            touches: [],
            changedTouches: [{ clientX, clientY }],
          });
        const initial = imageSource();
        start();
        end(145, 210);
        expect(imageSource()).toBe(initial);
        start();
        fire("touchcancel", {});
        end(60, 100);
        expect(imageSource()).toBe(initial);
        start();
        end(60, 100);
        expect(imageSource()).toBe(
          locale === "he" ? "/images/last.jpg" : "/images/next.jpg",
        );
      },
    );

    it("points previous and next controls in the Hebrew reading direction", () => {
      const fixture = dom();
      const input = media();
      const figure = createPlaceDetailMedia(
        fixture.document,
        {
          ...input,
          gallery: [
            {
              ...input.coverImage!,
              mediaId: "next",
              providerReference: "/images/next.jpg",
            },
          ],
        },
        "place-toca",
        "Toca",
        "he",
      ) as unknown as ElementFixture;
      expect(
        figure.children.find(
          (node) => node.className === "md-place-detail-gallery-previous",
        )?.textContent,
      ).toBe("›");
      expect(
        figure.children.find(
          (node) => node.className === "md-place-detail-gallery-next",
        )?.textContent,
      ).toBe("‹");
    });

    it("navigates multiple photos and falls back only when all have failed", () => {
      const fixture = dom();
      const input = media();
      const second = {
        ...input.coverImage!,
        mediaId: "second",
        providerReference: "/images/toca2.jpg",
      };
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          { ...input, gallery: [input.coverImage!, second] },
          "place-toca",
          "Toca",
          "pt",
        ) as unknown as ElementFixture,
      );
      const figure = fixture.parent.children[0]!;
      const [, previous, next, counter, status, fallback] = figure.children as [
        ElementFixture,
        ElementFixture,
        ElementFixture,
        ElementFixture,
        ElementFixture,
        ElementFixture,
      ];
      expect(next.attributes["aria-label"]).toBe("Próxima foto");
      expect(previous.attributes["aria-label"]).toBe("Foto anterior");
      expect(counter.textContent).toBe("1 de 2");
      next.listeners.get("click")!();
      const secondImage = figure.children.find(
        (node) => node.tagName === "img",
      )!;
      expect(secondImage.src).toBe("/images/toca2.jpg");
      expect(counter.textContent).toBe("2 de 2");
      Object.defineProperty(fixture.document, "activeElement", {
        value: next,
        configurable: true,
      });
      secondImage.listeners.get("error")!();
      const returnedImage = figure.children.find(
        (node) => node.tagName === "img",
      )!;
      expect(returnedImage.src).toBe("/images/toca.jpg");
      expect(fallback.hidden).toBe(true);
      expect(figure.focused).toBe(true);
      expect(status.attributes.role).toBe("status");
      expect(status.textContent).toBe("Uma foto não pôde ser carregada.");
      returnedImage.listeners.get("error")!();
      expect(figure.dataset.mediaState).toBe("missing");
      expect(fallback.hidden).toBe(false);
      expect(next.hidden).toBe(true);
    });

    it("counts only available photos after an image fails", () => {
      const fixture = dom();
      const input = media();
      const second = {
        ...input.coverImage!,
        mediaId: "second",
        providerReference: "/images/second.jpg",
      };
      const third = {
        ...input.coverImage!,
        mediaId: "third",
        providerReference: "/images/third.jpg",
      };
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          { ...input, gallery: [second, third] },
          "place-toca",
          "Toca",
          "pt",
        ) as unknown as ElementFixture,
      );
      const [image, , next, counter] = fixture.parent.children[0]!.children;
      image!.listeners.get("error")!();
      expect(counter!.textContent).toBe("1 de 2");
      next!.listeners.get("click")!();
      expect(counter!.textContent).toBe("2 de 2");
    });

    it.each([
      ["pt", "Foto não disponível"],
      ["en", "Photo unavailable"],
      ["es", "Foto no disponible"],
      ["he", "התמונה אינה זמינה"],
    ] as const)(
      "uses a neutral fallback in %s without fetching another photo",
      (locale, text) => {
        const fixture = dom();
        fixture.parent.appendChild(
          createPlaceDetailMedia(
            fixture.document,
            null,
            "place-toca",
            "Toca",
            locale,
          ) as unknown as ElementFixture,
        );
        const figure = fixture.parent.children[0]!;
        expect(figure.className).toBe("md-place-detail-media");
        expect(figure.dataset.mediaState).toBe("missing");
        expect(figure.children.map((node) => node.tagName)).toEqual(["span"]);
        expect(figure.children[0]!.textContent).toBe(text);
        expect(figure.children[0]!.hidden).toBe(false);
      },
    );
    it("names the place and its category when no published photo exists", () => {
      const fixture = dom();
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          null,
          "place-toca",
          "Toca do Morcego",
          "pt",
          "Vida noturna",
        ) as unknown as ElementFixture,
      );
      const figure = fixture.parent.children[0]!;
      expect(figure.dataset.mediaState).toBe("missing");
      const [fallback, caption] = figure.children;
      expect(fallback!.textContent).toBe("Foto não disponível");
      expect(caption!.className).toBe("md-place-detail-media-caption");
      expect(caption!.textContent).toBe("Toca do Morcego · Vida noturna");
      expect(caption!.hidden).toBe(false);
    });
    it("keeps the identity caption hidden while a published photo is shown", () => {
      const fixture = dom();
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          media(),
          "place-toca",
          "Toca do Morcego",
          "pt",
          "Vida noturna",
        ) as unknown as ElementFixture,
      );
      const figure = fixture.parent.children[0]!;
      const caption = figure.children[figure.children.length - 1]!;
      expect(caption.className).toBe("md-place-detail-media-caption");
      expect(caption.hidden).toBe(true);
    });

    it("shows the canonical image and recovers from an image load failure", () => {
      const fixture = dom();
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          media(),
          "place-toca",
          "Toca",
          "pt",
        ) as unknown as ElementFixture,
      );
      const figure = fixture.parent.children[0]!;
      const image = figure.children[0]!;
      const fallback = figure.children[1]!;
      expect(image.src).toBe("/images/toca.jpg");
      expect(image.alt).toBe("Toca do Morcego");
      expect(image.loading).toBe("eager");
      expect(fallback.hidden).toBe(true);
      image.listeners.get("error")!();
      expect(figure.children).toEqual([fallback]);
      expect(fallback.hidden).toBe(false);
      expect(figure.dataset.mediaState).toBe("missing");
    });

    it("does not insert strings as HTML or create unauthorized place actions", () => {
      const fixture = dom();
      fixture.parent.appendChild(
        createPlaceDetailMedia(
          fixture.document,
          media(),
          "place-toca",
          "<script>alert(1)</script>",
          "pt",
        ) as unknown as ElementFixture,
      );
      expect(fixture.parent.children).toHaveLength(1);
      expect(
        fixture.parent.children[0]!.children.map((node) => node.tagName),
      ).toEqual(["img", "span", "button"]);
      const enlarge = fixture.parent.children[0]!.children[2]!;
      expect(enlarge.attributes["aria-label"]).toBe("Ampliar foto");
      expect(enlarge.dataset.value).toBeUndefined();
    });
  });
});
describe("canonical detail layout integration", () => {
  // Exercise the production layout callback, including its observer/resize wiring,
  // without importing the unrelated shell bootstrap or requiring a browser runtime.
  const source = ts.createSourceFile(
    "app-shell.ts",
    readFileSync(new URL("../layouts/app-shell.ts", import.meta.url), "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const layout = source.statements.find(
    (statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) &&
      statement.name?.text === "synchronizeAssistantLayout",
  );
  if (!layout)
    throw new Error("Production assistant layout function not found");
  const compiled = ts.transpileModule(layout.getText(source), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText;

  class ElementFixture {
    dataset: Record<string, string> = {};
    hidden = false;
    attributes = new Map<string, string>();
    classes = new Set<string>();
    classList = {
      add: (...names: string[]) =>
        names.forEach((name) => this.classes.add(name)),
      remove: (...names: string[]) =>
        names.forEach((name) => this.classes.delete(name)),
      contains: (name: string) => this.classes.has(name),
      toggle: (name: string, enabled: boolean) =>
        enabled ? this.classes.add(name) : this.classes.delete(name),
    };
    textContent = "Place description";
    heading: ElementFixture | null = null;
    top = 0;
    getAttribute(name: string) {
      return this.attributes.get(name) ?? null;
    }
    getBoundingClientRect() {
      return { top: this.top };
    }
    querySelector(): ElementFixture | null {
      return this.heading;
    }
  }

  function fixture() {
    let mutation = () => {};
    let resize = () => {};
    let fontsReady = () => {};
    const messages: ElementFixture[] = [];
    const area = new ElementFixture();
    const geometry = { scrollTop: 0, scrollHeight: 1000, clientHeight: 288 };
    Object.assign(area, geometry, { clientTop: 2 });
    const scroller = area as ElementFixture &
      typeof geometry & { clientTop: number };
    scroller.top = 100;
    Object.assign(scroller, {
      querySelectorAll: (selector: string) => {
        if (selector.startsWith(".message")) return messages;
        if (selector.includes("data-place-detail-visual")) {
          return messages.filter(
            (message) => message.dataset.placeDetailVisual === "true",
          );
        }
        return [];
      },
    });
    const region = new ElementFixture();
    region.querySelector = () => scroller;
    const document = {
      getElementById: () => region,
      defaultView: {
        addEventListener: (name: string, callback: () => void) => {
          if (name === "resize") resize = callback;
        },
        MutationObserver: class {
          constructor(callback: () => void) {
            mutation = callback;
          }
          observe() {}
        },
      },
      fonts: {
        ready: {
          then: (callback: () => void) => {
            fontsReady = callback;
          },
        },
      },
    };
    const mount = compileFunction(
      `${compiled}\nreturn synchronizeAssistantLayout(document);`,
      ["document", "HTMLElement"],
    ) as (document: object, element: typeof ElementFixture) => void;
    function addDetail(offset = 400) {
      const detail = new ElementFixture();
      detail.dataset.placeDetailVisual = "true";
      replaceHeading(detail, offset);
      messages.push(detail);
      return detail;
    }
    function replaceHeading(detail: ElementFixture, offset: number) {
      const heading = new ElementFixture();
      heading.getBoundingClientRect = () => ({
        top: scroller.top + scroller.clientTop + offset - scroller.scrollTop,
      });
      detail.heading = heading;
      // The hero precedes the heading visually; anchor the card itself.
      detail.getBoundingClientRect = () => ({
        top: scroller.top + scroller.clientTop + offset - scroller.scrollTop,
      });
      heading.getBoundingClientRect = () => ({
        top: detail.getBoundingClientRect().top + 220,
      });
    }
    return {
      messages,
      scroller,
      region,
      addDetail,
      replaceHeading,
      mount: () => mount(document, ElementFixture),
      mutate: () => mutation(),
      resize: () => resize(),
      fontsReady: () => fontsReady(),
    };
  }

  describe("canonical place detail scroll ownership", () => {
    it("anchors the current card including its hero, not the heading or retained history", () => {
      const f = fixture();
      f.messages.push(new ElementFixture());
      f.addDetail(420);
      f.scroller.scrollTop = 700;
      f.mount();
      expect(f.scroller.scrollTop).toBe(420);
      expect(f.region.classes.has("has-rich-content")).toBe(true);
      expect(f.region.classes.has("has-overflow")).toBe(true);
      f.mutate();
      expect(f.scroller.scrollTop).toBe(420);
    });

    it("preserves manual reading through mutations, image fallback, fonts and resize", () => {
      const f = fixture();
      const detail = f.addDetail();
      f.mount();
      f.scroller.scrollTop = 560;
      detail.textContent = "Photo unavailable; same description";
      f.mutate();
      f.scroller.clientHeight = 220;
      f.resize();
      f.fontsReady();
      expect(f.scroller.scrollTop).toBe(560);
    });

    it("reanchors a new render in the reused presenter, including a same-name place", () => {
      const f = fixture();
      const detail = f.addDetail();
      f.mount();
      f.scroller.scrollTop = 620;
      f.replaceHeading(detail, 430);
      f.mutate();
      expect(f.scroller.scrollTop).toBe(430);
      f.scroller.scrollTop = 500;
      f.mutate();
      expect(f.scroller.scrollTop).toBe(500);
    });

    it("reanchors a reused presenter before later conversation history", () => {
      const f = fixture();
      const detail = f.addDetail(300);
      f.mount();
      f.messages.push(new ElementFixture());
      f.mutate();
      expect(f.scroller.scrollTop).toBe(f.scroller.scrollHeight);
      f.replaceHeading(detail, 320);
      f.mutate();
      expect(f.scroller.scrollTop).toBe(320);
      f.scroller.scrollTop = 410;
      f.resize();
      f.mutate();
      expect(f.scroller.scrollTop).toBe(410);
    });

    it("anchors a newly inserted detail after initial shell mounting", () => {
      const f = fixture();
      f.messages.push(new ElementFixture());
      f.mount();
      f.addDetail(510);
      f.mutate();
      expect(f.scroller.scrollTop).toBe(510);
    });

    it("keeps the initial welcome at the top", () => {
      const f = fixture();
      const welcome = new ElementFixture();
      welcome.attributes.set("data-i18n", "assistant_welcome_message");
      f.messages.push(welcome);
      f.scroller.scrollTop = 150;
      f.mount();
      f.mutate();
      expect(f.scroller.scrollTop).toBe(0);
    });

    it("retains bottom scrolling for ordinary messages after a visual detail", () => {
      const f = fixture();
      f.addDetail();
      f.mount();
      f.messages.push(new ElementFixture());
      f.mutate();
      expect(f.scroller.scrollTop).toBe(f.scroller.scrollHeight);
    });

    it("retains legacy scrolling when the presenter changes to offers", () => {
      const f = fixture();
      const detail = f.addDetail();
      f.mount();
      delete detail.dataset.placeDetailVisual;
      f.mutate();
      expect(f.scroller.scrollTop).toBe(f.scroller.scrollHeight);
    });

    it.each(["hidden", "class", "aria"])(
      "does not anchor a %s detail",
      (mode) => {
        const f = fixture();
        const detail = f.addDetail();
        if (mode === "hidden") detail.hidden = true;
        if (mode === "class") detail.classes.add("hidden");
        if (mode === "aria") detail.attributes.set("aria-hidden", "true");
        f.mount();
        expect(f.scroller.scrollTop).toBe(f.scroller.scrollHeight);
      },
    );

    it("keeps non-overflowing ordinary content untouched", () => {
      const f = fixture();
      f.messages.push(new ElementFixture());
      f.scroller.scrollHeight = 200;
      f.mount();
      expect(f.scroller.scrollTop).toBe(0);
      expect(f.region.classes.has("has-overflow")).toBe(false);
    });
  });
});

describe("published catalog empty states", () => {
  const empty = Object.freeze({ offers: [], menu: null });
  it.each([
    ["pt", "Não há ofertas publicadas."],
    ["en", "There are no published offers."],
    ["es", "No hay ofertas publicadas."],
    ["he", "אין הצעות שפורסמו."],
  ] as const)("states the absence of offers in %s", (locale, expected) => {
    expect(publicPlaceCatalogText("offers", empty, locale)).toBe(expected);
  });
  it("orders published experience times in the destination timezone without substituting sales dates", () => {
    const offer = {
      id: "late",
      productId: "product-a",
      name: "Event",
      description: "",
      price: null,
      salesEndsAt: "2099-01-01T00:00:00Z",
      experienceStartsAt: "2099-01-03T02:00:00Z",
      experienceEndsAt: "2099-01-03T06:00:00Z",
    };
    const projection = {
      offers: [
        offer,
        { ...offer, id: "undated", experienceStartsAt: null },
        {
          ...offer,
          id: "early",
          experienceStartsAt: "2099-01-02T19:00:00Z",
          experienceEndsAt: "2099-01-02T20:00:00Z",
        },
        { ...offer, id: "naive", experienceStartsAt: "2099-01-02T01:00:00" },
        { ...offer, id: "invalid", experienceStartsAt: "invalid" },
        {
          ...offer,
          id: "reversed",
          experienceStartsAt: "2099-01-04T12:00:00Z",
          experienceEndsAt: "2099-01-04T10:00:00Z",
        },
      ],
      menu: null,
    };
    const clock = new Intl.DateTimeFormat("sv-SE", {
      timeZone: "America/Bahia",
    });
    const cards = publicPlaceCatalogCards("offers", projection, "pt", clock);
    expect(cards.map(({ id }) => id)).toEqual([
      "early",
      "late",
      "reversed",
      "undated",
      "naive",
      "invalid",
    ]);
    expect(cards[0]?.scheduleLabel).toContain("16:00");
    expect(cards[1]?.scheduleLabel).toContain("23:00");
    expect(cards[1]?.scheduleLabel).toContain("03:00");
    expect(cards[2]?.scheduleLabel).toContain("09:00");
    expect(cards[2]?.scheduleLabel).not.toContain("07:00");
    expect(
      cards.slice(3).every((card) => card.scheduleLabel === undefined),
    ).toBe(true);
    expect(publicPlaceCatalogText("offers", projection, "pt", cards)).toContain(
      "23:00",
    );
  });

  it("keeps a mismatched event out of the conversation", () => {
    const card = {
      id: "event",
      productId: "old",
      name: "Foreign event",
      description: "",
      priceLabel: "",
      scheduleLabel: "23:30",
    };
    const offer = {
      ...card,
      productId: "current",
      price: null,
      salesEndsAt: null,
    };
    expect(
      publicPlaceCatalogText("offers", { ...empty, offers: [offer] }, "pt", [
        card,
      ]),
    ).toBe("Não há ofertas publicadas.");
  });
  it("does not invent prices or products when the projection has no price", () => {
    const projection = {
      products: [{ id: "product-a", name: "Sunset", description: "" }],
      offers: [
        {
          id: "offer-a",
          productId: "product-a",
          name: "Sunset offer",
          description: "",
          price: null,
          salesEndsAt: null,
        },
      ],
      menu: null,
    };
    expect(publicPlaceCatalogCards("products", projection, "pt")).toEqual([
      {
        id: "product-a",
        productId: "product-a",
        name: "Sunset",
        description: "",
        priceLabel: "",
      },
    ]);
    expect(publicPlaceCatalogCards("offers", projection, "pt")).toEqual([
      {
        id: "offer-a",
        productId: "product-a",
        name: "Sunset offer",
        description: "",
        priceLabel: "",
      },
    ]);
    expect(publicPlaceCatalogCards("offers", null, "pt")).toEqual([]);
  });
  it("keeps the generic section copy for products and still lists published offers", () => {
    expect(
      publicPlaceCatalogText("products", { ...empty, products: [] }, "pt"),
    ).toBe("Não há itens publicados disponíveis nesta seção.");
    expect(
      publicPlaceCatalogText(
        "offers",
        {
          menu: null,
          offers: [
            {
              id: "offer-a",
              productId: "product-a",
              name: "Passeio de barco",
              description: "Saída às 9h",
              price: { currency: "BRL", minorUnits: 12000 },
              salesEndsAt: null,
            },
          ],
        },
        "pt",
      ),
    ).toContain("Passeio de barco");
  });
});

describe("registered map contact actions", () => {
  const contactDetail = (
    placeId: string,
    contact: unknown = "+5575999999999",
    value = "whatsapp:+5575999999999",
    disabled = false,
    primary = false,
  ) => {
    const detail = canonicalDetail(placeId);
    const action = { id: "whatsapp", label: "WhatsApp", value, disabled };
    return {
      ...detail,
      profile: { ...detail.profile, contact: { whatsapp: contact } },
      actions: {
        ...detail.actions,
        primaryAction: primary ? action : null,
        secondaryActions: [
          ...detail.actions.secondaryActions,
          ...(primary ? [] : [action]),
        ],
      },
    };
  };
  it.each([
    ["pt", "Falar com atendente"],
    ["en", "Contact staff"],
    ["es", "Hablar con un representante"],
    ["he", "לדבר עם נציג"],
  ] as const)(
    "opens the registered contact from the actual rail in %s",
    async (locale, label) => {
      const consumer = actualPlaceDetailConsumer(locale, () =>
        contactDetail("place-a"),
      );
      await consumer.select(canonicalLocation("place-a"));
      expect(consumer.rails.at(-1)).toContainEqual(
        expect.objectContaining({ label, value: "whatsapp:+5575999999999" }),
      );
      consumer.clickRail("whatsapp:+5575999999999");
      expect(consumer.opened).toEqual([
        {
          url: "https://wa.me/5575999999999",
          target: "_blank",
          features: "noopener,noreferrer",
        },
      ]);
      expect(
        consumer.events.some(
          (event) => event.type === "morro:assistant-option-selected",
        ),
      ).toBe(false);
    },
  );
  it.each([
    "nightlife",
    "restaurants",
    "hotels",
    "shops",
    "transport",
    "emergencies",
    "tours",
  ] as const)("handles a registered contact for %s", async (category) => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      contactDetail("place-a"),
    );
    await consumer.select({ ...canonicalLocation("place-a"), category });
    consumer.clickRail("whatsapp:+5575999999999");
    expect(consumer.opened).toEqual([
      {
        url: "https://wa.me/5575999999999",
        target: "_blank",
        features: "noopener,noreferrer",
      },
    ]);
  });
  it("handles a primary contact and rejects disabled actions", async () => {
    const consumer = actualPlaceDetailConsumer("pt", () =>
      contactDetail("place-a", undefined, undefined, false, true),
    );
    await consumer.select(canonicalLocation("place-a"));
    consumer.clickRail("whatsapp:+5575999999999");
    expect(consumer.opened).toHaveLength(1);
    const disabled = actualPlaceDetailConsumer("pt", () =>
      contactDetail("place-a", undefined, undefined, true),
    );
    await disabled.select(canonicalLocation("place-a"));
    disabled.click("whatsapp:+5575999999999");
    disabled.clickRail("whatsapp:+5575999999999");
    expect(disabled.opened).toEqual([]);
  });
  it.each([null, "", "+5575888888888", "javascript:alert(1)"])(
    "omits an unconfirmed registered contact %s",
    async (contact) => {
      const consumer = actualPlaceDetailConsumer("pt", () =>
        contactDetail("place-a", contact),
      );
      await consumer.select(canonicalLocation("place-a"));
      expect(
        consumer.rails
          .at(-1)
          ?.some((action) => action.value.startsWith("whatsapp:")),
      ).toBe(false);
      consumer.click("whatsapp:+5575999999999");
      expect(consumer.opened).toEqual([]);
    },
  );
  it("rejects a rail from another same-name place even when the number is shared", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => contactDetail(id));
    await consumer.select(canonicalLocation("place-a"));
    const oldRail = consumer.rails.length - 1;
    await consumer.select(canonicalLocation("place-b"));
    consumer.clickRail("whatsapp:+5575999999999", oldRail);
    expect(consumer.opened).toEqual([]);
    consumer.clickRail("whatsapp:+5575999999999");
    expect(consumer.opened).toHaveLength(1);
  });
  it("rejects contact after close, back, locale change, or a forged number", async () => {
    const consumer = actualPlaceDetailConsumer("pt", (id) => contactDetail(id));
    await consumer.select(canonicalLocation("place-a"));
    const oldRail = consumer.rails.length - 1;
    consumer.setAssistantHidden(true);
    consumer.clickRail("whatsapp:+5575999999999");
    expect(consumer.opened).toEqual([]);
    consumer.setAssistantHidden(false);
    consumer.changeLocale("en");
    consumer.clickRail("whatsapp:+5575999999999", oldRail);
    consumer.click("whatsapp:+5575888888888");
    expect(consumer.opened).toEqual([]);
    await Promise.resolve();
    await Promise.resolve();
    consumer.back();
    consumer.click("whatsapp:+5575999999999");
    expect(consumer.opened).toEqual([]);
  });
});

describe("registered WhatsApp boundary", () => {
  it("uses only the same explicit international number", () => {
    expect(
      registeredWhatsAppUrl("+55 (75) 99999-9999", "whatsapp:+5575999999999"),
    ).toBe("https://wa.me/5575999999999");
  });
  it.each([
    "whatsapp:+5575888888888",
    "whatsapp:javascript:alert(1)",
    "https://wa.me/5575999999999",
    "whatsapp:+5575999999999?text=x",
    "whatsapp:+5575999999999/other",
  ])("rejects unconfirmed action %s", (value) =>
    expect(registeredWhatsAppUrl("+5575999999999", value)).toBeNull(),
  );
  it.each([
    null,
    undefined,
    "",
    "5575999999999",
    "+00000000",
    "+55;alert(1)",
    "+1234567890123456",
  ])("rejects malformed or ambiguous registration %s", (contact) =>
    expect(
      registeredWhatsAppUrl(contact, "whatsapp:+5575999999999"),
    ).toBeNull(),
  );
  it("preserves the server action contract while relabeling", () => {
    const action = {
      id: "whatsapp",
      label: "WhatsApp",
      value: "whatsapp:+5575999999999",
      disabled: true,
    };
    expect(projectMapContactAction(action, "+5575999999999", "pt")).toEqual({
      ...action,
      label: "Falar com atendente",
    });
    const directions = { ...action, id: "directions" };
    expect(projectMapContactAction(directions, null, "pt")).toBe(directions);
  });
});
