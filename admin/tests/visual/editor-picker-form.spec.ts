import { expect, test } from "./fixtures";
import { openSpecimen } from "./capture";

test("Enter in the image chooser's search cannot submit the surrounding record form", async ({ page }) => {
  await openSpecimen(page, { id: "media-picker", title: "Picker", width: 1280, presentation: "icons" }, { normalizeGeneratedIds: false });
  // Model the legacy record form around the chooser's React origin. The chooser's search is
  // its own form; its submit must not reach a record form the chooser renders inside.
  await page.getByRole("button", { name: "Choose image", exact: true }).evaluate(button => {
    const origin = button.parentElement!;
    const form = document.createElement("form");
    form.id = "native-record-form";
    origin.replaceWith(form); form.append(origin);
    const submit = document.createElement("button");
    submit.type = "submit"; submit.textContent = "Save record"; form.append(submit);
    form.dataset.submissions = "0";
    form.addEventListener("submit", event => {
      event.preventDefault();
      form.dataset.submissions = String(Number(form.dataset.submissions) + 1);
    });
  });
  await page.getByRole("button", { name: "Choose image", exact: true }).click();
  const picker = page.getByRole("dialog", { name: "Choose an image", exact: true });
  await expect(picker).toBeVisible();
  const search = picker.getByRole("searchbox");
  expect(await search.evaluate(element => (element as HTMLInputElement).form?.id !== "native-record-form")).toBe(true);
  await search.fill("Garden");
  await search.press("Enter");
  await expect(picker).toBeVisible();
  await expect(page.locator("#native-record-form")).toHaveAttribute("data-submissions", "0");
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(picker).toHaveCount(0);
  await expect(page.locator("#native-record-form")).toHaveAttribute("data-submissions", "0");
  // Prove this fixture's native submit observer is active.
  await page.getByRole("button", { name: "Save record", exact: true }).evaluate(button => (button as HTMLButtonElement).click());
  await expect(page.locator("#native-record-form")).toHaveAttribute("data-submissions", "1");
});
