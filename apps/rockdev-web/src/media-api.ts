import {
  RockdevBoulderCreateResponseSchema,
  RockdevLineCreateResponseSchema,
  RockdevPhotoDeleteResponseSchema,
  RockdevPhotoReadAuthorizationResponseSchema,
  RockdevPhotoUploadCompletionResponseSchema,
  RockdevPhotoUploadIntentResponseSchema,
  RockdevSiteMediaResponseSchema,
  RockdevTopoStartResponseSchema,
  type RockdevBoulderCreateRequest,
  type RockdevLineCreateRequest,
  type RockdevPhotoUploadIntentRequest,
  type RockdevTopoStartRequest,
} from "@topomare/contracts";
import { apiRequest } from "@topomare/web-ui";

async function responseError(response: Response): Promise<Error> {
  let message = `request failed (${response.status})`;
  try {
    const body = (await response.json()) as { message?: unknown; error?: unknown };
    if (typeof body.message === "string" && body.message.trim() !== "") {
      message = body.message;
    } else if (typeof body.error === "string" && body.error.trim() !== "") {
      message = body.error;
    }
  } catch {
    // Preserve the status-derived message for non-JSON failures.
  }
  return new Error(message);
}

export async function loadSiteMedia(siteId: string, signal?: AbortSignal) {
  const response = await apiRequest(
    `/v1/rockdev/sites/${encodeURIComponent(siteId)}/media`,
    signal ? { signal } : {},
  );
  if (!response.ok) throw await responseError(response);
  return RockdevSiteMediaResponseSchema.parse(await response.json());
}

export async function createBoulder(siteId: string, request: RockdevBoulderCreateRequest) {
  const response = await apiRequest(
    `/v1/rockdev/sites/${encodeURIComponent(siteId)}/boulders`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevBoulderCreateResponseSchema.parse(await response.json());
}

export async function uploadPhoto(
  boulderId: string,
  file: File,
  declaration: RockdevPhotoUploadIntentRequest,
) {
  const intentResponse = await apiRequest(
    `/v1/rockdev/boulders/${encodeURIComponent(boulderId)}/photo-uploads`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(declaration),
    },
  );
  if (!intentResponse.ok) throw await responseError(intentResponse);
  const intent = RockdevPhotoUploadIntentResponseSchema.parse(await intentResponse.json());
  const uploadHeaders = new Headers(intent.requiredHeaders);
  const uploaded = await fetch(intent.uploadUrl, {
    method: intent.uploadMethod,
    headers: uploadHeaders,
    body: file,
    redirect: "error",
  });
  if (!uploaded.ok) throw new Error(`protected-media upload failed (${uploaded.status})`);
  const completionResponse = await apiRequest(
    `/v1/rockdev/photo-uploads/${encodeURIComponent(intent.uploadId)}/complete`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    },
  );
  if (!completionResponse.ok) throw await responseError(completionResponse);
  return RockdevPhotoUploadCompletionResponseSchema.parse(await completionResponse.json());
}

export async function authorizePhotoRead(photoId: string) {
  const response = await apiRequest(
    `/v1/rockdev/photos/${encodeURIComponent(photoId)}/read-authorization`,
  );
  if (!response.ok) throw await responseError(response);
  return RockdevPhotoReadAuthorizationResponseSchema.parse(await response.json());
}

export async function deletePhoto(photoId: string, reason: string) {
  const response = await apiRequest(`/v1/rockdev/photos/${encodeURIComponent(photoId)}`, {
    method: "DELETE",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ reason }),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevPhotoDeleteResponseSchema.parse(await response.json());
}

export async function startTopo(photoId: string, request: RockdevTopoStartRequest) {
  const response = await apiRequest(`/v1/rockdev/photos/${encodeURIComponent(photoId)}/topo`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw await responseError(response);
  return RockdevTopoStartResponseSchema.parse(await response.json());
}

export async function createTopoLine(
  drawingDocumentId: string,
  request: RockdevLineCreateRequest,
) {
  const response = await apiRequest(
    `/v1/rockdev/drawing-documents/${encodeURIComponent(drawingDocumentId)}/lines`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
    },
  );
  if (!response.ok) throw await responseError(response);
  return RockdevLineCreateResponseSchema.parse(await response.json());
}

export async function photoDeclaration(file: File): Promise<{
  sha256: string;
  width: number;
  height: number;
}> {
  const [digest, dimensions] = await Promise.all([
    crypto.subtle.digest("SHA-256", await file.arrayBuffer()),
    imageDimensions(file),
  ]);
  return {
    sha256: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ...dimensions,
  };
}

async function imageDimensions(file: File): Promise<{ width: number; height: number }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    if (!Number.isInteger(image.naturalWidth) || image.naturalWidth <= 0 ||
        !Number.isInteger(image.naturalHeight) || image.naturalHeight <= 0) {
      throw new Error("selected file has no valid image dimensions");
    }
    return { width: image.naturalWidth, height: image.naturalHeight };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
