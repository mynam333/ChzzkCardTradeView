// The gallery uses raster copies of inline SVGs. Each copy is shared across
// cards, while the detail view continues using the authored vector artwork.
export const SVG_DATA_URI_CSS = /(url\(\s*)(['"])(data:image\/svg\+xml,)([\s\S]*?)\2(\s*\))/gi;
const property = (index: number) => `--chikapo-inventory-image-${index}`;

export const installInventoryImages = (selector: string, staticCss: string) => {
  const imageSlots = new Map<string, number[]>();
  let index = 0;
  for (const match of staticCss.matchAll(SVG_DATA_URI_CSS)) {
    // CSS animations inside an SVG run independently of its host element.
    const payload = /animation|keyframes/i.test(match[4]) ? match[4].replace(/%3C(?:%2F|\/)svg\s*%3E/i,
      '%3Cstyle%3E*%7Banimation%3Anone%21important%3Btransition%3Anone%21important%7D%3C%2Fstyle%3E$&') : match[4];
    const url = match[3] + payload;
    const slots = imageSlots.get(url) ?? [];
    slots.push(index++);
    imageSlots.set(url, slots);
  }
  if (!imageSlots.size) return null;

  const style = document.createElement('style');
  const declarations = (rasterize: boolean) => {
    const properties: string[] = [];
    for (const [url, slots] of imageSlots) {
      // Mounting a page of giant vectors before their shared raster is ready
      // makes the first paint as expensive as rendering the original gallery.
      const initial = rasterize && url.length > 64_000 ? 'none' : `url(${JSON.stringify(url)})`;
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
  if (rule && canRasterize) {
    for (const [url, slots] of imageSlots) {
      const image = new Image();
      image.decoding = 'async';
      const setImage = (url: string) => {
        if (!disposed) for (const slot of slots) rule.setProperty(property(slot), `url(${JSON.stringify(url)})`);
      };
      const useVector = () => setImage(url);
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
      image.src = url;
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
