import { describe, expect, it } from "vitest";
import { morroDeSaoPauloDestination } from "../config/destination.js";
import { loadPublicDestination } from "./public-destination.js";

const morroDynamic = {
  ...morroDeSaoPauloDestination,
  name: "Morro governado",
  center: { latitude: -13.4, longitude: -38.9 },
};

const itacareDynamic = {
  id: "itacare",
  name: "Itacaré Digital",
  countryCode: "BR",
  timezone: "America/Bahia",
  currency: "BRL",
  center: { latitude: -14.278, longitude: -39.0 },
  radiusMeters: 35000,
  modules: {
    map: true,
    navigation: true,
    assistant: true,
    marketplace: true,
    businessPortal: true,
    adminCrm: true,
    booking: false,
    payments: false,
    affiliates: false,
  },
};

describe("public Destination browser runtime", () => {
  it("resolves the explicit shared host route without changing its Morro root", async () => {
    const paths: string[] = [];
    const fetcher: typeof fetch = async (url) => {
      if (typeof url !== "string")
        throw new Error("Expected a string request path");
      paths.push(url);
      return Response.json({
        source: "destination-owner",
        destination: url.startsWith("/d/itacare/")
          ? itacareDynamic
          : morroDynamic,
      });
    };
    expect((await loadPublicDestination(fetcher, "/")).destination.id).toBe(
      morroDynamic.id,
    );
    expect(
      (await loadPublicDestination(fetcher, "/d/itacare/")).destination.id,
    ).toBe("itacare");
    const dedicated: typeof fetch = async (url) => {
      if (typeof url !== "string")
        throw new Error("Expected a string request path");
      expect(url).toBe("/api/runtime/destination");
      return Response.json({
        source: "destination-owner",
        destination: itacareDynamic,
      });
    };
    expect(
      (
        await loadPublicDestination(dedicated, "/", {
          destinationTheme: "governed",
          destinationId: "itacare",
        })
      ).destination.id,
    ).toBe("itacare");
    expect(paths).toEqual([
      "/api/runtime/destination",
      "/d/itacare/api/runtime/destination",
    ]);
  });

  it("rejects an unavailable or mismatched governed destination instead of showing Morro", async () => {
    const cases: (typeof fetch)[] = [
      async () => new Response(null, { status: 404 }),
      async () => new Response(null, { status: 503 }),
      async () =>
        Response.json({
          source: "destination-owner",
          destination: morroDynamic,
        }),
      async () =>
        Response.json({
          source: "static-fallback",
          destination: itacareDynamic,
        }),
    ];
    for (const fetcher of cases) {
      await expect(
        loadPublicDestination(fetcher, "/d/itacare/"),
      ).rejects.toThrow("DESTINATION_UNAVAILABLE");
      await expect(
        loadPublicDestination(fetcher, "/", {
          destinationTheme: "itacare",
          destinationId: "itacare",
        }),
      ).rejects.toThrow("DESTINATION_UNAVAILABLE");
    }
  });
  it("loads a valid owner projection with its source", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          destination: morroDynamic,
          source: "destination-owner",
        }),
        { status: 200 },
      )) as typeof fetch;
    const result = await loadPublicDestination(fetcher);
    expect(result.source).toBe("destination-owner");
    expect(result.destination.name).toBe("Morro governado");
    expect(result.destination.center.latitude).toBe(-13.4);
  });

  it("accepts a governed Itacaré destination payload", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          destination: itacareDynamic,
          source: "destination-owner",
        }),
        { status: 200 },
      )) as typeof fetch;
    const result = await loadPublicDestination(fetcher);
    expect(result.source).toBe("destination-owner");
    expect(result.destination.id).toBe("itacare");
    expect(result.destination.name).toBe("Itacaré Digital");
  });

  it("preserves an explicit static fallback source from the server", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          destination: morroDeSaoPauloDestination,
          source: "static-fallback",
        }),
        { status: 200 },
      )) as typeof fetch;
    const result = await loadPublicDestination(fetcher);
    expect(result.source).toBe("static-fallback");
    expect(result.destination.id).toBe(morroDeSaoPauloDestination.id);
  });

  it("falls back on unavailable owner", async () => {
    const fetcher = (async () =>
      new Response("unavailable", { status: 503 })) as typeof fetch;
    expect(await loadPublicDestination(fetcher)).toEqual({
      destination: morroDeSaoPauloDestination,
      source: "static-fallback",
    });
  });

  it("falls back on malformed payload", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          destination: { id: "itacare", center: {} },
          source: "destination-owner",
        }),
        { status: 200 },
      )) as typeof fetch;
    expect(await loadPublicDestination(fetcher)).toEqual({
      destination: morroDeSaoPauloDestination,
      source: "static-fallback",
    });
  });

  it("falls back on unknown source", async () => {
    const fetcher = (async () =>
      new Response(
        JSON.stringify({
          destination: itacareDynamic,
          source: "unexpected-source",
        }),
        { status: 200 },
      )) as typeof fetch;
    expect(await loadPublicDestination(fetcher)).toEqual({
      destination: morroDeSaoPauloDestination,
      source: "static-fallback",
    });
  });

  it("falls back on transport failure", async () => {
    const fetcher = (async () => {
      throw new Error("network");
    }) as typeof fetch;
    expect(await loadPublicDestination(fetcher)).toEqual({
      destination: morroDeSaoPauloDestination,
      source: "static-fallback",
    });
  });
});
