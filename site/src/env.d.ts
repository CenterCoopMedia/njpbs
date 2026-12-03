/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    cmsRender?: import("./lib/cms-render-context").CmsRenderContext;
    readerTextSizeDisabled?: boolean;
    /** Per-render nonce that brackets underwriting slots (underwriting-page.ts). */
    underwritingNonce?: string;
  }
}

declare module "*.csv?raw" {
  const content: string;
  export default content;
}
