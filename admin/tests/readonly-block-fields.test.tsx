import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BLOCK_TYPES } from "../../packages/content-core/src/content-model";
import { EditorReadOnlyBoundary } from "../src/components/EditorReadOnlyBoundary";
import { InlineBlockSurface, isInlineBlockType } from "../src/components/InlineBlockSurface";
import { createBlock } from "../src/lib/block-factory";

afterEach(cleanup);

/** Block data that makes the editor show its fields. */
const FILLED: Record<string, Record<string, unknown>> = {
  bio_card: { profileId: "bio-1", kind: "person", name: "Ada Reporter", image: { assetId: "photo", alt: "Ada" } },
  video: { assetId: "video-1", title: "Briefing" },
  record_card: { recordKind: "program", recordId: "program-1", variant: "card" },
};

describe("Fields of a block that is read-only", () => {
  it.each(BLOCK_TYPES.filter(isInlineBlockType))("stay reachable by keyboard in %s", async (type) => {
    const block = createBlock(type, "block-1");
    const onChange = vi.fn();
    const { container } = render(
      <EditorReadOnlyBoundary readOnly>
        <InlineBlockSurface
          block={{ ...block, data: { ...block.data, ...FILLED[type] } }}
          readOnly
          generatedHeadingLevel={2}
          hasError={false}
          onChange={onChange}
        />
      </EditorReadOnlyBoundary>,
    );
    await waitFor(() => expect(container.textContent).not.toMatch(/Loading .* editor|Opening /));
    expect(container.querySelectorAll("fieldset:disabled")).toHaveLength(0);
    const fields = [...container.querySelectorAll("input:not([type=file]), select, textarea")];
    const locked = fields.filter((field) => field.matches(":disabled")).map((field) => field.outerHTML);
    expect(locked).toEqual([]);
    for (const field of fields)
      expect(field.hasAttribute("readonly") || field.getAttribute("aria-disabled") === "true").toBe(true);
    expect(onChange).not.toHaveBeenCalled();
  });
});
