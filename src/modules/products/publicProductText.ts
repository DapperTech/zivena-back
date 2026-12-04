export function publicProductText(value: string, product: { name: string; sku: string; publicName?: string }) {
  const escape = (text: string) => text.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&");
  return value.replace(/<[^>]*>/g, " ").replace(/https?:\/\/[^\s<]+/gi, "")
    .replace(new RegExp("(?<![\\p{L}\\p{N}])" + escape(product.name.trim()) + "(?![\\p{L}\\p{N}])", "giu"),
      () => product.publicName ?? "")
    .replace(new RegExp("(?<![\\p{L}\\p{N}])" + escape(product.sku.trim()).replace(/[\s_-]+/g, "[\\s_-]*") + "(?![\\p{L}\\p{N}])", "giu"), "")
    .replace(/\s+/g, " ").trim();
}
