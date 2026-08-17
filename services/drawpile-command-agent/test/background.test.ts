import {
  pixelDecoderSha256,
} from "@topomare/pixel-decoder";
import { describe, expect, it, vi } from "vitest";
import {
  BackgroundRejectedError,
  BackgroundUnavailableError,
  ProtectedBackgroundReader,
} from "../src/background.js";
import { OPAQUE_PNG, provisionFixture } from "./fixtures.js";

describe("protected background fetch", () => {
  it("bounds HTTPS bytes and verifies blob, MIME, decoder, and canonical pixels", async () => {
    const fixture = await provisionFixture();
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(Buffer.from(OPAQUE_PNG), {
        status: 200,
        headers: {
          "content-type": "image/png",
          "content-length": String(OPAQUE_PNG.length),
        },
      }),
    );
    const reader = createReader(fetchMock);
    await expect(reader.read(fixture.request)).resolves.toMatchObject({
      width: 2,
      height: 2,
      canonicalPixelSha256: fixture.request.bootstrapContract.backgroundPixelSha256,
      pixelDecoderSha256: pixelDecoderSha256(),
    });
    expect(fetchMock).toHaveBeenCalledWith(
      fixture.request.backgroundReadAuthorization.url,
      expect.objectContaining({ method: "GET", redirect: "error" }),
    );
  });

  it("keeps expired capability and transport failures transient", async () => {
    const fixture = await provisionFixture();
    for (const response of [
      new Response(null, { status: 410 }),
      new Response(null, { status: 503 }),
    ]) {
      const reader = createReader(vi.fn<typeof fetch>().mockResolvedValue(response));
      await expect(reader.read(fixture.request)).rejects.toBeInstanceOf(
        BackgroundUnavailableError,
      );
    }
    const expired = {
      ...fixture.request,
      backgroundReadAuthorization: {
        ...fixture.request.backgroundReadAuthorization,
        expiresAt: new Date(Date.now() - 1_000).toISOString(),
      },
    };
    await expect(
      createReader(vi.fn<typeof fetch>()).read(expired),
    ).rejects.toBeInstanceOf(BackgroundUnavailableError);
  });

  it("durably rejects immutable absence and byte/pixel mismatches", async () => {
    const fixture = await provisionFixture();
    const missing = createReader(
      vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 })),
    );
    await expect(missing.read(fixture.request)).rejects.toMatchObject<
      Partial<BackgroundRejectedError>
    >({ code: "background_unavailable" });

    const altered = Buffer.from(OPAQUE_PNG);
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    const mismatch = createReader(
      vi.fn<typeof fetch>().mockResolvedValue(
        new Response(altered, {
          status: 200,
          headers: { "content-type": "image/png" },
        }),
      ),
    );
    await expect(mismatch.read(fixture.request)).rejects.toMatchObject<
      Partial<BackgroundRejectedError>
    >({ code: "background_digest_mismatch" });
  });
});

function createReader(fetchImplementation: typeof fetch): ProtectedBackgroundReader {
  return new ProtectedBackgroundReader({
    protectedMediaOrigin: "https://media.test",
    maximumInputBytes: 1_024,
    maximumPixels: 100,
    minimumAuthorizationLifetimeMs: 5_000,
    fetchTimeoutMs: 1_000,
    expectedPixelDecoderSha256: pixelDecoderSha256(),
    fetchImplementation,
  });
}
