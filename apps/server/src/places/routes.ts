import type { Context, Hono } from "hono";
import { handleApiError, parseJsonBody, requireUser, type AuthService } from "../auth";
import type { GeocoderService } from "./geocoder";
import { PlaceError, type PlacesService } from "./service";

export interface PlaceRoutesOptions {
  readonly authService: AuthService | null;
  readonly placesService: PlacesService | null;
  readonly geocoderService: GeocoderService | null;
}

const listQuery = (c: Context) => ({
  limit: c.req.query("limit"),
  offset: c.req.query("offset"),
});

export const registerPlaceRoutes = (app: Hono, options: PlaceRoutesOptions): void => {
  const { authService, placesService, geocoderService } = options;

  const requireService = (): PlacesService => {
    if (!placesService) {
      throw new PlaceError("service_unavailable", 503);
    }
    return placesService;
  };

  const requireGeocoder = (): GeocoderService => {
    if (!geocoderService) {
      throw new PlaceError("service_unavailable", 503);
    }
    return geocoderService;
  };

  app.get("/api/workspaces/:workspaceId/places", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listWorkspacePlaces(
        user.id,
        c.req.param("workspaceId"),
        listQuery(c),
      );
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.post("/api/workspaces/:workspaceId/places", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const place = requireService().createPlace(user.id, c.req.param("workspaceId"), {
        name: body.name,
        address: body.address,
        lat: body.lat,
        lon: body.lon,
      });
      return c.json({ place }, 201);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/places/:id/tasks", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const result = requireService().listPlaceTasks(user.id, c.req.param("id"), listQuery(c));
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/places/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      const place = requireService().getPlace(user.id, c.req.param("id"));
      return c.json({ place }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.patch("/api/places/:id", async (c) => {
    try {
      const { user } = requireUser(c, authService);
      const body = await parseJsonBody(c);
      const place = requireService().updatePlace(user.id, c.req.param("id"), {
        name: body.name,
        address: body.address,
        lat: body.lat,
        lon: body.lon,
      });
      return c.json({ place }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.delete("/api/places/:id", (c) => {
    try {
      const { user } = requireUser(c, authService);
      requireService().deletePlace(user.id, c.req.param("id"));
      return c.json({ ok: true }, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/maps/config", (c) => {
    try {
      requireUser(c, authService);
      return c.json(requireGeocoder().getConfigDto(), 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/geocode/search", async (c) => {
    try {
      requireUser(c, authService);
      const result = await requireGeocoder().search({
        q: c.req.query("q"),
        limit: c.req.query("limit"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });

  app.get("/api/geocode/reverse", async (c) => {
    try {
      requireUser(c, authService);
      const result = await requireGeocoder().reverse({
        lat: c.req.query("lat"),
        lon: c.req.query("lon"),
      });
      return c.json(result, 200);
    } catch (error) {
      return handleApiError(c, error);
    }
  });
};
