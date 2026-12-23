import type { ImageMetadata } from "astro";

/**
 * Every image in assets/ (and its subfolders) in one place.
 * PhotoSlot gets a path as a string — "assets/photos/file.jpg" — and finds the image here,
 * so a photo is set with one field and Astro optimizes it (webp, sizes for the screen).
 */
const files = import.meta.glob<ImageMetadata>("/assets/**/*.{jpg,jpeg,png,webp,avif}", {
  eager: true,
  import: "default",
});

export function resolveAsset(path: string): ImageMetadata {
  const key = "/" + path.replace(/^\/+/, "");
  const img = files[key];
  if (!img) {
    const known = Object.keys(files)
      .map((k) => k.slice(1))
      .join(", ");
    throw new Error(`Картинка «${path}» не найдена в assets/. Есть: ${known}`);
  }
  return img;
}
