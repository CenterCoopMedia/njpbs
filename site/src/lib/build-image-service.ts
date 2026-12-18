import type { LocalImageService } from "astro";
import sharpService, { type SharpImageServiceConfig } from "astro/assets/services/sharp";
import { existsSync } from "node:fs";
import path from "node:path";
import pLimit from "p-limit";
import { derivativeTransformDigest, readLocalDerivative, writeLocalDerivative } from "./image-derivative-store";

const remoteVariants = new WeakMap<object, Set<string>>();
const limitTransform = pLimit(4);

const buildImageService: LocalImageService<SharpImageServiceConfig & { maxRemoteVariants: number }> = {
  ...sharpService,
  async getURL(options, config, logger) {
    const url = await sharpService.getURL(options, config, logger);
    // Astro returns an unchanged URL for remote images outside the allowlist.
    if (typeof options.src !== "string" || url === options.src) return url;

    let variants = remoteVariants.get(config);
    if (!variants) {
      variants = new Set();
      remoteVariants.set(config, variants);
    }
    const max = config.service.config.maxRemoteVariants;
    if (!variants.has(url) && variants.size >= max) {
      throw new Error(
        `Build image budget reached (${max} distinct remote variants). Reduce distinct responsive image variants and rebuild.`,
      );
    }
    // Astro keeps per-route references and emits each shared variant once.
    variants.add(url);
    return url;
  },
  transform: (input, options, config, logger) =>
    limitTransform(async () => {
      const store = derivativeStore();
      if (!store) return sharpService.transform(input, options, config, logger);
      const key = derivativeTransformDigest(options, {
        service: config.service.config,
        dangerouslyProcessSVG: config.dangerouslyProcessSVG ?? false,
      });
      const stored = await readLocalDerivative(store, input, key);
      if (stored) return stored;
      const result = await sharpService.transform(input, options, config, logger);
      // A store that cannot be written only loses reuse for the next build.
      await writeLocalDerivative(store, input, key, result).catch(() => undefined);
      return result;
    }),
};

/** Background builds keep verified derivatives beside their sealed images. */
function derivativeStore(): string | null {
  const images = process.env.PUBLIC_ARTIFACT_RETAINED_IMAGES_PATH;
  if (!images) return null;
  const store = path.join(path.dirname(images), "derivatives");
  return existsSync(store) ? store : null;
}

export default buildImageService;
