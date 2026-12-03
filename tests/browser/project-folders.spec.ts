import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";

for (const width of [1440, 375])
  test(`Project folders organise research by drag and menu at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const headers = { origin: "http://127.0.0.1:3100" };
    const signup = await page.request.post("/api/auth/signup", {
      headers,
      data: {
        name: "Folder researcher",
        email: `folders-${randomUUID()}@example.test`,
        password: "Research123",
      },
    });
    expect(signup.status()).toBe(201);
    await page.goto("/");
    await page.getByRole("link", { name: "Projects", exact: true }).click();
    await page.getByRole("button", { name: "New project", exact: true }).click();
    await page.getByLabel("Project name", { exact: true }).fill("Folder research");
    await page.getByRole("button", { name: "Create project", exact: true }).click();
    await page.getByRole("button", { name: "Add research", exact: true }).click();
    await page.getByLabel("Type", { exact: true }).selectOption("note");
    await page.getByLabel("Title", { exact: true }).fill("Dragged research");
    await page
      .getByLabel("Content", { exact: true })
      .fill("## Sources\n\nKeep the source trail inside the project.");
    await page.getByRole("button", { name: "Save item", exact: true }).click();
    await page.getByRole("link", { name: "Back to project", exact: true }).click();

    await page.getByRole("button", { name: "New folder", exact: true }).click();
    await page.getByLabel("Folder name", { exact: true }).fill("Sources");
    await page.getByRole("button", { name: "Create folder", exact: true }).click();
    const folderRow = page.locator(".project-folder-row", { hasText: "Sources" });
    await expect(folderRow).toBeVisible();
    await expect(folderRow).toContainText("0 items");

    const itemRow = page.locator(".project-item-row", {
      hasText: "Dragged research",
    });
    await expect(itemRow).toBeVisible();
    if (width === 1440) {
      await itemRow.locator(".project-item-drag").dragTo(folderRow);
    } else {
      await page
        .getByLabel("Folder for Dragged research")
        .selectOption({ label: "Sources" });
    }
    await expect(folderRow).toContainText("1 item");

    await folderRow.locator(".project-folder-link").click();
    await expect(page.locator(".project-breadcrumb")).toContainText("Sources");
    await expect(
      page.locator(".project-item-row", { hasText: "Dragged research" }),
    ).toBeVisible();

    await page.getByRole("button", { name: "New folder", exact: true }).click();
    await page.getByLabel("Folder name", { exact: true }).fill("Contracts");
    await page.getByRole("button", { name: "Create folder", exact: true }).click();
    await expect(
      page.locator(".project-folder-row", { hasText: "Contracts" }),
    ).toBeVisible();
    await page.screenshot({
      path: `docs/evidence/projects/folders-${width}.png`,
      fullPage: true,
    });

    await page
      .getByLabel("Folder for Dragged research")
      .selectOption({ label: "Project root" });
    await expect(
      page.locator(".project-item-row", { hasText: "Dragged research" }),
    ).not.toBeVisible();
    await expect(page.locator(".project-empty")).toContainText(
      "This folder is empty",
    );
    await page
      .locator(".project-breadcrumb")
      .getByRole("button", { name: "Project", exact: true })
      .click();
    await expect(
      page.locator(".project-item-row", { hasText: "Dragged research" }),
    ).toBeVisible();
    await expect(
      page.locator(".project-breadcrumb").getByRole("button", {
        name: "Project",
        exact: true,
      }),
    ).toHaveAttribute("aria-current", "page");

    const accessibility = await new AxeBuilder({ page })
      .include(".project-folders")
      .analyze();
    expect(accessibility.violations).toEqual([]);
  });
