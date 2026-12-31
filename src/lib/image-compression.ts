import { t } from "./i18n.ts";

/** Longest edge for any compressed image attachment. */
export const MAX_IMAGE_DIMENSION = 1024;
/** Hard cap for one compressed image attachment. */
export const MAX_COMPRESSED_IMAGE_BYTES = 256 * 1024;

const COMPRESSIBLE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const OUTPUT_EXTENSIONS: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
};

export type ImageDimensions = { width: number; height: number };

export type DecodedImage = ImageDimensions & {
  source: CanvasImageSource;
  close?: () => void;
};

export type EncodedImage = { bytes: Uint8Array; mimeType: string };

export type ImageCodec = {
  decode(bytes: Uint8Array, mimeType: string): Promise<DecodedImage>;
  encode(
    image: DecodedImage,
    width: number,
    height: number,
    mimeType: string,
    quality: number,
  ): Promise<EncodedImage | null>;
};

export function isCompressibleImage(mimeType: string): boolean {
  return COMPRESSIBLE_IMAGE_TYPES.has(mimeType);
}

export function scaledImageDimensions(
  width: number,
  height: number,
  maxDimension = MAX_IMAGE_DIMENSION,
): ImageDimensions {
  const longest = Math.max(width, height);
  if (!Number.isFinite(longest) || longest <= 0) return { width: 1, height: 1 };
  const scale = longest > maxDimension ? maxDimension / longest : 1;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function imageAttachmentName(name: string, mimeType: string): string {
  const extension = OUTPUT_EXTENSIONS[mimeType];
  if (!extension) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const suffix = `.${extension}`;
  const maxStem = Math.max(1, 255 - suffix.length);
  return `${stem.slice(0, maxStem)}${suffix}`;
}

function createBrowserImageCodec(): ImageCodec | null {
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function" ||
    (typeof createImageBitmap !== "function" && typeof Image !== "function")
  ) {
    return null;
  }
  return {
    async decode(bytes, mimeType) {
      const blob = new Blob([bytes], { type: mimeType });
      if (typeof createImageBitmap === "function") {
        try {
          const bitmap = await createImageBitmap(blob);
          return {
            width: bitmap.width,
            height: bitmap.height,
            source: bitmap,
            close: () => bitmap.close(),
          };
        } catch {
          // Fall through to the HTMLImageElement path for older WebViews.
        }
      }
      if (typeof Image === "function") {
        const url = URL.createObjectURL(blob);
        try {
          const image = new Image();
          image.decoding = "async";
          await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new Error("decode"));
            image.src = url;
          });
          return {
            width: image.naturalWidth || image.width,
            height: image.naturalHeight || image.height,
            source: image,
            close: () => URL.revokeObjectURL(url),
          };
        } catch (error) {
          URL.revokeObjectURL(url);
          throw error;
        }
      }
      throw new Error("unsupported");
    },
    async encode(image, width, height, mimeType, quality) {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (!context) return null;
      if (mimeType === "image/jpeg") {
        context.fillStyle = "#ffffff";
        context.fillRect(0, 0, width, height);
      }
      context.drawImage(image.source, 0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) => {
        if (typeof canvas.toBlob === "function") canvas.toBlob(resolve, mimeType, quality);
        else resolve(null);
      });
      if (!blob) return null;
      return {
        bytes: new Uint8Array(await blob.arrayBuffer()),
        mimeType: blob.type || mimeType,
      };
    },
  };
}

/**
 * Re-encode an image so it stays within `maxBytes` and MAX_IMAGE_DIMENSION.
 * Quality is lowered first, then dimensions shrink until it fits.
 */
export async function compressImageWithCodec(
  bytes: Uint8Array,
  mimeType: string,
  maxBytes: number,
  codec: ImageCodec,
): Promise<EncodedImage> {
  if (maxBytes <= 0) throw new Error(t("Could not compress image"));
  const decoded = await codec.decode(bytes, mimeType);
  try {
    if (!decoded.width || !decoded.height) throw new Error(t("Could not compress image"));
    const scaled = scaledImageDimensions(decoded.width, decoded.height);
    let width = scaled.width;
    let height = scaled.height;
    let quality = 0.82;
    let preferred = mimeType === "image/jpeg" ? "image/jpeg" : "image/webp";
    let switchedToJpeg = false;

    for (let attempt = 0; attempt < 12; attempt += 1) {
      const encoded = await codec.encode(decoded, width, height, preferred, quality);
      if (!encoded) break;
      if (encoded.mimeType !== preferred && preferred === "image/webp" && !switchedToJpeg) {
        // Some WebViews cannot encode WebP and silently fall back to PNG;
        // JPEG still gives us quality-based compression.
        preferred = "image/jpeg";
        switchedToJpeg = true;
        quality = 0.78;
        continue;
      }
      if (encoded.bytes.length <= maxBytes) {
        const originalWasSmaller =
          encoded.bytes.length >= bytes.length &&
          width === decoded.width &&
          height === decoded.height &&
          bytes.length <= maxBytes;
        return originalWasSmaller ? { bytes, mimeType } : encoded;
      }
      if (quality > 0.5) {
        quality = Math.max(0.5, quality - 0.09);
        continue;
      }
      if (Math.max(width, height) <= 128) break;
      const ratio = Math.sqrt(maxBytes / encoded.bytes.length) * 0.9;
      const scale = Math.min(0.82, Math.max(0.5, ratio));
      width = Math.max(1, Math.round(width * scale));
      height = Math.max(1, Math.round(height * scale));
      quality = 0.72;
    }
    throw new Error(t("Could not compress image"));
  } finally {
    decoded.close?.();
  }
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

export async function compressImageAttachment(
  bytes: Uint8Array,
  mimeType: string,
  name: string,
  maxBytes = MAX_COMPRESSED_IMAGE_BYTES,
): Promise<{ name: string; mimeType: string; data: string; size: number } | null> {
  if (!isCompressibleImage(mimeType)) return null;
  const codec = createBrowserImageCodec();
  if (!codec) return null;
  const compressed = await compressImageWithCodec(bytes, mimeType, maxBytes, codec);
  return {
    name: imageAttachmentName(name, compressed.mimeType),
    mimeType: compressed.mimeType,
    data: bytesToBase64(compressed.bytes),
    size: compressed.bytes.length,
  };
}
