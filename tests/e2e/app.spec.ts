import { expect, test, type Page } from "@playwright/test";
import { CREDENTIALS, uniqueInvoicePdf } from "./helpers";

async function signIn(page: Page, credentials: { email: string; password: string }) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill(credentials.email);
  await page.getByLabel("Password").fill(credentials.password);
  for (let attempt = 0; attempt < 2; attempt++) {
    await page.getByRole("button", { name: "Sign in" }).click();
    try {
      await page.waitForURL((url) => url.pathname === "/", { timeout: 60_000 });
      break;
    } catch {
      // A slow first submit may still have landed on the dashboard.
      if (new URL(page.url()).pathname === "/") break;
      if (attempt === 1) throw new Error("Sign-in did not navigate to the dashboard");
    }
  }
  await expect(page.getByRole("heading", { name: "Operations overview" })).toBeVisible({ timeout: 30_000 });
}

test.describe("document intelligence end-to-end", () => {
  test("upload, inspect evidence, approve a field and enforce access control", async ({ page }) => {
    test.setTimeout(600_000);
    await signIn(page, CREDENTIALS.northwindReviewer);
    const { file, invoiceNumber } = await uniqueInvoicePdf(Date.now().toString(36));

    // Upload through the real UI.
    await page.goto("/documents/upload");
    await page.getByLabel("Choose files").setInputFiles(file);
    await expect(page.getByText(invoiceNumber, { exact: false })).toBeVisible();
    await page.getByRole("button", { name: /Upload 1 document/ }).click();
    await expect(page.getByText("Accepted · queued")).toBeVisible({ timeout: 30_000 });
    await page.getByRole("link", { name: "Open document" }).click();

    // Wait for processing to finish: the header status is polled by AutoRefresh.
    const header = page.locator("header").first();
    await expect(header.getByText("Needs review", { exact: true })).toBeVisible({ timeout: 90_000 });
    await expect(page.getByRole("heading", { name: "Extracted fields" })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(invoiceNumber).first()).toBeVisible();

    // Page image must load from the authorised endpoint.
    const pageImage = page.getByRole("img", { name: "Page 1 of the document" });
    await expect(pageImage).toBeVisible();
    await expect.poll(async () => pageImage.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(300);

    // A field with evidence opens in the inspector; the quote and page are visible.
    await page.getByRole("button", { name: /Invoice number/i }).first().click();
    await expect(page.getByRole("heading", { name: "Extracted fields" })).toBeVisible();
    await expect(page.getByText("Source evidence")).toBeVisible();
    await expect(page.locator("section[aria-label='Field inspector']").getByText("digital text")).toBeVisible();

    // Evidence highlight box is rendered on the page for the selected field.
    await expect(page.locator(".doc-page span[title]").first()).toBeVisible();

    // Approve that field through the UI.
    await page.getByRole("button", { name: "Approve field" }).click();
    await expect(page.getByText("Approved", { exact: true }).first()).toBeVisible({ timeout: 20_000 });

    // Document approval remains blocked while required fields are unapproved.
    await page.getByRole("button", { name: "Approve document" }).click();
    await page.getByRole("button", { name: "Confirm approval" }).click();
    await expect(page.getByText(/not ready/i).first()).toBeVisible({ timeout: 20_000 });

    // A reviewer can add a note; the audit trail records it.
    await page.getByRole("button", { name: "Add note" }).click();
    await page.getByLabel("Review note").fill("E2E acceptance note");
    await page.getByRole("button", { name: "Save note" }).click();
    await page.getByRole("link", { name: "Audit trail" }).click();
    await expect(page).toHaveURL(/tab=audit/);
    await expect(page.getByText("E2E acceptance note").first()).toBeVisible({ timeout: 30_000 });

    const url = page.url();
    const documentId = /\/documents\/(doc_[a-f0-9]+)/.exec(url)?.[1];
    expect(documentId).toBeTruthy();

    // Cross-tenant isolation: a different organisation must not open the document.
    await page.getByRole("button", { name: "Sign out" }).click();
    await signIn(page, CREDENTIALS.contoso);
    await page.goto(`/documents/${documentId}`);
    await expect(page.getByText(/404|could not be found/i).first()).toBeVisible({ timeout: 20_000 });
  });

  test("rejects a non-document upload safely", async ({ page }) => {
    await signIn(page, CREDENTIALS.northwindAdmin);
    await page.goto("/documents/upload");
    await page.getByLabel("Choose files").setInputFiles({
      name: "malicious.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("This is not a PDF. <script>alert(1)</script>"),
    });
    await page.getByRole("button", { name: /Upload 1 document/ }).click();
    await expect(page.getByText(/not a recognised/i)).toBeVisible({ timeout: 20_000 });
  });

  test("mobile layout keeps navigation and document list usable", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, CREDENTIALS.northwindAdmin);
    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();
    await page.getByRole("link", { name: "Documents", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Document library" })).toBeVisible();
    await expect(page.getByRole("table")).toBeVisible();
  });
});
