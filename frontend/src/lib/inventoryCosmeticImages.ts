// The gallery uses raster copies of inline SVGs. Each copy is shared across
// cards, while the detail view continues using the authored vector artwork.
import { inventoryImageSlots, SVG_DATA_URI_CSS } from './cosmeticSvg';
import previewCatalog from './inventoryPreviewCatalog.json';

type PreviewSet = { sha256: string; length: number; images: string[] };
const publishedPreviews: Record<string, PreviewSet | undefined> = previewCatalog;
const property = (index: number) => `--chikapo-inventory-image-${index}`;

export const installInventoryImages = (selector: string, staticCss: string, source?: { key: string; css: string }) => {
  const imageSlots = inventoryImageSlots(staticCss);
  if (!imageSlots.size) return null;

  const published = source && Object.hasOwn(publishedPreviews, source.key) ? publishedPreviews[source.key] : undefined;
  const checkPublished = published && published.length === source?.css.length && !!globalThis.crypto?.subtle;
  const style = document.createElement('style');
  const declarations = (rasterize: boolean) => {
    const properties: string[] = [];
    for (const [url, slots] of imageSlots) {
      // Mounting a page of giant vectors before their shared raster is ready
      // makes the first paint as expensive as rendering the original gallery.
      const initial = rasterize && (checkPublished || url.length > 64_000) ? 'none' : `url(${JSON.stringify(url)})`;
      for (const slot of slots) properties.push(`${property(slot)}:${initial};`);
    }
    return `${selector}.inventory-cosmetic-preview{${properties.join('')}}`;
  };
  const canRasterize = typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function';
  style.textContent = declarations(canRasterize);
  document.head.appendChild(style);
  const rule = (style.sheet?.cssRules[0] as CSSStyleRule | undefined)?.style;
  const objectUrls: string[] = [];
  let disposed = false;
  if (!rule && canRasterize) style.textContent = declarations(false);
  const load = (files?: string[]) => {
    if (!rule || disposed) return;
    for (const [url, slots] of imageSlots) {
      const setImage = (url: string) => {
        if (!disposed) for (const slot of slots) rule.setProperty(property(slot), `url(${JSON.stringify(url)})`);
      };
      const useVector = () => setImage(url);
      const image = new Image();
      image.decoding = 'async';
      image.onerror = useVector;
      image.onload = () => {
        if (disposed) return;
        if (!image.naturalWidth || !image.naturalHeight) return useVector();
        const scale = Math.min(3, 768 / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        try {
          const ctx = canvas.getContext('2d');
          if (!ctx) return useVector();
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          canvas.toBlob(blob => {
            if (disposed) return;
            if (!blob) return useVector();
            const raster = URL.createObjectURL(blob);
            objectUrls.push(raster);
            setImage(raster);
          }, 'image/png');
        } catch { useVector(); }
      };
      const file = files?.[slots[0]];
      if (file) {
        const src = `/inventory-previews/${file}`;
        const preview = new Image();
        preview.onload = () => setImage(src);
        preview.onerror = () => { if (!disposed) image.src = url; };
        preview.src = src;
      } else {
        image.src = url;
      }
    }
  };
  if (rule && canRasterize) {
    if (checkPublished && source && published) {
      // Admin edits must never display a stale image, even under the same class.
      void crypto.subtle.digest('SHA-256', new TextEncoder().encode(source.css)).then(buffer => {
        const hash = Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
        load(hash === published.sha256 ? published.images : undefined);
      }, () => load());
    } else {
      load();
    }
  }
  return {
    apply(css: string): string {
      let slot = 0;
      return css.replace(SVG_DATA_URI_CSS, url => `var(${property(slot++)},${url})`);
    },
    dispose() {
      disposed = true;
      style.remove();
      objectUrls.forEach(url => URL.revokeObjectURL(url));
    }
  };
};
