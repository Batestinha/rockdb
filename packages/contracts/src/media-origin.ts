import { z } from "zod";

export const MEDIA_GATEWAY_CONTROL_ORIGIN = "http://media-gateway:59090" as const;
export const ROCKDEV_MEDIA_PUBLIC_ORIGIN = "https://rockdevphotos.topomare.de" as const;

function isExactLoopbackOrigin(url: URL): boolean {
  const hostname = url.hostname.toLowerCase();
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

export const MediaGatewayControlOriginSchema = z.string().superRefine((value, context) => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "media gateway control origin must be a valid URL",
    });
    return;
  }
  if (value !== url.origin || url.username || url.password || url.search || url.hash) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "media gateway control origin must be one exact credential-free origin",
    });
  }
  if (
    value !== MEDIA_GATEWAY_CONTROL_ORIGIN &&
    !(url.protocol === "http:" && isExactLoopbackOrigin(url) && url.port === "59090")
  ) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: "media gateway control origin must use the dedicated service or exact loopback",
    });
  }
});

export const MediaGatewayPublicOriginSchema = z.literal(ROCKDEV_MEDIA_PUBLIC_ORIGIN);
