import type { ImageMetadata } from 'astro';

/**
 * Все картинки из папки assets/ (и её подпапок) в одном месте.
 * PhotoSlot получает путь строкой — «assets/photos/file.jpg» — и находит картинку здесь,
 * поэтому фото подставляется одним полем, а Astro оптимизирует его (webp, размеры под экран).
 */
const files = import.meta.glob<ImageMetadata>('/assets/**/*.{jpg,jpeg,png,webp,avif}', {
  eager: true,
  import: 'default',
});

export function resolveAsset(path: string): ImageMetadata {
  const key = '/' + path.replace(/^\/+/, '');
  const img = files[key];
  if (!img) {
    const known = Object.keys(files).map((k) => k.slice(1)).join(', ');
    throw new Error(`Картинка «${path}» не найдена в assets/. Есть: ${known}`);
  }
  return img;
}

/** Есть ли такой файл в assets/ (для необязательных картинок, например портрета на главной). */
export function hasAsset(path: string): boolean {
  return ('/' + path.replace(/^\/+/, '')) in files;
}
