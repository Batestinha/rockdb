import { describe, expect, it } from "vitest";
import {
  MEDIA_GATEWAY_CONTROL_ORIGIN,
  MediaGatewayControlOriginSchema,
  MediaGatewayPublicOriginSchema,
  ROCKDEV_MEDIA_PUBLIC_ORIGIN,
} from "../src/media-origin.js";

describe("media origin contracts", () => {
  it("pins the production control origin while retaining exact loopback development", () => {
    expect(MediaGatewayControlOriginSchema.parse(MEDIA_GATEWAY_CONTROL_ORIGIN)).toBe(
      MEDIA_GATEWAY_CONTROL_ORIGIN,
    );
    expect(MediaGatewayControlOriginSchema.parse("http://127.0.0.1:59090")).toBe(
      "http://127.0.0.1:59090",
    );

    for (const origin of [
      "https://media-gateway:59090",
      "http://media-gateway:59091",
      "http://media-gateway:59090/",
      "http://media-gateway.example:59090",
      "http://user@media-gateway:59090",
      "http://127.0.0.1:59091",
      "http://localhost",
      "not-a-url",
    ]) {
      expect(MediaGatewayControlOriginSchema.safeParse(origin).success).toBe(false);
    }
  });

  it("requires a credential-free HTTPS public origin", () => {
    expect(MediaGatewayPublicOriginSchema.parse(ROCKDEV_MEDIA_PUBLIC_ORIGIN)).toBe(
      ROCKDEV_MEDIA_PUBLIC_ORIGIN,
    );
    for (const origin of [
      "http://rockdevphotos.topomare.de",
      "https://rockdevphotos.topomare.de/",
      "https://rockdevphotos.topomare.de/path",
      "https://user@rockdevphotos.topomare.de",
      "https://rockdevphotos.topomare.de?query=forbidden",
      "https://media.test.invalid",
    ]) {
      expect(MediaGatewayPublicOriginSchema.safeParse(origin).success).toBe(false);
    }
  });
});
