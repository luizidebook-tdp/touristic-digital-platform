import { describe, expect, it, vi } from "vitest";

import { morroDeSaoPauloDestination } from "../config/destination.js";
import { loadPublicDestination } from "../runtime/public-destination.js";
import { fetchAssistantPlaceDetails } from "./assistant-place-details-adapter.js";

const morro = {
  source: "destination-owner" as const,
  destination: { id: "morro-de-sao-paulo", modules: { assistant: true } },
};

function fetchInputUrl(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function mapboxResponse(): Response {
  return new Response(
    JSON.stringify({
      features: [
        {
          geometry: { coordinates: [-38.91, -13.38] },
          properties: {
            mapbox_id: "poi.far",
            full_address: "Resultado distante",
            poi_category: ["bar"],
          },
        },
        {
          geometry: { coordinates: [-38.9118443, -13.3800508] },
          properties: {
            mapbox_id: "poi.segunda-praia",
            full_address: "Segunda Praia, Morro de São Paulo",
            poi_category: ["beach"],
            metadata: {
              open_hours: { open_now: true },
              phone: "+55 75 99999-0000",
              website: "https://example.com/segunda-praia",
            },
          },
        },
      ],
    }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  );
}

describe("assistant place details adapter", () => {
  it.each([200, 503, 404])(
    "distinguishes a confirmed legacy root from local recovery after HTTP %i",
    async (status) => {
      const dataset = {
        destinationId: morro.destination.id,
        destinationSource: "static-fallback",
        destinationTheme: "morro",
      };
      const active = await loadPublicDestination(
        async () =>
          status === 200
            ? Response.json({
                source: "static-fallback",
                destination: morroDeSaoPauloDestination,
              })
            : new Response(null, { status }),
        "/",
        dataset,
      );
      expect(active.source).toBe("static-fallback");
      const request = vi.fn<typeof globalThis.fetch>(
        async () => new Response(null, { status: 404 }),
      );
      vi.stubGlobal("location", { pathname: "/" });
      vi.stubGlobal("document", { documentElement: { dataset } });
      try {
        await expect(
          fetchAssistantPlaceDetails("Segunda Praia", {
            currentDestination: () => active,
            fetch: request,
            accessToken: "pk.test",
          }),
        ).resolves.toBeNull();
        expect(request).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
        if (status === 200)
          expect(request.mock.calls[0]?.[0]).toMatch(
            /^\/api\/places\/v1\/map\?/u,
          );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["/", "static-fallback", "", "ok"],
    ["/index.html", "destination-owner", "", "ok"],
    [
      "/d/morro-de-sao-paulo/",
      "destination-owner",
      "/d/morro-de-sao-paulo",
      "ok",
    ],
    ["/", "destination-owner", "", "cross"],
    ["/", "destination-owner", "", "changed"],
    ["/", "static-fallback", "", "missing"],
    ["/d/itacare/", "destination-owner", "", "blocked"],
    ["/d/morro-de-sao-paulo/", "static-fallback", "", "blocked"],
  ] as const)(
    "binds Place to %s (%s, %s, %s)",
    async (pathname, source, prefix, mode) => {
      const dataset = {
        destinationId: morro.destination.id,
        destinationSource: source,
        destinationTheme: pathname.startsWith("/d/") ? "governed" : "morro",
      };
      const active = { ...morro, source };
      const id = "place-a";
      const name = "Segunda Praia";
      const destinationId = morro.destination.id;
      const request = vi.fn<typeof globalThis.fetch>(async (input) => {
        if (mode === "missing") return new Response(null, { status: 404 });
        if (mode === "changed") dataset.destinationId = "itacare";
        if (fetchInputUrl(input).includes("/map?"))
          return Response.json({
            items: [
              {
                id,
                name,
                category: "beaches",
                lat: -13.38,
                lng: -38.91,
                presentation: { markerKey: "beach", priority: 1 },
              },
            ],
            nextCursor: null,
          });
        return Response.json({
          profile: {
            id,
            name,
            destinationId,
            categoryId: "beaches",
            location: {
              latitude: -13.38,
              longitude: -38.91,
              address: "Centro",
            },
            contact: {},
            openingHours: null,
          },
          actions: {
            placeId: id,
            destinationId: mode === "cross" ? "itacare" : destinationId,
            secondaryActions: [],
          },
          partial: {},
          revision: { id: "rev-a", number: 1 },
        });
      });
      vi.stubGlobal("location", { pathname });
      vi.stubGlobal("document", { documentElement: { dataset } });
      try {
        const result = await fetchAssistantPlaceDetails(name, {
          currentDestination: () => active,
          fetch: request,
          accessToken: "pk.test",
        });
        if (mode === "ok") expect(result?.placeId).toBe(id);
        else expect(result).toBeNull();
        const paths = request.mock.calls.map(([input, init]) => {
          expect(init?.redirect).toBe("error");
          return fetchInputUrl(input).split("?")[0];
        });
        const map = `${prefix}/api/places/v1/map`;
        if (mode === "blocked") expect(paths).toEqual([]);
        else if (mode === "missing" || mode === "changed")
          expect(paths).toEqual([map]);
        else expect(paths).toEqual([map, `${prefix}/api/places/v1/${id}`]);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("prefers canonical published Place details and never calls Mapbox", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async (input) => {
        const url = fetchInputUrl(input);
        if (url.startsWith("/d/morro-de-sao-paulo/api/places/v1/map?")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: "place-toca-do-morcego",
                  name: "Toca do Morcego",
                  category: "nightlife",
                  lat: -13.377,
                  lng: -38.917,
                  presentation: { markerKey: "nightlife", priority: 10 },
                },
              ],
              nextCursor: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (
          url.startsWith(
            "/d/morro-de-sao-paulo/api/places/v1/place-toca-do-morcego?",
          )
        ) {
          return new Response(
            JSON.stringify({
              profile: {
                id: "place-toca-do-morcego",
                destinationId: "morro-de-sao-paulo",
                name: "Toca do Morcego",
                slug: "toca-do-morcego",
                categoryId: "nightlife",
                subcategoryIds: [],
                shortDescription: "Vida noturna em Morro de São Paulo.",
                description: "Vida noturna em Morro de São Paulo.",
                location: {
                  latitude: -13.377,
                  longitude: -38.917,
                  address: "Morro de São Paulo",
                  area: "Centro",
                },
                contact: {
                  phone: "+55 75 99999-1111",
                  whatsapp: null,
                  email: null,
                  website: "https://example.com/toca",
                },
                openingHours: null,
                amenities: [],
                tags: [],
                capabilities: ["directions", "photos"],
              },
              media: null,
              commerce: null,
              actions: {
                placeId: "place-toca-do-morcego",
                businessId: "toca-do-morcego",
                destinationId: "morro-de-sao-paulo",
                primaryAction: null,
                secondaryActions: [],
              },
              partial: {
                media: "unavailable",
                commerce: "ready",
                actions: "ready",
              },
              revision: { id: "place-toca-do-morcego:r3", number: 3 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`unexpected external request: ${url}`);
      },
    );

    await expect(
      fetchAssistantPlaceDetails("Toca do Morcego", {
        currentDestination: () => morro,
        accessToken: "pk.test",
        fetch: fetchImplementation,
      }),
    ).resolves.toEqual({
      name: "Toca do Morcego",
      address: "Morro de São Paulo",
      category: "Vida Noturna",
      openNow: null,
      phone: "+55 75 99999-1111",
      website: "https://example.com/toca",
      mapboxId: null,
      source: "canonical",
      placeId: "place-toca-do-morcego",
    });

    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        fetchInputUrl(input).startsWith("https://api.mapbox.com/"),
      ),
    ).toBe(false);
  });

  it("computes canonical opening state from the published Place timezone", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async (input) => {
        const url = fetchInputUrl(input);
        if (url.startsWith("/d/morro-de-sao-paulo/api/places/v1/map?")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: "place-nightlife",
                  name: "Nightlife Test",
                  category: "nightlife",
                  lat: -13.377,
                  lng: -38.917,
                  presentation: { markerKey: "nightlife", priority: 10 },
                },
              ],
              nextCursor: null,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (
          url.startsWith("/d/morro-de-sao-paulo/api/places/v1/place-nightlife?")
        ) {
          return new Response(
            JSON.stringify({
              profile: {
                id: "place-nightlife",
                destinationId: "morro-de-sao-paulo",
                name: "Nightlife Test",
                slug: "nightlife-test",
                categoryId: "nightlife",
                subcategoryIds: [],
                shortDescription: "",
                description: "Vida noturna.",
                location: {
                  latitude: -13.377,
                  longitude: -38.917,
                  address: "",
                  area: "Centro",
                },
                contact: {
                  phone: null,
                  whatsapp: null,
                  email: null,
                  website: null,
                },
                openingHours: {
                  timezone: "UTC",
                  days: [
                    { day: "monday", closed: true, periods: [] },
                    { day: "tuesday", closed: true, periods: [] },
                    { day: "wednesday", closed: true, periods: [] },
                    { day: "thursday", closed: true, periods: [] },
                    { day: "friday", closed: true, periods: [] },
                    {
                      day: "saturday",
                      closed: false,
                      periods: [{ opensAt: "16:00", closesAt: "23:59" }],
                    },
                    { day: "sunday", closed: true, periods: [] },
                  ],
                  note: null,
                },
                amenities: [],
                tags: [],
                capabilities: ["directions"],
              },
              media: null,
              commerce: null,
              actions: {
                placeId: "place-nightlife",
                businessId: "business-nightlife",
                destinationId: "morro-de-sao-paulo",
                primaryAction: null,
                secondaryActions: [],
              },
              partial: {
                media: "unavailable",
                commerce: "ready",
                actions: "ready",
              },
              revision: { id: "place-nightlife:r1", number: 1 },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        throw new Error(`unexpected request: ${url}`);
      },
    );

    const details = await fetchAssistantPlaceDetails("Nightlife Test", {
      currentDestination: () => morro,
      fetch: fetchImplementation,
      now: new Date("2026-09-26T20:00:00.000Z"),
    });

    expect(details?.openNow).toBe(true);
    expect(details?.source).toBe("canonical");
  });

  it("uses the curated V1 destination as Mapbox fallback query and proximity", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async (input) => {
        const url = fetchInputUrl(input);
        if (url.startsWith("/d/morro-de-sao-paulo/api/places/v1/map?")) {
          return new Response(JSON.stringify({ items: [], nextCursor: null }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return mapboxResponse();
      },
    );

    const details = await fetchAssistantPlaceDetails("praia 2", {
      currentDestination: () => morro,
      accessToken: "pk.test",
      fetch: fetchImplementation,
    });

    expect(details).toEqual({
      name: "Segunda Praia",
      address: "Segunda Praia, Morro de São Paulo",
      category: "beach",
      openNow: true,
      phone: "+55 75 99999-0000",
      website: "https://example.com/segunda-praia",
      mapboxId: "poi.segunda-praia",
    });
    const mapboxCall = fetchImplementation.mock.calls.find(([input]) =>
      fetchInputUrl(input).startsWith("https://api.mapbox.com/"),
    );
    expect(mapboxCall).toBeDefined();
    const requestUrl = mapboxCall ? fetchInputUrl(mapboxCall[0]) : "";
    expect(requestUrl).toContain("q=Segunda+Praia");
    expect(requestUrl).toContain("access_token=pk.test");
    expect(requestUrl).toContain("proximity=-38.9118443%2C-13.3800508");
  });

  it("does not call Mapbox without a public access token", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    await expect(
      fetchAssistantPlaceDetails("Segunda Praia", {
        currentDestination: () => morro,
        fetch: fetchImplementation,
      }),
    ).resolves.toBeNull();
    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        fetchInputUrl(input).startsWith("https://api.mapbox.com/"),
      ),
    ).toBe(false);
  });

  it("returns null instead of inventing details for an unknown place", async () => {
    const fetchImplementation = vi.fn<typeof globalThis.fetch>(
      async () =>
        new Response(JSON.stringify({ items: [], nextCursor: null }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
    );

    await expect(
      fetchAssistantPlaceDetails("Lugar inexistente XYZ", {
        currentDestination: () => morro,
        accessToken: "pk.test",
        fetch: fetchImplementation,
      }),
    ).resolves.toBeNull();
    expect(
      fetchImplementation.mock.calls.some(([input]) =>
        fetchInputUrl(input).startsWith("https://api.mapbox.com/"),
      ),
    ).toBe(false);
  });
});
